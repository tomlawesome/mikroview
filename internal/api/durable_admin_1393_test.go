// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/decommission"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// #1393: an operator's write to the decommission or flags store is on the
// backend before the handler answers (synchronous commit at the
// acknowledgement boundary). Every test saves once before the action, so
// the store's batching interval is live and a write that merely waits its
// turn cannot have landed by the time the handler returns. No sleeps.

// op is one request through the user-tier mux, in this goroutine.
func op(t *testing.T, s *Server, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := jsonRequest(method, path, body)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set(csrfHeaderName, csrfHeaderValue)
	rec := httptest.NewRecorder()
	asUser(s.mux()).ServeHTTP(rec, req)
	return rec
}

func mustFlush(t *testing.T, flush func(context.Context) error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := flush(ctx); err != nil {
		t.Fatalf("flush: %v", err)
	}
}

// durableDecommission wires a decommission store on a recording backend
// and saves it once, so its 2 s interval is running.
func durableDecommission(t *testing.T) (*Server, *persisttest.CountingBackend) {
	t.Helper()
	s, _ := decommissionServer(t)
	b := persisttest.NewCountingBackend()
	ds, err := decommission.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ds.Close(context.Background()) })
	s.Decommissions = ds
	return s, b
}

// reopenDecommission is the simulated crash: a fresh store on what the
// backend holds, the old one never closed.
func reopenDecommission(t *testing.T, b persist.Backend) *decommission.Store {
	t.Helper()
	ds, err := decommission.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	return ds
}

func durableFlags(t *testing.T, s *Server) *persisttest.CountingBackend {
	t.Helper()
	b := persisttest.NewCountingBackend()
	fs, err := flags.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fs.Close(context.Background()) })
	s.Flags = fs
	return b
}

func reopenFlags(t *testing.T, b persist.Backend) *flags.Store {
	t.Helper()
	fs, err := flags.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	return fs
}

func seedWatch(t *testing.T, s *Server) decommission.Watch {
	t.Helper()
	w := addWatch(t, s, "192.0.2.0/24", time.Now().Add(-time.Hour))
	mustFlush(t, s.Decommissions.Flush)
	return w
}

func TestDecommissionForceIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, b := durableDecommission(t)
	w := seedWatch(t, s)

	rec := op(t, s, http.MethodPost, "/api/decommission/watches/"+w.ID+"/force", `{"reason":"decommissioned by hand"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("force = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, ok := reopenDecommission(t, b).Get(w.ID)
	if !ok || !got.Detached || got.ForcedBy == "" || got.ForcedReason != "decommissioned by hand" {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want the forced watch", got)
	}
}

func TestDecommissionUndoIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, b := durableDecommission(t)
	w := addWatch(t, s, "192.0.2.0/24", time.Now().Add(-6*time.Hour-30*time.Minute))
	if len(s.Decommissions.Sweep(time.Now())) != 1 {
		t.Fatal("the watch did not retire, so there is nothing to undo")
	}
	mustFlush(t, s.Decommissions.Flush)

	rec := op(t, s, http.MethodPost, "/api/decommission/watches/"+w.ID+"/undo", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("undo = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, ok := reopenDecommission(t, b).Get(w.ID)
	if !ok || !got.RetiredAt.IsZero() {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want it un-retired", got)
	}
}

func TestDecommissionDeleteIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, b := durableDecommission(t)
	w := seedWatch(t, s)

	rec := op(t, s, http.MethodDelete, "/api/decommission/watches/"+w.ID, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d, want 204: %s", rec.Code, rec.Body.String())
	}
	if _, ok := reopenDecommission(t, b).Get(w.ID); ok {
		t.Fatal("a store opened on the backend right after the 204 still holds the deleted watch")
	}
}

func TestDecommissionCreateIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, b := durableDecommission(t)
	mustFlush(t, s.Decommissions.Flush)
	lab := ingest.IPAddressEntry{Address: "192.0.2.1/24", Network: "192.0.2.0", Interface: "ether3", Comment: "lab"}
	desks := ingest.IPAddressEntry{Address: "198.51.100.1/24", Network: "198.51.100.0", Interface: "ether4", Comment: "desks"}
	pushIPAddresses(t, s, "core", lab, desks)
	pushIPAddresses(t, s, "core", desks)

	rec := op(t, s, http.MethodPost, "/api/decommission/watches", `{"device":"core","cidr":"192.0.2.0/24"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d, want 201: %s", rec.Code, rec.Body.String())
	}
	list := reopenDecommission(t, b).List()
	if len(list) != 1 || list[0].CIDR != "192.0.2.0/24" {
		t.Fatalf("a store opened on the backend right after the 201 holds %+v, want the new watch", list)
	}
}

func TestFlagVerdictIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"checked"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, ok := reopenFlags(t, b).Get(f.ID)
	if !ok || got.Verdict != flags.VerdictChecked {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want verdict checked", got)
	}
}

func TestFlagVerdictUndoIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	s.Flags.SetVerdict(f.ID, flags.VerdictInvestigate, "u", "", time.Now())
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodDelete, "/api/flags/verdict/"+f.ID, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("undo = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, ok := reopenFlags(t, b).Get(f.ID)
	if !ok || got.Verdict != "" {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want no verdict", got)
	}
}

func TestFlagNoteIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	s.Flags.SetVerdict(f.ID, flags.VerdictChecked, "u", "", time.Now())
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodPut, "/api/flags/"+f.ID+"/note", `{"note":"the printer"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("note = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, _ := reopenFlags(t, b).Get(f.ID)
	if !strings.Contains(got.Note, "the printer") {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want the note", got)
	}
}

func TestFlagClearAllIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodPost, "/api/flags/clear-all", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("clear-all = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	got, ok := reopenFlags(t, b).Get(f.ID)
	if !ok || !got.Cleared {
		t.Fatalf("a store opened on the backend right after the 200 holds %+v, want it cleared", got)
	}
}

func TestExpectationForgetIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
		t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
	}
	ex := s.Flags.ListExclusions()
	if len(ex) != 1 {
		t.Fatalf("exclusions = %+v, want the one the verdict recorded", ex)
	}
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodDelete, "/api/flags/expectations/"+ex[0].ID, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("forget = %d, want 204: %s", rec.Code, rec.Body.String())
	}
	if left := reopenFlags(t, b).ListExclusions(); len(left) != 0 {
		t.Fatalf("a store opened on the backend right after the 204 still holds %+v", left)
	}
}

// Undoing an expected verdict withdraws the permitted record and the
// expectation; the saved document shows both gone.
func TestExpectedVerdictUndoIsOnDiskBeforeTheAnswer(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	if r := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`); r.Code != http.StatusOK {
		t.Fatalf("verdict = %d: %s", r.Code, r.Body.String())
	}
	mustFlush(t, s.Flags.Flush)

	rec := op(t, s, http.MethodDelete, "/api/flags/verdict/"+f.ID, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("undo = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	fresh := reopenFlags(t, b)
	if got, _ := fresh.Get(f.ID); got.Verdict != "" {
		t.Errorf("saved verdict = %q, want none", got.Verdict)
	}
	if left := fresh.ListExclusions(); len(left) != 0 {
		t.Errorf("saved exclusions = %+v, want the expectation withdrawn", left)
	}
}

// Verdict "expected" with permitted evidence is one flush, and the
// document it saves carries both the verdict and the permitted record.
func TestExpectedVerdictWithEvidenceIsOneSaveWithBothHalves(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)
	before := b.Saves()

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if got := b.Saves() - before; got != 1 {
		t.Errorf("saves during the request = %d, want exactly one flush", got)
	}
	fresh := reopenFlags(t, b)
	if got, _ := fresh.Get(f.ID); got.Verdict != flags.VerdictExpected {
		t.Errorf("saved verdict = %q, want expected", got.Verdict)
	}
	ex, ok := fresh.Expectation(flags.TypeInternalRecon, "203.0.113.50")
	if !ok || len(ex.Permitted) != 1 {
		t.Errorf("saved expectation = %+v (found %v), want one permitted record in the same document", ex, ok)
	}
}

