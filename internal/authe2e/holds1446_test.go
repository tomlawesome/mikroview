// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

// #1446: a sign-in with every credential right, from a browser the account
// does not remember, is held: refused, or asked for a passkey when the
// account can give one. The numbers in the comments are the specification's
// behaviours.

import (
	"context"
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// wantHeld asserts r is the refusal of a held sign-in: 403 sign-in-refused,
// no session, and not one of the enrolment doors.
func wantHeld(t *testing.T, what string, r resp) {
	t.Helper()
	wantProblem(t, what, r, 403, "sign-in-refused")
	if r.cookie("mikroview_session") != nil {
		t.Errorf("%s: a held sign-in set a session cookie", what)
	}
	if got := r.H.Get("X-Auth-Gate"); got != "" {
		t.Errorf("%s: X-Auth-Gate = %q on a held sign-in, want none", what, got)
	}
}

// wantForgotten asserts a recovery command said it forgot name's browsers.
func wantForgotten(t *testing.T, out, name string) {
	t.Helper()
	want := `Remembered browsers for "` + name + `" forgotten: the next sign-in from any browser is not held.`
	if !strings.Contains(out, want) {
		t.Errorf("the command did not print %q:\n%s", want, out)
	}
}

func userID(t *testing.T, w *world, name string) string {
	t.Helper()
	row := userRow(t, w.c, name)
	if row == nil {
		t.Fatalf("no account named %s", name)
	}
	return row["id"].(string)
}

// allow has the admin allow name's next sign-in and checks the answer.
func allow(t *testing.T, w *world, name string) {
	t.Helper()
	before := w.a.serverNow()
	r := w.c.post("/api/auth/users/"+userID(t, w, name)+"/allow-sign-in", map[string]string{"password": w.admin.pass})
	wantStatus(t, "allow-sign-in", r, 200)
	var out struct {
		Username     string    `json:"username"`
		AllowedUntil time.Time `json:"allowedUntil"`
	}
	r.json(t, &out)
	if out.Username != name {
		t.Errorf("allow-sign-in answered username %q, want %q", out.Username, name)
	}
	if d := out.AllowedUntil.Sub(before); d < 9*time.Minute+55*time.Second || d > 11*time.Minute {
		t.Errorf("allowedUntil is %s from now, want ten minutes", d)
	}
}

// Behaviours 1, 2, 3, 25 and 27.
func TestHeldSignInIsShownToTheAdminAndAnAllowanceLetsOneThrough(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.enrolled(t, "mia", "user")

	// 27: a wrong password and a wrong code stay 401 and record no hold.
	c := w.a.client()
	wantProblem(t, "wrong password, new browser",
		c.post("/api/auth/login", map[string]string{"username": u.name, "password": "not-the-password"}), 401, "invalid-credentials")
	_, r := w.signInNewBrowser(t, u, "000000")
	wantProblem(t, "wrong code, new browser", r, 401, "invalid-credentials")
	if row := userRow(t, w.c, u.name); row["heldSignIn"] != nil {
		t.Errorf("a wrong password or code recorded a hold: %v", row)
	}

	// 1: every credential right.
	start := w.a.serverNow()
	c, r = w.signInNewBrowser(t, u, u.recovery(t))
	wantHeld(t, "right password and code, new browser", r)
	if c.session(t).Authenticated {
		t.Error("the held browser is signed in")
	}
	held, _ := userRow(t, w.c, u.name)["heldSignIn"].(map[string]any)
	if held == nil {
		t.Fatalf("the users list shows no heldSignIn: %v", userRow(t, w.c, u.name))
	}
	at, err := time.Parse(time.RFC3339, held["at"].(string))
	if err != nil || at.Before(start.Add(-2*time.Second)) || at.After(w.a.serverNow().Add(2*time.Second)) {
		t.Errorf("heldSignIn.at = %v (%v), want the time of the hold, about %s", held["at"], err, start)
	}

	// 2: the browser it signed in from before.
	_, r = w.signIn(t, u, u.recovery(t))
	wantStatus(t, "usual browser", r, 200)

	// 3: allowed, once.
	allow(t, w, u.name)
	row := userRow(t, w.c, u.name)
	if row["allowedUntil"] == nil || row["heldSignIn"] != nil {
		t.Errorf("after the allowance the row is %v, want allowedUntil and no heldSignIn", row)
	}
	c, r = w.signInNewBrowser(t, u, u.recovery(t))
	wantStatus(t, "new browser, allowed", r, 200)
	if !c.session(t).Authenticated {
		t.Error("the allowed sign-in is not signed in")
	}
	_, r = w.signInNewBrowser(t, u, u.recovery(t))
	wantHeld(t, "another new browser after the allowance was used", r)

	// 25: an allowance that has run out.
	allow(t, w, u.name)
	w.advance(t, 11*time.Minute)
	_, r = w.signInNewBrowser(t, u, u.recovery(t))
	wantHeld(t, "new browser after the allowance ran out", r)
}

// 1.1, password only, and behaviour 31's server side: the hold answers at
// the password step with no X-Auth-Gate, while the enrolment door's 403
// still carries its own.
func TestPasswordOnlyAccountIsHeldAtThePasswordStep(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.newUser(t, "no-factor-yet", "user")

	// 26: a new account's first sign-in is not held.
	c, r := w.signIn(t, u, "")
	wantStatus(t, "first sign-in of a new account", r, 200)
	door := c.get("/api/devices")
	wantProblem(t, "a route before a second factor is set", door, 403, "must-enrol-factor")
	if got := door.H.Get("X-Auth-Gate"); got != "must-enrol-factor" {
		t.Errorf("X-Auth-Gate = %q, want must-enrol-factor", got)
	}

	r = w.a.client().post("/api/auth/login", map[string]string{"username": u.name, "password": u.pass})
	wantHeld(t, "password alone, new browser", r)
}

// Behaviour 26, the rest: an account that remembers no browser is not held.
// Signing out everywhere from the account's own screen remembers the browser
// it was done in, so that is the one that signs in again.
func TestNotHeldAfterAResetOrSigningOutEverywhere(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})

	u := w.enrolled(t, "reset-me", "user")
	r := w.c.post("/api/auth/users/"+userID(t, w, u.name)+"/reset-password", map[string]string{"password": w.admin.pass})
	wantStatus(t, "admin reset", r, 200)
	var reset struct{ Code string }
	r.json(t, &reset)
	_, r = w.signInNewBrowser(t, &acct{name: u.name, pass: reset.Code}, u.recovery(t))
	wantStatus(t, "new browser after an admin reset", r, 200)

	v := w.enrolled(t, "ended-by-admin", "user")
	wantStatus(t, "admin signs the account out everywhere",
		w.c.post("/api/auth/users/"+userID(t, w, v.name)+"/logout-all", map[string]string{}), 200)
	_, r = w.signInNewBrowser(t, v, v.recovery(t))
	wantStatus(t, "new browser after an admin signed it out everywhere", r, 200)

	x := w.enrolled(t, "ended-by-self", "user")
	c, r := w.signIn(t, x, x.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	wantStatus(t, "sign out everywhere", c.post("/api/auth/logout-all", map[string]string{"password": x.pass}), 200)
	_, r = w.signIn(t, x, x.recovery(t))
	wantStatus(t, "the same browser after signing out everywhere", r, 200)
}

