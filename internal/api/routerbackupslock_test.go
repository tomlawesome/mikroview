// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/audit"
	"github.com/tomlawesome/mikroview/internal/backupvault"
)

const testVaultPassphrase = "correct horse battery staple"

// vaultLockFixture is a server with one stored generation and an admin
// signed in, which is the starting point for every test below.
func vaultLockFixture(t *testing.T) (*Server, *httptest.Server, *http.Client, string) {
	t.Helper()
	s := newAuthTestServer(t)
	s.Vault = vaultWithOnePush(t)
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	client := setUpAdmin(t, s, ts)

	gens := s.Vault.Generations("rb5009")
	if len(gens) != 1 {
		t.Fatalf("fixture has %d generations, want 1", len(gens))
	}
	return s, ts, client, gens[0].ID
}

func downloadStatus(t *testing.T, client *http.Client, ts *httptest.Server, generation string) int {
	t.Helper()
	resp, err := client.Get(ts.URL + "/api/router-backups/rb5009/" + generation + "/backup")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	return resp.StatusCode
}

func setPassphrase(t *testing.T, client *http.Client, ts *httptest.Server, passphrase string) *http.Response {
	t.Helper()
	return postJSON(t, client, ts.URL+"/api/router-backups/passphrase", vaultPassphraseRequest{Passphrase: passphrase})
}

func lockStatus(t *testing.T, client *http.Client, ts *httptest.Server) vaultLockStatusResponse {
	t.Helper()
	resp, err := client.Get(ts.URL + "/api/router-backups")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out routerBackupsResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out.Lock
}

func TestVaultLockControlsAreAdminOnly(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{Username: "operator", Password: fixtureUserPassword, Role: "user"}).Body.Close()

	user := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, user, ts.URL+"/api/auth/login", credentialsRequest{Username: "operator", Password: fixtureUserPassword}).Body.Close()
	seedFactor(t, s, ts, "operator") // #1253: needed before the vault-lock controls below

	// Every control, removal included: taking the passphrase off is the
	// most destructive of the four, so it is the last one that should be
	// left out of the list that proves they are admin-only.
	for _, control := range []struct{ method, path string }{
		{http.MethodPost, "/api/router-backups/unlock"},
		{http.MethodPost, "/api/router-backups/lock"},
		{http.MethodPost, "/api/router-backups/passphrase"},
		{http.MethodDelete, "/api/router-backups/passphrase"},
	} {
		body := vaultPassphraseRequest{Passphrase: testVaultPassphrase}
		send := postJSON
		if control.method == http.MethodDelete {
			send = deleteJSON
		}
		resp := send(t, user, ts.URL+control.path, body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s %s as a non-admin = %d, want 403", control.method, control.path, resp.StatusCode)
		}
	}
}

func TestSetPassphraseThenLockRefusesTheDownloadUntilUnlocked(t *testing.T) {
	t.Parallel()
	s, ts, admin, gen := vaultLockFixture(t)

	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download before any passphrase = %d, want 200", got)
	}

	resp := setPassphrase(t, admin, ts, testVaultPassphrase)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("setting the passphrase = %d, want 200", resp.StatusCode)
	}
	// Setting it leaves this session holding the unlock.
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download right after setting the passphrase = %d, want 200", got)
	}

	postJSON(t, admin, ts.URL+"/api/router-backups/lock", nil).Body.Close()
	if !s.Vault.Locked() {
		t.Fatal("the vault is not locked after POST /api/router-backups/lock")
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusForbidden {
		t.Fatalf("download while locked = %d, want 403", got)
	}

	wrong := postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: "not the passphrase"})
	wrong.Body.Close()
	if wrong.StatusCode != http.StatusForbidden {
		t.Fatalf("unlock with the wrong passphrase = %d, want 403", wrong.StatusCode)
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusForbidden {
		t.Fatalf("download after a refused unlock = %d, want 403", got)
	}

	right := postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: testVaultPassphrase})
	right.Body.Close()
	if right.StatusCode != http.StatusOK {
		t.Fatalf("unlock with the right passphrase = %d, want 200", right.StatusCode)
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download after unlocking = %d, want 200", got)
	}
}

