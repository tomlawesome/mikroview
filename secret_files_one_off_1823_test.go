// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// #1823: -backup, -restore, -migrate-data and the account recovery commands
// use none of the secrets that are kept in files, so a file that is missing
// or open to every account must not stop them. Server start and
// -validate-config go on refusing it (CFG-0111), and every other fatal
// mistake, and a secret given twice (CFG-0110), is still refused by all six.

const (
	secretText1823 = "example-secret-text-1823"
	valueText1823  = "example-plain-value-1823"
)

// secretFiles1823 are the settings that name a secret file, as the config
// reports them.
var secretFileKeys1823 = []string{
	"notify.smtp.passwordFile",
	"notify.pushover.tokenFile",
	"oidc.clientSecretFile",
	"notify.webhook.headerFiles.Authorization",
}

type fileState1823 struct {
	name string
	set  func(t *testing.T, path string)
}

var fileStates1823 = []fileState1823{
	{"missing", func(t *testing.T, path string) {}},
	{"open to every account", func(t *testing.T, path string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(secretText1823+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, 0o644); err != nil {
			t.Fatal(err)
		}
	}},
}

// conf1823 is a config file in a data directory of its own, with the four
// secret files named.
type conf1823 struct {
	path    string // the config file, also set in MIKROVIEW_CONFIG
	dir     string // the data directory
	keyFile string
}

