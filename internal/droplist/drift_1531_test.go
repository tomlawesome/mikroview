// SPDX-License-Identifier: AGPL-3.0-only

package droplist

import (
	"testing"
)

func run1531(in string) string {
	p, err := normalizeAddressListEntry(in)
	if err != nil {
		return "err"
	}
	return p.String()
}

// Characterisation (#1531): pins what normalizeAddressListEntry returns today.
func TestNormalizeAddressListEntryPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "192.0.2.1/32"},
		{"bare v4 b", "198.51.100.7", "198.51.100.7/32"},
		{"bare v4 c", "203.0.113.9", "203.0.113.9/32"},
		{"bare v6", "2001:db8::1", "2001:db8::1/128"},
		{"v4 cidr host bits", "192.0.2.77/24", "192.0.2.0/24"},
		{"v4 cidr clean", "192.0.2.0/24", "192.0.2.0/24"},
		{"v6 cidr", "2001:db8::/32", "2001:db8::/32"},
		{"v6 cidr host bits", "2001:db8::1/32", "2001:db8::/32"},
		{"mapped addr", "::ffff:192.0.2.1", "192.0.2.1/32"}, // #1531: unmapped
		{"mapped cidr", "::ffff:192.0.2.0/120", "::ffff:192.0.2.0/120"},
		{"zoned addr", "2001:db8::1%eth0", "2001:db8::1/128"},
		{"zoned cidr", "2001:db8::1%eth0/64", "err"},
		{"v4 slash0", "0.0.0.0/0", "0.0.0.0/0"},
		{"v6 slash0", "::/0", "::/0"},
		{"spaces addr", " 192.0.2.1 ", "err"},
		{"spaces cidr", " 192.0.2.0/24 ", "err"},
		{"empty", "", "err"},
		{"garbage", "not-an-ip", "err"},
		{"v4 bits 33", "192.0.2.1/33", "err"},
	}
	for _, c := range cases {
		if got := run1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
