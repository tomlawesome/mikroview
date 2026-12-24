// SPDX-License-Identifier: AGPL-3.0-only

// Package atomicfile replaces a file's contents crash-safely. It is the
// one copy of the temp-file, chmod, write, fsync, close, rename,
// fsync-directory sequence (#1511), and a leaf: every package that
// writes a file imports it, so it imports nothing of the module's own.
package atomicfile

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

// staleTempAge is how old a leftover temp file must be before WriteFile
// removes it; a younger one may belong to another writer still at work.
const staleTempAge = time.Hour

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
//
// Temp files an earlier crash left for this same path are removed first,
// once they are older than staleTempAge (#1578).
func WriteFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	// #nosec G703 -- the path is this deployment's own configured store path, never file contents; gosec only reaches it through AdoptFile's os.ReadFile payload passed to Save.
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	removeStaleTemps(dir, filepath.Base(path))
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

// removeStaleTemps removes the temp files of base, in dir, that a crash
// left behind (#1578). Best effort: a failure here never fails the write.
// It runs before the write, so leftovers that filled the disk make room.
//
// The folder is listed rather than globbed, because base may hold glob
// characters. Names are read in batches and only a match is stat'ed: the
// cost is about 0.15 ms for a folder of 300 files, against the two fsyncs
// every write already waits for.
func removeStaleTemps(dir, base string) {
	// #nosec G304 G703 -- the folder of this deployment's own configured store path.
	d, err := os.Open(dir)
	if err != nil {
		return
	}
	defer func() { _ = d.Close() }() // read-only handle: a close error loses nothing
	var found []string
	for {
		names, err := d.Readdirnames(256)
		for _, name := range names {
			if isTempName(name, base) {
				found = append(found, filepath.Join(dir, name))
			}
		}
		if err != nil || len(names) == 0 {
			break
		}
	}
	for _, p := range found {
		// Lstat, so a symlink or a folder with such a name is left alone.
		fi, err := os.Lstat(p)
		if err != nil || !fi.Mode().IsRegular() || time.Since(fi.ModTime()) <= staleTempAge {
			continue
		}
		// #nosec G703 -- a name listed in this deployment's own store folder and matched by isTempName.
		_ = os.Remove(p)
	}
}

// isTempName reports whether name is exactly what os.CreateTemp makes of
// WriteFile's pattern for base: base, ".tmp-", then digits only.
func isTempName(name, base string) bool {
	digits, ok := strings.CutPrefix(name, base+".tmp-")
	return ok && digits != "" && strings.Trim(digits, "0123456789") == ""
}
