// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// #1832: `mikroview -forget-browsers`, for a copy put back by hand. The same
// command over Postgres, and beside a running server, is in
// internal/authe2e/forget_browsers_1832_test.go.

// runForgetBrowsersCapture returns the exit code, what the command printed to
// stdout itself, and what it logged. The logger holds the original stdout, so
// the two do not mix.
func runForgetBrowsersCapture(t *testing.T, args ...string) (code int, stdout, logged string) {
	t.Helper()
	logged = captureStderr(t, func() {
		stdout = captureStdout(t, func() { code = runForgetBrowsers(args) })
	})
	return code, stdout, logged
}

// No username, no recovery key, no prompt: standard input is empty, so a
// prompt would fail, and there is no recovery-key file to check one against.
func TestForgetBrowsersForgetsEveryAccountAndNothingElse1832(t *testing.T) {
	for _, tc := range []struct {
		name         string
		recoveryKeys bool
	}{{"recovery keys exist", true}, {"no recovery keys were ever made", false}} {
		t.Run(tc.name, func(t *testing.T) {
			f := newForgetFixture(t)
			if !tc.recoveryKeys {
				for _, p := range []string{f.recoveryPath, f.pepperPath} {
					if err := os.Remove(p); err != nil {
						t.Fatal(err)
					}
				}
			}
			before := accountsDocument(t, f.authPath, f.key)
			requireRemembers(t, before, f.names)

			withStdin(t, "")
			code, stdout, logged := runForgetBrowsersCapture(t)

			if code != 0 {
				t.Fatalf("exit code = %d, want 0; output:\n%s%s", code, stdout, logged)
			}
			requireOnlyRememberedForgotten(t, before, accountsDocument(t, f.authPath, f.key))
			if !regexp.MustCompile(`\b7\b`).MatchString(stdout) {
				t.Errorf("stdout does not name the 7 accounts covered:\n%s", stdout)
			}
			if !regexp.MustCompile(`(?im)\bINFO\b.*browser`).MatchString(logged) {
				t.Errorf("the use is not recorded in the log:\n%s", logged)
			}

			// A store that was open all along, as a running server's is, sees it.
			for name, tok := range f.tokens {
				u, ok := f.store.ByUsername(name)
				if !ok {
					t.Errorf("account %q is gone from the open store", name)
				} else if f.store.KnowsBrowser(u.ID, tok, time.Now()) {
					t.Errorf("the open store still knows %q's browser", name)
				}
			}
			if admin, _ := f.store.ByUsername("galadriel"); !f.store.PasswordMatches(admin.ID, secondAdminPassword) {
				t.Error("the second admin's password no longer matches")
			}

			if tc.recoveryKeys {
				f.requireRecoveryKeysUnchanged(t)
				return
			}
			for _, p := range []string{f.recoveryPath, f.pepperPath} {
				if _, err := os.Stat(p); !os.IsNotExist(err) {
					t.Errorf("%s after the command: stat = %v, want none", filepath.Base(p), err)
				}
			}
		})
	}
}

func TestForgetBrowsersWithNothingRememberedSucceeds1832(t *testing.T) {
	f := newClearFactorFixture(t) // one admin, never signed in
	before := accountsDocument(t, f.authPath, f.key)

	code, stdout, logged := runForgetBrowsersCapture(t)

	if code != 0 {
		t.Fatalf("exit code = %d, want 0; output:\n%s%s", code, stdout, logged)
	}
	if !regexp.MustCompile(`(?i)\b(1|one)\b`).MatchString(stdout) {
		t.Errorf("stdout does not name the one account covered:\n%s", stdout)
	}
	requireOnlyRememberedForgotten(t, before, accountsDocument(t, f.authPath, f.key))
}

func TestForgetBrowsersWithNoAccountsSucceeds1832(t *testing.T) {
	f := newClearFactorFixture(t)
	if err := os.Remove(f.authPath); err != nil {
		t.Fatal(err)
	}

	code, stdout, logged := runForgetBrowsersCapture(t)

	if code != 0 {
		t.Fatalf("exit code = %d, want 0; output:\n%s%s", code, stdout, logged)
	}
	if !regexp.MustCompile(`(?i)\b(0|no)\b`).MatchString(stdout) {
		t.Errorf("stdout does not say that there were no accounts:\n%s", stdout)
	}
	if strings.Contains(strings.ToLower(stdout+logged), "setup code") {
		t.Errorf("the command announced a setup code:\n%s%s", stdout, logged)
	}
}

func TestForgetBrowsersRefusesAnUnexpectedArgument1832(t *testing.T) {
	for _, args := range [][]string{{"bilbo"}, {"-force"}, {"bilbo", "frodo"}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			f := newForgetFixture(t)
			before := readTestFile(t, f.authPath)

			code, stdout, logged := runForgetBrowsersCapture(t, args...)

			if code != 2 {
				t.Errorf("exit code = %d, want 2; output:\n%s%s", code, stdout, logged)
			}
			if string(readTestFile(t, f.authPath)) != string(before) {
				t.Error("the accounts file was changed")
			}
		})
	}
}

// Every failure exits 1, says nothing on stdout about browsers forgotten and
// leaves the accounts file as it was. No key mounted and a data directory
// from a newer release are cliRequireKey's refusals, which the other account
// commands give too.
func TestForgetBrowsersThatFailsExitsOneAndChangesNothing1832(t *testing.T) {
	for name, breakIt := range map[string]func(t *testing.T, f *forgetFixture){
		"accounts file cannot be opened": func(t *testing.T, f *forgetFixture) {
			if err := os.WriteFile(f.authPath, []byte("not a sealed document"), 0o600); err != nil {
				t.Fatal(err)
			}
		},
		"accounts file cannot be written": func(t *testing.T, f *forgetFixture) {
			if os.Geteuid() == 0 {
				t.Skip("root ignores the permission bits this test depends on")
			}
			dir := filepath.Dir(f.authPath)
			if err := os.Chmod(dir, 0o500); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
		},
		"no key mounted": func(t *testing.T, f *forgetFixture) {
			t.Setenv("MIKROVIEW_HISTORY_KEY_FILE", "")
			f.keyPath = ""
			f.writeConfig(t)
		},
		"data from a newer release": func(t *testing.T, f *forgetFixture) {
			raw, err := json.Marshal(map[string]any{"schema": persist.CurrentSchema() + 1, "version": "v42.0.0"})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(filepath.Dir(f.authPath), persist.SchemaDocumentName), raw, 0o600); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newForgetFixture(t)
			breakIt(t, f)
			before := readTestFile(t, f.authPath)

			code, stdout, logged := runForgetBrowsersCapture(t)

			if code != 1 {
				t.Errorf("exit code = %d, want 1; output:\n%s%s", code, stdout, logged)
			}
			if forgotLine.MatchString(stdout) {
				t.Errorf("the command says it forgot browsers it could not:\n%s", stdout)
			}
			if !strings.Contains(logged, "ERROR") {
				t.Errorf("the failure is not logged as an error:\n%s", logged)
			}
			if string(readTestFile(t, f.authPath)) != string(before) {
				t.Error("the accounts file was changed")
			}
		})
	}
}
