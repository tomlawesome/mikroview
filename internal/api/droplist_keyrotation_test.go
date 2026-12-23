// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/audit"
	"github.com/tomlawesome/mikroview/internal/device"
	"github.com/tomlawesome/mikroview/internal/droplist"
	"github.com/tomlawesome/mikroview/internal/persist"
)

const droplistRevokeFailedDetail = "the previous droplist pull key could not be revoked and may still work; no new key was issued -- try again"

// lockedBuffer is a log sink the server's goroutines and the test can
// share.
type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// captureAuthLog swaps authLog for a buffer for the rest of the test.
func captureAuthLog(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	real := authLog
	authLog = slog.New(slog.NewTextHandler(buf, nil))
	t.Cleanup(func() { authLog = real })
	return buf
}

// droplistWindowServer is droplistTestServer with the token store kept
// on a backend a test can make fail.
func droplistWindowServer(t *testing.T) (*Server, *httptest.Server, *http.Client, *failWindowBackend) {
	t.Helper()
	b := &failWindowBackend{}
	s, ts, admin := droplistServerOn(t, b)
	return s, ts, admin, b
}

// droplistServerOn is droplistTestServer with its tokens kept on b.
func droplistServerOn(t *testing.T, b persist.Backend) (*Server, *httptest.Server, *http.Client) {
	t.Helper()
	s := newAuthTestServer(t)
	s.Devices = device.NewRegistry(nil)
	// On disk, so a pull exercises the key and not the refusal to serve an
	// empty list that was never persisted.
	ds, err := droplist.Open(filepath.Join(t.TempDir(), "droplist.json"))
	if err != nil {
		t.Fatalf("droplist.Open: %v", err)
	}
	ds.SetAuditor(s.Audit)
	ds.SetOwnRanges(s.Devices)
	s.Droplist = ds
	tokens, err := gauntlet.OpenTokenStore(sealedTokens(t, b), gauntlet.TokenOptions{Kinds: TokenKinds})
	if err != nil {
		t.Fatal(err)
	}
	s.Tokens = tokens
	mustGate(t, s)
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin := setUpAdmin(t, s, ts)
	return s, ts, admin
}

func mintDroplistKey(t *testing.T, ts *httptest.Server, admin *http.Client) (int, string, []byte) {
	t.Helper()
	resp := postJSON(t, admin, ts.URL+"/api/droplist/key", droplistMintBody())
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var out droplistKeyCreateResponse
	_ = json.Unmarshal(body, &out)
	if resp.StatusCode == http.StatusInternalServerError && resp.Header.Get("Content-Type") != "application/problem+json" {
		t.Errorf("500 Content-Type = %q, want application/problem+json", resp.Header.Get("Content-Type"))
	}
	return resp.StatusCode, out.Key, body
}

func pullStatus(t *testing.T, ts *httptest.Server, raw string) int {
	t.Helper()
	resp := bearerGet(t, ts.URL+"/api/droplist.rsc", raw)
	resp.Body.Close()
	return resp.StatusCode
}

func mintedAuditDetails(s *Server) []string {
	var out []string
	for _, e := range s.Audit.Query(audit.Query{Limit: 1000}).Entries {
		if e.Action == "droplist.key_minted" {
			out = append(out, e.Detail)
		}
	}
	return out
}

// checkRevokeFailedBody checks what an operator sees for a rotation that
// could not revoke the older key.
func checkRevokeFailedBody(t *testing.T, status int, body []byte, oldKey string) {
	t.Helper()
	if status != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500, body = %s", status, body)
	}
	var p struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(body, &p); err != nil {
		t.Fatalf("body is not JSON: %v: %s", err, body)
	}
	if p.Detail != droplistRevokeFailedDetail {
		t.Errorf("detail = %q, want %q", p.Detail, droplistRevokeFailedDetail)
	}
	s := string(body)
	for _, leak := range []string{oldKey, `"key"`, "secret-path", "disk full", "scheduler", "/system"} {
		if leak != "" && strings.Contains(s, leak) {
			t.Errorf("body leaks %q: %s", leak, s)
		}
	}
}

func TestDroplistKeyRotationReportsAFailedRevokeAndKeepsTheOldKey(t *testing.T) {
	s, ts, admin, b := droplistWindowServer(t)
	logged := captureAuthLog(t)

	status, oldKey, _ := mintDroplistKey(t, ts, admin)
	if status != http.StatusCreated || oldKey == "" {
		t.Fatalf("first mint: status %d key %q", status, oldKey)
	}
	b.failSaves(1, 1) // the create saves, the old key's revoke fails, clean-up saves

	status, _, body := mintDroplistKey(t, ts, admin)
	checkRevokeFailedBody(t, status, body, oldKey)

	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d after the failed rotation, want only the old one", got)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusOK {
		t.Errorf("old key pull = %d, want 200 (it was never revoked)", got)
	}
	if !strings.Contains(logged.String(), "level=ERROR") || !strings.Contains(logged.String(), "disk full") {
		t.Errorf("the real error was not logged at Error level: %q", logged.String())
	}
	if got := mintedAuditDetails(s); len(got) != 1 {
		t.Errorf("droplist.key_minted rows = %q, want only the first mint's", got)
	}

	// Retry once the store is healthy.
	b.heal()
	status, newKey, _ := mintDroplistKey(t, ts, admin)
	if status != http.StatusCreated || newKey == "" {
		t.Fatalf("retry: status %d key %q, want 201 with a key", status, newKey)
	}
	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d after the retry, want exactly 1", got)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusUnauthorized {
		t.Errorf("old key pull after the retry = %d, want 401", got)
	}
	if got := pullStatus(t, ts, newKey); got != http.StatusOK {
		t.Errorf("new key pull = %d, want 200", got)
	}
}

