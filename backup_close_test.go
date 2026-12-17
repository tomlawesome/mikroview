// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/backup"
	"github.com/tomlawesome/mikroview/internal/engine"
)

// #1483: the backup file's Sync and Close errors must be checked before
// -backup reports success.
//
// SEAM THE BUILDER MUST ADD (package main, backup_cli.go): an interface
//
//	type backupFile interface { io.Writer; Sync() error; Close() error }
//
// and a package var
//
//	var openBackupFile = func(name string, flag int, perm os.FileMode) (backupFile, error) { return os.OpenFile(name, flag, perm) }
//
// that writeBackup uses in place of os.OpenFile.
type failingBackupFile struct {
	*os.File
	syncErr, closeErr error
}

func (f *failingBackupFile) Sync() error {
	_ = f.File.Sync()
	return f.syncErr
}

func (f *failingBackupFile) Close() error {
	_ = f.File.Close()
	return f.closeErr
}

var _ io.Writer = (*failingBackupFile)(nil)

func injectBackupFile(t *testing.T, syncErr, closeErr error) {
	t.Helper()
	orig := openBackupFile
	t.Cleanup(func() { openBackupFile = orig })
	openBackupFile = func(name string, flag int, perm os.FileMode) (backupFile, error) {
		f, err := os.OpenFile(name, flag, perm)
		if err != nil {
			return nil, err
		}
		return &failingBackupFile{File: f, syncErr: syncErr, closeErr: closeErr}, nil
	}
}

func TestWriteBackupReturnsCloseAndSyncErrors(t *testing.T) {
	for name, tc := range map[string]struct{ syncErr, closeErr error }{
		"close": {nil, errors.New("close failed: disk full")},
		"sync":  {errors.New("sync failed: I/O error"), nil},
	} {
		t.Run(name, func(t *testing.T) {
			injectBackupFile(t, tc.syncErr, tc.closeErr)
			dest := filepath.Join(t.TempDir(), "x.backup")
			err := writeBackup(dest, true, map[string][]byte{"auth": []byte(`{"users":[]}`)})
			if err == nil {
				t.Fatal("writeBackup returned nil although sync/close failed")
			}
			want := tc.syncErr
			if want == nil {
				want = tc.closeErr
			}
			if !errors.Is(err, want) && !strings.Contains(err.Error(), want.Error()) {
				t.Fatalf("writeBackup error = %v, want it to carry %v", err, want)
			}
		})
	}
}

func TestRunBackupFailsAndDoesNotReportSuccessWhenCloseFails(t *testing.T) {
	srcDir := t.TempDir()
	definitionsPath := filepath.Join(srcDir, "definitions.json")
	defs, err := engine.OpenDefinitionsStore(definitionsPath)
	if err != nil {
		t.Fatalf("OpenDefinitionsStore: %v", err)
	}
	if err := engine.SeedShippedDefinitions(defs, engine.DefaultDetectorSettings(), engine.DefaultShippedDefaults()); err != nil {
		t.Fatalf("SeedShippedDefinitions: %v", err)
	}
	if err := defs.Flush(context.Background()); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_ENGINE_DEFINITIONS_STORE_PATH", definitionsPath)

	injectBackupFile(t, nil, errors.New("close failed: disk full"))

	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	origStdout := os.Stdout
	os.Stdout = w
	code := runBackup([]string{filepath.Join(srcDir, "mikroview.backup"), "--force"})
	os.Stdout = origStdout
	_ = w.Close()
	out, _ := io.ReadAll(r)

	if code == 0 {
		t.Fatal("runBackup = 0, want non-zero when the backup file's close fails")
	}
	if strings.Contains(string(out), "Treat it exactly") {
		t.Fatalf("runBackup printed its success notice despite the failure: %q", out)
	}
}

// writeErrBackupFile fails every Write, to cover the write-failure path.
type writeErrBackupFile struct {
	*os.File
	writeErr error
}

func (f *writeErrBackupFile) Write([]byte) (int, error) { return 0, f.writeErr }

func TestWriteBackupFreshPathLeavesNoFileOnFailure(t *testing.T) {
	stores := map[string][]byte{"auth": []byte(`{"users":[]}`)}
	for name, inject := range map[string]func(t *testing.T){
		"sync":  func(t *testing.T) { injectBackupFile(t, errors.New("sync failed"), nil) },
		"close": func(t *testing.T) { injectBackupFile(t, nil, errors.New("close failed")) },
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
	} {
		t.Run(name, func(t *testing.T) {
			inject(t)
			dest := filepath.Join(t.TempDir(), "x.backup")
			if err := writeBackup(dest, true, stores); err == nil {
				t.Fatal("writeBackup returned nil")
			}
			if _, err := os.Stat(dest); !os.IsNotExist(err) {
				t.Fatalf("partial backup still present after failure (stat err = %v)", err)
			}
		})
	}
}

