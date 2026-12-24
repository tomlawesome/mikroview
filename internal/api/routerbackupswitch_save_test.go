// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/settings"
)

// PUT /api/settings/router-backups when the switch position cannot be
// saved, and the cases around it: the repository's rule for a failed save
// (see persistfail_test.go) is a 500 with a fixed sentence, the backend's
// error kept out of the body, and nothing changed.

const switchNotSavedSentence = "the router-backup switch could not be saved, so nothing was changed"

// heal lets saves work again.
func (b *failAfterSetupBackend) heal() {
	b.mu.Lock()
	b.failing = false
	b.mu.Unlock()
}

// failableSwitchServer is routerBackupSwitchServer with the settings store
// on a backend that can be made to fail and healed.
func failableSwitchServer(t *testing.T, sw RouterBackupSwitch) (*Server, *fakeRouterBackupNotifier, *httptest.Server, *http.Client, *failAfterSetupBackend) {
	t.Helper()
	s := newAuthTestServer(t)
	b := &failAfterSetupBackend{}
	set, err := settings.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	s.Settings = set
	s.RouterBackupSwitch = sw
	notifier := &fakeRouterBackupNotifier{}
	s.RouterBackupNotifier = notifier
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin := registerAdmin(t, s, ts)
	return s, notifier, ts, admin, b
}

// slowSwitch holds Start and Stop for a moment so that two requests sent
// together overlap inside the handler.
type slowSwitch struct {
	*fakeRouterBackupSwitch
	delay time.Duration
}

func (s *slowSwitch) Start() error {
	time.Sleep(s.delay)
	return s.fakeRouterBackupSwitch.Start()
}

func (s *slowSwitch) Stop() {
	time.Sleep(s.delay)
	s.fakeRouterBackupSwitch.Stop()
}

func (f *fakeRouterBackupSwitch) counts() (starts, stops int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.startCalls, f.stopCalls
}

// captureSettingsLog swaps settingsLog for a buffer for the test.
func captureSettingsLog(t *testing.T) *strings.Builder {
	t.Helper()
	var logged strings.Builder
	var mu sync.Mutex
	real := settingsLog
	settingsLog = slog.New(slog.NewTextHandler(&lockedWriter{mu: &mu, b: &logged}, nil))
	t.Cleanup(func() { settingsLog = real })
	return &logged
}

type lockedWriter struct {
	mu *sync.Mutex
	b  *strings.Builder
}

func (w *lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

func inParallel(fns ...func()) {
	var wg sync.WaitGroup
	start := make(chan struct{})
	for _, fn := range fns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			fn()
		}()
	}
	close(start)
	wg.Wait()
}

// seedPosition stores a position through the real store, a little in the
// past so that a later change is told apart from it.
func seedPosition(t *testing.T, s *Server, enabled bool) settings.Backup {
	t.Helper()
	pos := settings.Backup{Enabled: enabled, ChangedAt: time.Now().Add(-time.Hour).Truncate(time.Second), ChangedBy: "alice"}
	if err := s.Settings.SetBackup(pos); err != nil {
		t.Fatal(err)
	}
	got, ok := s.Settings.Backup()
	if !ok {
		t.Fatal("seeded position not stored")
	}
	return got
}

func samePosition(a, b settings.Backup) bool {
	return a.Enabled == b.Enabled && a.ChangedBy == b.ChangedBy && a.ChangedAt.Equal(b.ChangedAt)
}

// reread opens the backend again, as a restart would.
func rereadPosition(t *testing.T, b *failAfterSetupBackend) (settings.Backup, bool) {
	t.Helper()
	again, err := settings.OpenWithBackend(b)
	if err != nil {
		t.Fatal(err)
	}
	return again.Backup()
}

func requireSwitchNotSaved(t *testing.T, resp *http.Response, body string) {
	t.Helper()
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("a switch change that cannot be saved got %d, want 500: %s", resp.StatusCode, body)
	}
	if got := problemDetail(t, resp.Header.Get("Content-Type"), []byte(body)); got != switchNotSavedSentence {
		t.Errorf("detail = %q, want %q", got, switchNotSavedSentence)
	}
	for _, leak := range []string{"secret-path", "disk full", "/var/lib"} {
		if strings.Contains(body, leak) {
			t.Errorf("body %q leaks %q; the backend's detail belongs in the log only", body, leak)
		}
	}
}

