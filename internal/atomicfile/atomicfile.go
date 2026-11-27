// SPDX-License-Identifier: AGPL-3.0-only

// Package atomicfile replaces a file's contents crash-safely. It is the
// one copy of the temp-file, chmod, write, fsync, close, rename,
// fsync-directory sequence (#1511), and a leaf: every package that
// writes a file imports it, so it imports nothing of the module's own.
package atomicfile

import (
	"os"
	"path/filepath"
)

// WriteFile replaces path's contents crash-safely: a temp file is
// written in path's own directory, chmodded to exactly perm (not
// filtered by the umask), fsynced, renamed over path, and the directory
// is fsynced after the rename. The rename is atomic in ordering, not
// durability: without the file sync a crash can publish the new name
// over blocks still in page cache, and without the directory sync the
// rename itself can be lost. The temp file gets a unique name
// (CreateTemp's O_EXCL), not a fixed one, so two writers cannot publish
// a byte mixture of their payloads. On every failure the temp file is
// removed and path is left as it was.
func WriteFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	cleanup := func() {
		_ = f.Close()
		// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
		_ = os.Remove(tmp)
	}
	if err := f.Chmod(perm); err != nil {
		cleanup()
		return err
	}
	if _, err := f.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return err
	}
	// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
	if d, err := os.Open(dir); err == nil {
		// Best effort: some filesystems refuse to sync a directory, and
		// a failure here costs durability of the rename, not
		// correctness of the bytes.
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}
