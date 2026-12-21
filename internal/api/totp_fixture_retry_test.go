// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"
)

// seedFactorReplayed is seedFactor with the server and the fixture out of
// step: the server's stored last-used counter is now-1 while the fixture
// remembers now-2. totpFixtureCode then mints now-1 first, which the
// server refuses as a replay (401) -- what a stale code looks like -- and
// a fresh mint (now) is accepted.
func seedFactorReplayed(t *testing.T, s *Server, ts *httptest.Server, username string) {
	t.Helper()
	u, ok := s.Auth.ByUsername(username)
	if !ok {
		t.Fatalf("no account named %q to seed a factor for", username)
	}
	secret, err := gauntlet.GenerateTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Auth.SetPendingTOTPSecret(u.ID, gauntlet.EncodeTOTPSecret(secret)); err != nil {
		t.Fatalf("seeding a factor for %q: %v", username, err)
	}
	now := time.Now()
	if err := s.Auth.ConfirmTOTP(u.ID, now, totpCounterNow(now)-1); err != nil {
		t.Fatalf("confirming the seeded factor for %q: %v", username, err)
	}
	rememberTOTPFactor(ts.URL, username, secret, totpCounterNow(now)-2)
}

// #1777: loggedInClient retries the second sign-in step once with a fresh
// code. The first mint is refused here by the replay guard, so only the
// retry can sign in.
func TestLoggedInClientRetriesSecondStepAfterRefusedCode(t *testing.T) {
	t.Parallel()
	// If a 30-second step boundary falls between seeding and the mint, the
	// first code is accepted and the retry never runs, so the test would
	// pass without testing anything. Detect that and start again on a fresh
	// server rather than tolerate it.
	for try := 0; try < 5; try++ {
		if retryRunHeldSteady(t) {
			return
		}
	}
	t.Fatalf("a run with no step boundary between seeding and sign-in could not be taken in 5 tries; the retry was never shown to be exercised")
}

// retryRunHeldSteady seeds a replayed factor on a fresh server, signs in,
// and reports whether the step counter stayed the same throughout.
func retryRunHeldSteady(t *testing.T) bool {
	t.Helper()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	seedFixtureAdmin(t, s)
	if _, ok := s.Auth.ByUsername(fixtureAdminUsername); !ok {
		if _, err := s.Auth.Register(fixtureAdminUsername, fixtureAdminPassword, time.Now()); err != nil {
			t.Fatalf("registering the fixture admin: %v", err)
		}
	}
	seeded := totpCounterNow(time.Now())
	seedFactorReplayed(t, s, ts, fixtureAdminUsername)

	c := loggedInClient(t, ts.URL, fixtureAdminUsername, fixtureAdminPassword)
	resp, err := c.Get(ts.URL + "/api/auth/session")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("the second step's retry in loggedInClient is what this checks: the first code was one the server had already seen, and without the retry that fails the whole sign-in; got %d from /api/auth/session, want 200", resp.StatusCode)
	}
	return totpCounterNow(time.Now()) == seeded
}
