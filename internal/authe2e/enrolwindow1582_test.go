// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

// #1582: the first authenticator app or passkey does not ask for the password
// again while the sign-in password is under five minutes old (gauntlet
// v0.4.8, ADR-0019). Written from the specification alone, before mikroview
// moves to that release: against v0.4.3 these fail.

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
)

// passwordFresh reads the session body's passwordFresh the way a client
// does: absent is false.
func passwordFresh(t *testing.T, c *client) bool {
	t.Helper()
	var s struct {
		PasswordFresh bool `json:"passwordFresh"`
	}
	r := c.get("/api/auth/session")
	wantStatus(t, "GET /api/auth/session", r, 200)
	if err := json.Unmarshal(r.Body, &s); err != nil {
		t.Fatalf("session body: %v: %s", err, r.Body)
	}
	return s.PasswordFresh
}

func TestFirstAuthenticatorAppNeedsNoPasswordInsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.newUser(t, "fresh-app", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	if !passwordFresh(t, c) {
		t.Errorf("session just after the password sign-in: passwordFresh false, want true")
	}

	// No body at all and no password field: the call goes through.
	r = c.post("/api/auth/totp/enrol", map[string]any{})
	wantStatus(t, "totp/enrol with no password inside the window", r, 200)
	var e struct{ Secret string }
	r.json(t, &e)
	if e.Secret == "" {
		t.Errorf("totp/enrol returned no secret: %s", r)
	}

	// An empty password reads as left out (a second account, same window).
	u2 := w.newUser(t, "fresh-app-empty", "user")
	c2, r := w.signIn(t, u2, "")
	wantStatus(t, "sign-in", r, 200)
	wantStatus(t, "totp/enrol with an empty password inside the window",
		c2.post("/api/auth/totp/enrol", map[string]string{"password": ""}), 200)
}

func TestFirstPasskeyNeedsNoPasswordInsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.newUser(t, "fresh-key", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	r = c.post("/api/auth/passkeys/register/begin", map[string]any{})
	wantStatus(t, "passkeys/register/begin with no password inside the window", r, 200)

	// The ceremony then finishes as usual: the passkey is the first factor.
	var creation protocol.CredentialCreation
	r.json(t, &creation)
	body, err := NewFakeAuthenticator(passkeyDomain, passkeyURL).RegisterResponse(&creation)
	if err != nil {
		t.Fatal(err)
	}
	r = c.post("/api/auth/passkeys/register/finish", map[string]any{"credential": json.RawMessage(body), "name": "key"})
	wantStatus(t, "passkeys/register/finish after a password-free begin", r, 200)
}

func TestFirstFactorSetupAsksForThePasswordOutsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.newUser(t, "stale-pw", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	w.advance(t, 5*time.Minute+30*time.Second)

	if passwordFresh(t, c) {
		t.Errorf("session past five minutes: passwordFresh true, want false or absent")
	}

	// Left out, empty, and no body: all refused as password-required, and
	// none of them spends the re-check budget (twenty tries, then the right
	// password still works).
	for i := 0; i < 10; i++ {
		r := c.post("/api/auth/totp/enrol", map[string]any{})
		wantProblem(t, "totp/enrol with no password past the window", r, 401, "password-required")
		r = c.post("/api/auth/totp/enrol", map[string]string{"password": ""})
		wantProblem(t, "totp/enrol with an empty password past the window", r, 401, "password-required")
		if t.Failed() {
			t.FailNow()
		}
	}

	// A password that is sent is checked as before.
	wantProblem(t, "totp/enrol with a wrong password past the window",
		c.post("/api/auth/totp/enrol", map[string]string{"password": "not-the-password"}), 401, "invalid-credentials")

	wantStatus(t, "totp/enrol with the right password past the window",
		c.post("/api/auth/totp/enrol", map[string]string{"password": u.pass}), 200)
}

func TestPasskeyBeginAsksForThePasswordOutsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.newUser(t, "stale-key", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	w.advance(t, 5*time.Minute+30*time.Second)

	wantProblem(t, "passkeys/register/begin with no password past the window",
		c.post("/api/auth/passkeys/register/begin", map[string]any{}), 401, "password-required")
	wantProblem(t, "passkeys/register/begin with a wrong password past the window",
		c.post("/api/auth/passkeys/register/begin", map[string]string{"password": "not-the-password"}), 401, "invalid-credentials")
	wantStatus(t, "passkeys/register/begin with the right password past the window",
		c.post("/api/auth/passkeys/register/begin", map[string]string{"password": u.pass}), 200)
}