var escapeCodeRe = regexp.MustCompile(`escape code ([A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){3})\b`)

// escapeLines are the log lines that carry an escape code.
func escapeLines(a *app) []string {
	var out []string
	for _, l := range strings.Split(a.log(), "\n") {
		if escapeCodeRe.MatchString(l) {
			out = append(out, l)
		}
	}
	return out
}

// Behaviours 4, 15 and 21 (server side): a lone admin held by password and
// code finds one escape code in the log, and only the held browser can use it.
func TestLoneAdminHeldGetsAnEscapeCodeInTheLog(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})

	held, r := w.signInNewBrowser(t, w.admin, w.admin.recovery(t))
	wantHeld(t, "lone admin, new browser", r)
	waitLog(t, w.a, "escape code")
	lines := escapeLines(w.a)
	if len(lines) != 1 {
		t.Fatalf("the log carries %d escape-code lines, want 1:\n%s", len(lines), w.a.log())
	}
	if !regexp.MustCompile(`\bWARN\s+gate\b`).MatchString(lines[0]) {
		t.Errorf("the escape line is not a WARN from gate: %q", lines[0])
	}
	if !containsAll(lines[0], w.admin.name, "127.0.0.1", "valid 15 minutes") {
		t.Errorf("the escape line lacks the account, the address or its lifetime: %q", lines[0])
	}
	code := escapeCodeRe.FindStringSubmatch(lines[0])[1]
	if strings.Contains(r.String(), code) {
		t.Error("the escape code is in the response")
	}
	if a := w.c.get("/api/audit"); a.Status != 200 || strings.Contains(string(a.Body), code) {
		t.Errorf("the audit log could not be read or holds the escape code (status %d)", a.Status)
	}

	escape := func(c *client, code string) resp {
		return c.post("/api/auth/login/escape", map[string]string{"code": code})
	}
	wantProblem(t, "the code in another browser", escape(w.a.client(), code), 401, "step-expired")
	wrong := escape(held, "aaaa-bbbb-cccc-dddd")
	wantProblem(t, "a wrong code in the held browser", wrong, 401, "invalid-credentials")
	if got := wrong.problemDetail(); got != "invalid escape code" {
		t.Errorf("detail = %q, want %q", got, "invalid escape code")
	}

	r = escape(held, code)
	wantStatus(t, "the code in the held browser", r, 200)
	var acc struct{ Username, Role string }
	r.json(t, &acc)
	if acc.Username != w.admin.name || acc.Role != "admin" {
		t.Errorf("the escape answered %+v, want the admin", acc)
	}
	if s := held.session(t); !s.Authenticated || s.Username != w.admin.name {
		t.Errorf("session after the escape = %+v, want signed in", s)
	}
}

