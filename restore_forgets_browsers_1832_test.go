// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// #1832: a copy put back does not know the browser cookies issued after it
// was made, so every admin could be held at once. -restore therefore forgets
// what every restored account remembers. The sign-in path itself is tested
// through the real binary, in internal/authe2e/forget_browsers_1832_test.go.

// rememberedFields are what an account remembers of its sign-ins. They are
// all that -restore and -forget-browsers may change in the accounts document.
var rememberedFields = []string{"knownBrowsers", "seenCountries", "lastPlace"}

// forgetFixture is an install whose accounts, of every kind, each remember a
// browser and a country.
type forgetFixture struct {
	*clearFactorFixture
	names  []string
	tokens map[string]string // username -> the token its browser carries
}

const secondAdminPassword = "even-the-wisest-cannot-see-4Kp!"

func newForgetFixture(t *testing.T) *forgetFixture {
	t.Helper()
	f := &forgetFixture{clearFactorFixture: newClearFactorFixture(t), tokens: map[string]string{}}
	now := time.Now()
	if _, err := f.store.CreateUser("galadriel", secondAdminPassword, gauntlet.RoleAdmin, now); err != nil {
		t.Fatalf("CreateUser(galadriel): %v", err)
	}
	seedUserWithActiveTOTP(t, f.store, "bilbo")
	seedUserWithPasskey(t, f.store, "frodo")
	seedUserWithBothFactors(t, f.store, "sam")
	if _, err := f.store.CreateUser("pippin", "second-breakfast-please-2Vt!", gauntlet.RoleViewer, now); err != nil {
		t.Fatalf("CreateUser(pippin): %v", err)
	}
	sso, _, err := f.store.FindOrCreateOIDCUser("https://idp.example", "subject-1", "merry", now)
	if err != nil {
		t.Fatalf("FindOrCreateOIDCUser: %v", err)
	}
	f.names = []string{"gandalf", "galadriel", "bilbo", "frodo", "sam", "pippin", sso.Username}
	f.rememberAll(t)
	return f
}

// rememberAll completes a sign-in on every account, from a new browser.
func (f *forgetFixture) rememberAll(t *testing.T) {
	t.Helper()
	for _, name := range f.names {
		u, ok := f.store.ByUsername(name)
		if !ok {
			t.Fatalf("test setup: no account %q", name)
		}
		now := time.Now()
		tok, err := f.store.RememberSignIn(u.ID, "", "NZ", &gauntlet.Location{Latitude: -41.3, Longitude: 174.8, RadiusKm: 20}, now)
		if err != nil {
			t.Fatalf("RememberSignIn(%q): %v", name, err)
		}
		if !f.store.KnowsBrowser(u.ID, tok, now.Add(time.Second)) {
			t.Fatalf("test setup: %q does not remember the browser it just signed in from", name)
		}
		f.tokens[name] = tok
	}
}

// accountsDocument is the accounts document as it stands on disk, by username.
func accountsDocument(t *testing.T, path string, key *retention.Key) map[string]map[string]any {
	t.Helper()
	snap, err := persist.NewEncryptedFileBackend(path, authStoreAccounts, key).Load(context.Background())
	if err != nil {
		t.Fatalf("loading the accounts document: %v", err)
	}
	var doc struct {
		Users []map[string]any `json:"users"`
	}
	if err := json.Unmarshal(snap.Payload, &doc); err != nil {
		t.Fatalf("the accounts document does not decode: %v", err)
	}
	out := map[string]map[string]any{}
	for _, u := range doc.Users {
		out[u["username"].(string)] = u
	}
	return out
}

// requireRemembers is the premise of every test here: with it false, nothing
// would have been forgotten.
func requireRemembers(t *testing.T, doc map[string]map[string]any, names []string) {
	t.Helper()
	if len(doc) != len(names) {
		t.Fatalf("test setup: the document holds %d accounts, want %d", len(doc), len(names))
	}
	for _, name := range names {
		for _, field := range rememberedFields {
			if doc[name][field] == nil {
				t.Fatalf("test setup: %q has no %s in the document", name, field)
			}
		}
	}
}

