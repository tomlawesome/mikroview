// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// holdClearServer wires a durable flags store and a definitions store whose
// saves can be made to fail, with an expected-verdict flag already on disk.
var holdClearBackends = map[*Server]*persisttest.CountingBackend{}

func durableFlagsBackend(s *Server) *persisttest.CountingBackend { return holdClearBackends[s] }

func holdClearServer(t *testing.T) (*Server, flags.Flag, *failAfterSetupBackend) {
	t.Helper()
	s, _ := newTestServer(t)
	fb := durableFlags(t, s)
	holdClearBackends[s] = fb
	db := &failAfterSetupBackend{}
	ds, err := engine.OpenDefinitionsStoreWithBackend(persist.Backend(db))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ds.Close(context.Background()) })
	if err := engine.SeedShippedDefinitions(ds, nil, engine.DefaultShippedDefaults()); err != nil {
		t.Fatal(err)
	}
	s.Definitions = ds
	f := fuExpectedFlag(t, s)
	return s, f, db
}

// holdClearScenario drives the held state: a withdrawal whose definitions
// save fails hands the flags release on, so flags stays held. It returns
// a second, judged flag for a flags-only write to target.
func holdClearScenario(t *testing.T) (*Server, flags.Flag, *failAfterSetupBackend, *persisttest.CountingBackend) {
	t.Helper()
	s, f, db := holdClearServer(t)
	fb := durableFlagsBackend(s)
	other := pairedFlag(t, s, "203.0.113.77", flags.HostPort{Host: "198.51.100.20", Port: 445})
	if r := op(t, s, http.MethodPost, "/api/flags/"+other.ID+"/verdict", `{"verdict":"checked"}`); r.Code != http.StatusOK {
		t.Fatalf("seed verdict = %d: %s", r.Code, r.Body.String())
	}
	mustFlush(t, s.Flags.Flush)
	fuPastGaps(t)
	db.fail()
	if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"checked"}`); r.Code != http.StatusOK {
		t.Fatalf("withdrawal = %d: %s", r.Code, r.Body.String())
	}
	if !s.Flags.SavesHeld() {
		t.Fatal("setup: flags should still be held after a failed first save")
	}
	return s, other, db, fb
}

var holdClearWrites = []struct{ name, method, path, body string }{
	{"checked verdict", http.MethodPost, "/verdict", `{"verdict":"checked"}`},
	{"note edit", http.MethodPut, "/note", `{"note":"edited"}`},
}

// Saves still failing: a flags-only write must never answer 200 having
// saved nothing (the finding: it sat out SaveTimeout, then said 200).
// 503 is the honest answer.
func TestFlagsOnlyWriteOnAHeldStoreIsNotAnEmpty200(t *testing.T) {
	old := persist.SaveTimeout
	persist.SaveTimeout = 600 * time.Millisecond
	t.Cleanup(func() { persist.SaveTimeout = old })
	fuCaptureLog(t)
	for _, c := range holdClearWrites {
		t.Run(c.name, func(t *testing.T) {
			s, other, _, fb := holdClearScenario(t)
			before := fb.Saves()
			start := time.Now()
			r := op(t, s, c.method, "/api/flags/"+other.ID+c.path, c.body)
			t.Logf("answered %d after %s", r.Code, time.Since(start))
			if r.Code == http.StatusOK && fb.Saves() == before {
				t.Errorf("answered 200 but nothing reached disk (saves %d): %s", fb.Saves(), r.Body.String())
			}
			if r.Code != http.StatusOK && r.Code != http.StatusServiceUnavailable {
				t.Errorf("status = %d, want 200 (on disk) or 503", r.Code)
			}
		})
	}
}

// Saves recovered: the flags-only write clears the stale hold itself, so it
// answers 200 promptly, not after the whole SaveTimeout.
func TestFlagsOnlyWriteClearsAStaleHoldPromptly(t *testing.T) {
	old := persist.SaveTimeout
	persist.SaveTimeout = 3 * time.Second
	t.Cleanup(func() { persist.SaveTimeout = old })
	fuCaptureLog(t)
	for _, c := range holdClearWrites {
		t.Run(c.name, func(t *testing.T) {
			s, other, db, fb := holdClearScenario(t)
			db.heal()
			before := fb.Saves()
			start := time.Now()
			r := op(t, s, c.method, "/api/flags/"+other.ID+c.path, c.body)
			took := time.Since(start)
			if took > persist.SaveTimeout/2 {
				t.Errorf("flags-only write took %s, want well under SaveTimeout (%s): it waited on the held store", took, persist.SaveTimeout)
			}
			if r.Code != http.StatusOK || fb.Saves() == before {
				t.Errorf("status %d, flags saves %d -> %d, want 200 and on disk: %s", r.Code, before, fb.Saves(), r.Body.String())
			}
		})
	}
}

// Nothing held: an ordinary checked verdict answers 200 and is on disk.
func TestFlagsCheckedVerdictWithNothingHeldReachesDisk(t *testing.T) {
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.60", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)

	r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"checked"}`)
	if r.Code != http.StatusOK {
		t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
	}
	got, ok := reopenFlags(t, b).Get(f.ID)
	if !ok || got.Verdict != flags.VerdictChecked {
		t.Fatalf("flag on disk = %+v (found %v), want verdict checked", got, ok)
	}
}