// writeConf1823 writes the config. extra is added as top-level YAML; state
// shapes the four files (nil leaves them good, mode 0600). withKey names a
// history key.
func writeConf1823(t *testing.T, dir string, withKey bool, state *fileState1823, extra string) conf1823 {
	t.Helper()
	files := t.TempDir()
	var paths [4]string
	for i, name := range []string{"smtp", "pushover", "oidc", "header"} {
		paths[i] = filepath.Join(files, name)
		if state == nil {
			if err := os.WriteFile(paths[i], []byte(secretText1823+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			continue
		}
		state.set(t, paths[i])
	}
	c := conf1823{dir: dir}
	body := "auth:\n  storePath: " + filepath.Join(dir, "users.json") + "\n  recoveryKeysPath: " + filepath.Join(dir, "recovery.json") + "\n  recoveryPepperPath: " + filepath.Join(dir, "pepper.key") + "\n"
	if withKey {
		c.keyFile = writeKeyFile(t)
		body += "history:\n  keyFile: " + c.keyFile + "\n"
	}
	body += "notify:\n  smtp: {host: mail.example.com, passwordFile: " + paths[0] + "}\n" +
		"  pushover: {user: example-user, tokenFile: " + paths[1] + "}\n" +
		"  webhook:\n    url: https://hooks.example.com/x\n    headerFiles: {Authorization: " + paths[3] + "}\n" +
		"oidc:\n  issuerUrl: https://id.example.com\n  clientId: test-client\n  clientSecretFile: " + paths[2] + "\n" +
		"  publicBaseUrl: https://mikroview.example.test\n" + extra
	c.path = filepath.Join(files, "config.yaml")
	if err := os.WriteFile(c.path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MIKROVIEW_CONFIG", c.path)
	for _, e := range []string{"MIKROVIEW_POSTGRES_DSN_FILE", "MIKROVIEW_AUTH_STORE_PATH", "MIKROVIEW_TLS_STORE_PATH", "MIKROVIEW_HISTORY_KEY_FILE"} {
		t.Setenv(e, "")
	}
	return c
}

// privateDir1823 is a directory only this account can open: backups refuse
// to land in a world-readable one.
func privateDir1823(t *testing.T) string {
	t.Helper()
	d := t.TempDir()
	if err := os.Chmod(d, 0o700); err != nil {
		t.Fatal(err)
	}
	return d
}

// seed1823 gives the data directory something to back up and move.
func seed1823(t *testing.T, dir string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "users.json"), []byte(`{"users":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

// oneOff1823 is a command run against the config in MIKROVIEW_CONFIG. ok
// says it carried on; out is everything it printed or returned.
type oneOff1823 struct {
	name string
	// keyed: the config names a history key (the commands that open the
	// account stores need one; backup and migrate are tried without).
	keyed bool
	run   func(t *testing.T, c conf1823) (ok bool, out string)
}

func oneOffs1823() []oneOff1823 {
	return []oneOff1823{
		{"runBackup", false, func(t *testing.T, c conf1823) (bool, string) {
			seed1823(t, c.dir)
			var code int
			out := captureStderr(t, func() { code = runBackup([]string{filepath.Join(privateDir1823(t), "out.backup")}) })
			return code == 0, out
		}},
		{"runRestore", false, func(t *testing.T, c conf1823) (bool, string) {
			// A good backup first, from a config of its own.
			src := t.TempDir()
			seed1823(t, src)
			writeConf1823(t, src, false, nil, "")
			backup := filepath.Join(privateDir1823(t), "in.backup")
			if code := runBackup([]string{backup}); code != 0 {
				t.Fatalf("test set-up: backup of a good config exits %d", code)
			}
			t.Setenv("MIKROVIEW_CONFIG", c.path)
			mountRestoreKey(t)
			var code int
			out := captureStderr(t, func() { code = runRestore([]string{backup}) })
			return code == 0, out
		}},
		{"runMigrateData", false, func(t *testing.T, c conf1823) (bool, string) {
			seed1823(t, c.dir)
			var code int
			out := captureStderr(t, func() { code = runMigrateData([]string{filepath.Join(privateDir1823(t), "new-data")}) })
			return code == 0, out
		}},
		{"cliRequireKey", true, func(t *testing.T, c conf1823) (bool, string) {
			log, buf := logCapture()
			ok := cliRequireKey(log, "-recover-admin-account")
			return ok, buf.String()
		}},
		{"openRecoveryStoreForCLI", true, func(t *testing.T, c conf1823) (bool, string) {
			_, closeFn, err := openRecoveryStoreForCLI()
			if err != nil {
				return false, err.Error()
			}
			closeFn()
			return true, ""
		}},
		{"openAuthStoreForCLI", true, func(t *testing.T, c conf1823) (bool, string) {
			_, closeFn, err := openAuthStoreForCLI("-recover-admin-account")
			if err != nil {
				return false, err.Error()
			}
			closeFn()
			return true, ""
		}},
	}
}

func noSecretIn1823(t *testing.T, what, out string) {
	t.Helper()
	for _, s := range []string{secretText1823, valueText1823} {
		if strings.Contains(out, s) {
			t.Errorf("%s shows a secret:\n%s", what, out)
		}
	}
}

// The six get past the config when the secret files are bad. cliRequireKey
// reports a refused config as "carry on" (the opener says why), so what
// shows it got past loading is that it goes on to the key check: with no key
// named it must refuse with CFG-0083, as it does for a good config.
func TestOneOffCommandsIgnoreBadSecretFiles1823(t *testing.T) {
	for _, st := range fileStates1823 {
		for _, cmd := range oneOffs1823() {
			t.Run(st.name+"/"+cmd.name, func(t *testing.T) {
				c := writeConf1823(t, t.TempDir(), cmd.keyed && cmd.name != "cliRequireKey", &st, "")
				ok, out := cmd.run(t, c)
				noSecretIn1823(t, cmd.name, out)
				if strings.Contains(out, "CFG-0111") {
					t.Errorf("%s is refused over a secret file (CFG-0111):\n%s", cmd.name, out)
				}
				if cmd.name == "cliRequireKey" {
					if ok || !strings.Contains(out, "CFG-0083") {
						t.Errorf("cliRequireKey with no key returns %v, want false with CFG-0083 (it never got past the config):\n%s", ok, out)
					}
					return
				}
				if !ok {
					t.Errorf("%s did not carry on:\n%s", cmd.name, out)
				}
			})
		}
	}
}

// The same config is still refused at server start (the loader it uses) and
// by -validate-config, naming each file's setting and no secret.
func TestBadSecretFilesStillRefusedByStartAndValidate1823(t *testing.T) {
	for _, st := range fileStates1823 {
		t.Run(st.name, func(t *testing.T) {
			c := writeConf1823(t, t.TempDir(), true, &st, "")
			_, res, err := config.LoadWithProblems(c.path, nil)
			if err == nil {
				t.Error("config.LoadWithProblems accepts the config")
			}
			for _, key := range secretFileKeys1823 {
				found := false
				for _, p := range res.Fatal {
					found = found || p.Code == "CFG-0111" && p.Key == key
				}
				if !found {
					t.Errorf("no CFG-0111 for %s in %+v", key, res.Fatal)
				}
			}
			var code int
			out := captureStderr(t, func() { code = runValidateConfig(nil) })
			if code != validateConfigExitProblems {
				t.Errorf("-validate-config exits %d, want %d:\n%s", code, validateConfigExitProblems, out)
			}
			for _, key := range secretFileKeys1823 {
				if !strings.Contains(out, key) {
					t.Errorf("-validate-config does not name %s:\n%s", key, out)
				}
			}
			noSecretIn1823(t, "-validate-config", out)
		})
	}
}

// Faults that are not about a secret file stay fatal for the six. Each is
// put in a config whose secret files are fine.
func TestOneOffCommandsStillRefuseOtherFatalConfigs1823(t *testing.T) {
	for _, bad := range []struct{ name, extra, edit string }{
		{"a secret as a value and as a file (CFG-0110)", "", "smtp"},
		{"a bad networks.home entry", "networks:\n  home:\n    - not-an-address\n", ""},
	} {
		for _, cmd := range oneOffs1823() {
			t.Run(bad.name+"/"+cmd.name, func(t *testing.T) {
				extra := bad.extra
				c := writeConf1823(t, t.TempDir(), true, nil, extra)
				if bad.edit != "" {
					raw, err := os.ReadFile(c.path)
					if err != nil {
						t.Fatal(err)
					}
					text := strings.Replace(string(raw), "passwordFile:", "password: "+valueText1823+", passwordFile:", 1)
					if text == string(raw) {
						t.Fatal("test set-up: no passwordFile to double")
					}
					if err := os.WriteFile(c.path, []byte(text), 0o600); err != nil {
						t.Fatal(err)
					}
				}
				if _, _, err := config.LoadWithProblems(c.path, nil); err == nil {
					t.Fatal("test set-up: the config is accepted")
				}
				ok, out := cmd.run(t, c)
				noSecretIn1823(t, cmd.name, out)
				if cmd.name == "cliRequireKey" {
					// A refused config is left to the opener, which says why.
					if !ok {
						t.Errorf("cliRequireKey refused a refused config itself:\n%s", out)
					}
					return
				}
				if ok {
					t.Errorf("%s carried on with a config that start refuses", cmd.name)
				}
				if cmd.name != "runRestore" && !strings.Contains(out, "config") {
					t.Errorf("%s does not say the config is at fault:\n%s", cmd.name, out)
				}
			})
		}
	}
}
