// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"errors"

	"github.com/tomlawesome/mikroview/internal/api"
	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/settings"
	"github.com/tomlawesome/mikroview/internal/store"
)

// Turning history on takes whatever the ring holds that is no longer on
// disk: an event counts as already kept only if its day's file is still
// there. Each "on disk" check replays every day and counts each event ID.

// offOnRig is a history that has retained two events on two UTC days,
// with the ring holding the same two.
type offOnRig struct {
	cfg  config.Config
	ring *store.Store
	hist *historyRuntime
	ids  []uint64 // every event ID the ring holds, oldest first
	old  time.Time
	new  time.Time
}

func newOffOnRig(t *testing.T) *offOnRig {
	t.Helper()
	cfg := historyConfig(t, true, writeKeyFile(t))
	return newOffOnRigWith(t, cfg, unpersistedSettings(t))
}

func newOffOnRigWith(t *testing.T, cfg config.Config, set *settings.Store) *offOnRig {
	t.Helper()
	ring := store.New(1000, 72*time.Hour)
	hist := newHistoryRuntime(quietLog(), cfg, set, ring)
	t.Cleanup(func() { hist.Close() })
	r := &offOnRig{cfg: cfg, ring: ring, hist: hist, new: time.Now().UTC()}
	r.old = r.new.Add(-26 * time.Hour)
	// Oldest first.
	r.insert(t, r.old, "192.0.2.1")
	r.insert(t, r.new, "192.0.2.2")
	if err := hist.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if n := retainedDayCount(t, historyDirectory(cfg)); n != 2 {
		t.Fatalf("%d day file(s) retained, want 2", n)
	}
	return r
}

// insert puts an event in the ring and, when history is on, on its way to
// disk, as the ingest path does.
func (r *offOnRig) insert(t *testing.T, at time.Time, src string) {
	t.Helper()
	e := r.ring.Insert(historyEvent(at, src))
	r.ids = append(r.ids, e.ID)
	r.hist.Append(e)
}

// arrivesWhileOff is an event that reaches the ring only (history is off).
func (r *offOnRig) arrivesWhileOff(t *testing.T) {
	t.Helper()
	e := r.ring.Insert(historyEvent(time.Now().UTC().Add(-time.Second), "192.0.2.3"))
	r.ids = append(r.ids, e.ID)
}

func (r *offOnRig) dayFile(at time.Time) string {
	return filepath.Join(historyDirectory(r.cfg), "events-"+at.UTC().Format("2006-01-02")+".mvevt")
}

func (r *offOnRig) off(t *testing.T, days int, maxBytes int64) {
	t.Helper()
	if err := r.hist.ApplyHistory(false, days, maxBytes); err != nil {
		t.Fatalf("turning it off: %v", err)
	}
}

func (r *offOnRig) on(t *testing.T, days int, maxBytes int64) {
	t.Helper()
	if err := r.hist.ApplyHistory(true, days, maxBytes); err != nil {
		t.Fatalf("turning it on: %v", err)
	}
	if err := r.hist.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
}

func (r *offOnRig) onDisk(t *testing.T) map[uint64]int {
	t.Helper()
	seen := map[uint64]int{}
	days, err := r.hist.Days()
	if err != nil {
		t.Fatalf("Days: %v", err)
	}
	for _, day := range days {
		if _, err := r.hist.ReplayDay(day, time.Time{}, func(e store.Event) { seen[e.ID]++ }); err != nil {
			t.Fatalf("ReplayDay(%s): %v", day, err)
		}
	}
	return seen
}

// requireRingOnDiskOnce is the check every behaviour here ends on.
func (r *offOnRig) requireRingOnDiskOnce(t *testing.T) {
	t.Helper()
	seen := r.onDisk(t)
	for _, id := range r.ids {
		if seen[id] != 1 {
			t.Errorf("event %d is on disk %d times, want exactly once", id, seen[id])
		}
	}
	for id, n := range seen {
		if n > 1 {
			t.Errorf("event %d is on disk %d times", id, n)
		}
	}
}

func TestHistoryOnAfterOffDeleteAndChangedFiguresPutsTheRingOnDiskOnce(t *testing.T) {
	cases := []struct {
		name  string
		steps [][2]int64 // days, maxBytes applied while off, in order
		on    [2]int64
	}{
		{"days alone", [][2]int64{{7, 1 << 30}}, [2]int64{7, 1 << 30}},
		{"cap alone", [][2]int64{{30, 2 << 30}}, [2]int64{30, 2 << 30}},
		{"several changes in a row", [][2]int64{{14, 1 << 30}, {14, 3 << 30}, {10, 2 << 30}}, [2]int64{10, 2 << 30}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := newOffOnRig(t)
			r.off(t, 30, 1<<30)
			if err := r.hist.DeleteHistoryFiles(); err != nil {
				t.Fatalf("deleting while off: %v", err)
			}
			for _, step := range tc.steps {
				r.off(t, int(step[0]), step[1])
			}
			r.arrivesWhileOff(t)
			r.on(t, int(tc.on[0]), tc.on[1])
			r.requireRingOnDiskOnce(t)
		})
	}
}

