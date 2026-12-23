// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// Follow-ups to #1637 (A7-F2 review): a verdict that changes from expected
// to another verdict takes the permitted destinations back, so it must save
// the definitions store before it answers; and the two saves must reach
// disk in an order a power cut cannot turn into destinations permitted on
// disk with no flag recording why: a withdrawal saves definitions first,
// setting expected saves flags first.

// fuOrderLog records the names of saves, in the order they succeeded, once
// armed.
type fuOrderLog struct {
	mu    sync.Mutex
	armed bool
	names []string
}

func (l *fuOrderLog) arm() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.armed = true
}

func (l *fuOrderLog) note(name string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.armed {
		l.names = append(l.names, name)
	}
}

func (l *fuOrderLog) got() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.names...)
}

// fuOrderBackend is a CountingBackend that tells a shared log about each
// successful save.
type fuOrderBackend struct {
	*persisttest.CountingBackend
	name string
	log  *fuOrderLog
}

func (b fuOrderBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	v, err := b.CountingBackend.Save(ctx, payload, expect)
	if err == nil {
		b.log.note(b.name)
	}
	return v, err
}

// fuOrdered wires a flags store and a definitions store on backends that
// log into one order log. Both are flushed once so their intervals are live.
func fuOrdered(t *testing.T, s *Server) (*fuOrderLog, *persisttest.CountingBackend) {
	t.Helper()
	log, _, db := fuOrderedBoth(t, s)
	return log, db
}

// fuOrderedBoth is fuOrdered that also hands back the flags backend.
func fuOrderedBoth(t *testing.T, s *Server) (*fuOrderLog, *persisttest.CountingBackend, *persisttest.CountingBackend) {
	t.Helper()
	log := &fuOrderLog{}
	fb := fuOrderBackend{persisttest.NewCountingBackend(), "flags", log}
	db := fuOrderBackend{persisttest.NewCountingBackend(), "definitions", log}
	fs, err := flags.OpenWithBackend(persist.Backend(fb))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fs.Close(context.Background()) })
	s.Flags = fs
	ds, err := engine.OpenDefinitionsStoreWithBackend(persist.Backend(db))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ds.Close(context.Background()) })
	if err := engine.SeedShippedDefinitions(ds, nil, engine.DefaultShippedDefaults()); err != nil {
		t.Fatal(err)
	}
	s.Definitions = ds
	return log, fb.CountingBackend, db.CountingBackend
}

// fuPastGaps waits until both background writers' minimum gaps since their
// last save (definitions 200 ms, flags 1 s) have passed, so a change
// marked dirty afterwards is saved by the writer at once, on its own
// goroutine (#1705).
func fuPastGaps(t *testing.T) {
	t.Helper()
	time.Sleep(1300 * time.Millisecond)
}

// fuFirstOrder checks the order of the first completed save of each store
// after the request: first's must come before second's. Extra saves, such
// as a second definitions save in a withdrawal, are valid.
func fuFirstOrder(t *testing.T, log *fuOrderLog, first, second string) {
	t.Helper()
	got := log.got()
	i, j := slices.Index(got, first), slices.Index(got, second)
	if i < 0 || j < 0 || i > j {
		t.Fatalf("saves after the request = %v, want the first %s save before the first %s save", got, first, second)
	}
}

func fuWantOrder(t *testing.T, log *fuOrderLog, want ...string) {
	t.Helper()
	got := log.got()
	if len(got) != len(want) {
		t.Fatalf("saves after the request = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("saves after the request = %v, want %v", got, want)
		}
	}
}

// fuExpectedFlag raises a flag, judges it expected, and saves everything, so
// the next request starts from a clean, saved state.
func fuExpectedFlag(t *testing.T, s *Server) flags.Flag {
	t.Helper()
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
		t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
	}
	mustFlush(t, s.Flags.Flush)
	mustFlush(t, s.Definitions.Flush)
	return f
}

// Changing expected to another verdict takes the destinations back, and the
// withdrawal is on disk before the answer.
func TestFollowupDurableExpectedVerdictChangedAwayWithdrawalIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	fb := durableFlags(t, s)
	db := fuDefinitions(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
		t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
	}
	mustFlush(t, s.Flags.Flush)
	mustFlush(t, s.Definitions.Flush)
	if got := fuInverted(t, db); got != 1 {
		t.Fatalf("setup: saved permitted entries = %d, want 1", got)
	}

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"investigate"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict change = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if got := fuInverted(t, db); got != 0 {
		t.Fatalf("a definitions store opened on the backend right after the 200 still holds %d permitted entries, want the withdrawal saved", got)
	}
	if got, _ := reopenFlags(t, fb).Get(f.ID); got.Verdict != flags.VerdictInvestigate {
		t.Errorf("saved verdict = %q, want investigate", got.Verdict)
	}
}

