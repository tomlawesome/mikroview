// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/store"
)

// An event that reaches a store which has just been closed is dropped by
// that store, so it is not "written": counting it would make turnOff
// record it as kept, and turnOn would then skip it (#1636).
func TestHistoryEventDroppedByClosedStoreIsNotCountedWritten1636(t *testing.T) {
	cfg := historyConfig(t, true, writeKeyFile(t))
	hist := newHistoryRuntime(quietLog(), cfg, unpersistedSettings(t), store.New(100, time.Hour))
	t.Cleanup(func() { hist.Close() })

	// The store is closed under the runtime, as it is for an event that
	// loaded r.cur just before turnOff closed it.
	st := hist.cur.Load()
	if st == nil {
		t.Fatal("history did not come up on")
	}
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	e := historyEvent(time.Now().UTC(), "192.0.2.7")
	e.ID = 7
	hist.Append(e)
	if got := hist.written.Load(); got != 0 {
		t.Errorf("written = %d after the closed store dropped event 7, want 0", got)
	}

	if err := hist.ApplyHistory(false, 30, 1<<30); err != nil {
		t.Fatalf("turning it off: %v", err)
	}
	if hist.keptThrough != 0 {
		t.Errorf("keptThrough = %d after turning off, want 0 -- event 7 was never kept, so turning on must not skip it", hist.keptThrough)
	}
}

// Guard: an event an open store took is counted, as today.
func TestHistoryEventTakenByOpenStoreIsCountedWritten1636(t *testing.T) {
	cfg := historyConfig(t, true, writeKeyFile(t))
	hist := newHistoryRuntime(quietLog(), cfg, unpersistedSettings(t), store.New(100, time.Hour))
	t.Cleanup(func() { hist.Close() })

	e := historyEvent(time.Now().UTC(), "192.0.2.8")
	e.ID = 9
	hist.Append(e)
	if got := hist.written.Load(); got != 9 {
		t.Errorf("written = %d after an open store took event 9, want 9", got)
	}
}