func TestDroplistKeyRotationWhenBothRevokesFailLeavesBothTokensAndSaysSo(t *testing.T) {
	s, ts, admin, b := droplistWindowServer(t)
	logged := captureAuthLog(t)

	status, oldKey, _ := mintDroplistKey(t, ts, admin)
	if status != http.StatusCreated {
		t.Fatalf("first mint status %d", status)
	}
	b.failSaves(1, -1) // create saves, every revoke after it fails

	status, _, body := mintDroplistKey(t, ts, admin)
	checkRevokeFailedBody(t, status, body, oldKey)

	if got := droplistLiveKeyCount(s); got != 2 {
		t.Errorf("keys = %d, want both tokens still stored", got)
	}
	if !strings.Contains(logged.String(), "left behind") {
		t.Errorf("the log does not say the new key was left behind: %q", logged.String())
	}
	if got := mintedAuditDetails(s); len(got) != 1 {
		t.Errorf("droplist.key_minted rows = %q, want only the first mint's", got)
	}

	// DELETE once the store is healthy removes every key.
	b.heal()
	resp := deleteNoBody(t, admin, ts.URL+"/api/droplist/key")
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("DELETE status = %d, want 204", resp.StatusCode)
	}
	if got := droplistLiveKeyCount(s); got != 0 {
		t.Errorf("keys = %d after DELETE, want 0", got)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusUnauthorized {
		t.Errorf("old key pull after DELETE = %d, want 401", got)
	}
}

func TestDroplistKeyRetryAfterBothRevokesFailedLeavesExactlyOneKey(t *testing.T) {
	s, ts, admin, b := droplistWindowServer(t)
	captureAuthLog(t)

	_, oldKey, _ := mintDroplistKey(t, ts, admin)
	b.failSaves(1, -1)
	if status, _, _ := mintDroplistKey(t, ts, admin); status != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", status)
	}
	b.heal()
	status, newKey, _ := mintDroplistKey(t, ts, admin)
	if status != http.StatusCreated || newKey == "" {
		t.Fatalf("retry: status %d, want 201", status)
	}
	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d, want exactly 1 after the retry", got)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusUnauthorized {
		t.Errorf("old key = %d, want 401", got)
	}
	if got := pullStatus(t, ts, newKey); got != http.StatusOK {
		t.Errorf("new key = %d, want 200", got)
	}
}

// A process killed between create and revoke leaves a second token no
// response ever named: the next mint and DELETE both clear it.
func TestDroplistKeyLeftoversFromAnInterruptedRotationAreCleared(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := droplistWindowServer(t)

	_, oldKey, _ := mintDroplistKey(t, ts, admin)
	leftoverRaw, _, err := s.Tokens.Create("droplist pull key", TokenKindDroplistPull, "", nil, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusOK {
		t.Fatalf("old key = %d, want 200", got)
	}

	status, newKey, _ := mintDroplistKey(t, ts, admin)
	if status != http.StatusCreated {
		t.Fatalf("mint status = %d, want 201", status)
	}
	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d, want 1", got)
	}
	for name, raw := range map[string]string{"old": oldKey, "leftover": leftoverRaw} {
		if got := pullStatus(t, ts, raw); got != http.StatusUnauthorized {
			t.Errorf("%s key = %d, want 401", name, got)
		}
	}

	if _, _, err := s.Tokens.Create("droplist pull key", TokenKindDroplistPull, "", nil, time.Now()); err != nil {
		t.Fatal(err)
	}
	resp := deleteNoBody(t, admin, ts.URL+"/api/droplist/key")
	resp.Body.Close()
	if got := droplistLiveKeyCount(s); got != 0 {
		t.Errorf("keys = %d after DELETE, want 0", got)
	}
	if got := pullStatus(t, ts, newKey); got != http.StatusUnauthorized {
		t.Errorf("new key after DELETE = %d, want 401", got)
	}
}

// loadHookBackend runs hook before the second load that follows a save:
// for a rotation, after the older keys are listed and before the first of
// them is revoked.
type loadHookBackend struct {
	failWindowBackend
	hookMu sync.Mutex
	hook   func()
	loads  int
}

func (b *loadHookBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	b.hookMu.Lock()
	b.loads = 0
	b.hookMu.Unlock()
	return b.failWindowBackend.Save(ctx, payload, expect)
}