func TestWriteBackupForceKeepsPreexistingFileOnCloseFailure(t *testing.T) {
	injectBackupFile(t, nil, errors.New("close failed"))
	dest := filepath.Join(t.TempDir(), "x.backup")
	if err := os.WriteFile(dest, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := writeBackup(dest, true, map[string][]byte{"auth": []byte(`{"users":[]}`)})
	if err == nil {
		t.Fatal("writeBackup returned nil although close failed")
	}
	if _, serr := os.Stat(dest); serr != nil {
		t.Fatalf("pre-existing file was deleted: %v", serr)
	}
	// #1488: the earlier backup must be byte-for-byte unchanged.
	if got, rerr := os.ReadFile(dest); rerr != nil || string(got) != "old" {
		t.Fatalf("pre-existing file changed: %q, %v", got, rerr)
	}
}

func TestWriteBackupDoesNotClaimRemovalWhenRemoveFails(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	dir := t.TempDir()
	dest := filepath.Join(dir, "x.backup")
	orig := openBackupFile
	t.Cleanup(func() {
		_ = os.Chmod(dir, 0o700)
		openBackupFile = orig
	})
	openBackupFile = func(n string, flag int, perm os.FileMode) (backupFile, error) {
		f, err := os.OpenFile(n, flag, perm)
		if err != nil {
			return nil, err
		}
		// Once the file exists, make the directory read-only so os.Remove fails.
		if err := os.Chmod(dir, 0o500); err != nil {
			t.Fatal(err)
		}
		return &failingBackupFile{File: f, closeErr: errors.New("close failed")}, nil
	}
	err := writeBackup(dest, true, map[string][]byte{"auth": []byte(`{"users":[]}`)})
	if err == nil {
		t.Fatal("writeBackup returned nil")
	}
	_ = os.Chmod(dir, 0o700)
	if _, serr := os.Stat(dest); serr != nil {
		t.Skipf("remove unexpectedly succeeded; cannot test: %v", serr)
	}
	if strings.Contains(err.Error(), "has been removed") {
		t.Fatalf("error claims removal although the file remains: %v", err)
	}
}

// #1488: -force replaces the earlier backup only once the new one is
// complete (write temp, fsync, close, rename).

var forceStores = map[string][]byte{"auth": []byte(`{"users":[]}`)}

// assertOnlyTempBesides fails if the directory holds anything other than
// dest and files clearly named as temporary.
func assertOnlyTempBesides(t *testing.T, dir, dest string, allowTemp bool) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if filepath.Join(dir, e.Name()) == dest {
			continue
		}
		n := strings.ToLower(e.Name())
		if allowTemp && (strings.Contains(n, "tmp") || strings.Contains(n, "temp")) {
			continue
		}
		t.Errorf("unexpected file left in the directory: %s", e.Name())
	}
}

func TestWriteBackupForceKeepsEarlierBytesOnEveryFailure(t *testing.T) {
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
			dir := t.TempDir()
			dest := filepath.Join(dir, "x.backup")
			old := []byte("earlier backup bytes, longer than nothing")
			if err := os.WriteFile(dest, old, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := writeBackup(dest, true, forceStores); err == nil {
				t.Fatal("writeBackup returned nil although the write failed")
			}
			got, err := os.ReadFile(dest)
			if err != nil {
				t.Fatalf("earlier backup gone: %v", err)
			}
			if string(got) != string(old) {
				t.Fatalf("earlier backup changed: got %q, want %q", got, old)
			}
			assertOnlyTempBesides(t, dir, dest, false)
		})
	}
}

func TestWriteBackupForceSuccessReplacesAtomicallyWithMode0600(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "x.backup")
	if err := os.WriteFile(dest, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dest, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeBackup(dest, true, forceStores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}
	got, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	env, rerr := backup.Read(bytes.NewReader(got))
	if rerr != nil {
		t.Fatalf("target does not hold a readable new backup: %v", rerr)
	}
	if _, ok := env.Stores["auth"]; !ok {
		t.Fatalf("new backup lacks the auth store: %+v", env)
	}
	fi, err := os.Stat(dest)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o, want 600", fi.Mode().Perm())
	}
	assertOnlyTempBesides(t, dir, dest, false)
}

func TestWriteBackupWithoutForceRefusesExistingFileUnchanged(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "x.backup")
	if err := os.WriteFile(dest, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := writeBackup(dest, false, forceStores)
	if err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("error = %v, want refusal naming that the file already exists", err)
	}
	if got, _ := os.ReadFile(dest); string(got) != "old" {
		t.Fatalf("file changed: %q", got)
	}
	assertOnlyTempBesides(t, dir, dest, false)
}
