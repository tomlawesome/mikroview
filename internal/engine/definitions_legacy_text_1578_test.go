// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/matchlog"
	"github.com/tomlawesome/mikroview/internal/watchlist"
)

// #1578 (O1-S1): an older version accepted U+2028 / U+2029 in a watchlist
// entry's name, destination or source. Such a stored entry must still be
// editable where the edit leaves its text fields alone; only a change to
// refused text, or a new entry holding it, is refused with ErrInvalidText.

const (
	legacyMarker1578 = "LEGACYMARK"
	legacyJSON1578   = `legacy\u2028name` // JSON escape, as the old version wrote it
	legacyText1578   = "legacy\u2028name"
)

// legacyStore1578 persists entry e1, rewrites its name on disk to carry
// U+2028 (the only way to hold one: every door validates), and reopens.
func legacyStore1578(t *testing.T, mutateOnDisk func(string) string) *DefinitionsStore {
	t.Helper()
	path := filepath.Join(t.TempDir(), "definitions.json")
	s1, err := OpenDefinitionsStore(path)
	if err != nil {
		t.Fatal(err)
	}
	e := watchlist.Entry{ID: "e1", Name: legacyMarker1578, Source: matchlog.Identity{MAC: "aa:bb:cc:dd:ee:ff"}, DestIP: "192.0.2.5", Ports: []int{22}}
	if err := s1.UpsertExpectation(e); err != nil {
		t.Fatal(err)
	}
	flushDefinitionsForTest(t, s1)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), legacyMarker1578) {
		t.Fatalf("stored file does not hold the marker; cannot seed the legacy entry: %s", raw)
	}
	if err := os.WriteFile(path, []byte(mutateOnDisk(string(raw))), 0o600); err != nil {
		t.Fatal(err)
	}
	s2, err := OpenDefinitionsStore(path)
	if err != nil {
		t.Fatalf("reopening: %v", err)
	}
	// Let the background writer finish before the temp directory goes.
	t.Cleanup(func() { flushDefinitionsForTest(t, s2) })
	got, ok, err := s2.GetExpectation("e1")
	if err != nil || !ok {
		t.Fatalf("legacy entry not readable (ok=%v err=%v); the seed is wrong", ok, err)
	}
	// Without this, a seed the loader had cleaned would pass every test.
	if err := watchlist.ValidateEntry(got); !errors.Is(err, watchlist.ErrInvalidText) {
		t.Fatalf("the reloaded entry holds no refused text (ValidateEntry: %v); the seed is wrong: %+v", err, got)
	}
	return s2
}

func legacyName1578(raw string) string {
	return strings.Replace(raw, legacyMarker1578, legacyJSON1578, 1)
}

func TestUpdateExpectationLeavingLegacyTextUnchangedSucceeds1578(t *testing.T) {
	s := legacyStore1578(t, legacyName1578)
	if err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Ports = []int{22, 2222}
		return nil
	}); err != nil {
		t.Fatalf("changing only the ports of a legacy entry: %v", err)
	}
	got, _, _ := s.GetExpectation("e1")
	if len(got.Ports) != 2 || got.Name != legacyText1578 {
		t.Errorf("after the update: ports=%v name=%q, want two ports and the name unchanged", got.Ports, got.Name)
	}
}

func TestUpdateExpectationLegacyDestAndSourceUnchangedSucceeds1578(t *testing.T) {
	for _, field := range []string{"destIp", "source mac"} {
		s := legacyStore1578(t, func(raw string) string {
			switch field {
			case "destIp":
				return strings.Replace(raw, "192.0.2.5", `192.0.2.\u20295`, 1)
			default:
				return strings.Replace(raw, "aa:bb:cc:dd:ee:ff", `aa:bb:\u2028cc`, 1)
			}
		})
		if err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
			e.Ports = []int{80}
			return nil
		}); err != nil {
			t.Errorf("legacy %s, ports changed: %v", field, err)
		}
	}
}