func (b *loadHookBackend) Load(ctx context.Context) (persist.Snapshot, error) {
	b.hookMu.Lock()
	b.loads++
	var hook func()
	if b.loads == 2 {
		hook, b.hook = b.hook, nil
	}
	b.hookMu.Unlock()
	if hook != nil {
		hook()
	}
	return b.failWindowBackend.Load(ctx)
}

// Another process revoking the old key mid-rotation is not a failure: the
// key is gone, which is what the rotation wanted.
func TestDroplistKeyRotationWhoseOldKeyIsAlreadyGoneSucceeds(t *testing.T) {
	t.Parallel()
	b := &loadHookBackend{}
	s, ts, admin := droplistServerOn(t, b)
	_, oldKey, _ := mintDroplistKey(t, ts, admin)
	old := s.Tokens.ByKind(TokenKindDroplistPull)
	if len(old) != 1 {
		t.Fatalf("test setup: %d keys, want 1", len(old))
	}
	ran := false
	b.hookMu.Lock()
	// Past any load the request makes before its create saves.
	b.loads = 1000
	b.hook = func() {
		ran = true
		other, err := gauntlet.OpenTokenStore(sealedTokens(t, &b.failWindowBackend), gauntlet.TokenOptions{Kinds: TokenKinds})
		if err == nil {
			err = other.Revoke(old[0].ID)
		}
		if err != nil {
			t.Errorf("revoking the old key from a second store: %v", err)
		}
	}
	b.hookMu.Unlock()

	status, newKey, body := mintDroplistKey(t, ts, admin)
	if !ran {
		t.Fatal("test premise: the old key was not revoked mid-rotation")
	}
	if status != http.StatusCreated || newKey == "" {
		t.Fatalf("status = %d, want 201 with a key, body = %s", status, body)
	}
	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d, want 1", got)
	}
	if got := pullStatus(t, ts, oldKey); got != http.StatusUnauthorized {
		t.Errorf("old key = %d, want 401", got)
	}
	if got := pullStatus(t, ts, newKey); got != http.StatusOK {
		t.Errorf("new key = %d, want 200", got)
	}
}

// Guards: behaviour that must not change.

func TestDroplistKeyMintAuditDetailFirstMintAndRotation(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := droplistWindowServer(t)

	if status, _, _ := mintDroplistKey(t, ts, admin); status != http.StatusCreated {
		t.Fatalf("first mint status %d", status)
	}
	if got := mintedAuditDetails(s); len(got) != 1 || got[0] != "" {
		t.Errorf("audit details after first mint = %q, want one empty detail", got)
	}
	if status, _, _ := mintDroplistKey(t, ts, admin); status != http.StatusCreated {
		t.Fatalf("second mint status %d", status)
	}
	got := mintedAuditDetails(s)
	if len(got) != 2 || got[1] != "replaced the previous key" {
		t.Errorf("audit details after rotation = %q, want the second to be %q", got, "replaced the previous key")
	}
	if n := droplistLiveKeyCount(s); n != 1 {
		t.Errorf("keys = %d, want 1", n)
	}
}

func TestDroplistKeyMintWhoseCreateFailsKeepsTheOldKey(t *testing.T) {
	s, ts, admin, b := droplistWindowServer(t)
	captureAuthLog(t)

	_, oldKey, _ := mintDroplistKey(t, ts, admin)
	b.failSaves(0, -1)
	status, _, body := mintDroplistKey(t, ts, admin)
	if status != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500, body = %s", status, body)
	}
	if strings.Contains(string(body), "disk full") || strings.Contains(string(body), "secret-path") {
		t.Errorf("body leaks backend detail: %s", body)
	}
	b.heal()
	if got := pullStatus(t, ts, oldKey); got != http.StatusOK {
		t.Errorf("old key = %d, want 200", got)
	}
	if got := droplistLiveKeyCount(s); got != 1 {
		t.Errorf("keys = %d, want 1", got)
	}
	if got := mintedAuditDetails(s); len(got) != 1 {
		t.Errorf("droplist.key_minted rows = %q, want only the first mint's", got)
	}
}

func TestDroplistKeyMintOnAnUnpersistedTokenStoreAnswers503(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	s.Devices = device.NewRegistry(nil)
	ds, err := droplist.Open("")
	if err != nil {
		t.Fatal(err)
	}
	ds.SetAuditor(s.Audit)
	ds.SetOwnRanges(s.Devices)
	s.Droplist = ds
	tokens, err := gauntlet.OpenTokenStore(nil, gauntlet.TokenOptions{Kinds: TokenKinds})
	if err != nil {
		t.Fatal(err)
	}
	s.Tokens = tokens
	mustGate(t, s)
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin := setUpAdmin(t, s, ts)

	status, _, body := mintDroplistKey(t, ts, admin)
	if status != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503, body = %s", status, body)
	}
	if got := droplistLiveKeyCount(s); got != 0 {
		t.Errorf("keys = %d, want 0", got)
	}
}