// (a) An account that already has a factor is adding another one, which is
// what Settings does: it asks for the password even while the sign-in
// password is seconds old. The spec: "when adding a factor from Settings, it
// still asks"; the window covers the first factor only.
func TestAnotherFactorAsksForThePasswordInsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.enrolled(t, "has-factor", "user")
	c, r := w.signIn(t, u, u.codes[0])
	wantStatus(t, "sign-in with a recovery code", r, 200)

	// The password was just typed, so the window is open for the session.
	// Whether the body reports it is not the point here: the account has a
	// factor, so no password-free setup.
	wantProblem(t, "totp/enrol with no password, account has a factor",
		c.post("/api/auth/totp/enrol", map[string]any{}), 401, "password-required")
	wantProblem(t, "passkeys/register/begin with no password, account has a factor",
		c.post("/api/auth/passkeys/register/begin", map[string]any{}), 401, "password-required")
	wantProblem(t, "totp/enrol with a wrong password, account has a factor",
		c.post("/api/auth/totp/enrol", map[string]string{"password": "not-the-password"}), 401, "invalid-credentials")

	// Paired: the right password still works.
	// (A second authenticator app is a 409 conflict whatever is sent, so the
	// paired check uses the passkey door.)
	wantStatus(t, "passkeys/register/begin with the right password, account has a factor",
		c.post("/api/auth/passkeys/register/begin", map[string]string{"password": u.pass}), 200)
}

// (b) The window belongs to the session that typed the password. A later
// sign-in of the same user in a second session opens a window for that
// session only; the first session, past five minutes, still asks.
func TestFirstFactorWindowDoesNotCarryToAnotherSession(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.newUser(t, "two-sessions", "user")
	c1, r := w.signIn(t, u, "")
	wantStatus(t, "first sign-in", r, 200)

	w.advance(t, 5*time.Minute+30*time.Second)

	c2, r := w.signIn(t, u, "")
	wantStatus(t, "second sign-in", r, 200)
	if !passwordFresh(t, c2) {
		t.Errorf("second session just after its password sign-in: passwordFresh false, want true")
	}
	if passwordFresh(t, c1) {
		t.Errorf("first session past five minutes: passwordFresh true after another session signed in, want false")
	}

	// The first session must ask although the user typed the password a
	// moment ago in the other one.
	wantProblem(t, "session 1 totp/enrol with no password",
		c1.post("/api/auth/totp/enrol", map[string]any{}), 401, "password-required")
	wantProblem(t, "session 1 passkeys/register/begin with no password",
		c1.post("/api/auth/passkeys/register/begin", map[string]any{}), 401, "password-required")

	// The second session, inside its own window, does not.
	wantStatus(t, "session 2 totp/enrol with no password",
		c2.post("/api/auth/totp/enrol", map[string]any{}), 200)
}

// (c) Once the first factor is confirmed (recovery codes saved, the factor
// live), a further enrolment inside the same five minutes asks for the
// password: the window is for the first factor only.
func TestFurtherFactorAfterTheFirstIsConfirmedAsksInsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.newUser(t, "then-another", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	r = c.post("/api/auth/totp/enrol", map[string]any{})
	wantStatus(t, "first totp/enrol with no password", r, 200)
	var e struct{ Secret string }
	r.json(t, &e)
	awayFromStepEdge(w.a)
	wantStatus(t, "totp/confirm", c.post("/api/auth/totp/confirm",
		map[string]string{"code": totpCode(t, e.Secret, w.a.serverNow().Add(-30*time.Second))}), 200)
	wantStatus(t, "recovery-codes/confirm", c.post("/api/auth/recovery-codes/confirm", map[string]any{}), 200)

	// Still well inside five minutes of the password sign-in.
	wantProblem(t, "second totp/enrol with no password after the first factor is live",
		c.post("/api/auth/totp/enrol", map[string]any{}), 401, "password-required")
	wantProblem(t, "passkeys/register/begin with no password after the first factor is live",
		c.post("/api/auth/passkeys/register/begin", map[string]any{}), 401, "password-required")
}

// (c, held) Between totp/confirm and recovery-codes/confirm the factor is
// on hold, not live. The gauntlet note (issue #1582) says the skip needs
// "no live factor and nothing on hold", so a call with no password then
// asks. The spec does not say which refusal a held account gets first
// (password-required or the 409 conflict a password-bearing call gets), so
// this asserts only that it is not let through and is not a server error.
func TestEnrolmentOnHoldDoesNotSkipThePasswordInsideTheWindow(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.newUser(t, "on-hold", "user")
	c, r := w.signIn(t, u, "")
	wantStatus(t, "sign-in", r, 200)

	r = c.post("/api/auth/totp/enrol", map[string]any{})
	wantStatus(t, "first totp/enrol with no password", r, 200)
	var e struct{ Secret string }
	r.json(t, &e)
	awayFromStepEdge(w.a)
	wantStatus(t, "totp/confirm", c.post("/api/auth/totp/confirm",
		map[string]string{"code": totpCode(t, e.Secret, w.a.serverNow().Add(-30*time.Second))}), 200)

	r = c.post("/api/auth/totp/enrol", map[string]any{})
	if r.Status != 401 && r.Status != 409 {
		t.Errorf("totp/enrol with no password while the first factor is on hold = %s, want 401 password-required or 409 conflict", r)
	}
}