// requireOnlyRememberedForgotten asserts after is before with nothing
// remembered on any account, and every other field -- password hash, role,
// username, authenticator app, passkeys, account recovery codes -- as it was.
func requireOnlyRememberedForgotten(t *testing.T, before, after map[string]map[string]any) {
	t.Helper()
	if len(after) != len(before) {
		t.Errorf("the document holds %d accounts, want %d", len(after), len(before))
	}
	for name, b := range before {
		a, ok := after[name]
		if !ok {
			t.Errorf("account %q is gone", name)
			continue
		}
		for _, field := range rememberedFields {
			switch v := a[field].(type) {
			case nil:
			case []any:
				if len(v) != 0 {
					t.Errorf("%q still has %d %s, want none", name, len(v), field)
				}
			default:
				t.Errorf("%q still has %s, want none", name, field)
			}
		}
		for _, side := range []map[string]any{a, b} {
			for _, field := range rememberedFields {
				delete(side, field)
			}
		}
		for field := range b {
			if !reflect.DeepEqual(a[field], b[field]) {
				t.Errorf("%q: %s changed", name, field)
			}
		}
		for field := range a {
			if _, ok := b[field]; !ok {
				t.Errorf("%q: %s is new", name, field)
			}
		}
	}
}

// requireRecoveryKeysUnchanged asserts the recovery keys in the store on disk
// are still the fixture's.
func (f *forgetFixture) requireRecoveryKeysUnchanged(t *testing.T) {
	t.Helper()
	if _, err := f.openRecovery(t).Redeem(f.keys[0]); err != nil {
		t.Errorf("the recovery key no longer redeems: %v", err)
	}
}

// forgotLine matches output saying that browsers were forgotten.
var forgotLine = regexp.MustCompile(`(?im)^.*\bbrowsers?\b.*\bforgot(ten)?\b.*$|^.*\bforgot(ten)?\b.*\bbrowsers?\b.*$`)

func TestRestoreForgetsBrowsersAndCountriesOfEveryAccount1832(t *testing.T) {
	f := newForgetFixture(t)
	backupPath := filepath.Join(filepath.Dir(f.authPath), "mikroview.backup")
	if code := runBackup([]string{backupPath, "-force"}); code != 0 {
		t.Fatalf("runBackup = %d, want 0", code)
	}
	copied := accountsDocument(t, f.authPath, f.key)
	requireRemembers(t, copied, f.names)
	f.rememberAll(t) // every account signs in after the copy was made

	code := -1
	out := captureStderr(t, func() { code = runRestore([]string{backupPath, "-force"}) })

	if code != 0 {
		t.Fatalf("runRestore = %d, want 0:\n%s", code, out)
	}
	if !forgotLine.MatchString(out) {
		t.Errorf("the restore does not say that it forgot the remembered browsers:\n%s", out)
	}
	requireOnlyRememberedForgotten(t, copied, accountsDocument(t, f.authPath, f.key))
	f.requireRecoveryKeysUnchanged(t)
	if _, err := os.Stat(filepath.Join(filepath.Dir(f.authPath), restoreMarkerName)); !os.IsNotExist(err) {
		t.Errorf("restore marker after a restore that finished: stat = %v, want none", err)
	}
}

// Nothing in the backup is an account, so nothing is forgotten: accounts
// already on disk are not restored data.
func TestRestoreOfABackupWithoutAccountsForgetsNothing1832(t *testing.T) {
	for _, tc := range []struct {
		name     string
		accounts bool
	}{{"no accounts file on disk", false}, {"an accounts file on disk", true}} {
		t.Run(tc.name, func(t *testing.T) {
			f := newForgetFixture(t)
			var before []byte
			if tc.accounts {
				before = readTestFile(t, f.authPath)
			} else if err := os.Remove(f.authPath); err != nil {
				t.Fatal(err)
			}
			t.Setenv("MIKROVIEW_ENTITIES_STORE_PATH", filepath.Join(filepath.Dir(f.authPath), "entities.json"))
			src := makeBackup(t, map[string][]byte{"entities": []byte(`{"entities":[]}`)})

			code := -1
			out := captureStderr(t, func() { code = runRestore([]string{src, "-force"}) })

			if code != 0 {
				t.Errorf("runRestore = %d, want 0:\n%s", code, out)
			}
			if strings.Contains(out, "-forget-browsers") {
				t.Errorf("the restore warns about browsers although it restored no accounts:\n%s", out)
			}
			if tc.accounts {
				if string(readTestFile(t, f.authPath)) != string(before) {
					t.Error("the accounts file, which the backup does not carry, was changed")
				}
			} else if _, err := os.Stat(f.authPath); !os.IsNotExist(err) {
				t.Errorf("accounts file after the restore: stat = %v, want none", err)
			}
		})
	}
}

