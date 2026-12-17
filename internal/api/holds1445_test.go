// SPDX-License-Identifier: AGPL-3.0-only

package api

// #1445: unlocking another account asks for the admin's password first.
// #1446: the cases of a held sign-in that need a country, a made-up passkey
// or a moment weeks ago. The numbers are the specification's behaviours.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"
	"github.com/tomlawesome/gauntlet/gate"
)

const (
	gateErrorsDoc = "https://github.com/tomlawesome/gauntlet/blob/main/docs/api/errors.md#"
	// fixtureRecheckBudget is newTestServer's limiter threshold, which is
	// also how many password re-checks an account gets in its window.
	fixtureRecheckBudget = 10
	noLocalPassword      = "this account signs in through your identity provider and must set a local password first (POST /api/auth/password) before it can do this"
)

type answer struct {
	status       int
	gate         string
	body         string
	Type, Detail string
}

// send posts raw with the CSRF header; bearer, if not "", goes with it.
func send(t *testing.T, client *http.Client, target, bearer, raw string) answer {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader([]byte(raw)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(csrfHeaderName, csrfHeaderValue)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	a := answer{status: resp.StatusCode, gate: resp.Header.Get("X-Auth-Gate"), body: string(b)}
	_ = json.Unmarshal(b, &a)
	return a
}

func passwordBody(t *testing.T, password string) string {
	t.Helper()
	b, err := json.Marshal(map[string]string{"password": password})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// holdRow is username's row of GET /api/auth/users.
func holdRow(t *testing.T, admin *http.Client, ts *httptest.Server, username string) map[string]any {
	t.Helper()
	resp, err := admin.Get(ts.URL + "/api/auth/users")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var rows []map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		t.Fatal(err)
	}
	for _, r := range rows {
		if r["username"] == username {
			return r
		}
	}
	t.Fatalf("no row for %q", username)
	return nil
}

// recheckBudgetLeft uses up what is left of username's re-check budget and
// says how much that was.
func recheckBudgetLeft(t *testing.T, s *Server, username string) int {
	t.Helper()
	id, n := mustUserID(t, s, username), 0
	for n < 100 && s.LoginLimiter.ReserveRecheck(id, time.Now()) {
		n++
	}
	return n
}

// lockedFixture is a server with an admin and "anna", locked for five minutes.
func lockedFixture(t *testing.T) (s *Server, ts *httptest.Server, admin *http.Client, unlock string) {
	t.Helper()
	s = newAuthTestServer(t)
	ts = httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin = registerAdmin(t, s, ts)
	createAccount(t, s, ts, "anna", fixtureUserPassword, gauntlet.RoleUser)
	lockAnna(t, s)
	return s, ts, admin, ts.URL + "/api/auth/users/" + mustUserID(t, s, "anna") + "/unlock"
}

func lockAnna(t *testing.T, s *Server) {
	t.Helper()
	if err := s.Auth.SetLoginLockedUntil(mustUserID(t, s, "anna"), time.Now().Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
}

func wantStillLocked(t *testing.T, admin *http.Client, ts *httptest.Server) {
	t.Helper()
	if row := holdRow(t, admin, ts, "anna"); row["lockedUntil"] == nil {
		t.Error("anna is no longer locked after a refused unlock")
	}
	fresh := &http.Client{Jar: mustCookieJar(t)}
	a := send(t, fresh, ts.URL+"/api/auth/login", "", `{"username":"anna","password":"`+fixtureUserPassword+`"}`)
	if a.status != http.StatusTooManyRequests {
		t.Errorf("anna's right password from a new browser = %d, want 429 while locked: %s", a.status, a.body)
	}
}

// Behaviours 7 and 10 (server side): the right password lifts a lockout, the
// account signs in from its usual browser, and a held sign-in stays held.
func TestUnlockWithTheAdminsPasswordLiftsTheLockoutAndLeavesTheHold(t *testing.T) {
	t.Parallel()
	s, ts, admin, unlock := lockedFixture(t)
	if err := s.Auth.HoldSignIn(mustUserID(t, s, "anna"), gauntlet.HeldSignIn{At: time.Now(), Outcome: gauntlet.SignInRefused}); err != nil {
		t.Fatal(err)
	}
	a := send(t, admin, unlock, "", passwordBody(t, fixtureAdminPassword))
	if a.status != http.StatusOK {
		t.Fatalf("unlock = %d, want 200: %s", a.status, a.body)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(a.body), &out); err != nil {
		t.Fatal(err)
	}
	if out["username"] != "anna" || out["wasLockedOut"] != true || out["wasDisabled"] != false {
		t.Errorf("unlock answered %s, want anna, wasLockedOut true, wasDisabled false", a.body)
	}
	if e := findAuditEntry(t, admin, ts, "user.unlock"); e.Actor != fixtureAdminUsername {
		t.Errorf("user.unlock actor = %q, want the admin", e.Actor)
	}
	row := holdRow(t, admin, ts, "anna")
	if row["lockedUntil"] != nil {
		t.Errorf("anna is still locked: %v", row)
	}
	if row["heldSignIn"] == nil {
		t.Errorf("unlocking lifted the held sign-in too: %v", row)
	}
	loggedInClient(t, ts.URL, "anna", fixtureUserPassword)
}

// Behaviour 7: a disabled sign-in is lifted the same way.
func TestUnlockWithTheAdminsPasswordLiftsADisabledSignIn(t *testing.T) {
	t.Parallel()
	s, ts, admin, unlock := lockedFixture(t)
	id := mustUserID(t, s, "anna")
	// Wrong guesses through the last half day, each past the lockout before.
	for at := time.Now().Add(-12 * time.Hour); at.Before(time.Now()); at = at.Add(61 * time.Minute) {
		for i := 0; i < fixtureRecheckBudget+1; i++ {
			s.LoginLimiter.ReserveAccount(s.Auth, id, at)
		}
	}
	if row := holdRow(t, admin, ts, "anna"); row["disabledUntil"] == nil {
		t.Fatalf("test premise: anna's sign-in is not disabled: %v", row)
	}
	a := send(t, admin, unlock, "", passwordBody(t, "not-the-admins-password"))
	if a.status != http.StatusUnauthorized {
		t.Errorf("unlock with a wrong password = %d, want 401: %s", a.status, a.body)
	}
	if row := holdRow(t, admin, ts, "anna"); row["disabledUntil"] == nil {
		t.Error("a refused unlock lifted the disable")
		return
	}
	a = send(t, admin, unlock, "", passwordBody(t, fixtureAdminPassword))
	if a.status != http.StatusOK || !strings.Contains(a.body, `"wasDisabled":true`) {
		t.Errorf("unlock = %d %s, want 200 with wasDisabled true", a.status, a.body)
	}
	if row := holdRow(t, admin, ts, "anna"); row["disabledUntil"] != nil || row["lockedUntil"] != nil {
		t.Errorf("still disabled or locked after the unlock: %v", row)
	}
	loggedInClient(t, ts.URL, "anna", fixtureUserPassword)
}

// Behaviour 17: a password that is wrong, empty or missing.
func TestUnlockRefusesAWrongEmptyOrMissingPassword(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"wrong":             `{"password":"not-the-admins-password"}`,
		"empty":             `{"password":""}`,
		"missing":           `{}`,
		"no body":           ``,
		"the account's own": `{"password":"` + fixtureUserPassword + `"}`,
	} {
		t.Run(name, func(t *testing.T) {
			s, ts, admin, unlock := lockedFixture(t)
			a := send(t, admin, unlock, "", body)
			if a.status != http.StatusUnauthorized || a.Type != gateErrorsDoc+"invalid-credentials" || a.Detail != "incorrect password" {
				t.Errorf("unlock = %d type %q detail %q, want 401 %sinvalid-credentials %q",
					a.status, a.Type, a.Detail, gateErrorsDoc, "incorrect password")
			}
			wantStillLocked(t, admin, ts)
			found := false
			for _, e := range fetchAudit(t, admin, ts).Entries {
				if e.Action == "user.unlock" {
					t.Error("a refused unlock was recorded as user.unlock")
				}
				if e.Action == "user.login_failed" && e.Actor == fixtureAdminUsername && strings.Contains(e.Detail, "step=recheck") {
					found = true
				}
			}
			if !found {
				t.Error("no user.login_failed audit entry with step=recheck for the admin")
			}
			if left := recheckBudgetLeft(t, s, fixtureAdminUsername); left != fixtureRecheckBudget-1 {
				t.Errorf("the admin has %d re-checks left, want %d: a wrong password counts", left, fixtureRecheckBudget-1)
			}
		})
	}
}

// Behaviour 17: the re-check budget, a body that is not JSON, an unknown id.
func TestUnlockRefusesASpentBudgetABadBodyAndAnUnknownAccount(t *testing.T) {
	t.Parallel()
	t.Run("budget spent", func(t *testing.T) {
		s, ts, admin, unlock := lockedFixture(t)
		recheckBudgetLeft(t, s, fixtureAdminUsername)
		a := send(t, admin, unlock, "", passwordBody(t, fixtureAdminPassword))
		if a.status != http.StatusTooManyRequests {
			t.Errorf("unlock with the budget spent = %d, want 429: %s", a.status, a.body)
		}
		wantStillLocked(t, admin, ts)
	})
	t.Run("not JSON", func(t *testing.T) {
		_, ts, admin, unlock := lockedFixture(t)
		a := send(t, admin, unlock, "", `password=`+fixtureAdminPassword)
		if a.status != http.StatusBadRequest {
			t.Errorf("unlock with a body that is not JSON = %d, want 400: %s", a.status, a.body)
		}
		wantStillLocked(t, admin, ts)
	})
	t.Run("unknown id", func(t *testing.T) {
		_, ts, admin, _ := lockedFixture(t)
		unknown := ts.URL + "/api/auth/users/no-such-account/unlock"
		if a := send(t, admin, unknown, "", passwordBody(t, fixtureAdminPassword)); a.status != http.StatusNotFound {
			t.Errorf("right password, unknown id = %d, want 404: %s", a.status, a.body)
		}
		if a := send(t, admin, unknown, "", passwordBody(t, "not-the-admins-password")); a.status != http.StatusUnauthorized {
			t.Errorf("wrong password, unknown id = %d, want 401: %s", a.status, a.body)
		}
	})
}

// Behaviour 17: an admin who signs in through the provider has no password
// to check.
func TestUnlockByAnSSOOnlyAdminIsRefusedWithoutSpendingTheBudget(t *testing.T) {
	t.Parallel()
	s, ts, admin, unlock := lockedFixture(t)
	u, _, err := s.Auth.FindOrCreateOIDCUser("https://idp.example", "subject-placeholder", "sso-admin", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Auth.SetRole(u.ID, gauntlet.RoleAdmin, time.Now()); err != nil {
		t.Fatal(err)
	}
	c := sessionClient(t, s, ts, u.Username)
	allow := strings.TrimSuffix(unlock, "unlock") + "allow-sign-in"
	for what, target := range map[string]string{"unlock": unlock, "allow-sign-in": allow} {
		a := send(t, c, target, "", passwordBody(t, "anything-at-all"))
		if a.status != http.StatusConflict || a.Detail != noLocalPassword {
			t.Errorf("%s by an SSO-only admin = %d %q, want 409 %q", what, a.status, a.Detail, noLocalPassword)
		}
	}
	wantStillLocked(t, admin, ts)
	if left := recheckBudgetLeft(t, s, u.Username); left != fixtureRecheckBudget {
		t.Errorf("the SSO-only admin has %d re-checks left, want all %d", left, fixtureRecheckBudget)
	}
}

// Behaviour 20: not an admin, or not signed in. Must not change.
func TestUnlockAndAllowAreRefusedToAnyoneButAnAdminAndCheckNoPassword(t *testing.T) {
	t.Parallel()
	s, ts, admin, unlock := lockedFixture(t)
	allow := strings.TrimSuffix(unlock, "unlock") + "allow-sign-in"
	user := createAccount(t, s, ts, "plain-user", fixtureOtherPassword, gauntlet.RoleUser)
	viewer := createAccount(t, s, ts, "plain-viewer", fixtureOtherPassword, gauntlet.RoleViewer)
	token := createToken(t, ts, admin, "holds-token")

	for what, target := range map[string]string{"unlock": unlock, "allow-sign-in": allow} {
		for _, body := range []string{passwordBody(t, fixtureOtherPassword), `{"password":"wrong-password-1"}`} {
			for who, c := range map[string]*http.Client{"user": user, "viewer": viewer} {
				if a := send(t, c, target, "", body); a.status != http.StatusForbidden {
					t.Errorf("%s by a %s = %d, want 403: %s", what, who, a.status, a.body)
				}
			}
			if a := send(t, &http.Client{}, target, "", body); a.status != http.StatusUnauthorized {
				t.Errorf("%s signed out = %d, want 401: %s", what, a.status, a.body)
			}
			if a := send(t, &http.Client{}, target, token, body); a.status != http.StatusNotFound {
				t.Errorf("%s with an API token = %d, want 404, the account routes are not there for one: %s", what, a.status, a.body)
			}
		}
	}
	wantStillLocked(t, admin, ts)
	for _, name := range []string{"plain-user", "plain-viewer", fixtureAdminUsername} {
		if left := recheckBudgetLeft(t, s, name); left != fixtureRecheckBudget {
			t.Errorf("%s has %d re-checks left, want all %d", name, left, fixtureRecheckBudget)
		}
	}
}

// Behaviour 28: your own account still needs the second factor as well. Must
// not change.
func TestUnlockingYourOwnAccountStillNeedsTheSecondFactor(t *testing.T) {
	t.Parallel()
	s, ts, admin, _ := lockedFixture(t)
	own := ts.URL + "/api/auth/users/" + mustUserID(t, s, fixtureAdminUsername) + "/unlock"
	if a := send(t, admin, own, "", passwordBody(t, fixtureAdminPassword)); a.status != http.StatusBadRequest {
		t.Errorf("own unlock with the password alone = %d, want 400: %s", a.status, a.body)
	}
	code, ok := totpFixtureCode(ts.URL, fixtureAdminUsername)
	if !ok {
		t.Fatal("no unused code for the admin")
	}
	if a := send(t, admin, own, "", `{"password":"`+fixtureAdminPassword+`","code":"`+code+`"}`); a.status != http.StatusOK {
		t.Errorf("own unlock with password and code = %d, want 200: %s", a.status, a.body)
	}
}

// Behaviour 19: allowing the next sign-in leaves a lockout alone. Must not
// change.
func TestAllowSignInLeavesALockoutInPlace(t *testing.T) {
	t.Parallel()
	_, ts, admin, unlock := lockedFixture(t)
	allow := strings.TrimSuffix(unlock, "unlock") + "allow-sign-in"
	if a := send(t, admin, allow, "", passwordBody(t, "not-the-admins-password")); a.status != http.StatusUnauthorized || a.Detail != "incorrect password" {
		t.Errorf("allow-sign-in with a wrong password = %d %q, want 401 incorrect password", a.status, a.Detail)
	}
	if a := send(t, admin, allow, "", passwordBody(t, fixtureAdminPassword)); a.status != http.StatusOK {
		t.Errorf("allow-sign-in = %d, want 200: %s", a.status, a.body)
	}
	wantStillLocked(t, admin, ts)
}

// ---- held sign-ins ---------------------------------------------------------

// heldFixture is a server whose sign-ins come from *country ("" for none),
// with "mia", who holds an authenticator app and has never signed in.
func heldFixture(t *testing.T, country *string) (s *Server, ts *httptest.Server, admin *http.Client) {
	t.Helper()
	s = newAuthTestServer(t)
	g, err := s.NewGate(GateOptions{
		AdminPasskey: gate.AdminPasskeyOptional,
		Country:      func(string) (string, bool) { return *country, *country != "" },
	})
	if err != nil {
		t.Fatal(err)
	}
	s.Gate = g
	ts = httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin = registerAdmin(t, s, ts)
	createAccount(t, s, ts, "mia", fixtureUserPassword, gauntlet.RoleUser)
	return s, ts, admin
}

// miaSignsIn signs mia in with c's cookies and returns the last answer.
func miaSignsIn(t *testing.T, ts *httptest.Server, c *http.Client) answer {
	t.Helper()
	a := send(t, c, ts.URL+"/api/auth/login", "", `{"username":"mia","password":"`+fixtureUserPassword+`"}`)
	if a.status != http.StatusOK || !strings.Contains(a.body, "secondFactor") {
		t.Fatalf("mia's password step = %d %s, want 200 asking for a second factor", a.status, a.body)
	}
	code, ok := totpFixtureCode(ts.URL, "mia")
	if !ok {
		t.Fatal("no unused code for mia")
	}
	return send(t, c, ts.URL+"/api/auth/login/factor", "", `{"code":"`+code+`"}`)
}

func wantRefused(t *testing.T, what string, a answer) {
	t.Helper()
	if a.status != http.StatusForbidden || a.Type != gateErrorsDoc+"sign-in-refused" || a.gate != "" {
		t.Errorf("%s = %d type %q X-Auth-Gate %q, want 403 %ssign-in-refused and no X-Auth-Gate: %s",
			what, a.status, a.Type, a.gate, gateErrorsDoc, a.body)
	}
}

// 1.1: a known browser in a country the account does not remember is held,
// and the admin sees where it came from.
func TestSignInFromANewCountryIsHeld(t *testing.T) {
	t.Parallel()
	country := "GB"
	_, ts, admin := heldFixture(t, &country)
	c := &http.Client{Jar: mustCookieJar(t)}
	if a := miaSignsIn(t, ts, c); a.status != http.StatusOK {
		t.Fatalf("first sign-in, GB = %d: %s", a.status, a.body)
	}
	country = "PT"
	wantRefused(t, "the same browser in PT", miaSignsIn(t, ts, c))
	held, _ := holdRow(t, admin, ts, "mia")["heldSignIn"].(map[string]any)
	if held["country"] != "PT" {
		t.Errorf("heldSignIn = %v, want country PT", held)
	}
	country = "GB"
	if a := miaSignsIn(t, ts, c); a.status != http.StatusOK {
		t.Errorf("the same browser back in GB = %d, want 200: %s", a.status, a.body)
	}
}

// 1.1: remembered browsers count for 45 days and countries for 90.
func TestOnlyWhatIsStillRememberedHoldsASignIn(t *testing.T) {
	t.Parallel()
	const day = 24 * time.Hour
	for name, tc := range map[string]struct {
		ago            time.Duration
		country, comes string
		held           bool
	}{
		"browser 44 days old":              {44 * day, "", "", true},
		"browser 46 days old":              {46 * day, "", "", false},
		"country 89 days old, another now": {89 * day, "GB", "PT", true},
		"country 91 days old, another now": {91 * day, "GB", "PT", false},
	} {
		t.Run(name, func(t *testing.T) {
			s, ts, _ := heldFixture(t, &tc.comes)
			if _, err := s.Auth.RememberSignIn(mustUserID(t, s, "mia"), "", tc.country, nil, time.Now().Add(-tc.ago)); err != nil {
				t.Fatal(err)
			}
			a := miaSignsIn(t, ts, &http.Client{Jar: mustCookieJar(t)})
			if tc.held {
				wantRefused(t, "new browser", a)
			} else if a.status != http.StatusOK {
				t.Errorf("new browser = %d, want 200, nothing live is remembered: %s", a.status, a.body)
			}
		})
	}
}

// 1.1: a passkey that cannot be used here (passkeys are off, as on an
// install reached by IP address) is no way to prove it.
func TestHeldAccountWhosePasskeyCannotBeUsedIsRefused(t *testing.T) {
	t.Parallel()
	country := ""
	s, ts, _ := heldFixture(t, &country)
	id := mustUserID(t, s, "mia")
	if _, err := s.Auth.AddPasskey(id, gauntlet.Passkey{
		ID: []byte("mia-cred"), PublicKey: []byte("made-up-public-key"),
		RPID: "mikroview.example", Name: "made-up key", CreatedAt: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Auth.RememberSignIn(id, "", "", nil, time.Now()); err != nil {
		t.Fatal(err)
	}
	wantRefused(t, "app code from a new browser, passkeys off", miaSignsIn(t, ts, &http.Client{Jar: mustCookieJar(t)}))
}
