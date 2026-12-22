// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/tomlawesome/mikroview/internal/backup"
)

// #1578 (O1-S2): `-backup -force <dest>` where dest is a symlink to a
// file writes into the file the link points at: the link stays a link,
// and the replace stays crash-safe (a temp file next to the REAL file,
// then rename; a failure leaves the earlier backup byte-for-byte).

// recordTempDirs1578 wraps openBackupFile and records the directory of
// every file opened, so a test can see where the temp file went.
func recordTempDirs1578(t *testing.T) *[]string {
	t.Helper()
	var dirs []string
	orig := openBackupFile
	t.Cleanup(func() { openBackupFile = orig })
	openBackupFile = func(name string, flag int, perm os.FileMode) (backupFile, error) {
		dirs = append(dirs, filepath.Dir(name))
		return orig(name, flag, perm)
	}
	return &dirs
}

func assertIsLink1578(t *testing.T, link, wantTarget string) {
	t.Helper()
	fi, err := os.Lstat(link)
	if err != nil {
		t.Fatalf("%s: %v", link, err)
	}
	if fi.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("%s is no longer a symlink (mode %v)", link, fi.Mode())
	}
	got, err := os.Readlink(link)
	if err != nil {
		t.Fatal(err)
	}
	if got != wantTarget {
		t.Errorf("%s now points at %q, want %q", link, got, wantTarget)
	}
}

func assertHoldsNewBackup1578(t *testing.T, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	env, err := backup.Read(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("%s does not hold a readable new backup: %v", path, err)
	}
	if _, ok := env.Stores["auth"]; !ok {
		t.Fatalf("%s: new backup lacks the auth store", path)
	}
}

func assertNames1578(t *testing.T, dir string, want ...string) {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, e := range ents {
		got[e.Name()] = true
	}
	if len(got) != len(want) {
		t.Errorf("%s holds %v, want exactly %v", dir, got, want)
		return
	}
	for _, w := range want {
		if !got[w] {
			t.Errorf("%s holds %v, want exactly %v", dir, got, want)
			return
		}
	}
}

func TestWriteBackupForceThroughSymlinkWritesTheRealFile1578(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	dirs := recordTempDirs1578(t)
	if err := writeBackup(link, true, forceStores); err != nil {
		t.Fatalf("writeBackup through a symlink: %v", err)
	}
	assertIsLink1578(t, link, real)
	assertHoldsNewBackup1578(t, real)
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir, "real.backup")
	// Crash-safe: the temp file was made next to the real file, never next
	// to the link, so the rename stays within one directory.
	for _, d := range *dirs {
		if d != realDir {
			t.Errorf("a file was opened in %s, want only the real file's directory %s", d, realDir)
		}
	}
	if len(*dirs) == 0 {
		t.Error("no file was opened")
	}
	if fi, err := os.Stat(real); err == nil && fi.Mode().Perm() != 0o600 {
		t.Errorf("real file mode = %o, want 600", fi.Mode().Perm())
	}
}

func TestWriteBackupForceThroughRelativeLink1578(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "store"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "links"), 0o700); err != nil {
		t.Fatal(err)
	}
	real := filepath.Join(root, "store", "real.backup")
	link := filepath.Join(root, "links", "dest.backup")
	rel := filepath.Join("..", "store", "real.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(rel, link); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(link, true, forceStores); err != nil {
		t.Fatalf("writeBackup through a relative link: %v", err)
	}
	assertIsLink1578(t, link, rel)
	assertHoldsNewBackup1578(t, real)
	assertNames1578(t, filepath.Join(root, "links"), "dest.backup")
	assertNames1578(t, filepath.Join(root, "store"), "real.backup")
}

func TestWriteBackupForceThroughChainOfLinks1578(t *testing.T) {
	root := t.TempDir()
	real := filepath.Join(root, "real.backup")
	mid := filepath.Join(root, "mid.link")
	link := filepath.Join(root, "dest.link")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("real.backup", mid); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(mid, link); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(link, true, forceStores); err != nil {
		t.Fatalf("writeBackup through a chain of links: %v", err)
	}
	assertIsLink1578(t, link, mid)
	assertIsLink1578(t, mid, "real.backup")
	assertHoldsNewBackup1578(t, real)
	assertNames1578(t, root, "real.backup", "mid.link", "dest.link")
}

