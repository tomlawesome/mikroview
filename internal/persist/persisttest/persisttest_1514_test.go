// SPDX-License-Identifier: AGPL-3.0-only

package persisttest

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// #1514: the counting and stalling backends and the flush helper the
// registries' tests each used to copy, now shared. These tests pin the
// behaviour the registry tests rely on.

var (
	_ persist.Backend = (*CountingBackend)(nil)
	_ persist.Backend = (*StallingBackend)(nil)
)

func openWB1514(t *testing.T, b persist.Backend) *persist.WriteBehind {
	t.Helper()
	wb, _, err := persist.OpenWriteBehind(context.Background(), b, "test store",
		persist.WriteBehindOptions{MinInterval: time.Hour}, func([]byte) error { return nil })
	if err != nil {
		t.Fatalf("OpenWriteBehind: %v", err)
	}
	return wb
}

func closeWB1514(wb *persist.WriteBehind) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	wb.Close(ctx)
}

func TestCountingBackendCountsSavesAndKeepsLatest1514(t *testing.T) {
	b := NewCountingBackend()
	if got := b.Saves(); got != 0 {
		t.Fatalf("Saves on a fresh backend = %d, want 0", got)
	}
	snap, err := b.Load(context.Background())
	if err != nil || snap.Exists {
		t.Fatalf("Load on a fresh backend = %+v, %v; want a missing document", snap, err)
	}

	v1, err := b.Save(context.Background(), []byte("one"), snap.Version)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, err := b.Save(context.Background(), []byte("two"), v1); err != nil {
		t.Fatalf("second Save: %v", err)
	}
	if got := b.Saves(); got != 2 {
		t.Errorf("Saves = %d, want 2", got)
	}
	snap, err = b.Load(context.Background())
	if err != nil || !snap.Exists || string(snap.Payload) != "two" {
		t.Errorf("Load = %+v, %v; want the latest payload %q", snap, err, "two")
	}
	if b.Describe() == "" {
		t.Error("Describe is empty")
	}
	if err := b.Close(); err != nil {
		t.Errorf("Close = %v", err)
	}
}

// A save against a stale version is a conflict and is not counted, like
// every real backend (and the doubles this replaces).
func TestCountingBackendRefusesAStaleVersion1514(t *testing.T) {
	b := NewCountingBackend()
	if _, err := b.Save(context.Background(), []byte("one"), 0); err != nil {
		t.Fatalf("Save: %v", err)
	}
	_, err := b.Save(context.Background(), []byte("two"), 0)
	if !errors.Is(err, persist.ErrConflict) {
		t.Fatalf("stale Save error = %v, want persist.ErrConflict", err)
	}
	if got := b.Saves(); got != 1 {
		t.Errorf("Saves = %d, want 1 (a conflict is not a save)", got)
	}
}

// Flush returns only once the pending bytes have reached the backend,
// even when the write-behind's own interval (an hour here) would have
// held them back.
func TestFlushReachesTheBackend1514(t *testing.T) {
	b := NewCountingBackend()
	wb := openWB1514(t, b)
	defer closeWB1514(wb)

	wb.MarkDirty([]byte("a")) // the first mark saves at once
	Flush(t, wb)
	if got := b.Saves(); got != 1 {
		t.Fatalf("Saves after first Flush = %d, want 1", got)
	}
	wb.MarkDirty([]byte("b")) // debounced for an hour
	wb.MarkDirty([]byte("c"))
	Flush(t, wb)
	if got := b.Saves(); got != 2 {
		t.Errorf("Saves after second Flush = %d, want 2", got)
	}
	snap, err := b.Load(context.Background())
	if err != nil || string(snap.Payload) != "c" {
		t.Errorf("stored payload = %q, %v; want %q", snap.Payload, err, "c")
	}
	Flush(t, wb) // nothing pending: returns, saves nothing
	if got := b.Saves(); got != 2 {
		t.Errorf("Saves after an idle Flush = %d, want still 2", got)
	}
}

// StallingBackend: Save blocks until Release, Load does not block, and
// after Release the save lands.
func TestStallingBackendBlocksSaveUntilReleased1514(t *testing.T) {
	b := NewStallingBackend()
	wb := openWB1514(t, b) // Load must not block
	defer closeWB1514(wb)

	wb.MarkDirty([]byte("stuck"))

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	err := wb.Flush(ctx)
	cancel()
	if err == nil {
		t.Fatal("Flush returned although the backend's Save should still be blocked")
	}
	snap, lerr := b.Load(context.Background())
	if lerr != nil || snap.Exists {
		t.Fatalf("Load while stalled = %+v, %v; want no document yet", snap, lerr)
	}

	b.Release()
	Flush(t, wb)
	snap, lerr = b.Load(context.Background())
	if lerr != nil || string(snap.Payload) != "stuck" {
		t.Errorf("after Release the stored payload = %q, %v; want %q", snap.Payload, lerr, "stuck")
	}
}

// Release also lets saves that start afterwards through.
func TestStallingBackendReleaseCoversLaterSaves1514(t *testing.T) {
	b := NewStallingBackend()
	wb := openWB1514(t, b)
	defer closeWB1514(wb)
	b.Release()
	wb.MarkDirty([]byte("x"))
	Flush(t, wb)
	wb.MarkDirty([]byte("y"))
	Flush(t, wb)
	snap, err := b.Load(context.Background())
	if err != nil || string(snap.Payload) != "y" {
		t.Errorf("stored payload = %q, %v; want %q", snap.Payload, err, "y")
	}
}
