// SPDX-License-Identifier: AGPL-3.0-only

package persist

import (
	"context"
	"errors"
	"strings"
	"sync"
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

// flakyBackend is countingBackend whose saves can be made to fail.
type flakyBackend struct {
	*countingBackend
	mu   sync.Mutex
	fail bool
}

func (b *flakyBackend) setFailing(fail bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.fail = fail
}

func (b *flakyBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	b.mu.Lock()
	fail := b.fail
	b.mu.Unlock()
	if fail {
		return 0, errors.New("save failing on purpose")
	}
	return b.countingBackend.Save(ctx, payload, expect)
}

// The ordered pair's failure path: the first store's save fails, so the
// second's Release goes to the first's AfterNextSave. The second must not
// save while the first keeps failing, and must once the first's
// background retry succeeds.
func TestWriteBehindReleaseOnFirstStoresNextSuccessfulSave(t *testing.T) {
	fb := &flakyBackend{countingBackend: newCountingBackend()}
	first, _, err := OpenWriteBehind(context.Background(), fb, "first store", WriteBehindOptions{MinInterval: 20 * time.Millisecond}, func([]byte) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = first.Close(context.Background()) })
	second, sb := openHoldTest(t)

	fb.setFailing(true)
	second.Hold()
	first.MarkDirty([]byte("first"))
	second.MarkDirty([]byte("second"))
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := first.Flush(ctx); err == nil {
		t.Fatal("first Flush succeeded against a failing backend")
	}
	first.AfterNextSave(second.Release)

	time.Sleep(holdQuiet) // several failed background retries
	if got := savesOf(sb); got != 0 {
		t.Fatalf("second store saves while the first keeps failing = %d, want 0", got)
	}
	if !second.Held() {
		t.Fatal("second store released by a failed save")
	}

	fb.setFailing(false)
	waitForSaves(t, fb.countingBackend, 1)
	waitForSaves(t, sb, 1)
	if second.Held() {
		t.Error("second store still held after the first store saved")
	}
	if got := savedPayload(sb); got != "second" {
		t.Errorf("second store saved %q, want %q", got, "second")
	}
}

func TestWriteBehindAfterNextSaveRunsAtOnceWhenClean(t *testing.T) {
	w, _ := openHoldTest(t)
	ran := false
	w.AfterNextSave(func() { ran = true })
	if !ran {
		t.Error("AfterNextSave on a store with nothing dirty did not run at once")
	}
}

// A save of an older state does not satisfy AfterNextSave: only one that
// includes the latest change at registration does.
func TestWriteBehindAfterNextSaveWaitsForTheLatestChange(t *testing.T) {
	w, b := openHoldTest(t)
	b.setBlocking(true)
	w.MarkDirty([]byte("old"))
	b.waitUntilBlocked(t) // an attempt of "old" is in flight
	w.MarkDirty([]byte("new"))
	ran := make(chan string, 1)
	w.AfterNextSave(func() { ran <- savedPayload(b) })
	b.setBlocking(false)
	b.release <- struct{}{} // let "old" land
	select {
	case got := <-ran:
		if got != "new" {
			t.Fatalf("AfterNextSave ran after saving %q, want after %q", got, "new")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("AfterNextSave never ran")
	}
}

// Close does not save a held store (#1705): the hold means another store
// must reach disk first, and Close cannot know it has. It reports the
// unsaved changes once instead. An unheld store is still saved.
func TestWriteBehindCloseDoesNotSaveAHeldStore(t *testing.T) {
	b := newCountingBackend()
	var mu sync.Mutex
	var reported []string
	w, _, err := OpenWriteBehind(context.Background(), b, "test store", WriteBehindOptions{
		MinInterval: 5 * time.Millisecond,
		OnSaveError: func(msg string) { mu.Lock(); reported = append(reported, msg); mu.Unlock() },
	}, func([]byte) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	w.Hold()
	w.MarkDirty([]byte("held"))
	if err := w.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := savesOf(b); got != 0 {
		t.Errorf("saves at Close of a held store = %d, want 0", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(reported) != 1 || !strings.Contains(reported[0], "test store") || !strings.Contains(reported[0], "not saved") {
		t.Errorf("reported at Close = %q, want one message naming the store and saying its changes were not saved", reported)
	}
}

func TestWriteBehindCloseSavesAnUnheldStore(t *testing.T) {
	w, b := openHoldTest(t)
	w.Hold()
	w.Release()
	w.MarkDirty([]byte("latest"))
	if err := w.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := savedPayload(b); got != "latest" {
		t.Errorf("saved at Close = %q, want %q", got, "latest")
	}
}
