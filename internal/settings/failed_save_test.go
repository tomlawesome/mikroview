// SPDX-License-Identifier: AGPL-3.0-only

package settings

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// healableBackend holds its document in memory, saves normally until
// failing is set, and can be healed again, so a test can seed a store
// through its real methods, make one write fail, then let a later write
// succeed and re-read what actually reached the backend.
type healableBackend struct {
	mu      sync.Mutex
	failing bool
	payload []byte
	version int64
}

func (b *healableBackend) Load(context.Context) (persist.Snapshot, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return persist.Snapshot{Payload: b.payload, Version: b.version, Exists: b.version > 0}, nil
}

func (b *healableBackend) Save(_ context.Context, payload []byte, _ int64) (int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.failing {
		return 0, errors.New("backend unavailable")
	}
	b.payload = append([]byte(nil), payload...)
	b.version++
	return b.version, nil
}

func (b *healableBackend) Close() error     { return nil }
func (b *healableBackend) Describe() string { return "healable test backend" }

func (b *healableBackend) setFailing(v bool) {
	b.mu.Lock()
	b.failing = v
	b.mu.Unlock()
}

func openOn(t *testing.T, b *healableBackend) *Store {
	t.Helper()
	s, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// A failed save of the router-backup switch leaves the store answering what
// it did before the call; with nothing stored before, "nothing stored".
func TestSetBackupFailedSaveLeavesNothingStored(t *testing.T) {
	b := &healableBackend{}
	s := openOn(t, b)
	b.setFailing(true)

	err := s.SetBackup(Backup{Enabled: true, ChangedAt: time.Now(), ChangedBy: "alice"})
	if err == nil {
		t.Fatal("SetBackup against a failing backend was reported as succeeding")
	}
	if got, ok := s.Backup(); ok {
		t.Errorf("Backup() = (%+v, true) after a failed save with nothing stored before, want nothing stored", got)
	}
}

func TestSetBackupFailedSaveKeepsThePreviousPosition(t *testing.T) {
	b := &healableBackend{}
	s := openOn(t, b)
	at := time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)
	if err := s.SetBackup(Backup{Enabled: true, ChangedAt: at, ChangedBy: "alice"}); err != nil {
		t.Fatal(err)
	}
	b.setFailing(true)

	if err := s.SetBackup(Backup{Enabled: false, ChangedAt: at.Add(time.Hour), ChangedBy: "bob"}); err == nil {
		t.Fatal("SetBackup against a failing backend was reported as succeeding")
	}
	got, ok := s.Backup()
	if !ok || !got.Enabled || got.ChangedBy != "alice" || !got.ChangedAt.Equal(at) {
		t.Errorf("Backup() = (%+v, %v) after a failed save, want the previous position (open, alice, %v)", got, ok, at)
	}

	// A later save of another setting that works must not carry the refused
	// position to disk.
	b.setFailing(false)
	if err := s.SetMaxMemory(480 << 20); err != nil {
		t.Fatal(err)
	}
	again := openOn(t, b)
	disk, ok := again.Backup()
	if !ok || !disk.Enabled || disk.ChangedBy != "alice" {
		t.Errorf("re-read Backup() = (%+v, %v), want the previous position, not the refused one", disk, ok)
	}
	if mem, ok := again.MaxMemory(); !ok || mem != 480<<20 {
		t.Errorf("re-read MaxMemory() = (%d, %v), want the figure that was saved", mem, ok)
	}
}

func TestSetHistoryFailedSaveKeepsThePreviousSettings(t *testing.T) {
	b := &healableBackend{}
	s := openOn(t, b)

	// With nothing stored before.
	b.setFailing(true)
	if err := s.SetHistory(History{Enabled: true, Days: 7, MaxBytes: 1 << 30}); err == nil {
		t.Fatal("SetHistory against a failing backend was reported as succeeding")
	}
	if got, ok := s.History(); ok {
		t.Errorf("History() = (%+v, true) after a failed save with nothing stored before, want nothing stored", got)
	}

	// With something stored before.
	b.setFailing(false)
	prev := History{Enabled: false, Days: 30, MaxBytes: 2 << 30}
	if err := s.SetHistory(prev); err != nil {
		t.Fatal(err)
	}
	b.setFailing(true)
	if err := s.SetHistory(History{Enabled: true, Days: 3, MaxBytes: 1 << 20}); err == nil {
		t.Fatal("SetHistory against a failing backend was reported as succeeding")
	}
	if got, ok := s.History(); !ok || got != prev {
		t.Errorf("History() = (%+v, %v) after a failed save, want %+v", got, ok, prev)
	}

	b.setFailing(false)
	if err := s.SetMaxMemory(480 << 20); err != nil {
		t.Fatal(err)
	}
	if disk, ok := openOn(t, b).History(); !ok || disk != prev {
		t.Errorf("re-read History() = (%+v, %v), want %+v: a later save carried the refused value to disk", disk, ok, prev)
	}
}

func TestSetMaxMemoryFailedSaveKeepsThePreviousFigure(t *testing.T) {
	b := &healableBackend{}
	s := openOn(t, b)

	// With nothing stored before.
	b.setFailing(true)
	if err := s.SetMaxMemory(480 << 20); err == nil {
		t.Fatal("SetMaxMemory against a failing backend was reported as succeeding")
	}
	if got, ok := s.MaxMemory(); ok {
		t.Errorf("MaxMemory() = (%d, true) after a failed save with nothing stored before, want nothing stored", got)
	}

	// With something stored before.
	b.setFailing(false)
	if err := s.SetMaxMemory(256 << 20); err != nil {
		t.Fatal(err)
	}
	b.setFailing(true)
	if err := s.SetMaxMemory(900 << 20); err == nil {
		t.Fatal("SetMaxMemory against a failing backend was reported as succeeding")
	}
	if got, ok := s.MaxMemory(); !ok || got != 256<<20 {
		t.Errorf("MaxMemory() = (%d, %v) after a failed save, want the previous 256 MiB", got, ok)
	}

	// A later save of another setting that works does not carry it to disk.
	b.setFailing(false)
	if err := s.SetHistory(History{Enabled: true, Days: 7, MaxBytes: 1 << 30}); err != nil {
		t.Fatal(err)
	}
	if disk, ok := openOn(t, b).MaxMemory(); !ok || disk != 256<<20 {
		t.Errorf("re-read MaxMemory() = (%d, %v), want 256 MiB: a later save carried the refused value to disk", disk, ok)
	}
}
