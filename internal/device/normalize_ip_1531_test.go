// SPDX-License-Identifier: AGPL-3.0-only

package device

import "testing"

// Characterisation of normalizeIP (#1531). It becomes ipscope.Canonical.
// Its contract is that unparsable input comes back unchanged.
func TestNormalizeIPVerdicts(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"plain v4", "192.0.2.1", "192.0.2.1"},
		// net.IP.String already prints a mapped address as dotted v4.
		{"mapped v4 is already unmapped", "::ffff:192.0.2.1", "192.0.2.1"},
		{"v6 expanded form shortened", "2001:0db8:0000::1", "2001:db8::1"},
		{"v6 upper case lowered", "2001:DB8::1", "2001:db8::1"},
		{"unparsable unchanged", "not-an-ip", "not-an-ip"},
		{"empty unchanged", "", ""},
		{"zoned unchanged (net.ParseIP refuses a zone)", "2001:db8::1%eth0", "2001:db8::1%eth0"},
		{"a CIDR unchanged", "192.0.2.0/24", "192.0.2.0/24"},
		// The registry key now goes through ipscope.Canonical, which also
		// writes a zoned address in netip's form (review, #1531).
		{"zoned v6 expanded form shortened", "2001:0DB8:0000::1%eth0", "2001:db8::1%eth0"},
		{"zoned mapped v4 is unmapped", "::ffff:192.0.2.1%eth0", "192.0.2.1"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := normalizeIP(c.in); got != c.want {
				t.Errorf("normalizeIP(%q) = %q, want %q", c.in, got, c.want)
			}
		})
	}
}

// #1531: the registry's key now trims, as ipscope.Canonical does and as
// syslog.normaliseHost already did while claiming to match the registry.
// Today normalizeIP returns " 192.0.2.1 " unchanged, so these rows fail.
func TestNormalizeIPTrimsSurroundingSpace(t *testing.T) {
	for _, in := range []string{" 192.0.2.1 ", "\t192.0.2.1\n", " ::ffff:192.0.2.1 "} {
		if got := normalizeIP(in); got != "192.0.2.1" {
			t.Errorf("normalizeIP(%q) = %q, want %q (#1531: trim)", in, got, "192.0.2.1")
		}
	}
}