func requireNothingRecorded(t *testing.T, notifier *fakeRouterBackupNotifier, admin *http.Client, ts *httptest.Server) {
	t.Helper()
	for _, action := range []string{"router_backup.opened", "router_backup.closed"} {
		if n := len(auditEntriesFor(t, admin, ts, action)); n != 0 {
			t.Errorf("%d %s audit entries after a refused change, want 0", n, action)
		}
	}
	if n := len(notifier.calls()); n != 0 {
		t.Errorf("%d notices sent after a refused change, want 0", n)
	}
}

func TestRouterBackupSwitchCloseThatCannotBeSavedChangesNothing(t *testing.T) {
	sw := &fakeRouterBackupSwitch{open: true, port: "47022"}
	s, notifier, ts, admin, b := failableSwitchServer(t, sw)
	prev := seedPosition(t, s, true)
	logged := captureSettingsLog(t)
	b.fail()

	resp, _, body := putRouterBackupSwitch(t, admin, ts, false, "")
	requireSwitchNotSaved(t, resp, body)

	if open, _ := sw.State(); !open {
		t.Error("the box was closed although the switch position could not be saved")
	}
	if _, stops := sw.counts(); stops != 0 {
		t.Errorf("Stop was called %d time(s), want 0", stops)
	}
	if got, ok := s.Settings.Backup(); !ok || !samePosition(got, prev) {
		t.Errorf("position in memory = (%+v, %v), want the previous %+v", got, ok, prev)
	}
	if got, ok := rereadPosition(t, b); !ok || !samePosition(got, prev) {
		t.Errorf("position re-read from the backend = (%+v, %v), want the previous %+v", got, ok, prev)
	}
	requireNothingRecorded(t, notifier, admin, ts)
	if p, ok := s.routerBackupSwitchChanged(); !ok || !strings.Contains(p.Message, "alice") {
		t.Errorf("banner = (%+v, %v), want the previous change by alice still shown", p, ok)
	}
	if !strings.Contains(logged.String(), "level=ERROR") || !strings.Contains(logged.String(), "disk full") {
		t.Errorf("log = %q, want the backend's error logged at Error level", logged.String())
	}
}

func TestRouterBackupSwitchOpenThatCannotBeSavedClosesTheBoxAgain(t *testing.T) {
	t.Parallel()
	sw := &fakeRouterBackupSwitch{port: "47022"}
	s, notifier, ts, admin, b := failableSwitchServer(t, sw)
	prev := seedPosition(t, s, false)
	b.fail()

	resp, _, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
	requireSwitchNotSaved(t, resp, body)

	if open, _ := sw.State(); open {
		t.Error("the box is still open although the switch position could not be saved")
	}
	if got, ok := s.Settings.Backup(); !ok || !samePosition(got, prev) {
		t.Errorf("position in memory = (%+v, %v), want the previous %+v", got, ok, prev)
	}
	if got, ok := rereadPosition(t, b); !ok || !samePosition(got, prev) {
		t.Errorf("position re-read from the backend = (%+v, %v), want the previous %+v", got, ok, prev)
	}
	requireNothingRecorded(t, notifier, admin, ts)
}

func TestRouterBackupSwitchOpenThatCannotBeSavedLeavesAnAlreadyOpenBoxOpen(t *testing.T) {
	t.Parallel()
	sw := &fakeRouterBackupSwitch{open: true, port: "47022"}
	s, notifier, ts, admin, b := failableSwitchServer(t, sw)
	// Nothing stored, so the box being open matches no stored position.
	b.fail()

	resp, _, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
	requireSwitchNotSaved(t, resp, body)

	if open, _ := sw.State(); !open {
		t.Error("a box that was already open was closed by a request that did not open it")
	}
	if _, stops := sw.counts(); stops != 0 {
		t.Errorf("Stop was called %d time(s), want 0", stops)
	}
	if got, ok := s.Settings.Backup(); ok {
		t.Errorf("position in memory = (%+v, true), want nothing stored", got)
	}
	requireNothingRecorded(t, notifier, admin, ts)
}

