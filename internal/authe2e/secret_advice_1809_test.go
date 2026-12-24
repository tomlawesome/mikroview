// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const plainNotify1809 = "notify:\n  smtp:\n    host: mail.example.com\n    password: example-password\n" +
	"  pushover: {token: example-token, user: example-user}\n" +
	"  webhook:\n    url: https://hooks.example.com/x\n    headers: {Authorization: example-credential}\n"

var plainKeys1809 = []struct{ value, file string }{
	{"notify.smtp.password", "notify.smtp.passwordFile"},
	{"notify.pushover.token", "notify.pushover.tokenFile"},
	{"notify.webhook.headers", "notify.webhook.headerFiles"},
	{"oidc.clientSecret", "oidc.clientSecretFile"},
}

func wantNoPlainSecret1809(t *testing.T, what, out string) {
	t.Helper()
	for _, secret := range []string{"example-password", "example-token", "example-credential", "test-secret"} {
		if strings.Contains(out, secret) {
			t.Errorf("%s shows %s:\n%s", what, secret, out)
		}
	}
}

// #1809: a plain secret is advice, not a problem: -validate-config prints it
// and still exits 0.
func TestValidateConfigPrintsAdviceAndExitsZero1809(t *testing.T) {
	t.Parallel()
	const oidc = "oidc:\n  issuerUrl: https://id.example.com\n  clientId: test-client\n  clientSecret: test-secret\n" +
		"  publicBaseUrl: https://mikroview.example.test\n"
	code, out, _ := cli(t, Opts{PublicURL: "https://mikroview.example.test", Extra: plainNotify1809 + oidc}, "", "-validate-config")
	if code != 0 {
		t.Errorf("exit %d, want 0 for a config whose only remark is its plain secrets", code)
	}
	wantNoPlainSecret1809(t, "-validate-config", out)
	lines := strings.Split(out, "\n")
	for _, k := range plainKeys1809 {
		// The file setting also shows in the list of new settings, which has
		// no codes: look at the remark itself and what is said under it.
		start := regexp.MustCompile(`CFG-\d{4}.*` + regexp.QuoteMeta(k.value))
		found := 0
		for i, l := range lines {
			if start.MatchString(l) && strings.Contains(strings.Join(lines[i:min(i+4, len(lines))], "\n"), k.file) {
				found++
			}
		}
		if found != 1 {
			t.Errorf("%d remarks on %s that name %s, want 1:\n%s", found, k.value, k.file, out)
		}
	}
}

// A secret given both ways is still a problem there.
func TestValidateConfigRefusesBothForms1809(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "secret")
	must(t, os.WriteFile(path, []byte("example-token\n"), 0o600))
	code, out, _ := cli(t, Opts{Extra: "notify:\n  smtp:\n    host: mail.example.com\n    password: example-password\n    passwordFile: " + path + "\n"},
		"", "-validate-config")
	if code != 1 || !regexp.MustCompile(`CFG-\d{4}.*notify\.smtp\.password`).MatchString(out) {
		t.Errorf("exit %d, want 1 with a CFG code naming the setting:\n%s", code, out)
	}
	wantNoPlainSecret1809(t, "-validate-config", out)
}

// At a normal start each plain secret is one warning in the log, and none is
// in the list of configuration problems the UI shows.
func TestStartLogsEachPlainSecretOnce1809(t *testing.T) {
	t.Parallel()
	idp := newFakeIdP(t)
	a := mustStart(t, idp.opts(Opts{Extra: plainNotify1809}))
	w := bootstrapOn(t, a)
	for _, k := range plainKeys1809 {
		n := 0
		for _, l := range strings.Split(a.log(), "\n") {
			if strings.Contains(l, " WARN ") && strings.Contains(l, k.file) {
				n++
			}
		}
		if n != 1 {
			t.Errorf("%d warnings in the log name %s, want 1:\n%s", n, k.file, a.log())
		}
	}
	wantNoPlainSecret1809(t, "the log", a.log())
	r := w.c.get("/api/config/problems")
	wantStatus(t, "configuration problems", r, 200)
	for _, k := range plainKeys1809 {
		if strings.Contains(string(r.Body), k.value) || strings.Contains(string(r.Body), k.file) {
			t.Errorf("the UI's problem list holds %s:\n%s", k.value, r.Body)
		}
	}
}