// holdBackend is a counting backend whose saves can be held: while held,
// a Save waits for release or its own context, so a store's flush has
// nothing it can finish.
type holdBackend struct {
	*persisttest.CountingBackend
	mu   sync.Mutex
	gate chan struct{}
}

func (b *holdBackend) hold() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.gate = make(chan struct{})
}

func (b *holdBackend) release() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.gate != nil {
		close(b.gate)
		b.gate = nil
	}
}

func (b *holdBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	b.mu.Lock()
	g := b.gate
	b.mu.Unlock()
	if g != nil {
		select {
		case <-g:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	return b.CountingBackend.Save(ctx, payload, expect)
}

// opWithin is op on its own goroutine, failing if no answer comes within
// guard. The guard only catches a hang: it is far longer than any slow run.
func opWithin(t *testing.T, guard time.Duration, s *Server, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- op(t, s, method, path, body) }()
	select {
	case rec := <-done:
		return rec
	case <-time.After(guard):
		t.Fatalf("%s %s did not answer within %s", method, path, guard)
		return nil
	}
}

// A refused request does not flush: something else is left dirty with the
// interval live, and the answer must not save it.
//
// Counting saves would blame a store's own background writer, which saves
// a dirty store once its gap has passed, however slow the requests ran. So
// saves are held and SaveTimeout is long: a request that flushed would wait
// on the held save for SaveTimeout, while a refused one answers at once.
// The guard is far shorter than SaveTimeout and only catches that wait.
func TestRefusedOperatorRequestsCauseNoSave(t *testing.T) {
	old := persist.SaveTimeout
	persist.SaveTimeout = 2 * time.Minute
	t.Cleanup(func() { persist.SaveTimeout = old })

	s, _ := decommissionServer(t)
	db := &holdBackend{CountingBackend: persisttest.NewCountingBackend()}
	ds, err := decommission.OpenWithBackend(db)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ds.Close(context.Background()) })
	s.Decommissions = ds
	fb := &holdBackend{CountingBackend: persisttest.NewCountingBackend()}
	fs, err := flags.OpenWithBackend(fb)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fs.Close(context.Background()) })
	s.Flags = fs
	// Registered last, so it runs first: the stores' Close must not wait on a held save.
	t.Cleanup(func() { db.release(); fb.release() })

	w := seedWatch(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)
	db.hold()
	fb.hold()
	// Dirty both stores behind the handlers' backs.
	if err := s.Decommissions.SetCovered(w.ID, false); err != nil {
		t.Fatal(err)
	}
	s.Flags.SetVerdict(f.ID, flags.VerdictInvestigate, "u", "", time.Now())

	cases := []struct {
		name         string
		method, path string
		body         string
		want         int
	}{
		{"force unknown id", http.MethodPost, "/api/decommission/watches/nope/force", `{"reason":"r"}`, http.StatusNotFound},
		{"undo of a live watch", http.MethodPost, "/api/decommission/watches/" + w.ID + "/undo", "", http.StatusConflict},
		{"delete unknown id", http.MethodDelete, "/api/decommission/watches/nope", "", http.StatusNotFound},
		{"verdict unknown flag", http.MethodPost, "/api/flags/nope/verdict", `{"verdict":"checked"}`, http.StatusNotFound},
		{"verdict bad value", http.MethodPost, "/api/flags/" + f.ID + "/verdict", `{"verdict":"maybe"}`, http.StatusBadRequest},
		{"verdict undo unknown flag", http.MethodDelete, "/api/flags/verdict/nope", "", http.StatusNotFound},
		{"forget unknown expectation", http.MethodDelete, "/api/flags/expectations/nope", "", http.StatusNotFound},
	}
	for _, c := range cases {
		if rec := opWithin(t, 30*time.Second, s, c.method, c.path, c.body); rec.Code != c.want {
			t.Fatalf("%s = %d, want %d: %s", c.name, rec.Code, c.want, rec.Body.String())
		}
	}
}

