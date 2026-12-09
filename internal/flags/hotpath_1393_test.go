// SPDX-License-Identifier: AGPL-3.0-only

package flags

import (
	"context"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// #1393: operator writes are flushed by the API layer; the detectors'
// re-fires of an active flag keep the store's batching interval.
func TestRefiringAnActiveFlagKeepsTheBatchingInterval(t *testing.T) {
	b := persisttest.NewCountingBackend()
	s, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close(context.Background()) })
	now := time.Now()
	s.Add(TypePortScan, "203.0.113.9", "20 distinct ports in 60s", now)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	before := b.Saves()

	for i := 0; i < 100; i++ {
		s.Add(TypePortScan, "203.0.113.9", "20 distinct ports in 60s", now.Add(time.Duration(i)*time.Millisecond))
	}

	if got := b.Saves() - before; got > 1 {
		t.Errorf("100 re-fires caused %d saves inside one interval, want at most 1", got)
	}
}