func TestAnotherSessionOfTheSameAdminStillSeesALockedVault(t *testing.T) {
	t.Parallel()
	_, ts, admin, gen := vaultLockFixture(t)

	// "Another admin" here is another sign-in by the same admin -- a
	// second browser, or the phone in their pocket. Gauntlet allows
	// several admin accounts, but this is the case worth pinning: the
	// unlock belongs to the session that made it, not to the account, so
	// even the same account's other session sees the vault locked.
	// loggedInClient (not a bare login) because admin already holds a
	// confirmed factor (vaultLockFixture's setUpAdmin) -- #1249 means the
	// password alone only reaches the pending-login step now, and
	// loggedInClient completes it from the fixture's own remembered
	// secret.
	second := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)

	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	if got := downloadStatus(t, second, ts, gen); got != http.StatusForbidden {
		t.Fatalf("download from the admin's other session = %d, want 403", got)
	}
	// The list tells the second session `locked: false` (the first one
	// holds the unlock), so the refusal must not say "the vault is
	// locked" (#1124): it names the real reason.
	resp, err := second.Get(ts.URL + "/api/router-backups/rb5009/" + gen + "/backup")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(body), "another session holds the vault unlock") {
		t.Errorf("403 body = %q, want it to say another session holds the unlock", body)
	}
	status := lockStatus(t, second, ts)
	if !status.PassphraseSet {
		t.Error("the other session cannot see that a passphrase is set")
	}
	if status.UnlockedForYou {
		t.Error("UnlockedForYou = true for a session that never unlocked")
	}

	// Locking is allowed from any admin session, and takes the unlock
	// with it wherever it was made.
	postJSON(t, second, ts.URL+"/api/router-backups/lock", nil).Body.Close()
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusForbidden {
		t.Fatalf("download by the unlocking session after the other one locked = %d, want 403", got)
	}
}

func TestSigningOutDropsTheVaultKey(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()
	if s.Vault.Locked() {
		t.Fatal("the vault is locked immediately after its passphrase was set")
	}

	postJSON(t, admin, ts.URL+"/api/auth/logout", nil).Body.Close()
	if !s.Vault.Locked() {
		t.Fatal("signing out left the vault's private key in memory")
	}
}

func TestAnIdleUnlockExpires(t *testing.T) {
	t.Parallel()
	s, ts, admin, gen := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	// Age the unlock past its idle window. Reaching into the state
	// directly rather than waiting fifteen minutes; the clock the
	// handler reads is time.Now, and this is the one thing in the
	// feature that cannot be driven from the request side.
	s.vaultUnlock.mu.Lock()
	s.vaultUnlock.lastUsed = time.Now().Add(-vaultUnlockIdle - time.Minute)
	s.vaultUnlock.mu.Unlock()

	if got := downloadStatus(t, admin, ts, gen); got != http.StatusForbidden {
		t.Fatalf("download on an idle unlock = %d, want 403", got)
	}
	if !s.Vault.Locked() {
		t.Fatal("an expired unlock left the vault's private key in memory")
	}
}

func TestPassphraseTooShortIsRefusedBeforeAnythingChanges(t *testing.T) {
	t.Parallel()
	s, ts, admin, gen := vaultLockFixture(t)
	resp := setPassphrase(t, admin, ts, "short")
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("setting a too-short passphrase = %d, want 400", resp.StatusCode)
	}
	if s.Vault.PassphraseSet() {
		t.Fatal("a refused passphrase was set anyway")
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download after a refused passphrase = %d, want 200", got)
	}
}

func TestSecondSetPassphraseIsRefused(t *testing.T) {
	t.Parallel()
	_, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()
	resp := setPassphrase(t, admin, ts, "another passphrase entirely")
	resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("setting a second passphrase = %d, want 409", resp.StatusCode)
	}
}

func TestRemovePassphraseNeedsTheCurrentOne(t *testing.T) {
	t.Parallel()
	s, ts, admin, gen := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	resp := deleteJSON(t, admin, ts.URL+"/api/router-backups/passphrase", vaultPassphraseRequest{Passphrase: "not the passphrase"})
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("removing the passphrase with the wrong one = %d, want 403", resp.StatusCode)
	}
	if !s.Vault.PassphraseSet() {
		t.Fatal("a refused removal took the passphrase off anyway")
	}

	resp = deleteJSON(t, admin, ts.URL+"/api/router-backups/passphrase", vaultPassphraseRequest{Passphrase: testVaultPassphrase})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("removing the passphrase with the right one = %d, want 200", resp.StatusCode)
	}
	if s.Vault.PassphraseSet() || s.Vault.Locked() {
		t.Fatal("the passphrase survived its own removal")
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download after removing the passphrase = %d, want 200", got)
	}
}