// Behaviour 24. Each instance is stopped before its log is read, so a line
// still on its way cannot be missed.
func TestNoEscapeCodeForAUserAnSSOHoldOrWithAnotherAdmin(t *testing.T) {
	t.Run("an ordinary user, and a lone admin over SSO", func(t *testing.T) {
		t.Parallel()
		idp := newFakeIdP(t)
		w := bootstrap(t, idp.opts(Opts{}))
		u := w.enrolled(t, "ordinary", "user")
		_, r := w.signInNewBrowser(t, u, u.recovery(t))
		wantHeld(t, "ordinary user, new browser", r)

		idp.who("subject-lone", "lone")
		wantRedirect(t, "link the admin", idp.finish(t, w.c, linkURL(t, w.c, w.admin.pass, "")), "/?ssoLinked=1")
		wantRedirect(t, "lone admin over SSO, new browser", idp.signIn(t, w.a.client()), "/?ssoError=refused")

		w.a.stop()
		if l := escapeLines(w.a); len(l) != 0 {
			t.Errorf("an escape code was written: %q", l)
		}
	})
	t.Run("a second admin who could act", func(t *testing.T) {
		t.Parallel()
		w := bootstrap(t, Opts{})
		wantStatus(t, "create the second admin", w.c.post("/api/auth/users", map[string]string{
			"username": "second-admin", "password": "pw-second-9X7q!", "role": "admin",
			"adminPassword": w.admin.pass, "adminCode": w.admin.code(t, w.a, 0),
		}), 201)
		_, r := w.signInNewBrowser(t, w.admin, w.admin.recovery(t))
		wantHeld(t, "admin, new browser, another admin there", r)
		w.a.stop()
		if l := escapeLines(w.a); len(l) != 0 {
			t.Errorf("an escape code was written: %q", l)
		}
	})
}

