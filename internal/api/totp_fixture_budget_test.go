// SPDX-License-Identifier: AGPL-3.0-only

package api

// #1777 (third sighting): a sign-in must not spuriously fail when a TOTP
// step elapses between minting a code and presenting it. The design:
// totpFixtureCode mints at the oldest step the server accepts, which
// keeps three codes per 30s window (several tests sign in three times in
// one window), so a code can go stale after one step; loggedInClient
// retries the second step once with a freshly minted code. These tests
// check that against gauntlet.VerifyTOTP at a time they control, so
// nothing sleeps. VerifyTOTP accepts one step either side of now and
// refuses any counter at or below lastUsedCounter (replay guard).

import (
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"
)

const totpTestStep = 30 * time.Second

// totpStepFixture remembers a fresh factor under a unique base, in the
// state seedFactor leaves one in (confirmed two steps ago), and returns
// the encoded secret, that last-used counter, and a stable mint time.
func totpStepFixture(t *testing.T) (base, encoded string, seeded uint64) {
	t.Helper()
	secret, err := gauntlet.GenerateTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	base = "http://totp-step-fixture/" + t.Name()
	seeded = totpCounterNow(time.Now()) - 2
	rememberTOTPFactor(base, "mia", secret, seeded)
	return base, gauntlet.EncodeTOTPSecret(secret), seeded
}

// mintStable calls totpFixtureCode and returns the code with the time
// it was minted, retrying if a step boundary fell inside the call so the
// instant is unambiguous.
func mintStable(t *testing.T, base string, encoded string, seeded uint64) (string, time.Time) {
	t.Helper()
	for i := 0; i < 5; i++ {
		before := time.Now()
		code, ok := totpFixtureCode(base, "mia")
		after := time.Now()
		if !ok {
			t.Fatalf("totpFixtureCode(%q): wanted a code, got none", "mia")
		}
		if totpCounterNow(before) == totpCounterNow(after) {
			return code, before
		}
		// Boundary crossed: re-seed so the retry starts from the same state.
		secret, err := gauntlet.DecodeTOTPSecret(encoded)
		if err != nil {
			t.Fatal(err)
		}
		rememberTOTPFactor(base, "mia", secret, seeded)
	}
	t.Fatalf("a stable mint could not be taken inside one step in 5 tries; the budget check cannot run without one")
	return "", time.Time{}
}

func TestTOTPFixtureCodeAcceptedImmediately(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	code, minted := mintStable(t, base, encoded, seeded)
	if _, ok := gauntlet.VerifyTOTP(encoded, code, minted, seeded); !ok {
		t.Fatalf("a freshly minted code was wanted to verify with no time elapsed, but VerifyTOTP refused it")
	}
}

func TestTOTPFixtureCodeThreeSignInsInOneWindow(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	// The whole three-mint sequence must sit inside one step, or a later
	// code can fall outside the window at the fixed minted time. If a
	// boundary fell anywhere in the sequence, re-seed and start again.
	var codes []string
	var minted time.Time
	stable := false
	for try := 0; try < 5 && !stable; try++ {
		secret, err := gauntlet.DecodeTOTPSecret(encoded)
		if err != nil {
			t.Fatal(err)
		}
		rememberTOTPFactor(base, "mia", secret, seeded)
		start := time.Now()
		codes = codes[:0]
		for i := 0; i < 3; i++ {
			c, ok := totpFixtureCode(base, "mia")
			if !ok {
				t.Fatalf("sign-in %d of 3 inside one window: wanted a code, got none; three sign-ins inside one window must keep working", i+1)
			}
			codes = append(codes, c)
		}
		if totpCounterNow(start) == totpCounterNow(time.Now()) {
			minted, stable = start, true
		}
	}
	if !stable {
		t.Fatalf("a stable run of three mints could not be taken inside one step in 5 tries")
	}
	last := seeded
	for i, c := range codes {
		matched, ok := gauntlet.VerifyTOTP(encoded, c, minted, last)
		if !ok {
			t.Fatalf("sign-in %d of 3 inside one window: wanted the code accepted after counter %d, but VerifyTOTP refused it; three sign-ins inside one window must keep working", i+1, last)
		}
		if matched <= last {
			t.Fatalf("sign-in %d: wanted the replay guard to advance past %d, matched %d", i+1, last, matched)
		}
		last = matched
	}
}

func TestTOTPFixtureCodeGoesStaleAfterOneStep(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	code, minted := mintStable(t, base, encoded, seeded)
	if _, ok := gauntlet.VerifyTOTP(encoded, code, minted.Add(totpTestStep), seeded); ok {
		t.Fatalf("the first code was wanted stale one step later (the reason the sign-in retries), but VerifyTOTP still accepted it")
	}
}

func TestTOTPFixtureCodeRetryAfterStepIsAccepted(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	_, minted := mintStable(t, base, encoded, seeded)
	later := minted.Add(totpTestStep)
	retry, ok := totpFixtureCode(base, "mia")
	if !ok {
		t.Fatal("retry mint: wanted a code, got none")
	}
	if _, ok := gauntlet.VerifyTOTP(encoded, retry, later, seeded); !ok {
		t.Fatalf("the code minted for the retry was wanted accepted one step (%s) after the first, but VerifyTOTP refused it", totpTestStep)
	}
}

func TestTOTPFixtureCodeNeverRepeatsAcceptedCounter(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	first, minted := mintStable(t, base, encoded, seeded)
	spent, ok := gauntlet.VerifyTOTP(encoded, first, minted, seeded)
	if !ok {
		t.Fatalf("first code was wanted valid now, but VerifyTOTP refused it")
	}
	for i := 0; i < 2; i++ {
		next, ok := totpFixtureCode(base, "mia")
		if !ok {
			return // refusing to mint rather than repeat is allowed
		}
		if next == first {
			t.Fatalf("mint %d repeated the code already accepted at counter %d; a spent counter was wanted never minted again", i+2, spent)
		}
		if _, ok := gauntlet.VerifyTOTP(encoded, first, minted, spent); ok {
			t.Fatalf("VerifyTOTP accepted a replay of counter %d; wanted the replay guard to refuse it", spent)
		}
		c, ok := gauntlet.VerifyTOTP(encoded, next, minted, spent)
		if !ok {
			t.Fatalf("mint %d was wanted unused after counter %d was spent, but VerifyTOTP refused it", i+2, spent)
		}
		spent = c
	}
}
