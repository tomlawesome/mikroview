// SPDX-License-Identifier: AGPL-3.0-only

package retention

import "testing"

// The history bounds have one home (#1512): the lowest layer, so config
// and api reference them rather than typing their own copies. The values
// are the ones the UI and the config validator already enforce, pinned
// here so moving them cannot change them.
func TestHistoryBoundsConstants(t *testing.T) {
	if DefaultDays != 30 {
		t.Errorf("DefaultDays = %d, want 30", DefaultDays)
	}
	if int64(DefaultMaxBytes) != 1<<30 {
		t.Errorf("DefaultMaxBytes = %d, want 1 GiB (%d)", int64(DefaultMaxBytes), int64(1<<30))
	}
	// The same value config.MinRetentionBytes has today: below about a
	// megabyte the cap is smaller than one day at any realistic rate.
	if int64(MinBytes) != 1<<20 {
		t.Errorf("MinBytes = %d, want 1 MiB (%d)", int64(MinBytes), int64(1<<20))
	}
	if MaxDays != 365 {
		t.Errorf("MaxDays = %d, want 365", MaxDays)
	}
}