// A later unrelated save that works must not carry the refused position to
// disk; and repeating the close once saving works succeeds as normal.
func TestRouterBackupSwitchRefusedPositionIsNotCarriedByALaterSave(t *testing.T) {
	t.Parallel()
	t.Run("refused close", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{open: true, port: "47022"}
		s, notifier, ts, admin, b := failableSwitchServer(t, sw)
		prev := seedPosition(t, s, true)
		b.fail()
		resp, _, body := putRouterBackupSwitch(t, admin, ts, false, "")
		requireSwitchNotSaved(t, resp, body)

		b.heal()
		if err := s.Settings.SetMaxMemory(480 << 20); err != nil {
			t.Fatal(err)
		}
		if got, ok := rereadPosition(t, b); !ok || !samePosition(got, prev) {
			t.Errorf("after an unrelated save the backend holds (%+v, %v), want the previous %+v", got, ok, prev)
		}

		// Repeating the close now that saving works.
		resp, parsed, body := putRouterBackupSwitch(t, admin, ts, false, "")
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("the repeated close got %d, want 200: %s", resp.StatusCode, body)
		}
		if parsed.Open {
			t.Errorf("response = %+v, want closed", parsed)
		}
		if open, _ := sw.State(); open {
			t.Error("the box is still open after the successful close")
		}
		if got, ok := s.Settings.Backup(); !ok || got.Enabled {
			t.Errorf("stored position = (%+v, %v), want closed", got, ok)
		}
		if n := len(auditEntriesFor(t, admin, ts, "router_backup.closed")); n != 1 {
			t.Errorf("%d router_backup.closed entries, want 1", n)
		}
		if n := len(notifier.calls()); n != 1 {
			t.Errorf("%d notices, want 1", n)
		}
	})
	t.Run("refused open", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{port: "47022"}
		s, _, ts, admin, b := failableSwitchServer(t, sw)
		b.fail()
		resp, _, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
		requireSwitchNotSaved(t, resp, body)

		b.heal()
		if err := s.Settings.SetMaxMemory(480 << 20); err != nil {
			t.Fatal(err)
		}
		if got, ok := rereadPosition(t, b); ok {
			t.Errorf("after an unrelated save the backend holds a position %+v, want nothing stored", got)
		}
	})
}

// Unchanged: the other refusals store nothing.
func TestRouterBackupSwitchOpenRefusalsStillStoreNothingOnAFailableStore(t *testing.T) {
	t.Parallel()
	t.Run("port in use", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{startErr: errors.New("listen tcp :47022: address already in use")}
		s, notifier, ts, admin, b := failableSwitchServer(t, sw)
		resp, _, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
		if resp.StatusCode != http.StatusConflict {
			t.Fatalf("got %d, want 409: %s", resp.StatusCode, body)
		}
		if _, ok := rereadPosition(t, b); ok {
			t.Error("a refused open stored a position")
		}
		requireNothingRecorded(t, notifier, admin, ts)
		_ = s
	})
	t.Run("wrong password", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{}
		_, notifier, ts, admin, b := failableSwitchServer(t, sw)
		resp, _, body := putRouterBackupSwitch(t, admin, ts, true, "not-the-password")
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("got %d, want 401: %s", resp.StatusCode, body)
		}
		if starts, _ := sw.counts(); starts != 0 {
			t.Errorf("a wrong password attempted Start %d time(s)", starts)
		}
		if _, ok := rereadPosition(t, b); ok {
			t.Error("a refused open stored a position")
		}
		requireNothingRecorded(t, notifier, admin, ts)
	})
}

// A request for the position that is already both live and stored answers
// with the current state and does nothing else.
func TestRouterBackupSwitchRepeatOfTheCurrentPositionDoesNothingElse(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		open bool
	}{
		{"close when closed and stored closed", false},
		{"open when open and stored open", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sw := &fakeRouterBackupSwitch{open: tc.open, port: "47022"}
			s, notifier, ts, admin, b := failableSwitchServer(t, sw)
			prev := seedPosition(t, s, tc.open)
			b.fail() // a request that saved would now answer 500

			resp, parsed, body := putRouterBackupSwitch(t, admin, ts, tc.open, fixtureAdminPassword)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("a repeat of the current position got %d, want 200: %s", resp.StatusCode, body)
			}
			if parsed.Open != tc.open {
				t.Errorf("response = %+v, want open=%v", parsed, tc.open)
			}
			if tc.open && parsed.Port != "47022" {
				t.Errorf("response = %+v, want port 47022", parsed)
			}
			if got, ok := s.Settings.Backup(); !ok || !samePosition(got, prev) {
				t.Errorf("position = (%+v, %v), want unchanged %+v (ChangedAt included)", got, ok, prev)
			}
			requireNothingRecorded(t, notifier, admin, ts)
		})
	}
}