// A day file removed by hand while history is off: its events that the ring
// still holds are written again, the surviving day's are not.
func TestHistoryOnAfterADayFileWasRemovedByHandRestoresIt(t *testing.T) {
	for _, which := range []string{"older day", "newer day"} {
		t.Run(which, func(t *testing.T) {
			r := newOffOnRig(t)
			r.off(t, 30, 1<<30)
			gone := r.old
			if which == "newer day" {
				gone = r.new
			}
			if err := os.Remove(r.dayFile(gone)); err != nil {
				t.Fatalf("removing the day file: %v", err)
			}
			r.arrivesWhileOff(t)
			r.on(t, 30, 1<<30)
			r.requireRingOnDiskOnce(t)
		})
	}
}

// Unchanged: files kept, nothing is written twice, whatever figures moved.
func TestHistoryOffThenOnWithFilesKeptWritesNothingTwice(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	r.on(t, 30, 1<<30)
	r.requireRingOnDiskOnce(t)

	r.off(t, 30, 1<<30)
	r.arrivesWhileOff(t)
	r.off(t, 14, 3<<30) // days and cap changed while off, files kept
	r.on(t, 14, 3<<30)
	r.requireRingOnDiskOnce(t)
}

// Changing the figures while off stores them, reports them, leaves history
// off and deletes nothing.
func TestHistoryFigureChangesWhileOffAreStoredAndDeleteNothing(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	r.off(t, 7, 2<<30)

	got := r.hist.HistorySettings()
	if got.Enabled {
		t.Error("history reads on after a change made while off")
	}
	if got.Days != 7 || got.MaxBytes != 2<<30 {
		t.Errorf("figures read %d days / %d bytes, want 7 / %d", got.Days, got.MaxBytes, int64(2<<30))
	}
	if n := retainedDayCount(t, historyDirectory(r.cfg)); n != 2 {
		t.Errorf("%d day file(s) after changing figures while off, want both kept", n)
	}
	if got.Held == nil || got.Held.Days != 2 {
		t.Errorf("held reads %+v, want the 2 days still on disk", got.Held)
	}
}

// The same turn-on sent twice at once: both succeed, each event once.
func TestHistoryTurnOnSentTwiceAtOnceWritesEachEventOnce(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	if err := r.hist.DeleteHistoryFiles(); err != nil {
		t.Fatal(err)
	}
	r.arrivesWhileOff(t)

	var errs [2]error
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			errs[i] = r.hist.ApplyHistory(true, 30, 1<<30)
		}()
	}
	close(start)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("turn-on %d returned %v, want success", i+1, err)
		}
	}
	if err := r.hist.Flush(); err != nil {
		t.Fatal(err)
	}
	r.requireRingOnDiskOnce(t)
}

// A turn-on and a delete at once: either the delete is refused because
// history is on, or it runs first and the ring is then written once.
func TestHistoryTurnOnAndDeleteAtOnceLeaveEveryEventOnDiskOnce(t *testing.T) {
	for round := 1; round <= 5; round++ {
		r := newOffOnRig(t)
		r.off(t, 30, 1<<30)

		var onErr, delErr error
		start := make(chan struct{})
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-start
			onErr = r.hist.ApplyHistory(true, 30, 1<<30)
		}()
		go func() {
			defer wg.Done()
			<-start
			delErr = r.hist.DeleteHistoryFiles()
		}()
		close(start)
		wg.Wait()

		if onErr != nil {
			t.Fatalf("round %d: turn-on returned %v", round, onErr)
		}
		if delErr != nil && !errors.Is(delErr, api.ErrHistoryOn) {
			t.Fatalf("round %d: delete returned %v, want nil or api.ErrHistoryOn", round, delErr)
		}
		if err := r.hist.Flush(); err != nil {
			t.Fatal(err)
		}
		if !r.hist.HistorySettings().Enabled {
			t.Fatalf("round %d: history is not on", round)
		}
		r.requireRingOnDiskOnce(t)
	}
}

// makeUnlistable puts a plain file where dir was, until the returned
// function is called or the test ends. Unlike removing permissions, that
// stops root too.
func makeUnlistable(t *testing.T, dir string) (restore func()) {
	t.Helper()
	aside := dir + ".aside"
	if err := os.Rename(dir, aside); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var once sync.Once
	restore = func() {
		once.Do(func() {
			if err := os.Remove(dir); err != nil {
				t.Errorf("restoring %s: %v", dir, err)
			}
			if err := os.Rename(aside, dir); err != nil {
				t.Errorf("restoring %s: %v", dir, err)
			}
		})
	}
	t.Cleanup(restore)
	return restore
}