// TestChangePassphraseNeedsTheCurrentOne is TestRemovePassphraseNeedsTheCurrentOne's
// shape for #1222's PUT: a wrong current passphrase is refused and
// audited the same way a wrong removal or unlock is, and the right one
// swaps which passphrase opens the vault without disturbing what is
// stored.
func TestChangePassphraseNeedsTheCurrentOne(t *testing.T) {
	t.Parallel()
	const newPassphrase = "a different passphrase entirely"
	s, ts, admin, gen := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	resp := putJSON(t, admin, ts.URL+"/api/router-backups/passphrase", vaultPassphraseChangeRequest{Current: "not the passphrase", Passphrase: newPassphrase})
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("changing the passphrase with the wrong current one = %d, want 403", resp.StatusCode)
	}
	var guesses int
	for _, e := range s.Audit.Query(audit.Query{Limit: 100}).Entries {
		if e.Action == "router_backup.unlock_failed" {
			guesses++
		}
	}
	if guesses != 1 {
		t.Fatalf("wrong-current-passphrase attempts audited = %d, want 1", guesses)
	}

	resp = putJSON(t, admin, ts.URL+"/api/router-backups/passphrase", vaultPassphraseChangeRequest{Current: testVaultPassphrase, Passphrase: newPassphrase})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("changing the passphrase with the right current one = %d, want 200", resp.StatusCode)
	}
	var changed int
	for _, e := range s.Audit.Query(audit.Query{Limit: 100}).Entries {
		if e.Action == "router_backup.passphrase_changed" {
			changed++
		}
	}
	if changed != 1 {
		t.Fatalf("router_backup.passphrase_changed audit entries = %d, want 1", changed)
	}

	// The old passphrase no longer unlocks; the new one does.
	oldResp := postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: testVaultPassphrase})
	oldResp.Body.Close()
	if oldResp.StatusCode != http.StatusForbidden {
		t.Fatalf("unlocking with the old passphrase after a change = %d, want 403", oldResp.StatusCode)
	}
	newResp := postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: newPassphrase})
	newResp.Body.Close()
	if newResp.StatusCode != http.StatusOK {
		t.Fatalf("unlocking with the new passphrase after a change = %d, want 200", newResp.StatusCode)
	}
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download after changing the passphrase = %d, want 200", got)
	}
}

// #1120: the four paths where the private key outlived the promise that
// it exists only while an admin holds a live unlock.

func TestSigningOutEverywhereDropsTheVaultKey(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	resp := postJSON(t, admin, ts.URL+"/api/auth/logout-all", map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("sign out everywhere = %d, want 200", resp.StatusCode)
	}
	if !s.Vault.Locked() {
		t.Fatal("signing out everywhere left the vault's private key in memory")
	}
}

// TestDeletingTheAccountHoldingTheVaultUnlockDropsTheKey: the deletion
// drops the key when the account being removed is the one holding the
// vault open, and leaves it alone when it is not. Locking on every
// deletion took an unrelated admin's unlock away as a side effect of
// removing somebody else's account (#1124).
func TestDeletingTheAccountHoldingTheVaultUnlockDropsTheKey(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{Username: "viewer", Password: fixtureUserPassword, Role: "user"}).Body.Close()
	list, err := admin.Get(ts.URL + "/api/auth/users")
	if err != nil {
		t.Fatal(err)
	}
	var users []userSummary
	if err := json.NewDecoder(list.Body).Decode(&users); err != nil {
		t.Fatal(err)
	}
	list.Body.Close()
	var id string
	for _, u := range users {
		if u.Username == "viewer" {
			id = u.ID
		}
	}
	if id == "" {
		t.Fatal("the user just created is not in the account list")
	}
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	// The admin who set the passphrase holds the unlock; the account
	// being deleted has nothing to do with it.
	resp := deleteJSON(t, admin, ts.URL+"/api/auth/users/"+id, map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("deleting the user = %d, want 200", resp.StatusCode)
	}
	if s.Vault.Locked() {
		t.Fatal("deleting an unrelated account took the admin's own unlock away")
	}

	// Now the holder is the account being removed. Only the vault
	// controls can claim an unlock and only an admin can reach them, so
	// the holder is put in place directly -- what matters here is the
	// deletion's rule, not how the unlock was made.
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{Username: "keyholder", Password: fixtureUserPassword, Role: "user"}).Body.Close()
	list, err = admin.Get(ts.URL + "/api/auth/users")
	if err != nil {
		t.Fatal(err)
	}
	users = nil
	if err := json.NewDecoder(list.Body).Decode(&users); err != nil {
		t.Fatal(err)
	}
	list.Body.Close()
	id = ""
	for _, u := range users {
		if u.Username == "keyholder" {
			id = u.ID
		}
	}
	if id == "" {
		t.Fatal("the second user just created is not in the account list")
	}
	s.vaultUnlock.claim("a-session-of-theirs", id, time.Now())

	resp = deleteJSON(t, admin, ts.URL+"/api/auth/users/"+id, map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("deleting the account holding the unlock = %d, want 200", resp.StatusCode)
	}
	if !s.Vault.Locked() {
		t.Fatal("deleting the account holding the unlock left the vault's private key in memory")
	}
}

