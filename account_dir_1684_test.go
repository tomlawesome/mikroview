// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// #1684 ruling (/tmp/plan/step-9-ruling.md, 1.2 and 1.4): one record
// per account in a directory beside the preferences file, and the images
// leave backedUpStores because the envelope carries them as a bundle.

func TestAccountBackgroundsDirIsBesideThePreferencesFile(t *testing.T) {
	var cfg config.Config
	if got := accountBackgroundsDir(cfg); got != "" {
		t.Errorf("no preferences path: dir = %q, want empty (memory-only with the preferences)", got)
	}
	cfg.Prefs.StorePath = filepath.Join("data", "preferences.json")
	if got, want := accountBackgroundsDir(cfg), filepath.Join("data", "account-backgrounds"); got != want {
		t.Errorf("dir = %q, want %q", got, want)
	}
}

func TestAccountBackgroundsLeaveBackedUpStores(t *testing.T) {
	var cfg config.Config
	cfg.Prefs.StorePath = filepath.Join("data", "preferences.json")
	for _, s := range backedUpStores(cfg) {
		if s.Name == accountBackgroundsStore {
			t.Errorf("%q is still a backedUpStores entry (path %q): the bundle carries it beside the router vault", s.Name, s.Path)
		}
	}
}

// #1684 review 3, finding 4: the collection's lock file is not existing
// state. A account-backgrounds/ holding only .lock -- left by any write or
// listing that took the lock -- does not make -restore ask for -force.
// Anything else in it still does.
func TestAccountDirHasRecordsIgnoresTheLockFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".lock"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if accountDirHasRecords(dir) {
		t.Error("a directory holding only .lock counts as existing state")
	}
	if err := os.WriteFile(filepath.Join(dir, "0123456789abcdef0123456789abcdef.json"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !accountDirHasRecords(dir) {
		t.Error("a directory holding a record does not count as existing state")
	}
}
