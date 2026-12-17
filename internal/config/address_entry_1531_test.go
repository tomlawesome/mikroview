// SPDX-License-Identifier: AGPL-3.0-only

package config

import "testing"

// Characterisation of parseAddressEntry (#1531): it is the canonical
// bare-address-or-CIDR parser that ipscope.ParsePrefixOrAddr takes over, so
// these verdicts must not move. Same rows as ipscope's TestParsePrefixOrAddr.
func TestParseAddressEntryVerdicts(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string // "" means refused
	}{
		{"bare v4 is a /32", "192.0.2.1", "192.0.2.1/32"},
		{"bare v6 is a /128", "2001:db8::1", "2001:db8::1/128"},
		{"bare v6 is lowered", "2001:0DB8::1", "2001:db8::1/128"},
		{"v4 CIDR", "192.0.2.0/24", "192.0.2.0/24"},
		{"CIDR is masked", "192.0.2.5/24", "192.0.2.0/24"},
		{"v6 CIDR", "2001:db8::/32", "2001:db8::/32"},
		{"mapped bare address is unmapped", "::ffff:192.0.2.1", "192.0.2.1/32"},
		{"mapped CIDR is left as written", "::ffff:192.0.2.0/120", "::ffff:192.0.2.0/120"},
		{"zoned bare address loses its zone", "2001:db8::1%eth0", "2001:db8::1/128"},
		{"a /0 is accepted", "0.0.0.0/0", "0.0.0.0/0"},
		{"leading space is refused", " 192.0.2.1", ""},
		{"empty is refused", "", ""},
		{"unparsable is refused", "not-an-ip", ""},
		{"bad prefix length is refused", "192.0.2.1/33", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p, ok := parseAddressEntry(c.in)
			if ok != (c.want != "") {
				t.Fatalf("parseAddressEntry(%q) ok = %v, want %v", c.in, ok, c.want != "")
			}
			if ok && p.String() != c.want {
				t.Errorf("parseAddressEntry(%q) = %v, want %v", c.in, p, c.want)
			}
		})
	}
}