func TestChangingAPasswordDropsAnotherSessionsVaultKey(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	// The unlock is held by the first sign-in; the password is changed
	// from the second. That is the shape an operator acting on a
	// suspected theft produces, and the old code locked nothing because
	// the calling session was not the holder.
	// loggedInClient, not a bare login -- see
	// TestAnotherSessionOfTheSameAdminStillSeesALockedVault's own comment
	// on why.
	second := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	resp := postJSON(t, second, ts.URL+"/api/auth/password", changePasswordRequest{CurrentPassword: fixtureAdminPassword, NewPassword: fixtureOtherPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("changing the password = %d, want 200", resp.StatusCode)
	}
	if !s.Vault.Locked() {
		t.Fatal("changing the password left another session's vault key in memory")
	}
}

func TestAStatusPollDoesNotRenewTheUnlock(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	// Put the unlock most of the way through its idle window, then poll
	// the status the way an open settings tab does. The poll must read
	// the clock, not reset it.
	aged := time.Now().Add(-vaultUnlockIdle + time.Minute)
	s.vaultUnlock.mu.Lock()
	s.vaultUnlock.lastUsed = aged
	s.vaultUnlock.mu.Unlock()

	if status := lockStatus(t, admin, ts); !status.UnlockedForYou {
		t.Fatal("a still-live unlock is not reported to the session holding it")
	}

	s.vaultUnlock.mu.Lock()
	after := s.vaultUnlock.lastUsed
	s.vaultUnlock.mu.Unlock()
	if !after.Equal(aged) {
		t.Fatal("polling the lock status renewed the unlock it was reporting on")
	}
}

func TestAnIdleUnlockExpiresWithNoTraffic(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	// The sweeper reads Server.Now, so the fifteen minutes pass without
	// the test waiting for them.
	s.Now = func() time.Time { return time.Now().Add(2 * vaultUnlockIdle) }
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()
	if s.Vault.Locked() {
		t.Fatal("the vault is locked immediately after its passphrase was set")
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go s.RunVaultUnlockExpiry(ctx, time.Millisecond)

	deadline := time.Now().Add(5 * time.Second)
	for !s.Vault.Locked() {
		if time.Now().After(deadline) {
			t.Fatal("an unlock left idle with no requests never expired")
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestAnUnlockNobodyHoldsIsDropped(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	// What a passphrase change that failed half way leaves behind: the
	// key in memory, and no session holding it.
	s.vaultUnlock.release()
	s.expireVaultUnlock(time.Now())
	if !s.Vault.Locked() {
		t.Fatal("a key with no holder was left in memory")
	}
}

// TestLockVaultIfHolderNeverDropsADifferentSessionsClaim is #1304's R4:
// a decision that one session's unlock has gone stale must never drop a
// *different* session's, even when the decision is enacted after the
// swap has already happened. That is the real shape of the race: the
// idle sweep (or a request whose own session just stopped validating)
// reads who used to hold the unlock, and only later gets around to
// acting on it -- and a vault unlocked again by a different session
// fits in that gap as easily as anything else does.
func TestLockVaultIfHolderNeverDropsADifferentSessionsClaim(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	holderA := s.vaultUnlock.holder()
	if holderA == "" {
		t.Fatal("setting the passphrase did not claim the unlock")
	}

	// Session B's own unlock claims the vault -- simulating it landing in
	// the gap between a caller deciding A is stale and this call actually
	// running.
	s.vaultUnlock.claim("session-b", "user-b", time.Now())

	if s.lockVaultIfHolder(holderA) {
		t.Fatal("lockVaultIfHolder(A) reported success against B's claim")
	}
	if s.Vault.Locked() {
		t.Fatal("a decision about session A's stale unlock locked the vault out from under session B's live one")
	}
	if got := s.vaultUnlock.holder(); got != "session-b" {
		t.Fatalf("holder after the refused lock = %q, want session-b left untouched", got)
	}
}

func TestUnlockingAVaultWithNoPassphraseIsNotAuditedAsAGuess(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	resp := postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: testVaultPassphrase})
	resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("unlocking a vault with no passphrase = %d, want 409", resp.StatusCode)
	}
	for _, e := range s.Audit.Query(audit.Query{Limit: 100}).Entries {
		if e.Action == "router_backup.unlock_failed" {
			t.Fatal("a vault with no passphrase recorded a failed unlock attempt, which is the signal that means someone is guessing")
		}
	}

	// The signal itself still fires, on the one case that means it.
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()
	postJSON(t, admin, ts.URL+"/api/router-backups/unlock", vaultPassphraseRequest{Passphrase: "not the passphrase"}).Body.Close()
	var guesses int
	for _, e := range s.Audit.Query(audit.Query{Limit: 100}).Entries {
		if e.Action == "router_backup.unlock_failed" {
			guesses++
		}
	}
	if guesses != 1 {
		t.Fatalf("wrong-passphrase attempts audited = %d, want 1", guesses)
	}
}

// #1124: the two routes a user-role account can reach, neither of which
// may take an admin's unlock away.

func TestAUserRoleAccountCannotDropTheAdminsVaultUnlock(t *testing.T) {
	t.Parallel()
	s, ts, admin, gen := vaultLockFixture(t)
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{Username: "operator", Password: fixtureUserPassword, Role: "user"}).Body.Close()
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()

	user := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, user, ts.URL+"/api/auth/login", credentialsRequest{Username: "operator", Password: fixtureUserPassword}).Body.Close()
	seedFactor(t, s, ts, "operator") // #1253: needed before /api/auth/password and /api/auth/logout-all below

	changed := postJSON(t, user, ts.URL+"/api/auth/password", changePasswordRequest{CurrentPassword: fixtureUserPassword, NewPassword: fixtureOtherPassword})
	changed.Body.Close()
	if changed.StatusCode != http.StatusOK {
		t.Fatalf("the user changing their own password = %d, want 200", changed.StatusCode)
	}
	if s.Vault.Locked() {
		t.Fatal("a user-role account changing its own password dropped the admin's vault unlock")
	}

	everywhere := postJSON(t, user, ts.URL+"/api/auth/logout-all", map[string]string{"password": fixtureOtherPassword})
	everywhere.Body.Close()
	if everywhere.StatusCode != http.StatusOK {
		t.Fatalf("the user signing out everywhere = %d, want 200", everywhere.StatusCode)
	}
	if s.Vault.Locked() {
		t.Fatal("a user-role account signing itself out everywhere dropped the admin's vault unlock")
	}
	// And the admin's unlock is still usable, not merely still in memory.
	if got := downloadStatus(t, admin, ts, gen); got != http.StatusOK {
		t.Fatalf("download by the session holding the unlock = %d, want 200", got)
	}
}

