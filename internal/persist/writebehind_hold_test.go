// SPDX-License-Identifier: AGPL-3.0-only

package persist

import (
	"context"
	"errors"
	"testing"
	"time"
)

// #1705: Hold/Release pause a store's saves without dropping changes, for
// the ordered-write pattern the verdict handlers use.

// holdQuiet is how long a test waits to see that a held store does not
// save: many times the MinInterval these tests use.
const holdQuiet = 150 * time.Millisecond

func openHoldTest(t *testing.T) (*WriteBehind, *countingBackend) {
	t.Helper()
	b := newCountingBackend()
	w, _, err := OpenWriteBehind(context.Background(), b, "test store", WriteBehindOptions{MinInterval: 5 * time.Millisecond}, func([]byte) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close(context.Background()) })
	return w, b
}

func savesOf(b *countingBackend) int {
	saves, _, _, _ := b.stats()
	return saves
}

func savedPayload(b *countingBackend) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return string(b.payload)
}

func TestWriteBehindHeldStoreDoesNotSaveInTheBackground(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.MarkDirty([]byte("one"))
	w.MarkDirty([]byte("two"))
	time.Sleep(holdQuiet)
	if got := savesOf(b); got != 0 {
		t.Fatalf("saves while held = %d, want 0", got)
	}

	w.Release()
	waitForSaves(t, b, 1)
	if got := savedPayload(b); got != "two" {
		t.Errorf("saved after release = %q, want the latest change %q", got, "two")
	}
}

func TestWriteBehindNestedHoldsNeedMatchingReleases(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.Hold()
	w.MarkDirty([]byte("held"))
	w.Release()
	time.Sleep(holdQuiet)
	if got := savesOf(b); got != 0 {
		t.Fatalf("saves with one of two holds released = %d, want 0", got)
	}
	w.Release()
	waitForSaves(t, b, 1)
}

func TestWriteBehindReleaseWithNothingPendingDoesNotSave(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.Release()
	w.Release() // unmatched: a no-op, not a negative count
	time.Sleep(holdQuiet)
	if got := savesOf(b); got != 0 {
		t.Fatalf("saves after a release with nothing dirty = %d, want 0", got)
	}
	// And the store is not left in some odd state: a change saves.
	w.MarkDirty([]byte("later"))
	waitForSaves(t, b, 1)
}

// An ordinary Flush does not save past a hold; it waits for the release.
func TestWriteBehindFlushWaitsForRelease(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.MarkDirty([]byte("held"))
	ctx, cancel := context.WithTimeout(context.Background(), holdQuiet)
	defer cancel()
	if err := w.Flush(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Flush on a held store = %v, want it to wait out its deadline", err)
	}
	if got := savesOf(b); got != 0 {
		t.Fatalf("saves = %d, want 0 while held", got)
	}

	done := make(chan error, 1)
	go func() { done <- w.Flush(context.Background()) }()
	w.Release()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Flush did not return after the release")
	}
	if got := savesOf(b); got != 1 {
		t.Errorf("saves = %d, want 1", got)
	}
}

// FlushPastHolds saves now despite a hold, once: a change after it waits
// for the release.
func TestWriteBehindFlushPastHoldsSavesOnce(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.MarkDirty([]byte("first"))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := w.FlushPastHolds(ctx); err != nil {
		t.Fatal(err)
	}
	if got := savedPayload(b); got != "first" {
		t.Fatalf("saved = %q, want %q", got, "first")
	}

	w.MarkDirty([]byte("second"))
	time.Sleep(holdQuiet)
	if got := savesOf(b); got != 1 {
		t.Fatalf("saves after a later change while still held = %d, want 1", got)
	}
	w.Release()
	waitForSaves(t, b, 2)
}

// Shutdown does not wait on a hold: Close saves what is dirty.
func TestWriteBehindCloseSavesAHeldStore(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.MarkDirty([]byte("held"))
	if err := w.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := savedPayload(b); got != "held" {
		t.Errorf("saved at Close = %q, want %q", got, "held")
	}
}
