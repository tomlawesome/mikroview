// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #1809: the health check asks the running server whether it is well. It has
// no use for the secrets, so a secret file that went bad after the start must
// not make a healthy server look ill. -validate-config goes on refusing it.
func TestHealthcheckDoesNotOpenTheSecretFiles1809(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	files := map[string]string{}
	write := func(t *testing.T) {
		t.Helper()
		for _, name := range []string{"smtp", "pushover", "oidc", "header"} {
			files[name] = filepath.Join(dir, name)
			must(t, os.WriteFile(files[name], []byte("example-password\n"), 0o600))
			must(t, os.Chmod(files[name], 0o600))
		}
	}
	write(t)
	idp := newFakeIdP(t)
	o := idp.opts(Opts{Extra: "notify:\n  smtp: {host: mail.example.com, passwordFile: " + files["smtp"] + "}\n" +
		"  pushover: {user: example-user, tokenFile: " + files["pushover"] + "}\n" +
		"  webhook:\n    url: https://hooks.example.com/x\n    headerFiles: {Authorization: " + files["header"] + "}\n"})
	o.Extra = strings.Replace(o.Extra, `clientSecret: "test-secret"`, `clientSecretFile: "`+files["oidc"]+`"`, 1)
	a := mustStart(t, o)

	cfgPath := filepath.Join(a.root, "config.yaml")
	good, err := os.ReadFile(cfgPath)
	must(t, err)
	env := []string{"PATH=" + os.Getenv("PATH"), "HOME=" + a.root, "MIKROVIEW_CONFIG=" + cfgPath, "MV_TEST_HOOKS=1"}
	healthcheck := func(t *testing.T, want int, env ...string) string {
		t.Helper()
		code, out := a.runOnce(t, env, "", "-healthcheck")
		if code != want {
			t.Errorf("-healthcheck exits %d, want %d:\n%s", code, want, out)
		}
		return out
	}
	each := func(t *testing.T, fn func(path string) error) {
		t.Helper()
		for _, path := range files {
			must(t, fn(path))
		}
	}

	t.Run("good files", func(t *testing.T) { healthcheck(t, 0, env...) })
	for _, c := range []struct {
		name string
		do   func(path string) error
	}{
		{"removed", os.Remove},
		{"emptied", func(path string) error { return os.Truncate(path, 0) }},
		{"readable by everyone", func(path string) error { return os.Chmod(path, 0o644) }},
	} {
		t.Run(c.name, func(t *testing.T) {
			write(t)
			each(t, c.do)
			healthcheck(t, 0, env...)
			code, out := a.runOnce(t, env, "", "-validate-config")
			if code == 0 || !strings.Contains(out, "notify.smtp.passwordFile") {
				t.Errorf("-validate-config exits %d, want a refusal naming notify.smtp.passwordFile:\n%s", code, out)
			}
			// #1823: these use none of the secrets either. Here each stops
			// later, for a reason of its own (no admin account; a folder
			// others can read), and must say that instead.
			for _, c := range []struct {
				args []string
				want string
			}{
				{[]string{"-recover-admin-account"}, "no admin account"},
				{[]string{"-backup", filepath.Join(t.TempDir(), "out")}, "world-readable"},
			} {
				_, out := a.runOnce(t, env, "", c.args...)
				if !strings.Contains(out, c.want) || strings.Contains(out, "CFG-0111") {
					t.Errorf("%s does not get past the secret files to %q:\n%s", c.args[0], c.want, out)
				}
			}
		})
	}
	t.Run("named in the environment", func(t *testing.T) {
		write(t)
		healthcheck(t, 0, append(env[:len(env):len(env)],
			"MIKROVIEW_NOTIFY_SMTP_PASSWORD_FILE="+filepath.Join(dir, "absent"))...)
	})

	// The server is still up and the files are good: only the config is at fault.
	for name, text := range map[string]string{
		"not YAML":               string(good) + "\n: [\n",
		"an unknown setting":     string(good) + "\nnoSuchSetting: 1\n",
		"a refused value":        string(good) + "\nui: {allow: [not-an-address]}\n",
		"a secret in both forms": strings.Replace(string(good), "passwordFile:", "password: example-value, passwordFile:", 1),
	} {
		t.Run("config with "+name, func(t *testing.T) {
			write(t)
			must(t, os.WriteFile(cfgPath, []byte(text), 0o600))
			if out := healthcheck(t, 1, env...); !strings.Contains(out, "loading config") {
				t.Errorf("-healthcheck does not blame the config:\n%s", out)
			}
		})
	}
}

// #1809: the start-up line about a missing client secret names both ways to
// give one. The problem CFG-0061 is logged too; this is the oidc line.
func TestStartWithNoClientSecretNamesTheFileSetting1809(t *testing.T) {
	t.Parallel()
	idp := newFakeIdP(t)
	o := idp.opts(Opts{})
	o.Extra = strings.Replace(o.Extra, "  clientSecret: \"test-secret\"\n", "", 1)
	a := mustStart(t, o)
	found := false
	for _, l := range strings.Split(a.log(), "\n") {
		if !strings.Contains(l, "ERROR") || !strings.Contains(l, "SSO login is unavailable") {
			continue
		}
		found = true
		if !strings.Contains(l, "oidc.clientSecretFile") || !strings.Contains(strings.ReplaceAll(l, "oidc.clientSecretFile", ""), "oidc.clientSecret") {
			t.Errorf("the line does not name both oidc.clientSecret and oidc.clientSecretFile:\n%s", l)
		}
	}
	if !found {
		t.Errorf("no error line says sign-on is unavailable:\n%s", a.log())
	}
}
