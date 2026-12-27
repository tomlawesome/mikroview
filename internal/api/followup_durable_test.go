// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/baseline"
	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/hosts"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// Follow-ups to #1393 (#1637 A7-F1, A7-F2, A7-R1): the operator writes the
// first fix missed. Same method as durable_admin_1393_test.go: a recording
// backend, one save before the action so the store's interval is live, and a
// store reopened on the backend right after the handler answers.
//
// A failed or stalled save is NOT a refused request under #1393: the change
// is live in memory and audited, the writer retries, and the handler answers
// as normal after one warning (see flushAdminWrite). The failure tests below
// state that rule for the new paths.

const (
	fuHostKey     = "bridge-lan|lab-nas"
	fuBaselineSrc = "lab-nas"
	fuBaselineDst = "dest-host"
)

func fuBaselineKey() string { return baseline.KeyFor(fuBaselineSrc, fuBaselineDst, 443, "tcp") }

func fuHostsServer(t *testing.T, b persist.Backend) *Server {
	t.Helper()
	s, _ := newTestServer(t)
	hr, err := hosts.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = hr.Close(context.Background()) })
	s.Hosts = hr
	if !hr.Observe("bridge-lan", "lab-nas", "nas", time.Now()) {
		t.Fatal("the host was not registered")
	}
	return s
}

func fuBaselineServer(t *testing.T, b persist.Backend) *Server {
	t.Helper()
	s, _ := newTestServer(t)
	br, err := baseline.OpenWithBackend(b, baseline.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = br.Close(context.Background()) })
	s.Baseline = br
	if !br.Observe("bridge-lan", fuBaselineSrc, fuBaselineDst, 443, "tcp", baseline.OutcomeAccept, time.Now()) {
		t.Fatal("the line was not registered")
	}
	return s
}

// fuCaptureLog swaps apiLog for a buffer for the rest of the test.
func fuCaptureLog(t *testing.T) *strings.Builder {
	t.Helper()
	var logged strings.Builder
	realLog := apiLog
	apiLog = slog.New(slog.NewTextHandler(&logged, nil))
	t.Cleanup(func() { apiLog = realLog })
	return &logged
}

func fuShortSaveTimeout(t *testing.T) {
	t.Helper()
	old := persist.SaveTimeout
	persist.SaveTimeout = 150 * time.Millisecond
	t.Cleanup(func() { persist.SaveTimeout = old })
}

// -- A7-F1: host marks and baseline expected statements

func TestFollowupDurableHostMarkIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	b := persisttest.NewCountingBackend()
	s := fuHostsServer(t, b)
	mustFlush(t, s.Hosts.Flush)

	rec := op(t, s, http.MethodPut, "/api/hosts/"+fuHostKey+"/mark", `{"kind":"intended","reason":"the lab NAS"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("mark = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	fresh, err := hosts.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	h, ok := fresh.Get(fuHostKey)
	if !ok || h.Mark == nil || h.Mark.Reason != "the lab NAS" {
		t.Fatalf("a register opened on the backend right after the 200 holds %+v, want the mark", h)
	}
}

func TestFollowupDurableHostUnmarkIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	b := persisttest.NewCountingBackend()
	s := fuHostsServer(t, b)
	if _, err := s.Hosts.Mark(fuHostKey, hosts.MarkIntended, "the lab NAS", "u"); err != nil {
		t.Fatal(err)
	}
	mustFlush(t, s.Hosts.Flush)

	rec := op(t, s, http.MethodDelete, "/api/hosts/"+fuHostKey+"/mark", "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("unmark = %d, want 204: %s", rec.Code, rec.Body.String())
	}
	fresh, err := hosts.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	if h, _ := fresh.Get(fuHostKey); h.Mark != nil {
		t.Fatalf("a register opened on the backend right after the 204 still holds the mark %+v", h.Mark)
	}
}

func TestFollowupDurableBaselineExpectedIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	b := persisttest.NewCountingBackend()
	s := fuBaselineServer(t, b)
	mustFlush(t, s.Baseline.Flush)

	rec := op(t, s, http.MethodPut, "/api/baseline/"+fuBaselineKey()+"/expected", `{"reason":"nightly sync"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	fresh, err := baseline.OpenWithBackend(b, baseline.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	l, ok := fresh.Get(fuBaselineKey())
	if !ok || l.Expected == nil || l.Expected.Reason != "nightly sync" {
		t.Fatalf("a register opened on the backend right after the 200 holds %+v, want the statement", l)
	}
}

func TestFollowupDurableBaselineUnexpectedIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	b := persisttest.NewCountingBackend()
	s := fuBaselineServer(t, b)
	if _, err := s.Baseline.Expect(fuBaselineKey(), "nightly sync", "u"); err != nil {
		t.Fatal(err)
	}
	mustFlush(t, s.Baseline.Flush)

	rec := op(t, s, http.MethodDelete, "/api/baseline/"+fuBaselineKey()+"/expected", "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("unexpected = %d, want 204: %s", rec.Code, rec.Body.String())
	}
	fresh, err := baseline.OpenWithBackend(b, baseline.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	if l, _ := fresh.Get(fuBaselineKey()); l.Expected != nil {
		t.Fatalf("a register opened on the backend right after the 204 still holds %+v", l.Expected)
	}
}

// A save that fails does not refuse the request (#1393): the change stays
// live in memory and the handler answers after one warning.
func TestFollowupDurableHostAndBaselineWritesWarnWhenTheSaveFails(t *testing.T) {
	fuShortSaveTimeout(t)

	t.Run("host mark", func(t *testing.T) {
		b := &failAfterSetupBackend{}
		s := fuHostsServer(t, b)
		b.fail()
		logged := fuCaptureLog(t)
		rec := op(t, s, http.MethodPut, "/api/hosts/"+fuHostKey+"/mark", `{"kind":"intended","reason":"the lab NAS"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("mark = %d, want the normal 200 despite the failed save: %s", rec.Code, rec.Body.String())
		}
		if h, _ := s.Hosts.Get(fuHostKey); h.Mark == nil {
			t.Error("the mark must be live in memory")
		}
		if !strings.Contains(logged.String(), "level=WARN") {
			t.Errorf("no warning logged; log = %q", logged.String())
		}
	})
	t.Run("baseline expected", func(t *testing.T) {
		b := &failAfterSetupBackend{}
		s := fuBaselineServer(t, b)
		b.fail()
		logged := fuCaptureLog(t)
		rec := op(t, s, http.MethodPut, "/api/baseline/"+fuBaselineKey()+"/expected", `{"reason":"nightly sync"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected = %d, want the normal 200 despite the failed save: %s", rec.Code, rec.Body.String())
		}
		if l, _ := s.Baseline.Get(fuBaselineKey()); l.Expected == nil {
			t.Error("the statement must be live in memory")
		}
		if !strings.Contains(logged.String(), "level=WARN") {
			t.Errorf("no warning logged; log = %q", logged.String())
		}
	})
}

// Guard: the normal success path, with a live backend, is unchanged.
func TestFollowupDurableHostAndBaselineHandlersKeepTheirAnswers(t *testing.T) {
	t.Parallel()
	hb := persisttest.NewCountingBackend()
	hs := fuHostsServer(t, hb)
	rec := op(t, hs, http.MethodPut, "/api/hosts/"+fuHostKey+"/mark", `{"kind":"dismissed","reason":""}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"dismissed"`) {
		t.Fatalf("mark = %d %s, want 200 naming the stored kind", rec.Code, rec.Body.String())
	}
	if rec := op(t, hs, http.MethodDelete, "/api/hosts/"+fuHostKey+"/mark", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("unmark = %d, want 204", rec.Code)
	}
	if rec := op(t, hs, http.MethodDelete, "/api/hosts/"+fuHostKey+"/mark", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("second unmark = %d, want 404", rec.Code)
	}

	bb := persisttest.NewCountingBackend()
	bs := fuBaselineServer(t, bb)
	rec = op(t, bs, http.MethodPut, "/api/baseline/"+fuBaselineKey()+"/expected", `{"reason":"nightly sync"}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "nightly sync") {
		t.Fatalf("expected = %d %s, want 200 carrying the reason", rec.Code, rec.Body.String())
	}
	if rec := op(t, bs, http.MethodDelete, "/api/baseline/"+fuBaselineKey()+"/expected", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("unexpected = %d, want 204", rec.Code)
	}
	if rec := op(t, bs, http.MethodPut, "/api/baseline/nope/expected", `{"reason":"r"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown line = %d, want 404", rec.Code)
	}
}

// -- A7-F2: an expected verdict also writes the definitions store

func fuDefinitions(t *testing.T, s *Server) *persisttest.CountingBackend {
	t.Helper()
	b := persisttest.NewCountingBackend()
	ds, err := engine.OpenDefinitionsStoreWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ds.Close(context.Background()) })
	// Dirty the store and save it once, so its interval is live: a flush of
	// a clean store saves nothing and leaves the first later write free to
	// land at once, which would hide a missing flush.
	if err := engine.SeedShippedDefinitions(ds, nil, engine.DefaultShippedDefaults()); err != nil {
		t.Fatal(err)
	}
	mustFlush(t, ds.Flush)
	if b.Saves() == 0 {
		t.Fatal("seeding saved nothing, so the interval is not live")
	}
	s.Definitions = ds
	return b
}

func fuInverted(t *testing.T, b persist.Backend) int {
	t.Helper()
	fresh, err := engine.OpenDefinitionsStoreWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = fresh.Close(context.Background()) }()
	entries, err := fresh.ListExpectations()
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range entries {
		if e.Invert && len(e.Permitted) > 0 {
			n++
		}
	}
	return n
}

func TestFollowupDurableExpectedVerdictPermitsAreOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	durableFlags(t, s)
	db := fuDefinitions(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)
	mustFlush(t, s.Definitions.Flush)

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if got := fuInverted(t, db); got != 1 {
		t.Fatalf("a definitions store opened on the backend right after the 200 holds %d permitted entries, want the one the verdict wrote", got)
	}
}

