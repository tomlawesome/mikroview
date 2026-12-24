// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// #1790: `-backup <file> -force` follows a symlink only when the link itself
// is owned by the effective user or by root; any other owner, or an owner
// that cannot be read, is refused before anything is written.

// setLinkOwners1790 stands in for backupLinkOwner. owners maps a link's
// name to the uid to report; a name mapped to -1 reports "unknown"; any
// other name keeps its real owner. Not for parallel tests.
func setLinkOwners1790(t *testing.T, owners map[string]int64) {
	t.Helper()
	orig := backupLinkOwner
	t.Cleanup(func() { backupLinkOwner = orig })
	backupLinkOwner = func(fi os.FileInfo) (uint32, bool) {
		if u, ok := owners[fi.Name()]; ok {
			if u < 0 {
				return 0, false
			}
			return uint32(u), true
		}
		return orig(fi)
	}
}

func foreignUID1790() int64 {
	// Neither the effective user nor root.
	u := int64(os.Geteuid()) + 1
	if u == 0 {
		u++
	}
	return u
}

func assertRefused1790(t *testing.T, err error, names ...string) {
	t.Helper()
	if err == nil {
		t.Fatal("writeBackup followed the link, want a refusal")
	}
	msg := err.Error()
	found := false
	for _, n := range names {
		if strings.Contains(msg, n) {
			found = true
		}
	}
	if !found {
		t.Errorf("error %q names none of %v", msg, names)
	}
	for _, w := range []string{"owned by another user", "nothing has been changed"} {
		if !strings.Contains(msg, w) {
			t.Errorf("error %q lacks %q", msg, w)
		}
	}
}

func readOld1790(t *testing.T, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != "old" {
		t.Errorf("%s = %q, want it untouched (\"old\")", path, b)
	}
}

func TestWriteBackupForceRefusesLinkOwnedByAnotherUser1790(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	setLinkOwners1790(t, map[string]int64{"dest.backup": foreignUID1790()})
	assertRefused1790(t, writeBackup(link, true, forceStores), link)
	assertIsLink1578(t, link, real)
	readOld1790(t, real)
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir, "real.backup")
}

func TestWriteBackupForceRefusesLaterLinkOwnedByAnotherUser1790(t *testing.T) {
	dir, realDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	second := filepath.Join(dir, "second.backup")
	first := filepath.Join(dir, "first.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, second); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(second, first); err != nil {
		t.Fatal(err)
	}
	setLinkOwners1790(t, map[string]int64{"second.backup": foreignUID1790()})
	assertRefused1790(t, writeBackup(first, true, forceStores), second, first)
	assertIsLink1578(t, first, second)
	assertIsLink1578(t, second, real)
	readOld1790(t, real)
	assertNames1578(t, dir, "first.backup", "second.backup")
	assertNames1578(t, realDir, "real.backup")
}

func TestWriteBackupForceRefusesDanglingLinkOwnedByAnotherUser1790(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "new.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	setLinkOwners1790(t, map[string]int64{"dest.backup": foreignUID1790()})
	assertRefused1790(t, writeBackup(link, true, forceStores), link)
	assertIsLink1578(t, link, real)
	if _, err := os.Lstat(real); !os.IsNotExist(err) {
		t.Errorf("the link's missing target was created (Lstat err = %v)", err)
	}
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir)
}

func TestWriteBackupForceFollowsLinkOwnedByEffectiveUserOrRoot1790(t *testing.T) {
	owners := map[string]int64{
		"euid.backup": int64(os.Geteuid()),
		"root.backup": 0,
	}
	for name := range owners {
		t.Run(name, func(t *testing.T) {
			realDir, linkDir := t.TempDir(), t.TempDir()
			real := filepath.Join(realDir, "real.backup")
			link := filepath.Join(linkDir, name)
			if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(real, link); err != nil {
				t.Fatal(err)
			}
			setLinkOwners1790(t, owners)
			if err := writeBackup(link, true, forceStores); err != nil {
				t.Fatalf("writeBackup through a link owned by %d: %v", owners[name], err)
			}
			assertIsLink1578(t, link, real)
			assertHoldsNewBackup1578(t, real)
			assertNames1578(t, linkDir, name)
			assertNames1578(t, realDir, "real.backup")
		})
	}
}

func TestWriteBackupForceRefusesLinkWithUnknownOwner1790(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	setLinkOwners1790(t, map[string]int64{"dest.backup": -1})
	assertRefused1790(t, writeBackup(link, true, forceStores), link)
	assertIsLink1578(t, link, real)
	readOld1790(t, real)
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir, "real.backup")
}

// A real foreign owner, no stand-in: needs root to chown.
func TestWriteBackupForceRefusesRealLchownedLink1790(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root: only root can give a link to another user with Lchown")
	}
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	if err := os.Lchown(link, 12345, 12345); err != nil {
		t.Skipf("cannot Lchown here: %v", err)
	}
	if fi, err := os.Lstat(link); err != nil {
		t.Fatal(err)
	} else if st, ok := fi.Sys().(*syscall.Stat_t); !ok || st.Uid != 12345 {
		t.Skip("link owner did not change")
	}
	assertRefused1790(t, writeBackup(link, true, forceStores), link)
	assertIsLink1578(t, link, real)
	readOld1790(t, real)
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir, "real.backup")
}
