// SPDX-License-Identifier: AGPL-3.0-only

// Package persisttest holds the persist.Backend doubles and the flush
// helper the write-behind stores' tests share (#1514). Go cannot share a
// _test.go helper across packages, so these live in a non-test package
// that only test files import.
package persisttest

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// FlushTimeout bounds Flush's wait for the backend.
const FlushTimeout = 2 * time.Second

// Flush waits until whatever wb holds dirty has reached its backend,
// skipping wb's MinInterval wait, and fails t if that takes longer than
// FlushTimeout. A nil wb returns at once.
func Flush(t testing.TB, wb *persist.WriteBehind) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), FlushTimeout)
	defer cancel()
	if err := wb.Flush(ctx); err != nil {
		t.Fatalf("persisttest.Flush: %v", err)
	}
}

// CountingBackend is an in-memory persist.Backend that counts successful
// Save calls. A Save against a stale version is refused with
// persist.ErrConflict and not counted, like every real backend.
type CountingBackend struct {
	mu      sync.Mutex
	payload []byte
	version int64
	saves   int
}

// NewCountingBackend returns an empty CountingBackend: Load reports no
// document until the first Save.
func NewCountingBackend() *CountingBackend { return &CountingBackend{} }

// Load returns the latest saved payload.
func (b *CountingBackend) Load(ctx context.Context) (persist.Snapshot, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return persist.Snapshot{Payload: b.payload, Version: b.version, Exists: b.version != 0}, nil
}

// Save stores payload if expect is the current version.
func (b *CountingBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if expect != b.version {
		return 0, persist.ErrConflict
	}
	b.saves++
	b.payload = payload
	b.version++
	return b.version, nil
}

// Close does nothing.
func (b *CountingBackend) Close() error { return nil }

// Describe names the backend in log lines.
func (b *CountingBackend) Describe() string { return "counting test backend" }

// Saves returns how many Save calls have succeeded.
func (b *CountingBackend) Saves() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.saves
}

// LastPayload returns the latest saved payload, nil before the first Save.
func (b *CountingBackend) LastPayload() []byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.payload
}

// StallingBackend is an in-memory persist.Backend whose Save blocks until
// Release is called or the Save's context ends. Load never blocks.
type StallingBackend struct {
	mu       sync.Mutex
	release  chan struct{}
	once     sync.Once
	payload  []byte
	version  int64
	inFlight int
	maxIn    int
}

// NewStallingBackend returns an empty StallingBackend whose saves are held.
func NewStallingBackend() *StallingBackend {
	return &StallingBackend{release: make(chan struct{})}
}

// Release unblocks the Save in flight and every later one. Safe to call
// more than once.
func (b *StallingBackend) Release() { b.once.Do(func() { close(b.release) }) }

// Load returns the latest saved payload without blocking.
func (b *StallingBackend) Load(ctx context.Context) (persist.Snapshot, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return persist.Snapshot{Payload: b.payload, Version: b.version, Exists: b.version != 0}, nil
}

// Save blocks until Release or ctx ends; after Release it stores payload.
func (b *StallingBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	b.mu.Lock()
	b.inFlight++
	if b.inFlight > b.maxIn {
		b.maxIn = b.inFlight
	}
	b.mu.Unlock()

	select {
	case <-b.release:
	case <-ctx.Done():
		b.mu.Lock()
		b.inFlight--
		b.mu.Unlock()
		return 0, ctx.Err()
	}

	b.mu.Lock()
	defer b.mu.Unlock()
	b.inFlight--
	b.payload = payload
	b.version++
	return b.version, nil
}

// Close does nothing.
func (b *StallingBackend) Close() error { return nil }

// Describe names the backend in log lines.
func (b *StallingBackend) Describe() string { return "stalling test backend" }

// MaxInFlight returns the most Save calls that were ever blocked at once.
func (b *StallingBackend) MaxInFlight() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.maxIn
}