func TestFollowupDurableExpectedVerdictUndoWithdrawalIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	durableFlags(t, s)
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

	rec := op(t, s, http.MethodDelete, "/api/flags/verdict/"+f.ID, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("undo = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if got := fuInverted(t, db); got != 0 {
		t.Fatalf("a definitions store opened on the backend right after the 200 still holds %d permitted entries, want the withdrawal saved", got)
	}
}

// Guard: the verdict's own answer and the flags-side save are unchanged.
func TestFollowupDurableExpectedVerdictKeepsItsAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if got, _ := reopenFlags(t, b).Get(f.ID); got.Verdict != flags.VerdictExpected {
		t.Errorf("saved verdict = %q, want expected", got.Verdict)
	}
	if len(invertedEntries(t, s)) != 1 {
		t.Errorf("inverted entries = %d, want the one permitted entry in memory", len(invertedEntries(t, s)))
	}
}

// -- A7-R1 ("no flush while verdictWatchlistMu is held") is superseded by
// #1705: the verdict lock is held through both saves, so one verdict's
// save cannot write another's half-done change.

// While one verdict's save is stalled, a second verdict waits for the
// lock, then completes once the stall ends: no deadlock, and no error
// caused only by waiting.
func TestFollowupDurableVerdictWaitsForAStalledVerdictSave(t *testing.T) {
	// A minute, not three seconds (#1777). The second handler starts its
	// SaveTimeout clock the moment it is called, then sits on the verdict
	// lock while this test does its own setup -- the 300 ms sleep below, plus
	// however long a loaded runner takes to schedule the goroutines and reach
	// b.Release(). On a shared runner that has exceeded three seconds, so the
	// save failed with "not yet saved" and the test reported the very thing it
	// exists to rule out: a save that failed only from waiting. Nothing here
	// wants a short budget -- the deadlock limit below is derived from it, and
	// is only ever waited out when there really is a deadlock.
	old := persist.SaveTimeout
	persist.SaveTimeout = time.Minute
	t.Cleanup(func() { persist.SaveTimeout = old })

	cases := []struct {
		name    string
		method  string
		path    func(id string) string
		body    string
		mutated func(s *Server, id string) bool
		prep    func(s *Server, id string)
	}{
		{"verdict", http.MethodPost, func(id string) string { return "/api/flags/" + id + "/verdict" }, `{"verdict":"checked"}`,
			func(s *Server, id string) bool { f, _ := s.Flags.Get(id); return f.Verdict == flags.VerdictChecked }, func(*Server, string) {}},
		{"undo", http.MethodDelete, func(id string) string { return "/api/flags/verdict/" + id }, "",
			func(s *Server, id string) bool { f, _ := s.Flags.Get(id); return f.Verdict == "" },
			func(s *Server, id string) { s.Flags.SetVerdict(id, flags.VerdictInvestigate, "u", "", time.Now()) }},
	}
	checked := func(s *Server, id string) bool { f, _ := s.Flags.Get(id); return f.Verdict == flags.VerdictChecked }
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, _ := newTestServer(t)
			b := persisttest.NewStallingBackend()
			t.Cleanup(b.Release)
			fs, err := flags.OpenWithBackend(b)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = fs.Close(context.Background()) })
			s.Flags = fs
			first := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
			second := pairedFlag(t, s, "203.0.113.51", flags.HostPort{Host: "198.51.100.11", Port: 445})
			c.prep(s, first.ID)
			logged := fuCaptureLog(t)

			firstCode := make(chan int, 1)
			go func() { firstCode <- op(t, s, c.method, c.path(first.ID), c.body).Code }()
			deadline := time.Now().Add(30 * time.Second)
			for !c.mutated(s, first.ID) && time.Now().Before(deadline) {
				time.Sleep(time.Millisecond)
			}
			if !c.mutated(s, first.ID) {
				t.Fatal("the first handler never applied its change")
			}

			secondCode := make(chan int, 1)
			go func() {
				secondCode <- op(t, s, http.MethodPost, "/api/flags/"+second.ID+"/verdict", `{"verdict":"checked"}`).Code
			}()
			time.Sleep(300 * time.Millisecond)
			select {
			case <-firstCode:
				t.Fatal("the first handler returned while its save was stalled; the test proves nothing")
			default:
			}
			if checked(s, second.ID) {
				t.Fatal("the second verdict changed its flag while the first verdict's save was stalled, want it waiting for the lock")
			}

			b.Release()
			released := time.Now()
			limit := persist.SaveTimeout + 5*time.Second
			for name, ch := range map[string]chan int{"first": firstCode, "second": secondCode} {
				select {
				case code := <-ch:
					if code != http.StatusOK {
						t.Errorf("%s verdict = %d, want 200", name, code)
					}
				case <-time.After(limit - time.Since(released)):
					t.Fatalf("%s verdict still waiting %v after the stall ended: deadlocked", name, limit)
				}
			}
			if !checked(s, second.ID) {
				t.Error("the second verdict answered but its change is missing")
			}
			if strings.Contains(logged.String(), "not yet saved") {
				t.Errorf("a save failed only from waiting on the lock: %s", logged.String())
			}
		})
	}
}

// Guard: the lock is free again once a verdict has been answered.
func TestFollowupDurableVerdictReleasesTheWatchlistLockWhenDone(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	for _, c := range []struct{ m, p, b string }{
		{http.MethodPost, "/api/flags/" + f.ID + "/verdict", `{"verdict":"checked"}`},
		{http.MethodDelete, "/api/flags/verdict/" + f.ID, ""},
	} {
		if rec := op(t, s, c.m, c.p, c.b); rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d: %s", c.m, c.p, rec.Code, rec.Body.String())
		}
		if !s.verdictWatchlistMu.TryLock() {
			t.Fatalf("verdictWatchlistMu still held after %s %s answered", c.m, c.p)
		}
		s.verdictWatchlistMu.Unlock()
	}
}