func TestUpdateExpectationChangingTextToRefusedIsErrInvalidText1578(t *testing.T) {
	s := legacyStore1578(t, legacyName1578)
	// A different refused text, and the same refused text moved to
	// another field: both are a change to refused text.
	for name, mutate := range map[string]func(*watchlist.Entry){
		"name to other bad text": func(e *watchlist.Entry) { e.Name = "other\u2029name" },
		"dest to bad text":       func(e *watchlist.Entry) { e.DestIP = "192.0.2.\u20285" },
		"source to bad text":     func(e *watchlist.Entry) { e.Source.MAC = "aa:\u2028bb" },
	} {
		err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
			mutate(e)
			return nil
		})
		if !errors.Is(err, watchlist.ErrInvalidText) {
			t.Errorf("%s: err = %v, want ErrInvalidText", name, err)
		}
	}
	got, _, _ := s.GetExpectation("e1")
	if got.Name != legacyText1578 || got.DestIP != "192.0.2.5" {
		t.Errorf("a refused update changed the stored entry: %+v", got)
	}
}

func TestUpdateExpectationOnCleanEntryStillRefusesBadText1578(t *testing.T) {
	s := mustOpenExpectationsStore(t)
	if err := s.UpsertExpectation(watchlist.Entry{ID: "e1", Name: "clean", Ports: []int{22}}); err != nil {
		t.Fatal(err)
	}
	err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Name = "bad\u2028name"
		return nil
	})
	if !errors.Is(err, watchlist.ErrInvalidText) {
		t.Errorf("err = %v, want ErrInvalidText", err)
	}
}

func TestUpdateExpectationLegacyNameToGoodTextSucceeds1578(t *testing.T) {
	s := legacyStore1578(t, legacyName1578)
	if err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Name = "clean name"
		return nil
	}); err != nil {
		t.Fatalf("changing the bad text to good text: %v", err)
	}
	got, _, _ := s.GetExpectation("e1")
	if got.Name != "clean name" {
		t.Errorf("name = %q, want %q", got.Name, "clean name")
	}
}

func TestUpdateExpectationLegacyEntryStillGetsOtherValidation1578(t *testing.T) {
	s := legacyStore1578(t, legacyName1578)
	// No ports on a non-inverted entry is still refused, even though the
	// unchanged bad text is tolerated.
	err := s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Ports = nil
		return nil
	})
	if !errors.Is(err, watchlist.ErrNoPorts) {
		t.Errorf("no ports: err = %v, want ErrNoPorts", err)
	}
	// A boundary naming an interface without a chain is still refused.
	err = s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Boundary.InInterface = "ether1"
		return nil
	})
	if !errors.Is(err, watchlist.ErrBoundaryRequiresChain) {
		t.Errorf("interface without chain: err = %v, want ErrBoundaryRequiresChain", err)
	}
	// Bad text in a field other than the legacy one is still refused.
	err = s.UpdateExpectation("e1", func(e *watchlist.Entry) error {
		e.Boundary.Chain = "for\u2029ward"
		return nil
	})
	if !errors.Is(err, watchlist.ErrInvalidText) {
		t.Errorf("new bad text in another field: err = %v, want ErrInvalidText", err)
	}
}

func TestUpsertExpectationNewEntryWithBadTextIsErrInvalidText1578(t *testing.T) {
	// Even with a legacy entry in the store, a NEW entry holding the same
	// text is refused.
	s := legacyStore1578(t, legacyName1578)
	for _, e := range []watchlist.Entry{
		{ID: "n1", Name: legacyText1578, Ports: []int{22}},
		{ID: "n2", Name: "ok", DestIP: "192.0.2.\u20285", Ports: []int{22}},
		{ID: "n3", Name: "ok", Source: matchlog.Identity{MAC: "aa:\u2029bb"}, Ports: []int{22}},
	} {
		if err := s.UpsertExpectation(e); !errors.Is(err, watchlist.ErrInvalidText) {
			t.Errorf("new entry %s: err = %v, want ErrInvalidText", e.ID, err)
		}
		if _, ok, _ := s.GetExpectation(e.ID); ok {
			t.Errorf("new entry %s was stored", e.ID)
		}
	}
}