// If the directory cannot be listed when there is a mark to check, turning
// on returns an error and history stays off. It does not guess.
func TestHistoryTurnOnWithAnUnlistableDirectoryFailsAndStaysOff(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30) // the mark is left

	restore := makeUnlistable(t, historyDirectory(r.cfg))
	err := r.hist.ApplyHistory(true, 30, 1<<30)
	if err == nil {
		t.Fatal("turning on with a directory that cannot be listed returned no error")
	}
	// A plain file also stops the store being opened, so the error has to
	// be the listing's: that is what says the mark was checked first.
	if !strings.Contains(err.Error(), "retention: listing") {
		t.Errorf("turning on returned %q, want the failure to list the directory", err)
	}
	if r.hist.HistorySettings().Enabled {
		t.Error("history reads on after a turn-on that failed")
	}

	// Once the fault is gone, the same request works.
	restore()
	r.on(t, 30, 1<<30)
	r.requireRingOnDiskOnce(t)
}

// A turn-on that fails leaves the stored history setting as it was, in
// memory and on disk, and history off.
func TestHistoryTurnOnThatFailsLeavesTheStoredSettingAsItWas(t *testing.T) {
	cases := []struct {
		name string
		// deleted clears the mark, so there is nothing to list and the
		// failure is the store that cannot be opened.
		deleted bool
		wantErr string
	}{
		{"the directory cannot be listed", false, "retention: listing"},
		{"the store cannot be opened", true, "retention: creating"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := historyConfig(t, true, writeKeyFile(t))
			path := historyDirectory(cfg) + ".settings.json"
			cfg.Store.SettingsStorePath = path
			set, err := settings.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			r := newOffOnRigWith(t, cfg, set)
			r.off(t, 30, 1<<30) // leaves a mark to check, and a stored "off"
			if tc.deleted {
				if err := r.hist.DeleteHistoryFiles(); err != nil {
					t.Fatal(err)
				}
			}
			prev, ok := set.History()
			if !ok || prev.Enabled {
				t.Fatalf("stored setting after turning off = (%+v, %v), want an off setting", prev, ok)
			}
			r.arrivesWhileOff(t)

			restore := makeUnlistable(t, historyDirectory(cfg))
			err = r.hist.ApplyHistory(true, 7, 2<<30)
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("turning on returned %v, want an error holding %q", err, tc.wantErr)
			}
			got := r.hist.HistorySettings()
			if got.Enabled {
				t.Error("history reads on after a turn-on that failed")
			}
			if got.Days != prev.Days || got.MaxBytes != prev.MaxBytes {
				t.Errorf("figures read %d days / %d bytes after a turn-on that failed, want %d / %d",
					got.Days, got.MaxBytes, prev.Days, prev.MaxBytes)
			}
			if got, ok := set.History(); !ok || got != prev {
				t.Errorf("stored setting in memory = (%+v, %v), want the previous %+v", got, ok, prev)
			}
			again, err := settings.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if got, ok := again.History(); !ok || got != prev {
				t.Errorf("stored setting re-read from the backend = (%+v, %v), want the previous %+v", got, ok, prev)
			}

			// With the fault gone the same request works, and the ring
			// lands once.
			restore()
			r.on(t, 7, 2<<30)
			if !r.hist.HistorySettings().Enabled {
				t.Fatal("history is not on after the retry")
			}
			r.requireRingOnDiskOnce(t)
		})
	}
}

// A turn-on whose setting cannot be saved leaves history off and nothing on
// disk, although the store had been opened by then.
func TestHistoryTurnOnThatCannotBeSavedStaysOff(t *testing.T) {
	cfg := historyConfig(t, true, writeKeyFile(t))
	blocked := filepath.Join(t.TempDir(), "settings")
	if err := os.Mkdir(blocked, 0o700); err != nil {
		t.Fatal(err)
	}
	set, err := settings.Open(filepath.Join(blocked, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	r := newOffOnRigWith(t, cfg, set)
	r.off(t, 30, 1<<30)
	if err := r.hist.DeleteHistoryFiles(); err != nil {
		t.Fatal(err)
	}

	restore := makeUnlistable(t, blocked)
	if err := r.hist.ApplyHistory(true, 7, 2<<30); err == nil {
		t.Fatal("turning on reported success although the setting could not be saved")
	}
	if got := r.hist.HistorySettings(); got.Enabled || got.Days != 30 {
		t.Errorf("state after a turn-on that could not be saved = %+v, want off at 30 days", got)
	}
	r.insert(t, time.Now().UTC(), "192.0.2.4") // must not reach a store
	if n := retainedDayCount(t, historyDirectory(cfg)); n != 0 {
		t.Errorf("%d day file(s) written by a turn-on that could not be saved, want none", n)
	}

	restore()
	r.on(t, 7, 2<<30)
	r.requireRingOnDiskOnce(t)
}
