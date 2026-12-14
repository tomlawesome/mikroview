// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/prefs"
)

// prefsDocBackend keeps the preferences document in memory, counts saves
// and fails them while failing is set.
type prefsDocBackend struct {
	mu      sync.Mutex
	payload []byte
	version int64
	saves   int
	failing bool
}

func (b *prefsDocBackend) Load(context.Context) (persist.Snapshot, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return persist.Snapshot{Payload: append([]byte(nil), b.payload...), Version: b.version, Exists: b.version > 0}, nil
}

func (b *prefsDocBackend) Save(_ context.Context, payload []byte, _ int64) (int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.saves++
	if b.failing {
		return 0, errors.New("disk full")
	}
	b.payload = append([]byte(nil), payload...)
	b.version++
	return b.version, nil
}

func (b *prefsDocBackend) Close() error     { return nil }
func (b *prefsDocBackend) Describe() string { return "/var/lib/mikroview/secret-path/preferences.json" }

func (b *prefsDocBackend) set(failing bool) {
	b.mu.Lock()
	b.failing = failing
	b.mu.Unlock()
}

func (b *prefsDocBackend) saveCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.saves
}

func (b *prefsDocBackend) doc() []byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]byte(nil), b.payload...)
}

const secretPrefValue = "pref-value-marker-do-not-log"

func newPrefsStore(t *testing.T) (*prefs.Store, *prefsDocBackend) {
	t.Helper()
	b := &prefsDocBackend{}
	st, err := prefs.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	return st, b
}

func mustMergePrefs(t *testing.T, st *prefs.Store, id string) {
	t.Helper()
	if err := st.Merge(id, []byte(`{"altitude":"`+secretPrefValue+`"}`)); err != nil {
		t.Fatal(err)
	}
}

// captureSweepLogs routes both api loggers into one buffer, so the test
// does not care which one the sweep writes to.
func captureSweepLogs(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	realAPI, realAuth := apiLog, authLog
	apiLog = slog.New(slog.NewTextHandler(buf, nil))
	authLog = slog.New(slog.NewTextHandler(buf, nil))
	t.Cleanup(func() { apiLog, authLog = realAPI, realAuth })
	return buf
}

