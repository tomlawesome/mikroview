// SPDX-License-Identifier: AGPL-3.0-only

package persist

// #1684 / #1766: the error and edge branches of the sealed-directory
// collection, the file lock and FileBackend.Save, driven with real files.

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func notADir(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "afile")
	if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

// readOnlyDir returns an existing directory a writer cannot create files in.
func readOnlyDir(t *testing.T) string {
	t.Helper()
	d := filepath.Join(t.TempDir(), "ro")
	if err := os.Mkdir(d, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(d, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(d, 0o700) })
	if f, err := os.Create(filepath.Join(d, "probe")); err == nil {
		_ = f.Close()
		t.Skip("directory permissions are not enforced here")
	}
	return d
}

func TestSealedDirDirIsTheConfiguredDirectory(t *testing.T) {
	c := SealedDirCollection("/some/dir", "s", collectionKey(t))
	if c.Dir() != "/some/dir" {
		t.Errorf("Dir() = %q", c.Dir())
	}
}

func TestSealedDirKeysOfAMissingDirIsEmptyAndOfAFileIsAnError(t *testing.T) {
	ctx := context.Background()
	missing := SealedDirCollection(filepath.Join(t.TempDir(), "none"), "s", collectionKey(t))
	if keys, err := missing.Keys(ctx); err != nil || len(keys) != 0 {
		t.Errorf("missing dir: keys=%v err=%v", keys, err)
	}
	file := SealedDirCollection(notADir(t), "s", collectionKey(t))
	if _, err := file.Keys(ctx); err == nil {
		t.Error("Keys on a path that is a file succeeded")
	}
}