func TestRouterBackupSwitchOpenRepeatStillNeedsThePasswordFirst(t *testing.T) {
	t.Parallel()
	sw := &fakeRouterBackupSwitch{open: true, port: "47022"}
	s, _, ts, admin, _ := failableSwitchServer(t, sw)
	seedPosition(t, s, true)

	resp, _, body := putRouterBackupSwitch(t, admin, ts, true, "not-the-password")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("a repeat open with a wrong password got %d, want 401: %s", resp.StatusCode, body)
	}
}

// Live and stored disagree: neither request is the no-op.
func TestRouterBackupSwitchStoredOpenButNotListeningIsNotANoOp(t *testing.T) {
	t.Parallel()
	t.Run("close stores closed and records it", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{port: "47022"} // not listening
		s, notifier, ts, admin, _ := failableSwitchServer(t, sw)
		seedPosition(t, s, true)

		resp, parsed, body := putRouterBackupSwitch(t, admin, ts, false, "")
		if resp.StatusCode != http.StatusOK || parsed.Open {
			t.Fatalf("got %d %+v, want 200 closed: %s", resp.StatusCode, parsed, body)
		}
		if got, ok := s.Settings.Backup(); !ok || got.Enabled {
			t.Errorf("stored position = (%+v, %v), want closed", got, ok)
		}
		if n := len(auditEntriesFor(t, admin, ts, "router_backup.closed")); n != 1 {
			t.Errorf("%d router_backup.closed entries, want 1", n)
		}
		if n := len(notifier.calls()); n != 1 {
			t.Errorf("%d notices, want 1", n)
		}
	})
	t.Run("open tries to start", func(t *testing.T) {
		sw := &fakeRouterBackupSwitch{port: "47022"}
		s, _, ts, admin, _ := failableSwitchServer(t, sw)
		seedPosition(t, s, true)

		resp, parsed, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
		if resp.StatusCode != http.StatusOK || !parsed.Open {
			t.Fatalf("got %d %+v, want 200 open: %s", resp.StatusCode, parsed, body)
		}
		if starts, _ := sw.counts(); starts != 1 {
			t.Errorf("Start was called %d time(s), want 1", starts)
		}
		if open, _ := sw.State(); !open {
			t.Error("the box is not listening")
		}
	})
}

// The same change sent twice at once takes effect once.
func TestRouterBackupSwitchSameChangeSentTwiceAtOnceTakesEffectOnce(t *testing.T) {
	t.Parallel()
	t.Run("close", func(t *testing.T) {
		sw := &slowSwitch{fakeRouterBackupSwitch: &fakeRouterBackupSwitch{open: true, port: "47022"}, delay: 150 * time.Millisecond}
		s, notifier, ts, admin, _ := failableSwitchServer(t, sw)
		seedPosition(t, s, true)

		codes := make([]int, 2)
		opens := make([]bool, 2)
		fn := func(i int) func() {
			return func() {
				resp, parsed, _ := putRouterBackupSwitch(t, admin, ts, false, "")
				codes[i], opens[i] = resp.StatusCode, parsed.Open
			}
		}
		inParallel(fn(0), fn(1))

		for i := range codes {
			if codes[i] != http.StatusOK || opens[i] {
				t.Errorf("request %d: %d open=%v, want 200 closed", i, codes[i], opens[i])
			}
		}
		if n := len(auditEntriesFor(t, admin, ts, "router_backup.closed")); n != 1 {
			t.Errorf("%d router_backup.closed entries, want exactly 1", n)
		}
		if n := len(notifier.calls()); n != 1 {
			t.Errorf("%d notices, want exactly 1", n)
		}
	})
	t.Run("open", func(t *testing.T) {
		sw := &slowSwitch{fakeRouterBackupSwitch: &fakeRouterBackupSwitch{port: "47022"}, delay: 150 * time.Millisecond}
		_, notifier, ts, admin, _ := failableSwitchServer(t, sw)

		codes := make([]int, 2)
		opens := make([]bool, 2)
		fn := func(i int) func() {
			return func() {
				resp, parsed, _ := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
				codes[i], opens[i] = resp.StatusCode, parsed.Open
			}
		}
		inParallel(fn(0), fn(1))

		for i := range codes {
			if codes[i] != http.StatusOK || !opens[i] {
				t.Errorf("request %d: %d open=%v, want 200 open", i, codes[i], opens[i])
			}
		}
		if n := len(auditEntriesFor(t, admin, ts, "router_backup.opened")); n != 1 {
			t.Errorf("%d router_backup.opened entries, want exactly 1", n)
		}
		if n := len(notifier.calls()); n != 1 {
			t.Errorf("%d notices, want exactly 1", n)
		}
	})
}

