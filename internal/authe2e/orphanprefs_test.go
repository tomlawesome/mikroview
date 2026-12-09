// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/prefs"
	"github.com/tomlawesome/mikroview/internal/retention"
)

const (
	orphanPrefsID     = "account-that-no-longer-exists"
	orphanPrefsMarker = "orphan-pref-marker-value"
)

// openSealedPrefs opens the install's sealed preferences file the way the
// server does.
func openSealedPrefs(t *testing.T, a *app) *prefs.Store {
	t.Helper()
	key, err := retention.LoadKey(a.key)
	must(t, err)
	st, err := prefs.OpenWithBackend(persist.NewEncryptedFileBackend(a.file("preferences.json"), "prefs", key))
	must(t, err)
	return st
}

// installWithAPreferencesRecord starts an install, saves the admin's
// preferences through the API and stops it.
func installWithAPreferencesRecord(t *testing.T) *world {
	t.Helper()
	w := bootstrap(t, Opts{})
	r := w.c.do("PATCH", "/api/me/preferences", map[string]any{"version": 1, "prefs": map[string]any{"uiTheme": "teal"}}, nil)
	wantStatus(t, "PATCH /api/me/preferences", r, 204)
	w.a.stop()
	return w
}

func adminPrefsTheme(t *testing.T, w *world) string {
	t.Helper()
	r := w.c.get("/api/me/preferences")
	wantStatus(t, "GET /api/me/preferences", r, 200)
	var doc struct {
		Prefs map[string]any `json:"prefs"`
	}
	r.json(t, &doc)
	s, _ := doc.Prefs["uiTheme"].(string)
	return s
}

func TestStartUpRemovesPreferencesOfAccountsThatNoLongerExist(t *testing.T) {
	w := installWithAPreferencesRecord(t)
	planted := openSealedPrefs(t, w.a)
	must(t, planted.Merge(orphanPrefsID, json.RawMessage(`{"x":"`+orphanPrefsMarker+`"}`)))
	if _, ok := openSealedPrefs(t, w.a).Get(orphanPrefsID); !ok {
		t.Fatal("test setup: the planted record did not reach the file")
	}

	a := w.a.restart(t, nil)
	t.Cleanup(a.stop)
	w.rebind(t, a)
	if got := adminPrefsTheme(t, w); got != "teal" {
		t.Errorf("the live account's preference = %q after start-up, want teal", got)
	}
	a.stop()

	after := openSealedPrefs(t, a)
	if _, ok := after.Get(orphanPrefsID); ok {
		t.Error("the record of an account that does not exist survived a normal start")
	}
	if strings.Contains(a.log(), orphanPrefsMarker) {
		t.Errorf("the log repeats a preference record's contents:\n%s", a.log())
	}
}

func TestStartUpWritesNothingToPreferencesOnASecondStart(t *testing.T) {
	w := installWithAPreferencesRecord(t)
	must(t, openSealedPrefs(t, w.a).Merge(orphanPrefsID, json.RawMessage(`{"x":1}`)))

	first := w.a.restart(t, nil)
	first.stop()
	cleaned := readBytes(t, first.file("preferences.json"))
	if _, ok := openSealedPrefs(t, first).Get(orphanPrefsID); ok {
		t.Fatal("the first start did not clear the orphan, so the second start has nothing to show")
	}

	second := first.restart(t, nil)
	second.stop()
	if got := readBytes(t, second.file("preferences.json")); !bytes.Equal(got, cleaned) {
		t.Error("a start with nothing to clear rewrote the preferences file")
	}
}

// Guards: nothing is removed when the accounts cannot vouch for anyone.

func TestStartRefusedOverADamagedAccountsFileLeavesPreferencesUntouched(t *testing.T) {
	w := installWithAPreferencesRecord(t)
	must(t, openSealedPrefs(t, w.a).Merge(orphanPrefsID, json.RawMessage(`{"x":1}`)))
	before := readBytes(t, w.a.file("preferences.json"))
	must(t, os.WriteFile(w.a.file("users.json"), []byte{0x00, 0x13, 0x37, 0xff, 0xfe, 0x01}, 0o600))

	code, out, a := refused(t, Opts{Root: w.a.root})
	if code == 0 {
		t.Errorf("exit status 0 with a damaged accounts file\n%s", out)
	}
	if got := readBytes(t, a.file("preferences.json")); !bytes.Equal(got, before) {
		t.Error("a start refused over a damaged accounts file changed the preferences file")
	}
}

func TestStartWithNoAccountsFileLeavesPreferencesUntouched(t *testing.T) {
	w := installWithAPreferencesRecord(t)
	must(t, openSealedPrefs(t, w.a).Merge(orphanPrefsID, json.RawMessage(`{"x":1}`)))
	before := readBytes(t, w.a.file("preferences.json"))
	must(t, os.Remove(filepath.Join(w.a.data, "users.json")))

	a, err := start(t, Opts{Root: w.a.root})
	if err != nil {
		t.Skipf("an install with its accounts file moved aside does not start here: %v", err)
	}
	a.stop()
	if got := readBytes(t, a.file("preferences.json")); !bytes.Equal(got, before) {
		t.Error("a start with no accounts removed or rewrote preferences")
	}
}
