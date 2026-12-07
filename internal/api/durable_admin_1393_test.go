// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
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

// The coverage refresh is the note's "set-covered" caller in this package.
func TestDecommissionSetCoveredIsOnDiskBeforeItReturns(t *testing.T) {
	s, b := durableDecommission(t)
	w := seedWatch(t, s) // addWatch stores Covered: true; no rules cover it

	s.refreshDecommissionCoverage()
	if cur, _ := s.Decommissions.Get(w.ID); cur.Covered {
		t.Skip("the fixture's coverage did not change, so there is no write to check")
	}
	got, _ := reopenDecommission(t, b).Get(w.ID)
	if got.Covered {
		t.Fatal("a store opened on the backend right after the refresh still says covered")
	}
}

func TestFlagVerdictIsOnDiskBeforeTheAnswer(t *testing.T) {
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

// A refused request does not flush: something else is left dirty with the
// interval live, and the answer must not save it.
func TestRefusedOperatorRequestsCauseNoSave(t *testing.T) {
	s, b := durableDecommission(t)
	w := seedWatch(t, s)
	fb := durableFlags(t, s)
	f := pairedFlag(t, s, "203.0.113.50", flags.HostPort{Host: "198.51.100.10", Port: 445})
	mustFlush(t, s.Flags.Flush)
	// Dirty both stores behind the handlers' backs.
	if err := s.Decommissions.SetCovered(w.ID, false); err != nil {
		t.Fatal(err)
	}
	s.Flags.SetVerdict(f.ID, flags.VerdictInvestigate, "u", "", time.Now())
	db0, fb0 := b.Saves(), fb.Saves()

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
		if rec := op(t, s, c.method, c.path, c.body); rec.Code != c.want {
			t.Fatalf("%s = %d, want %d: %s", c.name, rec.Code, c.want, rec.Body.String())
		}
	}
	if got := b.Saves() - db0; got != 0 {
		t.Errorf("decommission saves caused by refused requests = %d, want 0", got)
	}
	if got := fb.Saves() - fb0; got != 0 {
		t.Errorf("flags saves caused by refused requests = %d, want 0", got)
	}
}

// -- a flush that fails or times out still answers success, with a warning

func TestAFailedOrStuckFlushStillAnswersSuccessAndWarns(t *testing.T) {
	old := persist.SaveTimeout
	persist.SaveTimeout = 150 * time.Millisecond
	t.Cleanup(func() { persist.SaveTimeout = old })
	const slack = 2 * time.Second

	mk := map[string]func(t *testing.T) (persist.Backend, func()){
		"save fails": func(t *testing.T) (persist.Backend, func()) {
			b := &failAfterSetupBackend{}
			return b, b.fail
		},
		"save stalls": func(t *testing.T) (persist.Backend, func()) {
			b := persisttest.NewStallingBackend()
			t.Cleanup(b.Release)
			return b, func() {}
		},
	}
	for name, newBackend := range mk {
		t.Run("decommission force, "+name, func(t *testing.T) {
			s, _ := decommissionServer(t)
			b, breakIt := newBackend(t)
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

			start := time.Now()
			rec := op(t, s, http.MethodPost, "/api/decommission/watches/"+w.ID+"/force", `{"reason":"r"}`)
			if rec.Code != http.StatusOK {
				t.Fatalf("force = %d, want the normal 200 despite the flush: %s", rec.Code, rec.Body.String())
			}
			if took := time.Since(start); took > persist.SaveTimeout+slack {
				t.Errorf("force took %s, want about SaveTimeout (%s)", took, persist.SaveTimeout)
			}
			if got, _ := s.Decommissions.Get(w.ID); !got.Detached {
				t.Error("the change must be live in memory")
			}
			if !strings.Contains(logged.String(), "level=WARN") {
				t.Errorf("no warning logged; log = %q", logged.String())
			}
		})
		t.Run("flag verdict, "+name, func(t *testing.T) {
			s, _ := newTestServer(t)
			b, breakIt := newBackend(t)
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

			start := time.Now()
			rec := op(t, s, http.MethodPost, "/api/flags/"+f.ID+"/verdict", `{"verdict":"checked"}`)
			if rec.Code != http.StatusOK {
				t.Fatalf("verdict = %d, want the normal 200 despite the flush: %s", rec.Code, rec.Body.String())
			}
			if took := time.Since(start); took > persist.SaveTimeout+slack {
				t.Errorf("verdict took %s, want about SaveTimeout (%s)", took, persist.SaveTimeout)
			}
			if got, _ := s.Flags.Get(f.ID); got.Verdict != flags.VerdictChecked {
				t.Error("the change must be live in memory")
			}
			if !strings.Contains(logged.String(), "level=WARN") {
				t.Errorf("no warning logged; log = %q", logged.String())
			}
		})
	}
}
