// SPDX-License-Identifier: AGPL-3.0-only

package backupsftp

import (
	"context"
	"log/slog"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/backupvault"
	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
)

// A token that stops being valid after login stops working on the
// connection it logged in on: the credential is checked again when a file
// is opened and when it is closed.

type lockedBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuf) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// loggedHarness is newHarness with the server's log captured.
func loggedHarness(t *testing.T) (*harness, *lockedBuf) {
	t.Helper()
	return loggedHarnessAt(t, time.Now)
}

// loggedHarnessAt is loggedHarness with the server reading the time from now.
func loggedHarnessAt(t *testing.T, now func() time.Time) (*harness, *lockedBuf) {
	t.Helper()
	v, err := backupvault.Open(t.TempDir(), retentiontest.TestKey(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	tokens := testTokens(t)
	srv := New(v, tokens, testHostKey(t))
	buf := &lockedBuf{}
	srv.log = slog.New(slog.NewTextHandler(buf, nil))
	srv.now = now

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = srv.Serve(ctx, ln) }()
	t.Cleanup(cancel)
	return &harness{addr: ln.Addr().String(), vault: v, tokens: tokens}, buf
}

type loggedIn struct {
	conn   *ssh.Client
	client *sftp.Client
}

func (h *harness) login(t *testing.T, device, token string) *loggedIn {
	t.Helper()
	conn, err := h.dial(t, device, token)
	if err != nil {
		t.Fatalf("dial %s: %v", device, err)
	}
	t.Cleanup(func() { conn.Close() })
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client %s: %v", device, err)
	}
	t.Cleanup(func() { client.Close() })
	return &loggedIn{conn: conn, client: client}
}

var (
	backupBody = append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)
	rscBody    = []byte("# 2026-01-01 00:00:00 by RouterOS 7.15\n/ip address\nadd address=192.0.2.1/24 interface=ether1\n")
)

// upload runs create, write and close, returning the first error and the
// stage it came from.
func (l *loggedIn) upload(name string, body []byte) (stage string, err error) {
	f, err := l.client.Create(name)
	if err != nil {
		return "create", err
	}
	if _, err := f.Write(body); err != nil {
		f.Close()
		return "write", err
	}
	if err := f.Close(); err != nil {
		return "close", err
	}
	return "", nil
}

func (h *harness) revokeToken(t *testing.T, id string) {
	t.Helper()
	if err := h.tokens.Revoke(id); err != nil {
		t.Fatalf("revoke: %v", err)
	}
}