// -- a flush that fails or times out still answers success, with a warning

func TestAFailedOrStuckFlushStillAnswersSuccessAndWarns(t *testing.T) {
	old := persist.SaveTimeout
	persist.SaveTimeout = 150 * time.Millisecond
	t.Cleanup(func() { persist.SaveTimeout = old })
	// The bound is proven by the stalled save never returning: an answer
	// before the test releases it can only have come from SaveTimeout. The
	// guard only catches a hang, so a slow runner cannot fail it.
	const guard = 30 * time.Second

	// The stalled save also records the deadline it was given. That deadline
	// is checked against SaveTimeout from two recorded values, so a slow
	// runner cannot fail it.
	mk := map[string]func(t *testing.T) (persist.Backend, func(), func()){
		"save fails": func(t *testing.T) (persist.Backend, func(), func()) {
			b := &failAfterSetupBackend{}
			return b, b.fail, func() {}
		},
		"save stalls": func(t *testing.T) (persist.Backend, func(), func()) {
			b := &deadlineBackend{StallingBackend: persisttest.NewStallingBackend()}
			t.Cleanup(b.Release)
			return b, func() {}, func() { b.check(t) }
		},
	}
	for name, newBackend := range mk {
		t.Run("decommission force, "+name, func(t *testing.T) {
			s, _ := decommissionServer(t)
			b, breakIt, checkLimit := newBackend(t)
			ds, err := decommission.OpenWithBackend(b)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = ds.Close(context.Background()) })
			s.Decommissions = ds
			w := addWatch(t, s, "192.0.2.0/24", time.Now().Add(-time.Hour))
			breakIt()

			var logged strings.Builder
			realLog := apiLog
			apiLog = slog.New(slog.NewTextHandler(&logged, nil))
			defer func() { apiLog = realLog }()

			rec := opWithin(t, guard, s, http.MethodPost, "/api/decommission/watches/"+w.ID+"/force", `{"reason":"r"}`)
			if rec.Code != http.StatusOK {
				t.Fatalf("force = %d, want the normal 200 despite the flush: %s", rec.Code, rec.Body.String())
			}
			checkLimit()
			if got, _ := s.Decommissions.Get(w.ID); !got.Detached {
				t.Error("the change must be live in memory")
			}
			if !strings.Contains(logged.String(), "level=WARN") {
				t.Errorf("no warning logged; log = %q", logged.String())
			}
		})
		t.Run("flag verdict, "+name, func(t *testing.T) {
			s, _ := newTestServer(t)
			b, breakIt, checkLimit := newBackend(t)
			fs, err := flags.OpenWithBackend(b)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = fs.Close(context.Background()) })
			s.Flags = fs
			f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
			breakIt()

			var logged strings.Builder
			realLog := apiLog
			apiLog = slog.New(slog.NewTextHandler(&logged, nil))
			defer func() { apiLog = realLog }()

			rec := opWithin(t, guard, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"checked"}`)
			if rec.Code != http.StatusOK {
				t.Fatalf("verdict = %d, want the normal 200 despite the flush: %s", rec.Code, rec.Body.String())
			}
			checkLimit()
			if got, _ := s.Flags.Get(f.ID); got.Verdict != flags.VerdictChecked {
				t.Error("the change must be live in memory")
			}
			if !strings.Contains(logged.String(), "level=WARN") {
				t.Errorf("no warning logged; log = %q", logged.String())
			}
		})
	}
}

// deadlineBackend is a stalling backend that records, on entry to each Save,
// the deadline of the context it was given and the time it was given it.
type deadlineBackend struct {
	*persisttest.StallingBackend
	mu    sync.Mutex
	limit []time.Duration // deadline minus entry time; -1 when none
}

func (b *deadlineBackend) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	now := time.Now()
	d := time.Duration(-1)
	if dl, ok := ctx.Deadline(); ok {
		d = dl.Sub(now)
	}
	b.mu.Lock()
	b.limit = append(b.limit, d)
	b.mu.Unlock()
	return b.StallingBackend.Save(ctx, payload, expect)
}

// check fails unless the stalled save ran under a deadline of at most
// SaveTimeout.
func (b *deadlineBackend) check(t *testing.T) {
	t.Helper()
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.limit) == 0 {
		t.Error("the flush never reached the stalled save")
	}
	for _, d := range b.limit {
		if d < 0 || d > persist.SaveTimeout {
			t.Errorf("a save ran under a limit of %s, want a deadline of at most SaveTimeout (%s)", d, persist.SaveTimeout)
		}
	}
}

// savesAllOf is a counting backend that keeps every payload it saves, so
// a test can check each document the disk ever held, not just the last.
type savesAllOf struct {
	*persisttest.CountingBackend
	mu       sync.Mutex
	payloads [][]byte
}

func (b *savesAllOf) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	v, err := b.CountingBackend.Save(ctx, payload, expect)
	if err == nil {
		b.mu.Lock()
		b.payloads = append(b.payloads, payload)
		b.mu.Unlock()
	}
	return v, err
}

func (b *savesAllOf) saved() [][]byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([][]byte(nil), b.payloads...)
}

// #1705 follow-up (pipeline of !1421, job 89925): an expected verdict
// changes the flags store twice -- the verdict and its expectation, then,
// once the watchlist entry exists, the record of what it permitted. The
// flags store's own writer must not save between the two: a crash there
// leaves a flag judged expected, its suppression live, and nothing on the
// ledger or the watchlist for what it declared normal. The writer here
// has no interval left to wait (its store opened on a saved document and
// has not saved since), and the definitions store's change hook, which
// runs between the two flags changes, gives it time to save if it can.
func TestExpectedVerdictNeverSavesTheVerdictWithoutItsPermittedRecord(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	b := &savesAllOf{CountingBackend: persisttest.NewCountingBackend()}

	seed, err := flags.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	size := 3
	seed.AddEmission(flags.TypeInternalRecon, "203.0.113.50", "3 distinct internal destinations in 60s", nil,
		flags.Evidence{Pairs: []flags.HostPort{{Host: "198.51.100.10", Port: 445}}, PairsTotal: 1}, "", false, &size, time.Now())
	if err := seed.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	fs := reopenFlags(t, b)
	t.Cleanup(func() { _ = fs.Close(context.Background()) })
	s.Flags = fs
	list := fs.List()
	if len(list) != 1 {
		t.Fatalf("flags after reopening = %+v, want the one seeded", list)
	}
	f := list[0]
	before := b.Saves()

	s.Definitions.SetOnChange(func() {
		deadline := time.Now().Add(time.Second)
		for b.Saves() == before && time.Now().Before(deadline) {
			time.Sleep(2 * time.Millisecond)
		}
	})

	rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"expected"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("verdict = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	complete := 0
	for i, p := range b.saved() {
		mem := persisttest.NewCountingBackend()
		if _, err := mem.Save(context.Background(), p, 0); err != nil {
			t.Fatal(err)
		}
		doc := reopenFlags(t, mem)
		got, _ := doc.Get(f.ID)
		if got.Verdict != flags.VerdictExpected {
			continue
		}
		ex, ok := doc.Expectation(flags.TypeInternalRecon, "203.0.113.50")
		if !ok || len(ex.Permitted) != 1 {
			t.Errorf("save %d holds the expected verdict with expectation %+v (found %v): the permitted record is missing", i+1, ex, ok)
			continue
		}
		complete++
	}
	if complete == 0 {
		t.Error("no save holds the expected verdict with its permitted record, so the test checked nothing")
	}
}
