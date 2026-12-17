// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/retention"
)

// A delete that fails part way, and what turning history on does after it.
// These need the purge function the history control calls to be replaceable
// (historyRuntime.purge, func(dir string) error): one undeletable file among
// deletable ones cannot be made without root.

var errPurgeFailed = errors.New("remove failed")

// purgeRemovingOnly removes the one day file for gone, and
// fails: a delete that went part way.
func (r *offOnRig) purgeRemovingOnly(t *testing.T, gone time.Time) func(string) error {
	t.Helper()
	return func(dir string) error {
		if want := historyDirectory(r.cfg); dir != want {
			t.Errorf("the delete was pointed at %s, want the history directory %s", dir, want)
		}
		if err := os.Remove(r.dayFile(gone)); err != nil {
			t.Errorf("removing %s: %v", r.dayFile(gone), err)
		}
		return errPurgeFailed
	}
}

func TestHistoryTurnOnAfterAPartialDeleteRestoresWhatIsGone(t *testing.T) {
	for _, which := range []string{"older day", "newer day"} {
		t.Run(which, func(t *testing.T) {
			r := newOffOnRig(t)
			r.off(t, 30, 1<<30)
			gone := r.old
			if which == "newer day" {
				gone = r.new
			}
			r.hist.purge = r.purgeRemovingOnly(t, gone)

			err := r.hist.DeleteHistoryFiles()
			if !errors.Is(err, errPurgeFailed) {
				t.Fatalf("DeleteHistoryFiles = %v, want an error wrapping the purge failure", err)
			}
			if n := retainedDayCount(t, historyDirectory(r.cfg)); n != 1 {
				t.Fatalf("%d day file(s) left after the partial delete, want 1", n)
			}
			r.arrivesWhileOff(t)
			r.on(t, 30, 1<<30)
			r.requireRingOnDiskOnce(t)
		})
	}
}

func TestHistoryTurnOnAfterAPartialDeleteAndChangedFiguresRestoresWhatIsGone(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	r.hist.purge = r.purgeRemovingOnly(t, r.old)
	if err := r.hist.DeleteHistoryFiles(); !errors.Is(err, errPurgeFailed) {
		t.Fatalf("DeleteHistoryFiles = %v, want an error wrapping the purge failure", err)
	}
	r.off(t, 10, 2<<30) // days and cap changed between the failed delete and turning on
	r.arrivesWhileOff(t)
	r.on(t, 10, 2<<30)
	r.requireRingOnDiskOnce(t)
}

// A delete that fails without removing anything, then on: nothing is
// written twice.
func TestHistoryTurnOnAfterADeleteThatRemovedNothingWritesNothingTwice(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	r.hist.purge = func(string) error { return errPurgeFailed }
	if err := r.hist.DeleteHistoryFiles(); !errors.Is(err, errPurgeFailed) {
		t.Fatalf("DeleteHistoryFiles = %v, want an error wrapping the purge failure", err)
	}
	if n := retainedDayCount(t, historyDirectory(r.cfg)); n != 2 {
		t.Fatalf("%d day file(s) left, want both", n)
	}
	r.arrivesWhileOff(t)
	r.on(t, 30, 1<<30)
	r.requireRingOnDiskOnce(t)
}

// A second delete that works after a failed one, then on: the whole ring is
// on disk once.
func TestHistoryTurnOnAfterAFailedThenSuccessfulDeleteWritesTheWholeRingOnce(t *testing.T) {
	r := newOffOnRig(t)
	r.off(t, 30, 1<<30)
	r.hist.purge = r.purgeRemovingOnly(t, r.old)
	if err := r.hist.DeleteHistoryFiles(); !errors.Is(err, errPurgeFailed) {
		t.Fatalf("DeleteHistoryFiles = %v, want an error wrapping the purge failure", err)
	}

	r.hist.purge = retention.PurgeDir
	if err := r.hist.DeleteHistoryFiles(); err != nil {
		t.Fatalf("the second delete: %v", err)
	}
	if n := retainedDayCount(t, historyDirectory(r.cfg)); n != 0 {
		t.Fatalf("%d day file(s) left after a delete that worked", n)
	}
	r.arrivesWhileOff(t)
	r.on(t, 30, 1<<30)
	r.requireRingOnDiskOnce(t)
}