func TestSealedDirLoadErrorBranches(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "s", collectionKey(t))
	if err := c.Put(ctx, "ok", []byte("hello")); err != nil {
		t.Fatal(err)
	}

	// A directory where a record should be is damage, not a crash.
	if err := os.Mkdir(filepath.Join(dir, "adir.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "adir", 100); !errors.Is(err, ErrCorrupt) {
		t.Errorf("directory record: %v, want ErrCorrupt", err)
	}

	// A symlink is refused (O_NOFOLLOW), and is not reported as absent.
	if err := os.Symlink(filepath.Join(dir, "ok.json"), filepath.Join(dir, "link.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "link", 100); err == nil || errors.Is(err, ErrNotFound) {
		t.Errorf("symlink record: %v, want a plain error", err)
	}

	// Within the seal's slack on disk but over the limit once opened.
	if err := c.Put(ctx, "big", []byte(strings.Repeat("a", 50))); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "big", 10); !errors.Is(err, ErrCorrupt) {
		t.Errorf("opened payload over limit: %v, want ErrCorrupt", err)
	}

	// Truncated or empty file does not open.
	raw, err := os.ReadFile(filepath.Join(dir, "ok.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cut.json"), raw[:len(raw)/2], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "cut", 100); !errors.Is(err, ErrCorrupt) {
		t.Errorf("truncated: %v, want ErrCorrupt", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "empty.json"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "empty", 100); !errors.Is(err, ErrCorrupt) {
		t.Errorf("empty: %v, want ErrCorrupt", err)
	}

	// The directory itself being a file: a plain error, not "not found".
	bad := SealedDirCollection(notADir(t), "s", collectionKey(t))
	if _, err := bad.Load(ctx, "ok", 100); err == nil || errors.Is(err, ErrNotFound) {
		t.Errorf("dir is a file: %v", err)
	}
}

func TestSealedDirPutErrorBranches(t *testing.T) {
	ctx := context.Background()
	key := collectionKey(t)

	if err := SealedDirCollection(t.TempDir(), "s", key).Put(ctx, "bad/key", []byte("x")); err == nil {
		t.Error("invalid key accepted")
	}
	// The directory cannot be created under a file.
	under := SealedDirCollection(filepath.Join(notADir(t), "records"), "s", key)
	if err := under.Put(ctx, "k", []byte("x")); err == nil {
		t.Error("Put under a file succeeded")
	}
	// The lock file cannot be created in a read-only directory.
	ro := SealedDirCollection(readOnlyDir(t), "s", key)
	if err := ro.Put(ctx, "k", []byte("x")); err == nil {
		t.Error("Put into a read-only directory succeeded")
	}
}

func TestSealedDirDeleteBranches(t *testing.T) {
	ctx := context.Background()
	key := collectionKey(t)

	if err := SealedDirCollection(t.TempDir(), "s", key).Delete(ctx, "../x"); err == nil {
		t.Error("invalid key accepted")
	}
	missing := SealedDirCollection(filepath.Join(t.TempDir(), "none"), "s", key)
	if err := missing.Delete(ctx, "k"); err != nil {
		t.Errorf("Delete in a missing directory: %v", err)
	}
	if err := missing.Delete(ctx, "k"); err != nil {
		t.Errorf("repeat: %v", err)
	}
	if _, err := os.Stat(missing.Dir()); !os.IsNotExist(err) {
		t.Error("Delete created the directory")
	}

	// Present directory, absent key: nil.
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "s", key)
	if err := c.Put(ctx, "a", []byte("x")); err != nil {
		t.Fatal(err)
	}
	if err := c.Delete(ctx, "nokey"); err != nil {
		t.Errorf("absent key: %v", err)
	}

	// A non-empty directory in the record's place cannot be removed.
	full := filepath.Join(dir, "d.json")
	if err := os.MkdirAll(filepath.Join(full, "inner"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := c.Delete(ctx, "d"); err == nil {
		t.Error("Delete of an unremovable entry succeeded")
	}

	// No lock file can be made in a read-only directory. In its own subtest
	// because readOnlyDir skips when permission bits are not enforced, and a
	// skip in the body of the test would take every check after it with it.
	t.Run("read-only directory", func(t *testing.T) {
		if err := SealedDirCollection(readOnlyDir(t), "s", key).Delete(ctx, "k"); err == nil {
			t.Error("Delete in a read-only directory succeeded")
		}
	})
	// The directory is a file: lock cannot be opened.
	if err := SealedDirCollection(notADir(t), "s", key).Delete(ctx, "k"); err == nil {
		t.Error("Delete with a file as directory succeeded")
	}
}

func TestSealedDirRemoveStaleTempsBranches(t *testing.T) {
	ctx := context.Background()
	key := collectionKey(t)

	if n, err := SealedDirCollection(filepath.Join(t.TempDir(), "none"), "s", key).RemoveStaleTemps(0); n != 0 || err != nil {
		t.Errorf("missing dir: n=%d err=%v", n, err)
	}
	if _, err := SealedDirCollection(notADir(t), "s", key).RemoveStaleTemps(0); err == nil {
		t.Error("file as directory succeeded")
	}
	// Listing works but the lock cannot be created. Subtest, so readOnlyDir's
	// skip cannot swallow the stale-temp checks below it.
	t.Run("read-only directory", func(t *testing.T) {
		if _, err := SealedDirCollection(readOnlyDir(t), "s", key).RemoveStaleTemps(0); err == nil {
			t.Error("read-only directory without a lock file succeeded")
		}
	})

	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "s", key)
	if err := c.Put(ctx, "keep", []byte("x")); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * time.Hour)
	mk := func(name string, mod time.Time) {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte("t"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, mod, mod); err != nil {
			t.Fatal(err)
		}
	}
	mk("keep.json.tmp-old1", old)
	mk("keep.json.tmp-old2", old)
	mk("keep.json.tmp-fresh", time.Now())
	mk("unrelated.txt", old)
	if err := os.Mkdir(filepath.Join(dir, "dir.tmp-1"), 0o700); err != nil {
		t.Fatal(err)
	}

	n, err := c.RemoveStaleTemps(time.Hour)
	if err != nil || n != 2 {
		t.Fatalf("n=%d err=%v, want 2 removed", n, err)
	}
	for _, name := range []string{"keep.json", "keep.json.tmp-fresh", "unrelated.txt", "dir.tmp-1"} {
		if _, err := os.Lstat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s should remain: %v", name, err)
		}
	}
	for _, name := range []string{"keep.json.tmp-old1", "keep.json.tmp-old2"} {
		if _, err := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Errorf("%s should be gone", name)
		}
	}
	if n, err := c.RemoveStaleTemps(time.Hour); n != 0 || err != nil {
		t.Errorf("second run: n=%d err=%v", n, err)
	}

	// A stale temp that cannot be removed is reported, and the rest still go.
	mk("a.json.tmp-x", old)
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chmod(dir, 0o700) }()
	n, err = c.RemoveStaleTemps(time.Hour)
	if _, openErr := os.Create(filepath.Join(dir, "probe")); openErr == nil {
		t.Skip("directory permissions are not enforced here")
	}
	if err == nil || n != 0 {
		t.Errorf("unremovable temp: n=%d err=%v", n, err)
	}
}

func TestSyncDirOfAMissingDirIsAnError(t *testing.T) {
	if err := syncDir(filepath.Join(t.TempDir(), "none")); err == nil {
		t.Error("syncDir of a missing directory succeeded")
	}
	if err := syncDir(t.TempDir()); err != nil {
		t.Errorf("syncDir of a real directory: %v", err)
	}
}

func TestReadDirCappedOfAFileIsAnError(t *testing.T) {
	if _, err := readDirCapped(notADir(t)); err == nil {
		t.Error("readDirCapped of a file succeeded")
	}
	if got, err := readDirCapped(t.TempDir()); err != nil || len(got) != 0 {
		t.Errorf("empty dir: %v %v", got, err)
	}
}

