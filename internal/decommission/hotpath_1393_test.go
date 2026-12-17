// SPDX-License-Identifier: AGPL-3.0-only

package decommission

import (
	"context"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// #1393: operator writes are flushed by the API layer; ingest-rate writes
// keep their batching interval. 100 sightings inside one interval must
// not become 100 saves, and must not become one per write either.
func TestRecordTrafficKeepsItsBatchingInterval(t *testing.T) {
	b := persisttest.NewCountingBackend()
	s, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close(context.Background()) })
	now := time.Now()
	if _, err := s.Add(Watch{CIDR: "192.0.2.0/24", Device: "core", CreatedAt: now, CleanWindow: time.Hour, Covered: true}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	before := b.Saves()

	for i := 0; i < 100; i++ {
		s.RecordTraffic("192.0.2.7", "198.51.100.1", now.Add(time.Duration(i)*time.Millisecond), Observation{Protocol: "tcp", Port: 445})
	}

	if got := b.Saves() - before; got > 1 {
		t.Errorf("100 RecordTraffic calls caused %d saves inside one interval, want at most 1", got)
	}
}
