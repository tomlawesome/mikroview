// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http/httptest"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
)

// doors1638 returns the doors panel entry for one input accept rule on
// the WAN interface carrying the given connection-state (nil = none).
func doors1638(t *testing.T, state ingest.RouterOSList) wanDeviceDoors {
	t.Helper()
	s, _ := newTestServer(t)
	if err := s.RouterState.Apply("core", ingest.Payload{
		Kind: ingest.KindFilterRule, Page: 1, Pages: 1,
		FilterRules: []ingest.FilterRule{
			{Ordinal: 1, Chain: "input", Action: "accept", Protocol: "tcp", DstPort: "22",
				InInterface: "ether1", ConnectionState: state},
		},
	}, time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.mux())
	t.Cleanup(ts.Close)
	return getWANDoors(t, ts, "?device=core&wan=ether1").Devices[0]
}

// #1638: judged like the same rule without a connection-state when the
// states admit new connections; left out when they cannot.
func TestWANDoors1638ConnectionStateAdmittingNewIsJudgedLikeNoState(t *testing.T) {
	t.Parallel()
	base := doors1638(t, nil)
	if len(base.Doors) != 1 {
		t.Fatalf("baseline rule without connection-state should be one door, got doors %+v unjudged %+v", base.Doors, base.Unjudged)
	}
	cases := []struct {
		name  string
		state ingest.RouterOSList
	}{
		{"new", ingest.RouterOSList{"new"}},
		{"new+established", ingest.RouterOSList{"new", "established"}},
		{"new+established+related", ingest.RouterOSList{"new", "established", "related"}},
		{"!invalid", ingest.RouterOSList{"!invalid"}},
		{"!established", ingest.RouterOSList{"!established"}},
		{"!related", ingest.RouterOSList{"!related"}},
		{"!untracked", ingest.RouterOSList{"!untracked"}},
		{"!established,!related", ingest.RouterOSList{"!established", "!related"}},
		{"!established,related", ingest.RouterOSList{"!established", "related"}},
		{"!established,related,untracked", ingest.RouterOSList{"!established", "related", "untracked"}},
		{"!invalid,established", ingest.RouterOSList{"!invalid", "established"}},
		{"empty", ingest.RouterOSList{""}},
		{"empty,empty", ingest.RouterOSList{"", ""}},
		{"lone !", ingest.RouterOSList{"!"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := doors1638(t, tc.state)
			if len(got.Doors) != len(base.Doors) || len(got.Unjudged) != len(base.Unjudged) {
				t.Fatalf("connection-state %v: want %d doors and %d unjudged like the same rule without a state, got doors %+v unjudged %+v",
					tc.state, len(base.Doors), len(base.Unjudged), got.Doors, got.Unjudged)
			}
			if len(got.Doors) == 1 && got.Doors[0] != base.Doors[0] {
				t.Fatalf("connection-state %v: door differs from the no-state door: %+v vs %+v", tc.state, got.Doors[0], base.Doors[0])
			}
		})
	}
}

func TestWANDoors1638ConnectionStateNotAdmittingNewStaysLeftOut(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		state ingest.RouterOSList
	}{
		{"established", ingest.RouterOSList{"established"}},
		{"related", ingest.RouterOSList{"related"}},
		{"untracked", ingest.RouterOSList{"untracked"}},
		{"established,related", ingest.RouterOSList{"established", "related"}},
		{"established,related,untracked", ingest.RouterOSList{"established", "related", "untracked"}},
		{"!new", ingest.RouterOSList{"!new"}},
		{"!new,invalid", ingest.RouterOSList{"!new", "invalid"}},
		{"!invalid,new", ingest.RouterOSList{"!invalid", "new"}},
		{"!new,!invalid", ingest.RouterOSList{"!new", "!invalid"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := doors1638(t, tc.state)
			if len(got.Doors) != 0 || len(got.Unjudged) != 0 {
				t.Fatalf("connection-state %v cannot admit new connections, want nothing listed, got doors %+v unjudged %+v",
					tc.state, got.Doors, got.Unjudged)
			}
		})
	}
}