func TestLockFileErrorsAndRelease(t *testing.T) {
	if _, err := lockFile(filepath.Join(t.TempDir(), "none", ".lock")); err == nil {
		t.Error("lock in a missing directory succeeded")
	}
	dir := t.TempDir()
	target := filepath.Join(dir, "target")
	if err := os.WriteFile(target, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "x.lock")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if _, err := lockFile(link); err == nil {
		t.Error("a symlinked lock file was followed")
	}
	// Lock, release, lock again.
	unlock, err := lockFile(filepath.Join(dir, ".lock"))
	if err != nil {
		t.Fatal(err)
	}
	unlock()
	unlock2, err := lockFile(filepath.Join(dir, ".lock"))
	if err != nil {
		t.Fatal(err)
	}
	unlock2()
}

func TestFileBackendSaveErrorBranches(t *testing.T) {
	ctx := context.Background()

	if _, err := NewFileBackend("").Save(ctx, []byte("x"), 0); err == nil {
		t.Error("empty path accepted")
	}
	// Parent is a file: the directory cannot be made.
	if _, err := NewFileBackend(filepath.Join(notADir(t), "sub", "s.json")).Save(ctx, []byte("x"), 0); err == nil {
		t.Error("Save under a file succeeded")
	}
	// Read-only directory: no lock file. Subtest, so readOnlyDir's skip cannot
	// take the directory-store and conflict checks below it with it -- those
	// are the contract this test exists for.
	t.Run("read-only directory", func(t *testing.T) {
		if _, err := NewFileBackend(filepath.Join(readOnlyDir(t), "s.json")).Save(ctx, []byte("x"), 0); err == nil {
			t.Error("Save into a read-only directory succeeded")
		}
	})
	// The store path is a directory: reading it is a real error, not a conflict.
	dpath := filepath.Join(t.TempDir(), "s.json")
	if err := os.Mkdir(dpath, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := NewFileBackend(dpath).Save(ctx, []byte("x"), 0); err == nil || errors.Is(err, ErrConflict) {
		t.Errorf("directory store: %v", err)
	}

	path := filepath.Join(t.TempDir(), "s.json")
	b := NewFileBackend(path)
	if _, err := b.Save(ctx, []byte("x"), 5); !errors.Is(err, ErrConflict) {
		t.Errorf("expect set but no file: %v", err)
	}
	v, err := b.Save(ctx, []byte("one"), 0)
	if err != nil {
		t.Fatalf("first save: %v", err)
	}
	// Against what Load reports, not against contentVersion's current output:
	// the contract is that the version Save hands back is the one a later
	// Load sees, so a change of hash function should not fail this.
	snap, err := b.Load(ctx)
	if err != nil || snap.Version != v || string(snap.Payload) != "one" {
		t.Fatalf("after first save: v=%d snap=%+v err=%v", v, snap, err)
	}

	// Each conflict must also leave the stored bytes alone. A Save that wrote
	// and then reported a conflict would otherwise pass every check here.
	for _, tc := range []struct {
		name   string
		expect int64
	}{
		{"create over existing", 0},
		{"stale version", v + 1},
	} {
		if _, err := b.Save(ctx, []byte("two"), tc.expect); !errors.Is(err, ErrConflict) {
			t.Errorf("%s: %v", tc.name, err)
		}
		if snap, err := b.Load(ctx); err != nil || string(snap.Payload) != "one" || snap.Version != v {
			t.Errorf("%s changed the store: snap=%+v err=%v", tc.name, snap, err)
		}
	}

	v2, err := b.Save(ctx, []byte("two"), v)
	if err != nil {
		t.Errorf("matching version: %v", err)
	}
	if snap, err := b.Load(ctx); err != nil || string(snap.Payload) != "two" || snap.Version != v2 {
		t.Errorf("after matching save: snap=%+v err=%v", snap, err)
	}
}

// contentVersion's own guarantee is that equal bytes give equal versions,
// different bytes give different ones, and none of them is zero -- zero is
// what Save reads as "no file yet". The `v == 0` guard inside it cannot be
// reached from a test (it needs an FNV hash whose low 63 bits are all zero),
// so this does not claim to cover it.
func TestContentVersionIsStableDistinctAndNonZero(t *testing.T) {
	seen := map[int64][]byte{}
	for _, d := range [][]byte{nil, {}, []byte("a"), []byte("b"), []byte("one"), []byte("two")} {
		got := contentVersion(d)
		if got <= 0 {
			t.Errorf("contentVersion(%q) = %d, want positive", d, got)
		}
		if again := contentVersion(d); again != got {
			t.Errorf("contentVersion(%q) is not stable: %d then %d", d, got, again)
		}
		if prev, dup := seen[got]; dup && string(prev) != string(d) {
			t.Errorf("contentVersion(%q) collides with contentVersion(%q)", d, prev)
		}
		seen[got] = d
	}
}