// disableSignIn stops the instance, marks name's sign-in as disabled in the
// sealed accounts file (as newDisabledInstall does) and starts it again, with
// the admin signed in from the usual browser.
func disableSignIn(t *testing.T, w *world, name string) {
	t.Helper()
	w.a.stop()
	key, err := retention.LoadKey(w.a.key)
	must(t, err)
	b := persist.NewEncryptedFileBackend(w.a.file("users.json"), storeNameFor("users.json"), key)
	snap, err := b.Load(context.Background())
	must(t, err)
	var doc map[string]any
	must(t, json.Unmarshal(snap.Payload, &doc))
	found := false
	for _, u := range doc["users"].([]any) {
		if u := u.(map[string]any); u["username"] == name {
			u["loginDisabledAt"] = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
			u["loginLockoutCount"] = 10
			found = true
		}
	}
	if !found {
		t.Fatalf("no account named %s in the accounts file", name)
	}
	body, err := json.Marshal(doc)
	must(t, err)
	_, err = b.Save(context.Background(), body, snap.Version)
	must(t, err)
	w.rebind(t, w.a.restart(t, nil))
	if row := userRow(t, w.c, name); row["disabledUntil"] == nil {
		t.Fatalf("test premise: %s's sign-in is not disabled: %v", name, row)
	}
}

// Behaviour 24, the other side: a second admin whose sign-in is disabled
// cannot act, so the held admin gets a code and it signs them in. Once the
// second admin is unlocked, the next hold writes none.
func TestEscapeCodeWhenTheOnlyOtherAdminsSignInIsDisabled(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	wantStatus(t, "create the second admin", w.c.post("/api/auth/users", map[string]string{
		"username": "second-admin", "password": "pw-second-9X7q!", "role": "admin",
		"adminPassword": w.admin.pass, "adminCode": w.admin.code(t, w.a, 0),
	}), 201)
	disableSignIn(t, w, "second-admin")

	held, r := w.signInNewBrowser(t, w.admin, w.admin.recovery(t))
	wantHeld(t, "admin, new browser, the other admin disabled", r)
	waitLog(t, w.a, "escape code")
	lines := escapeLines(w.a)
	if len(lines) != 1 || !strings.Contains(lines[0], w.admin.name) {
		t.Fatalf("escape-code lines = %q, want one, for %s", lines, w.admin.name)
	}
	code := escapeCodeRe.FindStringSubmatch(lines[0])[1]
	wantStatus(t, "the code in the held browser", held.post("/api/auth/login/escape", map[string]string{"code": code}), 200)
	if s := held.session(t); !s.Authenticated || s.Username != w.admin.name {
		t.Errorf("session after the escape = %+v, want the admin signed in", s)
	}

	wantStatus(t, "unlock the second admin",
		w.c.post("/api/auth/users/"+userID(t, w, "second-admin")+"/unlock", map[string]string{"password": w.admin.pass}), 200)
	_, r = w.signInNewBrowser(t, w.admin, w.admin.recovery(t))
	wantHeld(t, "admin, new browser, the other admin unlocked", r)
	w.a.stop()
	if l := escapeLines(w.a); len(l) != 1 {
		t.Errorf("the log carries %d escape-code lines after the unlock, want still 1: %q", len(l), l)
	}
}