// accountsWithEveryKind holds one account of each role and sign-in
// method the sweep must keep records for.
func accountsWithEveryKind(t *testing.T) (*gauntlet.Store, []string) {
	t.Helper()
	st, _ := newTestAuthStores(t)
	now := time.Now()
	var ids []string
	admin, err := st.CreateUser("alice", fixtureAdminPassword, gauntlet.RoleAdmin, now)
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := st.CreateUser("bob", fixtureUserPassword, gauntlet.RoleUser, now)
	if err != nil {
		t.Fatal(err)
	}
	locked, err := st.CreateUser("carol", fixtureOtherPassword, gauntlet.RoleUser, now)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetLoginLockedUntil(locked.ID, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	waiting, err := st.CreateUser("dave", fixtureOtherPassword, gauntlet.RoleUser, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.IssueResetCode(waiting.ID, now); err != nil {
		t.Fatal(err)
	}
	sso, _, err := st.FindOrCreateOIDCUser("https://idp.example", "subject-placeholder", "erin", now)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range []*gauntlet.User{admin, viewer, locked, waiting, sso} {
		ids = append(ids, u.ID)
	}
	return st, ids
}

func TestSweepOrphanedPreferencesRemovesOrphansAndKeepsEveryKindOfAccount(t *testing.T) {
	accounts, ids := accountsWithEveryKind(t)
	logs := captureSweepLogs(t)
	st, b := newPrefsStore(t)
	want := map[string]string{}
	for _, id := range ids {
		mustMergePrefs(t, st, id)
		rec, _ := st.Get(id)
		want[id] = string(rec)
	}
	mustMergePrefs(t, st, "no-such-account-1")
	mustMergePrefs(t, st, "no-such-account-2")

	SweepOrphanedPreferences(accounts, st)

	for _, id := range []string{"no-such-account-1", "no-such-account-2"} {
		if _, ok := st.Get(id); ok {
			t.Errorf("%s still has a record", id)
		}
	}
	reopened, err := prefs.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	for id, rec := range want {
		if got, ok := reopened.Get(id); !ok || string(got) != rec {
			t.Errorf("record for live account %s = (%s, %v), want %s", id, got, ok, rec)
		}
	}
	if _, ok := reopened.Get("no-such-account-1"); ok {
		t.Error("an orphan came back after a reopen")
	}
	out := logs.String()
	if !strings.Contains(out, "level=INFO") || !strings.Contains(out, "removed 2 ") {
		t.Errorf("no Info line with the number removed (2): %q", out)
	}
	if strings.Contains(out, secretPrefValue) {
		t.Errorf("the log repeats a record's contents: %q", out)
	}
}

func TestSweepOrphanedPreferencesSecondRunWritesNothingAndLogsNothing(t *testing.T) {
	accounts, ids := accountsWithEveryKind(t)
	st, b := newPrefsStore(t)
	mustMergePrefs(t, st, ids[0])
	mustMergePrefs(t, st, "no-such-account")
	SweepOrphanedPreferences(accounts, st)
	if _, ok := st.Get("no-such-account"); ok {
		t.Fatal("test setup: the first sweep did not remove the orphan")
	}
	savesAfterFirst := b.saveCount()
	docAfterFirst := b.doc()

	logs := captureSweepLogs(t)
	SweepOrphanedPreferences(accounts, st)

	if b.saveCount() != savesAfterFirst || !bytes.Equal(b.doc(), docAfterFirst) {
		t.Error("the second sweep wrote")
	}
	if out := logs.String(); out != "" {
		t.Errorf("the second sweep logged: %q", out)
	}
}

func TestSweepOrphanedPreferencesWithNoOrphanWritesAndLogsNothing(t *testing.T) {
	accounts, ids := accountsWithEveryKind(t)
	st, b := newPrefsStore(t)
	for _, id := range ids {
		mustMergePrefs(t, st, id)
	}
	savesBefore, docBefore := b.saveCount(), b.doc()
	logs := captureSweepLogs(t)

	SweepOrphanedPreferences(accounts, st)

	if b.saveCount() != savesBefore || !bytes.Equal(b.doc(), docBefore) {
		t.Error("a sweep with no orphan wrote")
	}
	if out := logs.String(); out != "" {
		t.Errorf("a sweep that removed nothing logged: %q", out)
	}
}

func TestSweepOrphanedPreferencesLeavesEverythingWhenAccountsHoldNone(t *testing.T) {
	accounts, _ := newTestAuthStores(t) // empty: a first run, or an accounts file moved aside
	st, b := newPrefsStore(t)
	mustMergePrefs(t, st, "someone")
	mustMergePrefs(t, st, "someone-else")
	savesBefore, docBefore := b.saveCount(), b.doc()
	logs := captureSweepLogs(t)

	SweepOrphanedPreferences(accounts, st)

	for _, id := range []string{"someone", "someone-else"} {
		if _, ok := st.Get(id); !ok {
			t.Errorf("record %s was removed although the accounts store holds no accounts", id)
		}
	}
	if b.saveCount() != savesBefore || !bytes.Equal(b.doc(), docBefore) {
		t.Error("the sweep wrote although the accounts store holds no accounts")
	}
	if out := logs.String(); out != "" {
		t.Errorf("logged: %q", out)
	}
}

func TestSweepOrphanedPreferencesLeavesEverythingWhenAccountsAreNotPersisted(t *testing.T) {
	t.Parallel()
	accounts, err := gauntlet.OpenStore(nil, gauntlet.Options{
		ProductName:  ProductName,
		OnSetupCode:  gauntlet.SetupCodeFunc(func(string) {}),
		OnUnlockCode: gauntlet.UnlockCodeFunc(func(string, string) {}),
	})
	if err != nil {
		t.Skipf("an unpersisted accounts store cannot be opened here: %v", err)
	}
	if accounts.Persisted() {
		t.Skip("a store opened with no backend reports itself persisted")
	}
	st, b := newPrefsStore(t)
	mustMergePrefs(t, st, "someone")
	savesBefore, docBefore := b.saveCount(), b.doc()

	SweepOrphanedPreferences(accounts, st)

	if _, ok := st.Get("someone"); !ok {
		t.Error("a record was removed on the strength of an unpersisted accounts store")
	}
	if b.saveCount() != savesBefore || !bytes.Equal(b.doc(), docBefore) {
		t.Error("the sweep wrote")
	}
}

func TestSweepOrphanedPreferencesToleratesMissingStores(t *testing.T) {
	t.Parallel()
	accounts, ids := accountsWithEveryKind(t)
	st, b := newPrefsStore(t)
	mustMergePrefs(t, st, "no-such-account")
	savesBefore := b.saveCount()

	SweepOrphanedPreferences(nil, st)
	SweepOrphanedPreferences(accounts, nil)
	SweepOrphanedPreferences(nil, nil)

	if _, ok := st.Get("no-such-account"); !ok {
		t.Error("a record was removed with the accounts store missing")
	}
	if b.saveCount() != savesBefore {
		t.Error("the sweep wrote with a store missing")
	}
	_ = ids
}

func TestSweepOrphanedPreferencesFailedSaveKeepsEveryRecordLogsAnErrorAndReturns(t *testing.T) {
	accounts, ids := accountsWithEveryKind(t)
	st, b := newPrefsStore(t)
	mustMergePrefs(t, st, ids[0])
	mustMergePrefs(t, st, "no-such-account")
	docBefore := b.doc()
	b.set(true)
	logs := captureSweepLogs(t)

	SweepOrphanedPreferences(accounts, st) // must return, not exit or panic

	for _, id := range []string{ids[0], "no-such-account"} {
		if _, ok := st.Get(id); !ok {
			t.Errorf("record %s was dropped from memory by a sweep whose save failed", id)
		}
	}
	if !bytes.Equal(b.doc(), docBefore) {
		t.Error("the stored document changed although the save failed")
	}
	out := logs.String()
	if !strings.Contains(out, "level=ERROR") || !strings.Contains(out, "next start") {
		t.Errorf("want an Error line saying it is tried again at the next start, got %q", out)
	}
	if strings.Contains(out, secretPrefValue) {
		t.Errorf("the log repeats a record's contents: %q", out)
	}

	// The next start clears it.
	b.set(false)
	reopened, err := prefs.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	SweepOrphanedPreferences(accounts, reopened)
	if _, ok := reopened.Get("no-such-account"); ok {
		t.Error("the orphan survived the next start's sweep")
	}
	if _, ok := reopened.Get(ids[0]); !ok {
		t.Error("the live record was lost")
	}
}

// The same username remade after a deletion has a new id and does not
// inherit the old record.
func TestSweepOrphanedPreferencesMatchesByIDNotUsername(t *testing.T) {
	t.Parallel()
	accounts, _ := accountsWithEveryKind(t)
	now := time.Now()
	old, err := accounts.CreateUser("frank", fixtureUserPassword, gauntlet.RoleUser, now)
	if err != nil {
		t.Fatal(err)
	}
	st, _ := newPrefsStore(t)
	mustMergePrefs(t, st, old.ID)
	if _, err := accounts.DeleteUser(old.ID); err != nil {
		t.Fatal(err)
	}
	remade, err := accounts.CreateUser("frank", fixtureUserPassword, gauntlet.RoleUser, now)
	if err != nil {
		t.Fatal(err)
	}
	if remade.ID == old.ID {
		t.Fatal("test premise: a remade account reused the id")
	}

	SweepOrphanedPreferences(accounts, st)

	if _, ok := st.Get(old.ID); ok {
		t.Error("the deleted account's record survived")
	}
	if _, ok := st.Get(remade.ID); ok {
		t.Error("the remade account inherited a record")
	}
}

// A PATCH that lands after the account is gone recreates a record; so does
// a preferences delete that failed. The next start clears both.
func TestSweepOrphanedPreferencesClearsWhatADeleteRequestLeftBehind(t *testing.T) {
	s := newAuthTestServer(t)
	b := &prefsDocBackend{}
	ps, err := prefs.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	s.Prefs = ps
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	admin := registerAdmin(t, s, ts)
	other, err := s.Auth.CreateUser("operator", fixtureUserPassword, gauntlet.RoleUser, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	mustMergePrefs(t, ps, other.ID)
	b.set(true) // the preferences delete during the request will fail
	logs := captureSweepLogs(t)

	resp := deleteJSON(t, admin, ts.URL+"/api/auth/users/"+other.ID, map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("deletion = %d, want 200 as before", resp.StatusCode)
	}
	if out := logs.String(); !strings.Contains(out, "level=ERROR") || !strings.Contains(out, "next start") {
		t.Errorf("the failed preferences delete was not logged as left for the next start: %q", out)
	}
	if _, ok := s.Auth.Get(other.ID); ok {
		t.Fatal("test premise: the account should be gone")
	}

	// A late PATCH recreates a record for the same gone account.
	b.set(false)
	mustMergePrefs(t, ps, other.ID)

	SweepOrphanedPreferences(s.Auth, ps)

	if _, ok := ps.Get(other.ID); ok {
		t.Error("the deleted account's record was not cleared by the sweep")
	}
}