// An open and a close at once: whichever wins, the live state and the
// stored position agree afterwards.
func TestRouterBackupSwitchOpenAndCloseAtOnceLeaveLiveAndStoredInAgreement(t *testing.T) {
	t.Parallel()
	sw := &slowSwitch{fakeRouterBackupSwitch: &fakeRouterBackupSwitch{port: "47022"}, delay: 60 * time.Millisecond}
	s, _, ts, admin, _ := failableSwitchServer(t, sw)

	for round := 1; round <= 6; round++ {
		inParallel(
			func() { putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword) },
			func() { putRouterBackupSwitch(t, admin, ts, false, "") },
		)
		live, _ := sw.State()
		stored, ok := s.Settings.Backup()
		if !ok {
			t.Fatalf("round %d: nothing stored after two changes", round)
		}
		if live != stored.Enabled {
			t.Fatalf("round %d: the box is listening=%v but the stored position is open=%v", round, live, stored.Enabled)
		}
	}
}

// switchHangGuard bounds the waits below for a step that first queues for a
// password re-check (gauntlet's four hash slots, shared with every other
// test). A busy runner has taken over 30 s for it, so this only catches a
// hang, never a slow run.
const switchHangGuard = 3 * time.Minute

// gatedSwitch opens, then holds Start there until a Stop has been and gone,
// or gives up waiting for one after a second.
type gatedSwitch struct {
	*fakeRouterBackupSwitch
	opened  chan struct{}
	stopped chan struct{}
}

func (s *gatedSwitch) Start() error {
	err := s.fakeRouterBackupSwitch.Start()
	close(s.opened)
	select {
	case <-s.stopped:
	case <-time.After(time.Second):
	}
	return err
}

func (s *gatedSwitch) Stop() {
	s.fakeRouterBackupSwitch.Stop()
	close(s.stopped)
}

// The same, with the one order that goes wrong arranged rather than waited
// for: a close sent while an open has the box listening but has not stored
// the position yet. If the close could run there, the open would then store
// "open" over a box that is closed.
func TestRouterBackupSwitchCloseDuringAnOpenWaitsForIt(t *testing.T) {
	t.Parallel()
	sw := &gatedSwitch{
		fakeRouterBackupSwitch: &fakeRouterBackupSwitch{port: "47022"},
		opened:                 make(chan struct{}),
		stopped:                make(chan struct{}),
	}
	s, _, ts, admin, _ := failableSwitchServer(t, sw)
	seedPosition(t, s, false)

	inParallel(
		func() { putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword) },
		func() {
			select {
			case <-sw.opened:
				putRouterBackupSwitch(t, admin, ts, false, "")
			case <-time.After(switchHangGuard):
				t.Error("the open never reached the switch")
			}
		},
	)

	live, _ := sw.State()
	if stored, ok := s.Settings.Backup(); !ok || live != stored.Enabled {
		t.Errorf("the box is listening=%v but the stored position is (%+v, %v)", live, stored, ok)
	}
	if live {
		t.Error("the box is open although the close was sent after the open")
	}
}

// slowNotifier holds each email until released.
type slowNotifier struct {
	sending chan struct{}
	release chan struct{}
}

func (n *slowNotifier) SendNotice(string, string) error {
	n.sending <- struct{}{}
	<-n.release
	return nil
}

// A mail server that does not answer must not stop another admin moving the
// switch.
//
// Not parallel (#1698): its wait covers a password re-check, which queues
// for gauntlet's four hash slots behind every parallel test's.
func TestRouterBackupSwitchIsNotHeldWhileAnEmailIsSent(t *testing.T) {
	sw := &fakeRouterBackupSwitch{port: "47022"}
	s, _, ts, admin, _ := failableSwitchServer(t, sw)
	seedPosition(t, s, false)
	n := &slowNotifier{sending: make(chan struct{}, 2), release: make(chan struct{})}
	s.RouterBackupNotifier = n

	var wg sync.WaitGroup
	send := func(open bool) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			putRouterBackupSwitch(t, admin, ts, open, fixtureAdminPassword)
		}()
		select {
		case <-n.sending:
		case <-time.After(switchHangGuard):
			t.Errorf("a change to open=%v did not get as far as its email", open)
		}
	}
	send(true)
	send(false) // while the first email is still being sent
	close(n.release)
	wg.Wait()
}
