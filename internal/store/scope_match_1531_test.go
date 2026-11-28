// SPDX-License-Identifier: AGPL-3.0-only

package store

import (
	"testing"

	"github.com/tomlawesome/mikroview/internal/ipscope"
)

// Characterisation of scopeMatches (#1531): it becomes a caller of
// ipscope.ClassOf, and none of these verdicts may move.
func TestScopeMatchesVerdictsUnderTheHomeScope(t *testing.T) {
	home, err := ipscope.New([]string{"198.51.100.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name     string
		home     *ipscope.Scope
		addr     string
		internal bool
		external bool
	}{
		{"public v4", nil, "192.0.2.8", false, true},
		{"loopback v4", nil, "127.0.0.1", true, false},
		{"mapped public v4", nil, "::ffff:192.0.2.8", false, true},
		{"mapped loopback v4", nil, "::ffff:127.0.0.1", true, false},
		{"home range without the scope is external", nil, "198.51.100.66", false, true},
		{"home range with the scope is internal", home, "198.51.100.66", true, false},
		{"outside the home range stays external", home, "203.0.113.44", false, true},
		{"zoned matches neither", nil, "2001:db8::1%eth0", false, false},
		{"zoned matches neither under a home scope", home, "2001:db8::1%eth0", false, false},
		{"padded address matches neither", nil, " 192.0.2.8 ", false, false},
		{"empty matches neither", nil, "", false, false},
		{"unparsable matches neither", nil, "not-an-ip", false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := scopeMatches(c.home, ScopeInternal, c.addr); got != c.internal {
				t.Errorf("internal: scopeMatches(%q) = %v, want %v", c.addr, got, c.internal)
			}
			if got := scopeMatches(c.home, ScopeExternal, c.addr); got != c.external {
				t.Errorf("external: scopeMatches(%q) = %v, want %v", c.addr, got, c.external)
			}
			if !scopeMatches(c.home, ScopeAny, c.addr) {
				t.Errorf("any: scopeMatches(%q) = false, want true", c.addr)
			}
		})
	}
}