func (h *harness) mintWithID(t *testing.T, device string) (raw, id string) {
	t.Helper()
	raw, tok, err := h.tokens.Create("test", gauntlet.TokenKindIngest, device, nil, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	return raw, tok.ID
}

func (h *harness) storedKinds(device string) (backup, rsc bool) {
	for _, g := range h.vault.Generations(device) {
		backup = backup || g.HasBackup()
		rsc = rsc || g.HasRsc()
	}
	return
}

func requireSessionClosed(t *testing.T, l *loggedIn) {
	t.Helper()
	waited := make(chan struct{})
	go func() { l.conn.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(3 * time.Second):
		t.Fatal("the SSH connection stayed open after the server refused the upload")
	}
	if _, err := l.conn.NewSession(); err == nil {
		t.Error("a new session could be opened on a connection the server refused")
	}
	if _, err := sftp.NewClient(l.conn); err == nil {
		t.Error("a new SFTP channel could be opened on a connection the server refused")
	}
}

func TestUploadsKeepWorkingWhileTheTokenStaysValid(t *testing.T) {
	h, _ := loggedHarness(t)
	tok := h.mintIngestToken(t, "rb5009")
	l := h.login(t, "rb5009", tok)

	if stage, err := l.upload("rb5009.backup", backupBody); err != nil {
		t.Fatalf("backup upload failed at %s: %v", stage, err)
	}
	if stage, err := l.upload("rb5009.rsc", rscBody); err != nil {
		t.Fatalf("rsc upload on the same connection failed at %s: %v", stage, err)
	}
	if b, r := h.storedKinds("rb5009"); !b || !r {
		t.Fatalf("stored backup=%v rsc=%v, want both", b, r)
	}
}

func TestRevokedTokenCannotUploadOnAConnectionAlreadyOpen(t *testing.T) {
	h, logs := loggedHarness(t)
	tok, id := h.mintWithID(t, "rb5009")
	l := h.login(t, "rb5009", tok)
	if stage, err := l.upload("rb5009.backup", backupBody); err != nil {
		t.Fatalf("first upload failed at %s: %v", stage, err)
	}
	before := h.vault.Generations("rb5009")
	if len(before) != 1 {
		t.Fatalf("%d generations before the revoke, want 1", len(before))
	}

	h.revokeToken(t, id)

	stage, err := l.upload("rb5009.rsc", rscBody)
	if err == nil {
		t.Fatal("an upload on a revoked token's connection succeeded")
	}
	t.Logf("refused at %s: %v", stage, err)
	after := h.vault.Generations("rb5009")
	if len(after) != 1 || after[0].ID != before[0].ID || after[0].HasRsc() {
		t.Errorf("generations after the refused upload = %+v, want the one from before, untouched", after)
	}
	requireSessionClosed(t, l)
	requireOneWarnNamingDevice(t, logs, "rb5009", tok)
}

func TestTokenRevokedAfterAFileIsWrittenCannotCommitIt(t *testing.T) {
	h, logs := loggedHarness(t)
	tok, id := h.mintWithID(t, "rb5009")
	l := h.login(t, "rb5009", tok)

	f, err := l.client.Create("rb5009.backup")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.Write(backupBody); err != nil {
		t.Fatalf("write: %v", err)
	}
	h.revokeToken(t, id)
	if err := f.Close(); err == nil {
		t.Fatal("closing a file after its token was revoked reported success")
	}
	if got := len(h.vault.Generations("rb5009")); got != 0 {
		t.Fatalf("%d generations stored for a revoked token, want 0", got)
	}
	requireSessionClosed(t, l)
	requireOneWarnNamingDevice(t, logs, "rb5009", tok)
}

func TestExpiredTokenCannotUploadOnAConnectionAlreadyOpen(t *testing.T) {
	// setup logs in on a token good for an hour of the server's clock, which
	// only expire moves: however long the login takes, the token is live for
	// it and dead after.
	setup := func(t *testing.T) (h *harness, logs *lockedBuf, tok string, l *loggedIn, expire func()) {
		t.Helper()
		start := time.Now()
		var elapsed atomic.Int64
		h, logs = loggedHarnessAt(t, func() time.Time { return start.Add(time.Duration(elapsed.Load())) })
		tok, _, err := h.tokens.CreateWithExpiry("test", gauntlet.TokenKindIngest, "rb5009", nil, start, start.Add(time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		l = h.login(t, "rb5009", tok)
		return h, logs, tok, l, func() { elapsed.Store(int64(time.Hour + time.Second)) }
	}

	t.Run("before a file is opened", func(t *testing.T) {
		h, logs, tok, l, expire := setup(t)
		expire()
		if _, err := l.upload("rb5009.backup", backupBody); err == nil {
			t.Fatal("an upload with an expired token succeeded")
		}
		if got := len(h.vault.Generations("rb5009")); got != 0 {
			t.Fatalf("%d generations stored, want 0", got)
		}
		requireSessionClosed(t, l)
		requireOneWarnNamingDevice(t, logs, "rb5009", tok)
		// A new login goes by the same clock.
		if conn, err := h.dial(t, "rb5009", tok); err == nil {
			conn.Close()
			t.Error("an expired token logged in again")
		}
	})
	t.Run("after a file is written", func(t *testing.T) {
		h, logs, tok, l, expire := setup(t)
		f, err := l.client.Create("rb5009.backup")
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if _, err := f.Write(backupBody); err != nil {
			t.Fatalf("write: %v", err)
		}
		expire()
		if err := f.Close(); err == nil {
			t.Fatal("closing a file after its token expired reported success")
		}
		if got := len(h.vault.Generations("rb5009")); got != 0 {
			t.Fatalf("%d generations stored, want 0", got)
		}
		requireSessionClosed(t, l)
		requireOneWarnNamingDevice(t, logs, "rb5009", tok)
	})
}

// requireOneWarnNamingDevice waits for the refusal's log line, then checks
// that exactly one Warn line names the device and no line holds the token.
func requireOneWarnNamingDevice(t *testing.T, logs *lockedBuf, device, token string) {
	t.Helper()
	count := func() int {
		n := 0
		for _, line := range strings.Split(logs.String(), "\n") {
			if strings.Contains(line, "level=WARN") && strings.Contains(line, device) {
				n++
			}
		}
		return n
	}
	deadline := time.Now().Add(3 * time.Second)
	for count() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(150 * time.Millisecond) // a second line, if one is coming
	if n := count(); n != 1 {
		t.Errorf("%d Warn lines name %s, want exactly 1; log:\n%s", n, device, logs.String())
	}
	if strings.Contains(logs.String(), token) {
		t.Error("the log holds the token")
	}
}

func TestRevokingOneRoutersTokenLeavesAnotherRoutersConnectionAlone(t *testing.T) {
	h, _ := loggedHarness(t)
	tokA, idA := h.mintWithID(t, "router-a")
	tokB, _ := h.mintWithID(t, "router-b")
	a := h.login(t, "router-a", tokA)
	b := h.login(t, "router-b", tokB)

	h.revokeToken(t, idA)

	if stage, err := b.upload("router-b.backup", backupBody); err != nil {
		t.Fatalf("router B's upload failed at %s after router A's token was revoked: %v", stage, err)
	}
	if _, err := a.upload("router-a.backup", backupBody); err == nil {
		t.Error("router A uploaded on a revoked token")
	}
	if got := len(h.vault.Generations("router-b")); got != 1 {
		t.Errorf("router B has %d generations, want 1", got)
	}
	if got := len(h.vault.Generations("router-a")); got != 0 {
		t.Errorf("router A has %d generations, want 0", got)
	}
}

func TestRevokingOneOfTwoTokensRefusesOnlyConnectionsLoggedInWithIt(t *testing.T) {
	h, _ := loggedHarness(t)
	tok1, id1 := h.mintWithID(t, "rb5009")
	tok2, _ := h.mintWithID(t, "rb5009")
	c1 := h.login(t, "rb5009", tok1)
	c2 := h.login(t, "rb5009", tok2)

	h.revokeToken(t, id1)

	if _, err := c1.upload("rb5009.backup", backupBody); err == nil {
		t.Error("the connection that logged in with the revoked token uploaded")
	}
	if stage, err := c2.upload("rb5009.backup", backupBody); err != nil {
		t.Errorf("the connection on the other live token failed at %s: %v", stage, err)
	}
	if got := len(h.vault.Generations("rb5009")); got != 1 {
		t.Errorf("%d generations stored, want 1 (only the live token's)", got)
	}
}

func TestTwoConnectionsOnOneRevokedTokenAreBothRefused(t *testing.T) {
	h, _ := loggedHarness(t)
	tok, id := h.mintWithID(t, "rb5009")
	c1 := h.login(t, "rb5009", tok)
	c2 := h.login(t, "rb5009", tok)

	var files [2]*sftp.File
	for i, c := range []*loggedIn{c1, c2} {
		name := "rb5009.backup"
		f, err := c.client.Create(name)
		if err != nil {
			t.Fatalf("connection %d create: %v", i+1, err)
		}
		if _, err := f.Write(backupBody); err != nil {
			t.Fatalf("connection %d write: %v", i+1, err)
		}
		files[i] = f
	}

	h.revokeToken(t, id)

	for i, f := range files {
		if err := f.Close(); err == nil {
			t.Errorf("connection %d closed its file successfully on a revoked token", i+1)
		}
	}
	if got := len(h.vault.Generations("rb5009")); got != 0 {
		t.Errorf("%d generations stored, want 0", got)
	}
}
