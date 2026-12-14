// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"testing"

	"github.com/tomlawesome/gauntlet"
)

// The people section says "50 failed sign-ins in a row" of a disabled
// account (frontend/src/lib/holds.ts), and so does docs/configuration.md.
// The users list does not carry the number, so a gauntlet release that
// changes it must fail here.
func TestDisabledSignInLimitIsTheNumberTheScreenStates(t *testing.T) {
	t.Parallel()
	if gauntlet.MaxConsecutiveLoginFailures != 50 {
		t.Fatalf("gauntlet disables a sign-in after %d failures in a row; the people section says 50", gauntlet.MaxConsecutiveLoginFailures)
	}
}
