// SPDX-License-Identifier: AGPL-3.0-only

package atomicfile

import (
	"os"
	"path/filepath"
	"testing"
)

// onlyEntries fails the test unless dir holds exactly the named entries:
// the way to see that no ".tmp-*" file was left behind.
func onlyEntries(t *testing.T, dir string, want ...string) {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range ents {
		got = append(got, e.Name())
	}
	if len(got) != len(want) {
		t.Fatalf("directory holds %v, want exactly %v (a temp file was left behind)", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("directory holds %v, want exactly %v (a temp file was left behind)", got, want)
		}
	}
}

func mustRead(t *testing.T, path, want string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != want {
		t.Fatalf("%s holds %q, want %q", path, b, want)
	}
}

func TestWriteFileReplacesExistingContents(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")
	if err := os.WriteFile(path, []byte("old contents that are longer"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(path, []byte("new"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	mustRead(t, path, "new")
	onlyEntries(t, dir, "doc.json")
}

func TestWriteFileCreatesMissingFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "fresh.json")
	if err := WriteFile(path, []byte("hello"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	mustRead(t, path, "hello")
	onlyEntries(t, dir, "fresh.json")
}

func TestWriteFileLeavesNoTempFileAfterSuccess(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")
	for i := 0; i < 3; i++ {
		if err := WriteFile(path, []byte("payload"), 0o600); err != nil {
			t.Fatalf("WriteFile #%d: %v", i, err)
		}
		onlyEntries(t, dir, "doc.json")
	}
}

// The mode is exactly perm, not perm filtered by the umask, whether the
// file is new or replaces one that had a different mode.
func TestWriteFileAppliesPermission(t *testing.T) {
	for _, perm := range []os.FileMode{0o600, 0o640, 0o644} {
		t.Run("new/"+perm.String(), func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "doc")
			if err := WriteFile(path, []byte("x"), perm); err != nil {
				t.Fatal(err)
			}
			assertMode(t, path, perm)
		})
		t.Run("replacing/"+perm.String(), func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "doc")
			if err := os.WriteFile(path, []byte("old"), 0o666); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(path, 0o666); err != nil {
				t.Fatal(err)
			}
			if err := WriteFile(path, []byte("x"), perm); err != nil {
				t.Fatal(err)
			}
			assertMode(t, path, perm)
		})
	}
}

func assertMode(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != want {
		t.Errorf("mode = %v, want %v", got, want)
	}
}

// A failure after the temp file exists (the rename cannot replace a
// directory) must remove the temp file and report the error.
func TestWriteFileFailedRenameLeavesNoTempFile(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "doc.json")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(target, []byte("payload"), 0o600); err == nil {
		t.Fatal("WriteFile over a directory returned nil")
	}
	onlyEntries(t, dir, "doc.json")
	if info, err := os.Stat(target); err != nil || !info.IsDir() {
		t.Errorf("the target was disturbed: %v %v", info, err)
	}
}

// A directory the process cannot write into: the call fails and the old
// file is untouched, with nothing else created.
func TestWriteFileUnwritableDirectoryKeepsOldContents(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("running as root: directory permissions do not stop root, so the failure cannot be caused")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")
	if err := os.WriteFile(path, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })

	if err := WriteFile(path, []byte("new"), 0o600); err == nil {
		t.Fatal("WriteFile into a read-only directory returned nil")
	}
	mustRead(t, path, "old")
	onlyEntries(t, dir, "doc.json")
}
