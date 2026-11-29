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