func TestWriteBackupForceThroughSymlinkKeepsEarlierBytesOnFailure1578(t *testing.T) {
	for name, inject := range map[string]func(t *testing.T){
		"write": func(t *testing.T) {
			orig := openBackupFile
			t.Cleanup(func() { openBackupFile = orig })
			openBackupFile = func(n string, flag int, perm os.FileMode) (backupFile, error) {
				f, err := os.OpenFile(n, flag, perm)
				if err != nil {
					return nil, err
				}
				return &writeErrBackupFile{File: f, writeErr: errors.New("write failed")}, nil
			}
		},
		"sync":  func(t *testing.T) { injectBackupFile(t, errors.New("sync failed"), nil) },
		"close": func(t *testing.T) { injectBackupFile(t, nil, errors.New("close failed")) },
	} {
		t.Run(name, func(t *testing.T) {
			inject(t)
			realDir, linkDir := t.TempDir(), t.TempDir()
			real := filepath.Join(realDir, "real.backup")
			link := filepath.Join(linkDir, "dest.backup")
			old := []byte("earlier backup bytes, longer than nothing")
			if err := os.WriteFile(real, old, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(real, link); err != nil {
				t.Fatal(err)
			}
			if err := writeBackup(link, true, forceStores); err == nil {
				t.Fatal("writeBackup returned nil although the write failed")
			}
			assertIsLink1578(t, link, real)
			got, err := os.ReadFile(real)
			if err != nil || string(got) != string(old) {
				t.Fatalf("earlier backup = %q, %v; want it byte-for-byte unchanged", got, err)
			}
			assertNames1578(t, linkDir, "dest.backup")
			assertNames1578(t, realDir, "real.backup")
		})
	}
}

func TestWriteBackupForceThroughDanglingLinkCreatesTheTarget1578(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "new.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(link, true, forceStores); err != nil {
		t.Fatalf("writeBackup through a dangling link: %v", err)
	}
	assertIsLink1578(t, link, real)
	assertHoldsNewBackup1578(t, real)
	assertNames1578(t, linkDir, "dest.backup")
	assertNames1578(t, realDir, "new.backup")
}

func TestWriteBackupForceThroughDanglingLinkIntoMissingFolderFails1578(t *testing.T) {
	linkDir := t.TempDir()
	real := filepath.Join(t.TempDir(), "no-such-folder", "new.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(link, true, forceStores); err == nil {
		t.Fatal("writeBackup returned nil although the link's folder does not exist")
	}
	assertIsLink1578(t, link, real)
	assertNames1578(t, linkDir, "dest.backup")
	if _, err := os.Stat(filepath.Dir(real)); err == nil {
		t.Error("the missing folder was created")
	}
}

func TestWriteBackupForceThroughLinkLoopIsAnErrorAndChangesNothing1578(t *testing.T) {
	root := t.TempDir()
	a, b := filepath.Join(root, "a.link"), filepath.Join(root, "b.link")
	if err := os.Symlink("b.link", a); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a.link", b); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(a, true, forceStores); err == nil {
		t.Fatal("writeBackup returned nil through a link loop")
	}
	assertIsLink1578(t, a, "b.link")
	assertIsLink1578(t, b, "a.link")
	assertNames1578(t, root, "a.link", "b.link")
}

func TestWriteBackupForceRegularFileBehavesAsBefore1578(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "x.backup")
	if err := os.WriteFile(dest, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(dest, true, forceStores); err != nil {
		t.Fatal(err)
	}
	assertHoldsNewBackup1578(t, dest)
	assertNames1578(t, dir, "x.backup")
	if fi, err := os.Lstat(dest); err != nil || fi.Mode()&os.ModeSymlink != 0 || fi.Mode().Perm() != 0o600 {
		t.Errorf("dest after replace: %v, %v; want a regular file, mode 600", fi, err)
	}
}

func TestWriteBackupWithoutForceStillRefusesAnExistingLink1578(t *testing.T) {
	realDir, linkDir := t.TempDir(), t.TempDir()
	real := filepath.Join(realDir, "real.backup")
	link := filepath.Join(linkDir, "dest.backup")
	if err := os.WriteFile(real, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(link, false, forceStores); err == nil {
		t.Fatal("writeBackup without -force returned nil over an existing link")
	}
	assertIsLink1578(t, link, real)
	if got, _ := os.ReadFile(real); string(got) != "old" {
		t.Errorf("real file = %q, want it unchanged", got)
	}
	// A dangling link is an existing name too.
	dangling := filepath.Join(linkDir, "dangling.backup")
	missing := filepath.Join(realDir, "missing.backup")
	if err := os.Symlink(missing, dangling); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(dangling, false, forceStores); err == nil {
		t.Error("writeBackup without -force returned nil over a dangling link")
	}
	if _, err := os.Lstat(missing); err == nil {
		t.Error("the dangling link's target was created without -force")
	}
}