// TestTheUnlockSweepSurvivesAPanicInOneTick: without a guard around the
// tick, one panicking pass ends the sweeper for the life of the process
// -- and takes every other goroutine with it (internal/logging.Recover's
// doc comment), so an idle unlock would then never expire.
func TestTheUnlockSweepSurvivesAPanicInOneTick(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := vaultLockFixture(t)
	setPassphrase(t, admin, ts, testVaultPassphrase).Body.Close()
	if s.Vault.Locked() {
		t.Fatal("the vault is locked immediately after its passphrase was set")
	}

	var ticks atomic.Int32
	s.Now = func() time.Time {
		if ticks.Add(1) == 1 {
			panic("the clock fell over")
		}
		return time.Now().Add(2 * vaultUnlockIdle)
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go s.RunVaultUnlockExpiry(ctx, time.Millisecond)

	deadline := time.Now().Add(5 * time.Second)
	for !s.Vault.Locked() {
		if time.Now().After(deadline) {
			t.Fatal("the sweeper never ran again after a tick panicked")
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// #1510: the comment ceiling is served beside minPassphraseLength so the
// front end stops carrying the number. Read as raw JSON so the test pins
// the wire name, and compared with the number the vault enforces.
func TestLockStatusCarriesTheCommentCeiling(t *testing.T) {
	t.Parallel()
	_, ts, admin, _ := vaultLockFixture(t)
	resp, err := admin.Get(ts.URL + "/api/router-backups")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out struct {
		Lock map[string]any `json:"lock"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	got, ok := out.Lock["maxCommentLength"].(float64)
	if !ok {
		t.Fatalf("lock status has no numeric maxCommentLength: %v", out.Lock)
	}
	if int(got) != backupvault.MaxCommentRunes {
		t.Errorf("maxCommentLength = %v, want %d", got, backupvault.MaxCommentRunes)
	}
	if _, ok := out.Lock["minPassphraseLength"]; !ok {
		t.Errorf("lock status lost minPassphraseLength: %v", out.Lock)
	}
}