// -restore can write an accounts document this release cannot open (see the
// store loop in runRestore). It still does; it only cannot forget.
func TestRestoreOfAccountsThatCannotBeOpenedStandsWithAWarning1832(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	key := mountRestoreKey(t)
	const unreadable = `{"users":"not a list of accounts"}`
	src := makeBackup(t, map[string][]byte{"auth": []byte(unreadable)})

	code := -1
	out := captureStderr(t, func() { code = runRestore([]string{src}) })

	if code != 0 {
		t.Errorf("runRestore = %d, want 0, the restore stands:\n%s", code, out)
	}
	b := persist.NewEncryptedFileBackend(authPath, authStoreAccounts, key)
	if _, err := gauntlet.OpenStore(b, quietStoreOptions()); err == nil {
		t.Fatal("test setup: the restored accounts open, so this is not the case under test")
	}
	snap, err := b.Load(context.Background())
	if err != nil {
		t.Fatalf("loading the restored document: %v", err)
	}
	var payload bytes.Buffer // the backup re-indents what it carries
	if err := json.Compact(&payload, snap.Payload); err != nil || payload.String() != unreadable {
		t.Errorf("the restored accounts document = %q (%v), want what the backup carried", snap.Payload, err)
	}
	if _, err := os.Stat(filepath.Join(dir, restoreMarkerName)); !os.IsNotExist(err) {
		t.Errorf("restore marker after a restore that stands: stat = %v, want none", err)
	}
	warned := false
	for _, l := range strings.Split(out, "\n") {
		warned = warned || strings.Contains(l, "WARN") && strings.Contains(l, "mikroview -forget-browsers")
	}
	if !warned {
		t.Errorf("no warning names `mikroview -forget-browsers`:\n%s", out)
	}
}

// A restore that is refused, or rolled back part-way, leaves the live
// accounts remembering what they did.
func TestRestoreRefusedOrRolledBackForgetsNothing1832(t *testing.T) {
	for _, tc := range []struct {
		name       string
		rolledBack bool
	}{{"refused without -force", false}, {"rolled back", true}} {
		t.Run(tc.name, func(t *testing.T) {
			f := newForgetFixture(t)
			dir := filepath.Dir(f.authPath)
			snap, err := persist.NewEncryptedFileBackend(f.authPath, authStoreAccounts, f.key).Load(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			hostsPath := filepath.Join(dir, "hosts.json")
			t.Setenv("MIKROVIEW_HOSTS_STORE_PATH", hostsPath)
			src := makeBackup(t, map[string][]byte{"auth": snap.Payload, "hosts": []byte(`{"hosts":[]}`)})
			args := []string{src}
			if tc.rolledBack {
				// A folder where the file belongs: this store cannot be written.
				if err := os.Mkdir(hostsPath, 0o700); err != nil {
					t.Fatal(err)
				}
				args = append(args, "-force")
			}
			before := readTestFile(t, f.authPath)

			code := -1
			out := captureStderr(t, func() { code = runRestore(args) })

			if code != 1 {
				t.Errorf("runRestore(%v) = %d, want 1:\n%s", args, code, out)
			}
			if string(readTestFile(t, f.authPath)) != string(before) {
				t.Error("the live accounts file was changed")
			}
			if forgotLine.MatchString(out) {
				t.Errorf("the restore says it forgot browsers although it changed nothing:\n%s", out)
			}
		})
	}
}

func readTestFile(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
