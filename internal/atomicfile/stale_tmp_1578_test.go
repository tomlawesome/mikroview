// SPDX-License-Identifier: AGPL-3.0-only

package atomicfile

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// #1578 (O1-R1): a crash can leave "<base>.tmp-<digits>" beside the
// target for ever. A WriteFile for that target removes such leftovers
// older than one hour in the target's own directory, and touches nothing
// else. File ages are set with os.Chtimes, never by waiting.

func seedTemp1578(t *testing.T, path string, age time.Duration) {
	t.Helper()
	if err := os.WriteFile(path, []byte("leftover"), 0o600); err != nil {
		t.Fatal(err)
	}
	when := time.Now().Add(-age)
	if err := os.Chtimes(path, when, when); err != nil {
		t.Fatal(err)
	}
}

func exists1578(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func TestWriteFileRemovesStaleTempLeftovers1578(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "store.json")
	stale := []string{"store.json.tmp-123456", "store.json.tmp-7", "store.json.tmp-0099"}
	for _, n := range stale {
		seedTemp1578(t, filepath.Join(dir, n), 2*time.Hour)
	}
	if err := WriteFile(target, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	mustRead(t, target, "new")
	for _, n := range stale {
		if exists1578(filepath.Join(dir, n)) {
			t.Errorf("%s is two hours old and was left beside the target", n)
		}
	}
	onlyEntries(t, dir, "store.json")
}

func TestWriteFileKeepsYoungTempLeftovers1578(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "store.json")
	young := filepath.Join(dir, "store.json.tmp-555")
	seedTemp1578(t, young, 10*time.Minute)
	if err := WriteFile(target, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !exists1578(young) {
		t.Error("a ten-minute-old temp file was removed; another writer may be using it")
	}
}

func TestWriteFileKeepsOtherTargetsAndLookalikes1578(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "store.json")
	// A stale one proves the clean-up ran at all, so the keeps below are
	// a decision and not an absence of the feature.
	seedTemp1578(t, filepath.Join(dir, "store.json.tmp-1"), 3*time.Hour)
	keep := []string{
		"other.json.tmp-42",     // another target's leftover
		"store.json.tmp-old",    // not digits
		"store.json.tmp-12.bak", // digits then more
		"store.json.tmp-",       // no digits
		"xstore.json.tmp-9",     // different base
		"store.json.bak",        // unrelated
	}
	for _, n := range keep {
		seedTemp1578(t, filepath.Join(dir, n), 3*time.Hour)
	}
	if err := WriteFile(target, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	if exists1578(filepath.Join(dir, "store.json.tmp-1")) {
		t.Error("the stale leftover for this target was not removed")
	}
	for _, n := range keep {
		if !exists1578(filepath.Join(dir, n)) {
			t.Errorf("%s was removed but is not this target's temp file", n)
		}
	}
}

func TestWriteFileKeepsStaleDirectoryNamedLikeTemp1578(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "store.json")
	seedTemp1578(t, filepath.Join(dir, "store.json.tmp-1"), 3*time.Hour)
	d := filepath.Join(dir, "store.json.tmp-2")
	if err := os.Mkdir(d, 0o700); err != nil {
		t.Fatal(err)
	}
	inner := filepath.Join(d, "inner")
	if err := os.WriteFile(inner, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-3 * time.Hour)
	if err := os.Chtimes(d, old, old); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(target, []byte("new"), 0o600); err != nil {
		t.Fatalf("a directory that looks like a temp file made the write fail: %v", err)
	}
	if exists1578(filepath.Join(dir, "store.json.tmp-1")) {
		t.Error("the stale leftover file was not removed")
	}
	if !exists1578(inner) {
		t.Error("a directory named like a temp file was removed")
	}
}

func TestWriteFileNeverFollowsStaleTempSymlink1578(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	outside := filepath.Join(root, "outside.txt")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	seedTemp1578(t, outside, 5*time.Hour)
	seedTemp1578(t, filepath.Join(dir, "store.json.tmp-1"), 3*time.Hour)
	if err := os.Symlink(outside, filepath.Join(dir, "store.json.tmp-2")); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(filepath.Join(dir, "store.json"), []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	if exists1578(filepath.Join(dir, "store.json.tmp-1")) {
		t.Error("the stale leftover file was not removed")
	}
	mustRead(t, outside, "leftover")
}

func TestWriteFileOnlyCleansTargetsOwnDirectory1578(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "sub")
	if err := os.Mkdir(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	seedTemp1578(t, filepath.Join(root, "store.json.tmp-1"), 3*time.Hour)
	seedTemp1578(t, filepath.Join(sub, "store.json.tmp-1"), 3*time.Hour)
	if err := WriteFile(filepath.Join(root, "store.json"), []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	if exists1578(filepath.Join(root, "store.json.tmp-1")) {
		t.Error("the stale leftover in the target's directory was not removed")
	}
	if !exists1578(filepath.Join(sub, "store.json.tmp-1")) {
		t.Error("a leftover in a subdirectory was removed")
	}
}