// assertion runs a passkey request: begin, then the fake authenticator.
func assertion(t *testing.T, c *client, begin string, fake *FakeAuthenticator) json.RawMessage {
	t.Helper()
	r := c.post(begin, nil)
	wantStatus(t, begin, r, 200)
	var options protocol.CredentialAssertion
	r.json(t, &options)
	body, err := fake.AssertionResponse(&options)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

type proveBody struct {
	Prove         string `json:"prove"`
	PasskeyOrigin string `json:"passkeyOrigin"`
}

// Behaviour 5, and 14's server side.
func TestAccountWithAPasskeyProvesItselfFromANewBrowser(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{PublicURL: passkeyURL, AdminPasskey: "optional"})
	u := w.enrolled(t, "keyholder", "user")
	c, r := w.signIn(t, u, u.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	fake := NewFakeAuthenticator(passkeyDomain, passkeyURL)
	wantStatus(t, "register a passkey", registerPasskey(t, c, u.pass, fake, "key"), 200)

	// The passkey as the second step is never held.
	c = w.a.client()
	wantStatus(t, "password step", c.post("/api/auth/login", map[string]string{"username": u.name, "password": u.pass}), 200)
	body := assertion(t, c, "/api/auth/login/factor/begin", fake)
	r = c.post("/api/auth/login/factor", map[string]any{"assertion": body})
	wantStatus(t, "passkey as the second step, new browser", r, 200)
	if !c.session(t).Authenticated {
		t.Fatal("the passkey sign-in is not signed in")
	}

	// A code as the second step asks for the passkey.
	c, r = w.signInNewBrowser(t, u, u.recovery(t))
	wantStatus(t, "recovery code, new browser", r, 200)
	var p proveBody
	r.json(t, &p)
	if p.Prove != "passkey" || p.PasskeyOrigin != passkeyURL {
		t.Fatalf("answer = %s, want prove passkey with origin %s", r.Body, passkeyURL)
	}
	if r.cookie("mikroview_session") != nil || c.session(t).Authenticated {
		t.Error("signed in before the passkey proved it")
	}
	body = assertion(t, c, "/api/auth/login/prove/begin", fake)
	r = c.post("/api/auth/login/prove", map[string]any{"assertion": body})
	wantStatus(t, "prove with the passkey", r, 200)
	if s := c.session(t); !s.Authenticated || s.Username != u.name {
		t.Errorf("session after the proof = %+v, want signed in", s)
	}
}

// 1.1, SSO with a usable passkey: /?prove=1, and the passkey signs it in.
func TestSSOAccountWithAPasskeyProvesItselfFromANewBrowser(t *testing.T) {
	t.Parallel()
	idp := newFakeIdP(t)
	w := bootstrap(t, idp.opts(Opts{PublicURL: passkeyURL, AdminPasskey: "optional"}))
	fake := NewFakeAuthenticator(passkeyDomain, passkeyURL)
	wantStatus(t, "register a passkey", registerPasskey(t, w.c, w.admin.pass, fake, "key"), 200)
	idp.who("subject-keyed", "keyed")
	wantRedirect(t, "link the admin", idp.finish(t, w.c, linkURL(t, w.c, w.admin.pass, "")), "/?ssoLinked=1")

	c := w.a.client()
	r := idp.signIn(t, c)
	wantRedirect(t, "SSO, new browser, passkey held", r, "/?prove=1")
	if c.session(t).Authenticated {
		t.Fatal("signed in before the passkey proved it")
	}
	body := assertion(t, c, "/api/auth/login/prove/begin", fake)
	wantStatus(t, "prove with the passkey", c.post("/api/auth/login/prove", map[string]any{"assertion": body}), 200)
	if !c.session(t).Authenticated {
		t.Error("not signed in after the proof")
	}
}

// 1.1: the policy applies in setup-only mode too.
func TestSetupOnlyModeHoldsANewBrowserToo(t *testing.T) {
	t.Parallel()
	f := newLegacyInstallSealed(t)
	a := mustStart(t, Opts{Root: f.root, RawConfig: invalidConfig, KeyFromEnv: true, KeyFile: f.keyPath})
	setupOnlyAdminCanSignIn(t, a, f)
	w := &world{a: a, admin: f.admin}
	_, r := w.signInNewBrowser(t, f.admin, f.admin.recovery(t))
	wantHeld(t, "admin in setup-only mode, new browser", r)
	_, r = w.signIn(t, f.admin, f.admin.recovery(t))
	wantStatus(t, "admin in setup-only mode, usual browser", r, 200)
}

// Behaviour 16 for an account with no factor to clear: -clear-second-factor
// forgets its browsers, its hold and its allowance all the same, for a
// password account and for an SSO-only one.
func TestClearSecondFactorForgetsBrowsersWithNoFactorToClear(t *testing.T) {
	t.Parallel()
	idp := newFakeIdP(t)
	w := bootstrap(t, idp.opts(Opts{}))
	_, out := w.cliOn(t, "saved\n", "-generate-recovery-keys")
	keys := recoveryKeys(t, out)
	clearFactor := func(name string) {
		t.Helper()
		code, out := w.cliOn(t, keys[0]+"\nsaved\n", "-clear-second-factor", name)
		if code != 0 {
			t.Fatalf("-clear-second-factor %s exit %d:\n%s", name, code, out)
		}
		wantForgotten(t, out, name)
		keys = recoveryKeys(t, out)
		if row := userRow(t, w.c, name); row["heldSignIn"] != nil || row["allowedUntil"] != nil {
			t.Errorf("after the command the row still has a hold or an allowance: %v", row)
		}
	}

	u := w.newUser(t, "factorless", "user")
	_, r := w.signIn(t, u, "")
	wantStatus(t, "first sign-in", r, 200)
	_, r = w.signInNewBrowser(t, u, "")
	wantHeld(t, "new browser before the command", r)
	clearFactor(u.name)
	_, r = w.signInNewBrowser(t, u, "")
	wantStatus(t, "new browser after the command", r, 200)
	allow(t, w, u.name)
	clearFactor(u.name)

	idp.who("subject-sso-only", "sso-only")
	wantRedirect(t, "first SSO sign-in", idp.signIn(t, w.a.client()), "/")
	wantRedirect(t, "SSO, new browser before the command", idp.signIn(t, w.a.client()), "/?ssoError=refused")
	clearFactor("sso-only")
	wantRedirect(t, "SSO, new browser after the command", idp.signIn(t, w.a.client()), "/")
}

// 1.7: a failed write exits 1 and uses up no recovery key.
func TestRecoveryCommandsThatCannotWriteUseUpNoKey(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	u := w.newUser(t, "unwritten", "user")
	_, r := w.signIn(t, u, "")
	wantStatus(t, "first sign-in", r, 200)
	_, out := w.cliOn(t, "saved\n", "-generate-recovery-keys")
	keys := recoveryKeys(t, out)

	readOnlyData(t, w.a)
	code, out := w.cliOn(t, keys[0]+"\nsaved\n", "-clear-second-factor", u.name)
	if code != 1 {
		t.Errorf("-clear-second-factor with a read-only data directory: exit %d, want 1:\n%s", code, out)
	}
	if strings.Contains(out, "Remembered browsers for") {
		t.Errorf("-clear-second-factor says it forgot browsers it could not:\n%s", out)
	}
	const newPass = "recovered-passphrase-3Wd!"
	a, env := prepare(t, Opts{Root: w.a.root})
	code, out = ptyRun(t, a, env, []ptyStep{
		{"ecovery key", 1, keys[0]},
		{"assword", 1, newPass},
		{"assword", 2, newPass},
	}, "-recover-admin-account")
	if code != 1 {
		t.Errorf("-recover-admin-account with a read-only data directory: exit %d, want 1:\n%s", code, out)
	}

	must(t, os.Chmod(w.a.data, 0o700))
	code, out = w.cliOn(t, keys[0]+"\nsaved\n", "-clear-second-factor", u.name)
	if code != 0 {
		t.Fatalf("the same key once the directory can be written: exit %d, want 0:\n%s", code, out)
	}
	wantForgotten(t, out, u.name)
}
