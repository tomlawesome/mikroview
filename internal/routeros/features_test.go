// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import "testing"

// Each flag flips at exactly its threshold and not a patch release
// before, and a router below the floor gets nothing at all (#1360).
func TestFeaturesFor(t *testing.T) {
	for _, tc := range []struct {
		name     string
		reported string
		want     Features
		wantOK   bool
	}{
		// Below the floor: refused, no fallback (owner, answer 18).
		{"older than the floor", "7.12.1", Features{}, false},
		{"last patch before the floor", "7.17.2", Features{}, false},
		{"much older", "6.49.10", Features{}, false},
		// Unreadable is refused too, never guessed.
		{"empty", "", Features{}, false},
		{"not a version", "stable", Features{}, false},

		// #1601: 7.22.2 and everything older refuse the wizard's block.
		{"the old floor", "7.18.2 (stable)", Features{}, false},
		{"last release the CHR paste refused", "7.22.2", Features{}, false},

		{"the floor", "7.23", Features{LoopContinue: true, FetchFollowsRedirects: true, FetchTrustsBuiltinRoots: true}, true},
		// The exact string a real router sends on a push.
		{"the floor as a router reports it", "7.23.3 (stable)", Features{LoopContinue: true, FetchFollowsRedirects: true, FetchTrustsBuiltinRoots: true}, true},

		{"scheduler days arrive", "7.24", Features{LoopContinue: true, FetchFollowsRedirects: true, SchedulerDays: true, FetchTrustsBuiltinRoots: true}, true},
		{"the drawn newer router", "7.24.4", Features{LoopContinue: true, FetchFollowsRedirects: true, SchedulerDays: true, FetchTrustsBuiltinRoots: true}, true},
		{"far ahead of review", "9.99.99", Features{LoopContinue: true, FetchFollowsRedirects: true, SchedulerDays: true, FetchTrustsBuiltinRoots: true}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := FeaturesFor(tc.reported)
			if got != tc.want || ok != tc.wantOK {
				t.Errorf("FeaturesFor(%q) = %+v, %v; want %+v, %v", tc.reported, got, ok, tc.want, tc.wantOK)
			}
			if AtFloor(tc.reported) != tc.wantOK {
				t.Errorf("AtFloor(%q) = %v, want %v -- it must agree with FeaturesFor's ok", tc.reported, !tc.wantOK, tc.wantOK)
			}
		})
	}
}

// atLeast reads the thresholds with the same parser as a reported
// version, and a threshold that failed to parse would read as "not
// reached" for every router -- silently dropping a feature everywhere.
func TestFeatureThresholdsParse(t *testing.T) {
	min, ok := parseVersion(MinimumVersion)
	if !ok {
		t.Fatalf("MinimumVersion %q does not parse", MinimumVersion)
	}
	for _, v := range []string{loopContinueVersion, fetchFollowsRedirectsVersion, schedulerDaysVersion, fetchTrustsBuiltinRootsVersion} {
		got, ok := parseVersion(v)
		if !ok {
			t.Errorf("threshold %q does not parse", v)
			continue
		}
		// A threshold at or below the floor would be a flag every
		// supported router has, which is a constant, not a feature.
		if compareVersions(got, min) <= 0 {
			t.Errorf("threshold %q is not above MinimumVersion %q", v, MinimumVersion)
		}
	}
}
