// SPDX-License-Identifier: AGPL-3.0-only

package api

// #1777 (third sighting): totpFixtureCode must mint a code that is still
// valid one full TOTP step after it was minted, because a loaded CI
// runner can spend a step between minting a code and presenting it. A
// code minted at the oldest step the server accepts goes stale after one
// step and the login answers 401 "invalid code". These tests check the
// helper against gauntlet.VerifyTOTP at a time they control, so nothing
// sleeps. The step is 30s and VerifyTOTP accepts one step either side of
// now; any counter at or below lastUsedCounter is refused (replay guard).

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
	t.Skip("could not mint inside one step after 5 tries")
	return "", time.Time{}
}

func TestTOTPFixtureCodeSurvivesOneStepOfDelay(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	code, minted := mintStable(t, base, encoded, seeded)
	later := minted.Add(totpTestStep)
	if _, ok := gauntlet.VerifyTOTP(encoded, code, later, seeded); !ok {
		t.Fatalf("a code minted at %s was wanted to still verify one step (%s) later, but VerifyTOTP refused it (the server would answer 401 invalid code)", minted.UTC().Format(time.RFC3339), totpTestStep)
	}
}

func TestTOTPFixtureCodeAcceptedImmediately(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	code, minted := mintStable(t, base, encoded, seeded)
	if _, ok := gauntlet.VerifyTOTP(encoded, code, minted, seeded); !ok {
		t.Fatalf("a freshly minted code was wanted to verify with no time elapsed, but VerifyTOTP refused it")
	}
}

func TestTOTPFixtureCodeTwoCallsMintTwoUnusedCodes(t *testing.T) {
	base, encoded, seeded := totpStepFixture(t)
	first, minted := mintStable(t, base, encoded, seeded)
	second, ok := totpFixtureCode(base, "mia")
	if !ok {
		t.Fatal("second call: wanted a code, got none")
	}
	if first == second {
		t.Fatalf("two calls within one step were wanted to mint different codes, both gave %q", first)
	}
	c1, ok := gauntlet.VerifyTOTP(encoded, first, minted, seeded)
	if !ok {
		t.Fatalf("first code was wanted unused and valid now, but VerifyTOTP refused it")
	}
	if _, ok := gauntlet.VerifyTOTP(encoded, second, minted, c1); !ok {
		t.Fatalf("second code was wanted unused after the first was accepted (counter %d), but VerifyTOTP refused it", c1)
	}
	if _, ok := gauntlet.VerifyTOTP(encoded, second, minted.Add(totpTestStep), c1); !ok {
		t.Fatalf("second code was wanted to survive one step (%s) of delay after the first was accepted, but VerifyTOTP refused it", totpTestStep)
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
