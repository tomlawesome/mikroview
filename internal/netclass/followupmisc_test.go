// SPDX-License-Identifier: AGPL-3.0-only

package netclass

import "testing"

// #1547 A4-F6: a feed whose ranges nest (AWS does) must resolve to the
// most specific range containing the address, and an address after the
// nested block must still reach the enclosing range's detail.
func TestFollowupMiscNestedDetailRanges(t *testing.T) {
	c := build(t, map[Source][]classifiedPrefix{
		SourceAWS: {
			cp(t, "198.51.100.0/24", "eu-west-1"),
			cp(t, "198.51.100.64/26", "eu-west-2"),
		},
	}, SourceAWS)

	for _, tc := range []struct{ ip, want string }{
		{"198.51.100.70", "eu-west-2"},  // inside the nested block
		{"198.51.100.10", "eu-west-1"},  // before it
		{"198.51.100.200", "eu-west-1"}, // after it: fails today (search lands on the nested range, which does not reach)
	} {
		got := c.Lookup(tc.ip)
		if !got.Matched || got.Source != SourceAWS {
			t.Fatalf("Lookup(%s) = %+v, want an AWS match", tc.ip, got)
		}
		if got.Detail != tc.want {
			t.Errorf("Lookup(%s).Detail = %q, want %q", tc.ip, got.Detail, tc.want)
		}
	}
}

// Guard: disjoint ranges keep resolving to their own detail, and the
// category and source are decided by the set even when nesting confuses
// the detail.
func TestFollowupMiscDisjointDetailRangesUnchanged(t *testing.T) {
	c := build(t, map[Source][]classifiedPrefix{
		SourceAWS: {
			cp(t, "198.51.100.0/25", "eu-west-1"),
			cp(t, "198.51.100.128/25", "us-east-1"),
		},
	}, SourceAWS)
	for _, tc := range []struct{ ip, want string }{
		{"198.51.100.1", "eu-west-1"},
		{"198.51.100.129", "us-east-1"},
	} {
		if got := c.Lookup(tc.ip); got.Detail != tc.want {
			t.Errorf("Lookup(%s).Detail = %q, want %q", tc.ip, got.Detail, tc.want)
		}
	}
	if got := c.Lookup("203.0.113.1"); got.Matched {
		t.Errorf("an unlisted address matched: %+v", got)
	}
}
