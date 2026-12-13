// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http"
	"sync"
	"testing"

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
	return log, db.CountingBackend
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
			fuWantOrder(t, log, "definitions", "flags")
		})
	}
}

// Setting expected saves flags first: the flag recording why destinations
// are permitted must be on disk before the destinations are.
func TestFollowupDurableOrderSetExpectedSavesFlagsBeforeDefinitions(t *testing.T) {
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
