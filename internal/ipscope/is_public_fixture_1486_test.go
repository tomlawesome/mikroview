// SPDX-License-Identifier: AGPL-3.0-only

package ipscope

import (
	"encoding/json"
	"net/netip"
	"os"
	"testing"
)

// The same rows drive frontend/src/lib/isPublicIp.1486.test.ts, so the
// browser's isPublicIp and (*Scope).IsPublic cannot drift (#1486).
func TestIsPublicSharedFixture(t *testing.T) {
	raw, err := os.ReadFile("testdata/is_public_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Addr   string   `json:"addr"`
			Public bool     `json:"public"`
			Why    string   `json:"why"`
			Home   []string `json:"home"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	for _, c := range f.Cases {
		sc, err := New(c.Home)
		if err != nil {
			t.Fatalf("%s: %v", c.Addr, err)
		}
		if got := sc.IsPublic(netip.MustParseAddr(c.Addr)); got != c.Public {
			t.Errorf("%s (%s) home=%v: IsPublic = %v, want %v", c.Addr, c.Why, c.Home, got, c.Public)
		}
	}
}