// A request that takes permitted destinations back saves definitions first.
func TestFollowupDurableOrderWithdrawalSavesDefinitionsBeforeFlags(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, method, path, body string
	}{
		{"undo", http.MethodDelete, "/api/flags/verdict/", ""},
		{"change away from expected", http.MethodPost, "/api/flags/", `{"verdict":"investigate"}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, _ := newTestServer(t)
			log, _ := fuOrdered(t, s)
			f := fuExpectedFlag(t, s)
			path := c.path + f.ID
			if c.method == http.MethodPost {
				path = c.path + f.ID + "/verdict"
			}
			log.arm()

			rec := op(t, s, c.method, path, c.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s = %d, want 200: %s", c.name, rec.Code, rec.Body.String())
			}
			// Not the exact list: on a slow run the definitions writer's own
			// gap passes and it adds a second, valid, definitions save.
			fuFirstOrder(t, log, "definitions", "flags")
		})
	}
}

// Setting expected saves flags first: the flag recording why destinations
// are permitted must be on disk before the destinations are.
func TestFollowupDurableOrderSetExpectedSavesFlagsBeforeDefinitions(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	log, _ := fuOrdered(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)
	mustFlush(t, s.Definitions.Flush)
	log.arm()

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	fuWantOrder(t, log, "flags", "definitions")
}

// -- #1705: the order holds however long since either store last saved.

func TestFollowupDurableOrderHoldsPastBothMinimumGaps(t *testing.T) {
	t.Parallel()
	t.Run("set expected saves flags before definitions", func(t *testing.T) {
		s, _ := newTestServer(t)
		log, _ := fuOrdered(t, s)
		f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
		mustFlush(t, s.Flags.Flush)
		mustFlush(t, s.Definitions.Flush)
		fuPastGaps(t)
		log.arm()

		rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
		}
		fuFirstOrder(t, log, "flags", "definitions")
	})

	cases := []struct {
		name, method, path, body string
	}{
		{"undo", http.MethodDelete, "/api/flags/verdict/", ""},
		{"change away from expected", http.MethodPost, "/api/flags/", `{"verdict":"investigate"}`},
	}
	for _, c := range cases {
		t.Run("withdrawal "+c.name+" saves definitions before flags", func(t *testing.T) {
			s, _ := newTestServer(t)
			log, _ := fuOrdered(t, s)
			f := fuExpectedFlag(t, s)
			path := c.path + f.ID
			if c.method == http.MethodPost {
				path = c.path + f.ID + "/verdict"
			}
			fuPastGaps(t)
			log.arm()

			rec := op(t, s, c.method, path, c.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s = %d, want 200: %s", c.name, rec.Code, rec.Body.String())
			}
			fuFirstOrder(t, log, "definitions", "flags")
		})
	}
}

// fuSavesWithin polls until b has saved more than from times, or gives up
// after a generous limit; the writers' own gaps are 200 ms and 1 s.
func fuSavesWithin(b *persisttest.CountingBackend, from int) bool {
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if b.Saves() > from {
			return true
		}
		time.Sleep(25 * time.Millisecond)
	}
	return false
}

// fuChangeBothStores makes one change to each store, without flushing.
func fuChangeBothStores(t *testing.T, s *Server, target string) {
	t.Helper()
	pairedFlag(t, s, target, flags.HostPort{Host: "198.51.100.11", Port: 445})
	defs := s.Definitions.List()
	if len(defs) == 0 {
		t.Fatal("no definitions to change")
	}
	d := defs[0].Definition
	if err := s.Definitions.SetEnabledAndScope(d.ID, !d.Enabled, d.Scope); err != nil {
		t.Fatalf("changing a definition: %v", err)
	}
}

// Nothing stays held after the request ends: a later change to either store
// reaches disk on its own, within its normal gap.
func TestFollowupDurableOrderNothingStaysHeldAfterTheRequest(t *testing.T) {
	t.Run("set expected", func(t *testing.T) {
		s, _ := newTestServer(t)
		_, fb, db := fuOrderedBoth(t, s)
		f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
		mustFlush(t, s.Flags.Flush)
		mustFlush(t, s.Definitions.Flush)
		fuPastGaps(t)
		if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
			t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
		}
		fSaves, dSaves := fb.Saves(), db.Saves()
		fuChangeBothStores(t, s, "203.0.113.60")
		if !fuSavesWithin(db, dSaves) {
			t.Error("a definitions change after the request never reached disk: the store is still held")
		}
		if !fuSavesWithin(fb, fSaves) {
			t.Error("a flags change after the request never reached disk: the store is still held")
		}
	})

	t.Run("withdrawal", func(t *testing.T) {
		s, _ := newTestServer(t)
		_, fb, db := fuOrderedBoth(t, s)
		f := fuExpectedFlag(t, s)
		fuPastGaps(t)
		if r := op(t, s, http.MethodDelete, "/api/flags/verdict/"+f.ID, ""); r.Code != http.StatusOK {
			t.Fatalf("undo = %d: %s", r.Code, r.Body.String())
		}
		fSaves, dSaves := fb.Saves(), db.Saves()
		fuChangeBothStores(t, s, "203.0.113.60")
		if !fuSavesWithin(db, dSaves) {
			t.Error("a definitions change after the request never reached disk: the store is still held")
		}
		if !fuSavesWithin(fb, fSaves) {
			t.Error("a flags change after the request never reached disk: the store is still held")
		}
	})

	// A failed first save keeps the second store held until the first
	// saves (#1705, superseding "a failed first save still lets the second
	// store save later"): while flags saves fail, definitions do not reach
	// disk; once flags save, they do.
	t.Run("set expected with the flags save failing", func(t *testing.T) {
		fuShortSaveTimeout(t)
		s, _ := newTestServer(t)
		fb := &failAfterSetupBackend{}
		fs, err := flags.OpenWithBackend(fb)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = fs.Close(context.Background()) })
		s.Flags = fs
		db := fuDefinitions(t, s)
		f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
		mustFlush(t, s.Flags.Flush)
		fuPastGaps(t)
		fb.fail()
		fuCaptureLog(t)
		dSaves := db.Saves()
		if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
			t.Fatalf("verdict = %d, want the normal 200 despite the failed save: %s", r.Code, r.Body.String())
		}
		fuChangeBothStores(t, s, "203.0.113.60")
		time.Sleep(1500 * time.Millisecond) // past both gaps, several flags retries
		if got := db.Saves(); got != dSaves {
			t.Fatalf("definitions saved %d time(s) while the flags save kept failing, want none: permitted destinations on disk with no flag", got-dSaves)
		}
		fb.heal()
		if !fuSavesWithin(db, dSaves) {
			t.Error("definitions never reached disk after the flags save succeeded: the store is still held")
		}
	})
}

// Two verdicts at once, a permit and a withdrawal on different flags, run
// one after the other through both saves (#1705): the order log is one
// request's saves then the other's, each in its own order. Past both gaps,
// so the background writers are free to save at once.
func TestFollowupDurableOrderConcurrentPermitAndWithdrawal(t *testing.T) {
	t.Parallel()
	// permit: flags, then definitions; withdrawal: definitions, then
	// flags. The first store may save more than once (its writer saving
	// one step of the change, the flush the rest); that is valid order.
	permitThenWithdraw := regexp.MustCompile(`^(F )+D (D )+F$`)
	withdrawThenPermit := regexp.MustCompile(`^(D )+F (F )+D( D)*$`)
	const iterations = 8
	for i := 0; i < iterations; i++ {
		s, _ := newTestServer(t)
		log, _ := fuOrdered(t, s)
		withdrawn := fuExpectedFlag(t, s)
		permitted := pairedFlag(t, s, "203.0.113.70", flags.HostPort{Host: "198.51.100.20", Port: 445})
		mustFlush(t, s.Flags.Flush)
		mustFlush(t, s.Definitions.Flush)
		fuPastGaps(t)
		log.arm()

		var wg sync.WaitGroup
		codes := make([]int, 2)
		wg.Add(2)
		go func() {
			defer wg.Done()
			codes[0] = op(t, s, http.MethodPost, "/api/flags/"+permitted.ID+"/verdict", `{"verdict":"expected"}`).Code
		}()
		go func() {
			defer wg.Done()
			codes[1] = op(t, s, http.MethodDelete, "/api/flags/verdict/"+withdrawn.ID, "").Code
		}()
		wg.Wait()
		if codes[0] != http.StatusOK || codes[1] != http.StatusOK {
			t.Fatalf("iteration %d: permit = %d, withdrawal = %d, want 200 each", i, codes[0], codes[1])
		}
		var short []string
		for _, n := range log.got() {
			short = append(short, strings.ToUpper(n[:1]))
		}
		got := strings.Join(short, " ")
		if !permitThenWithdraw.MatchString(got) && !withdrawThenPermit.MatchString(got) {
			t.Fatalf("iteration %d: saves = %v, want one request's saves in its order, then the other's", i, log.got())
		}
	}
}
