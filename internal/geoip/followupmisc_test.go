// SPDX-License-Identifier: AGPL-3.0-only

package geoip

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// #1547 A4-R4: a killed download leaves ".geoip-<id>-*" in the cache
// directory; startup removes ones older than a day. No network: New does
// none, and nothing here calls Run.
func TestFollowupMiscStartupSweepsStaleDownloadTemps(t *testing.T) {
	dir := t.TempDir()
	cache := filepath.Join(dir, "geoip")
	if err := os.MkdirAll(cache, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour)
	stale := filepath.Join(cache, ".geoip-dbip-1234567")
	fresh := filepath.Join(cache, ".geoip-dbip-7654321")
	other := filepath.Join(cache, "notes.txt")
	for _, p := range []string{stale, fresh, other} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{stale, other} {
		if err := os.Chtimes(p, old, old); err != nil {
			t.Fatal(err)
		}
	}

	m := New(Options{CacheDir: cache, Log: nil})
	t.Cleanup(m.Close)

	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Errorf("stale temp %s survived startup (stat err = %v)", stale, err)
	}
	// Guards, pass today: a young temp may be a download in flight in
	// another process, and unrelated files are never ours to delete.
	if _, err := os.Stat(fresh); err != nil {
		t.Errorf("fresh temp was removed: %v", err)
	}
	if _, err := os.Stat(other); err != nil {
		t.Errorf("unrelated file was removed: %v", err)
	}
}
