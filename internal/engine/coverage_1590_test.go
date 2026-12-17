// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"testing"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/watchlist"
)

// #1590: RouterOS's fasttrack dummy rule (a dynamic row, #1577) is not an
// operator rule, so it must not make "rules exist but none log" out of
// "no rule".
func fasttrackDummy() ingest.FilterRule {
	return ingest.FilterRule{
		Chain:   "forward",
		Action:  "passthrough",
		Comment: "special dummy rule to show fasttrack counters",
		Dynamic: true,
	}
}

func TestCoverageSkipsTheFasttrackDummyRule(t *testing.T) {
	entry := watchlist.Entry{ID: "e", Ports: []int{22}}
	// A table holding only the dummy row is a table with no rules.
	if got := coverageForEntry(entry, coverageDevice(fasttrackDummy())); got != CoverageUnknown {
		t.Errorf("dummy row only = %v, want %v", got, CoverageUnknown)
	}
	// Dummy first, then a real logging rule: the real one decides.
	real := coverageLogs(ingest.FilterRule{Chain: "forward", Action: "accept"})
	if got := coverageForEntry(entry, coverageDevice(fasttrackDummy(), real)); got != CoverageOK {
		// The accept rule has no port restriction, so it admits port 22:
		// ruleCovers says Covers and the entry is CoverageOK. Any other
		// verdict means the dummy row changed what a real rule decides.
		t.Errorf("dummy then logging rule = %v, want %v", got, CoverageOK)
	}
}
