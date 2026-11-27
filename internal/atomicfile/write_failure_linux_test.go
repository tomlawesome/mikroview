// SPDX-License-Identifier: AGPL-3.0-only

package atomicfile

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// failWrites makes every write of data to a regular file fail with EFBIG
// until the returned function is called, by lowering RLIMIT_FSIZE to 0
// (the Go runtime does not die on the SIGXFSZ that comes with it). This
// causes a real write failure after the temp file exists, from outside,
// with no hook in the code under test. The window is kept as narrow as
// the call itself: nothing may log to a file while it is open.
func failWrites(t *testing.T) (restore func()) {
	t.Helper()
	var old syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_FSIZE, &old); err != nil {
		t.Skipf("cannot read RLIMIT_FSIZE: %v", err)
	}
	if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &syscall.Rlimit{Cur: 0, Max: old.Max}); err != nil {
		t.Skipf("cannot lower RLIMIT_FSIZE: %v", err)
	}
	restored := false
	restore = func() {
		if !restored {
			restored = true
			_ = syscall.Setrlimit(syscall.RLIMIT_FSIZE, &old)
		}
	}
	t.Cleanup(restore)
	return restore
}

// The injected write failure: the old contents survive, the call reports
// the error, and the half-written temp file is gone.
func TestWriteFileFailedWriteKeepsOldContentsAndLeavesNoTempFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")
	if err := os.WriteFile(path, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}

	restore := failWrites(t)
	err := WriteFile(path, []byte("new contents"), 0o600)
	restore()

	if err == nil {
		t.Fatal("WriteFile returned nil although the write failed")
	}
	mustRead(t, path, "old")
	onlyEntries(t, dir, "doc.json")
}

func TestWriteFileFailedWriteCreatesNothing(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")

	restore := failWrites(t)
	err := WriteFile(path, []byte("new contents"), 0o600)
	restore()

	if err == nil {
		t.Fatal("WriteFile returned nil although the write failed")
	}
	onlyEntries(t, dir)
}
