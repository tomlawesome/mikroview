// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// #1832: an older copy of the data does not know the browser cookies issued
// after it was made. With two admins who both signed in since, putting it
// back holds both, and neither gets an escape code, because each counts the
// other as able to act. `-restore`, and `-forget-browsers` for a copy put
// back by hand, forget what every account remembers, so neither is held.

// twoAdmins is an install with two admins, each with an authenticator app and
// a usual browser.
func twoAdmins(t *testing.T, o Opts) (*world, []*acct) {
	t.Helper()
	w := bootstrap(t, o)
	second := &acct{name: "second-admin", pass: "pw-second-9X7q!"}
	wantStatus(t, "create the second admin", w.c.post("/api/auth/users", map[string]string{
		"username": second.name, "password": second.pass, "role": "admin",
		"adminPassword": w.admin.pass, "adminCode": w.admin.code(t, w.a, 0),
	}), 201)
	c, r := w.signIn(t, second, "")
	wantStatus(t, "first sign-in of the second admin", r, 200)
	second.secret, second.codes = enrol(t, w.a, c, second.pass)
	return w, []*acct{w.admin, second}
}

// bothSignIn signs each admin in from their usual browser, which replaces the
// browser's cookie.
func bothSignIn(t *testing.T, w *world, admins []*acct) {
	t.Helper()
	for _, a := range admins {
		before := a.kept()
		_, r := w.signIn(t, a, a.recovery(t))
		wantStatus(t, a.name+" signs in after the copy was made", r, 200)
		if a.kept() == before {
			t.Fatalf("test setup: signing in did not replace %s's browser cookie", a.name)
		}
	}
}

// wantBothHeldWithoutForgetting is the premise: on the older copy, as it is,
// each admin's own browser is held and no escape code is written.
func wantBothHeldWithoutForgetting(t *testing.T, w *world, admins []*acct) {
	t.Helper()
	for _, a := range admins {
		_, r := w.signIn(t, a, a.recovery(t))
		wantHeld(t, a.name+" on the older copy, nothing forgotten", r)
	}
	if l := escapeLines(w.a); len(l) != 0 {
		t.Errorf("an escape code was written, so the admins were not locked out: %q", l)
	}
	if t.Failed() {
		t.Fatal("test setup: the older copy does not hold both admins, so nothing below would prove anything")
	}
}

// wantNeitherHeldThenANewBrowserIs is the behaviour asked for. The password
// and recovery code each admin gives also show that those are untouched.
func wantNeitherHeldThenANewBrowserIs(t *testing.T, w *world, admins []*acct) {
	t.Helper()
	for _, a := range admins {
		c, r := w.signIn(t, a, a.recovery(t))
		wantStatus(t, a.name+" from a browser the older copy does not know", r, 200)
		if r.Status != 200 {
			continue
		}
		if s := c.session(t); !s.Authenticated || s.Username != a.name || s.Role != "admin" || !s.HasTOTP {
			t.Errorf("%s's session = %+v, want an admin signed in, with the authenticator app", a.name, s)
		}
		_, r = w.signInNewBrowser(t, a, a.recovery(t))
		wantHeld(t, a.name+" from another new browser after that first sign-in", r)
	}
	// The authenticator app still answers, not only the recovery codes.
	_, r := w.signIn(t, admins[1], admins[1].code(t, w.a, 1))
	wantStatus(t, "authenticator code after the browsers were forgotten", r, 200)
}

func TestTwoAdminsAreNotHeldAfterRestore1832(t *testing.T) {
	t.Parallel()
	w, admins := twoAdmins(t, Opts{})
	backup := filepath.Join(w.a.root, "mikroview.backup")
	if code, out := w.cliOn(t, "", "-backup", backup, "-force"); code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, out)
	}
	byHand := readBytes(t, w.a.file("users.json"))
	bothSignIn(t, w, admins)

	w.a.stop()
	must(t, os.WriteFile(w.a.file("users.json"), byHand, 0o600))
	w.a = w.a.restart(t, nil)
	wantBothHeldWithoutForgetting(t, w, admins)

	w.a.stop()
	if code, out := w.cliOn(t, "", "-restore", backup, "-force"); code != 0 {
		t.Fatalf("-restore exit %d:\n%s", code, out)
	}
	w.a = w.a.restart(t, nil)
	wantNeitherHeldThenANewBrowserIs(t, w, admins)
}

// The server is left running while the command runs, as it may be for
// -clear-second-factor: the command does its work and the server sees it.
func TestTwoAdminsAreNotHeldAfterForgetBrowsers1832(t *testing.T) {
	t.Parallel()
	w, admins := twoAdmins(t, Opts{})
	if code, out := w.cliOn(t, "saved\n", "-generate-recovery-keys"); code != 0 {
		t.Fatalf("-generate-recovery-keys exit %d:\n%s", code, out)
	}
	byHand := readBytes(t, w.a.file("users.json"))
	bothSignIn(t, w, admins)

	w.a.stop()
	must(t, os.WriteFile(w.a.file("users.json"), byHand, 0o600))
	w.a = w.a.restart(t, nil)
	wantBothHeldWithoutForgetting(t, w, admins)

	keys := readBytes(t, w.a.file("recovery.json"))
	if code, out := w.cliOn(t, "", "-forget-browsers"); code != 0 {
		t.Fatalf("-forget-browsers exit %d:\n%s", code, out)
	}
	if string(readBytes(t, w.a.file("recovery.json"))) != string(keys) {
		t.Error("-forget-browsers changed the recovery keys")
	}
	wantNeitherHeldThenANewBrowserIs(t, w, admins)
}

// The same on Postgres, where the copy is the accounts row, as a pg_dump put
// back would leave it. The name has to hold "Postgres" to run in CI.
func TestPostgresTwoAdminsAreNotHeldAfterForgetBrowsers1832(t *testing.T) {
	p := newPG(t)
	o := Opts{PostgresDSN: p.dsn}
	w, admins := twoAdmins(t, o)
	o.Root = w.a.root
	if code, out, _ := cli(t, o, "saved\n", "-generate-recovery-keys"); code != 0 {
		t.Fatalf("-generate-recovery-keys exit %d:\n%s", code, out)
	}
	byHand, ok := p.row(t, "auth")
	if !ok {
		t.Fatal("test setup: no accounts row")
	}
	bothSignIn(t, w, admins)

	w.a.stop()
	if _, err := p.conn.Exec(context.Background(),
		`UPDATE store_blob SET payload = $1, version = version + 1 WHERE name = 'auth'`, byHand); err != nil {
		t.Fatalf("putting the older accounts row back: %v", err)
	}
	w.a = w.a.restart(t, nil)
	wantBothHeldWithoutForgetting(t, w, admins)

	keys, _ := p.row(t, "recovery_keys")
	if code, out, _ := cli(t, o, "", "-forget-browsers"); code != 0 {
		t.Fatalf("-forget-browsers exit %d:\n%s", code, out)
	}
	if after, _ := p.row(t, "recovery_keys"); after != keys || keys == "" {
		t.Error("-forget-browsers changed the recovery keys, or there were none to begin with")
	}
	wantNeitherHeldThenANewBrowserIs(t, w, admins)
}
