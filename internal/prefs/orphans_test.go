// SPDX-License-Identifier: AGPL-3.0-only

package prefs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// seededBackend holds a document in memory, counts the saves it is asked
// for, and fails every save while failing is set. Unlike
// failingSaveBackend it loads what was last saved, so a store can be
// reopened over it.
type seededBackend struct {
	mu      sync.Mutex
	payload []byte
	version int64
	saves   int
	failing bool
}

func (b *seededBackend) Load(context.Context) (persist.Snapshot, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return persist.Snapshot{Payload: append([]byte(nil), b.payload...), Version: b.version, Exists: b.version > 0}, nil
}

func (b *seededBackend) Save(_ context.Context, payload []byte, _ int64) (int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.saves++
	if b.failing {
		return 0, errors.New("backend unavailable")
	}
	b.payload = append([]byte(nil), payload...)
	b.version++
	return b.version, nil
}

func (b *seededBackend) Close() error     { return nil }
func (b *seededBackend) Describe() string { return "seeded test backend" }

func (b *seededBackend) state() (saves int, doc []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.saves, append([]byte(nil), b.payload...)
}

func (b *seededBackend) setFailing(v bool) {
	b.mu.Lock()
	b.failing = v
	b.mu.Unlock()
}

func seedStore(t *testing.T, records map[string]string) (*Store, *seededBackend) {
	t.Helper()
	b := &seededBackend{}
	s, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	for id, rec := range records {
		if err := s.Merge(id, json.RawMessage(rec)); err != nil {
			t.Fatal(err)
		}
	}
	return s, b
}

func TestDeleteOrphansRemovesOnlyRecordsWhoseAccountIsGone(t *testing.T) {
	s, b := seedStore(t, map[string]string{
		"live-1":   `{"metricsView":"table"}`,
		"live-2":   `{"groupRepeats":true}`,
		"orphan-1": `{"a":1}`,
		"orphan-2": `{"b":2}`,
	})
	wantLive1, _ := s.Get("live-1")
	wantLive2, _ := s.Get("live-2")
	savesBefore, _ := b.state()

	n, err := s.DeleteOrphans(func(id string) bool { return id == "live-1" || id == "live-2" })
	if err != nil || n != 2 {
		t.Fatalf("DeleteOrphans = (%d, %v), want (2, nil)", n, err)
	}
	if saves, _ := b.state(); saves != savesBefore+1 {
		t.Errorf("saves for the sweep = %d, want exactly 1", saves-savesBefore)
	}
	for _, id := range []string{"orphan-1", "orphan-2"} {
		if _, ok := s.Get(id); ok {
			t.Errorf("%s still has a record", id)
		}
	}
	for id, want := range map[string]json.RawMessage{"live-1": wantLive1, "live-2": wantLive2} {
		if got, ok := s.Get(id); !ok || !bytes.Equal(got, want) {
			t.Errorf("%s = (%s, %v), want %s unchanged", id, got, ok, want)
		}
	}

	// The change is durable: a reopen over the same backend sees it.
	reopened, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"orphan-1", "orphan-2"} {
		if _, ok := reopened.Get(id); ok {
			t.Errorf("%s came back after a reopen", id)
		}
	}
	for id, want := range map[string]json.RawMessage{"live-1": wantLive1, "live-2": wantLive2} {
		if got, ok := reopened.Get(id); !ok || !bytes.Equal(got, want) {
			t.Errorf("%s after reopen = (%s, %v), want %s", id, got, ok, want)
		}
	}
}

func TestDeleteOrphansWithNoOrphanWritesNothing(t *testing.T) {
	s, b := seedStore(t, map[string]string{"live-1": `{"a":1}`, "live-2": `{"b":2}`})
	savesBefore, docBefore := b.state()

	n, err := s.DeleteOrphans(func(string) bool { return true })
	if err != nil || n != 0 {
		t.Fatalf("DeleteOrphans = (%d, %v), want (0, nil)", n, err)
	}
	saves, doc := b.state()
	if saves != savesBefore || !bytes.Equal(doc, docBefore) {
		t.Errorf("a sweep with no orphan wrote: saves %d -> %d", savesBefore, saves)
	}
}

func TestDeleteOrphansOnAnEmptyStoreWritesNothing(t *testing.T) {
	s, b := seedStore(t, nil)
	n, err := s.DeleteOrphans(func(string) bool { return false })
	if err != nil || n != 0 {
		t.Fatalf("DeleteOrphans = (%d, %v), want (0, nil)", n, err)
	}
	if saves, _ := b.state(); saves != 0 {
		t.Errorf("saves = %d, want 0", saves)
	}
}

func TestDeleteOrphansASecondSweepWritesNothing(t *testing.T) {
	s, b := seedStore(t, map[string]string{"live": `{"a":1}`, "orphan": `{"b":2}`})
	exists := func(id string) bool { return id == "live" }
	if n, err := s.DeleteOrphans(exists); err != nil || n != 1 {
		t.Fatalf("first sweep = (%d, %v), want (1, nil)", n, err)
	}
	savesAfterFirst, docAfterFirst := b.state()
	n, err := s.DeleteOrphans(exists)
	if err != nil || n != 0 {
		t.Fatalf("second sweep = (%d, %v), want (0, nil)", n, err)
	}
	if saves, doc := b.state(); saves != savesAfterFirst || !bytes.Equal(doc, docAfterFirst) {
		t.Errorf("the second sweep wrote")
	}
}

func TestDeleteOrphansReportsAFailedSaveAndKeepsEveryRecord(t *testing.T) {
	s, b := seedStore(t, map[string]string{
		"live":     `{"a":1}`,
		"orphan-1": `{"b":2}`,
		"orphan-2": `{"c":3}`,
	})
	want := map[string]json.RawMessage{}
	for _, id := range []string{"live", "orphan-1", "orphan-2"} {
		rec, _ := s.Get(id)
		want[id] = rec
	}
	_, docBefore := b.state()
	b.setFailing(true)

	n, err := s.DeleteOrphans(func(id string) bool { return id == "live" })
	if err == nil || n != 0 {
		t.Fatalf("DeleteOrphans = (%d, %v), want (0, an error)", n, err)
	}
	for id, rec := range want {
		if got, ok := s.Get(id); !ok || !bytes.Equal(got, rec) {
			t.Errorf("%s in memory = (%s, %v), want it kept as %s", id, got, ok, rec)
		}
	}
	if _, doc := b.state(); !bytes.Equal(doc, docBefore) {
		t.Errorf("the stored document changed after a failed sweep:\n%s\nwas\n%s", doc, docBefore)
	}

	// Cleared once the backend works again, whole document at a time.
	b.setFailing(false)
	if n, err := s.DeleteOrphans(func(id string) bool { return id == "live" }); err != nil || n != 2 {
		t.Fatalf("retry = (%d, %v), want (2, nil)", n, err)
	}
	reopened, err := OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.Get("live"); !ok {
		t.Error("the live record was lost")
	}
	if _, ok := reopened.Get("orphan-1"); ok {
		t.Error("an orphan survived the retry")
	}
}
