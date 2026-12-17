// SPDX-License-Identifier: AGPL-3.0-only

package netclass

import (
	"strings"
	"testing"
)

func run1531(in string) string {
	got := parsePlainCIDRs([]byte(in))
	if len(got) == 0 {
		return "dropped"
	}
	s := make([]string, len(got))
	for i, p := range got {
		s[i] = p.String()
	}
	return strings.Join(s, ",")
}

// Characterisation (#1531): pins what parsePlainCIDRs yields today for one
// line. Every documentation-range row is dropped by the reserved-range
// filter (acceptablePrefix) whether or not it parsed, so a "dropped" row
// here does not tell parse failure from the reserved filter apart; only
// the mapped rows, which are not in the reserved list, show parsing.
func TestParsePlainCIDRsPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "dropped"},
		{"bare v4 b", "198.51.100.7", "dropped"},
		{"bare v4 c", "203.0.113.9", "dropped"},
		{"bare v6", "2001:db8::1", "dropped"},
		{"v4 cidr host bits", "192.0.2.77/24", "dropped"},
		{"v4 cidr clean", "192.0.2.0/24", "dropped"},
		{"v6 cidr", "2001:db8::/32", "dropped"},
		{"v6 cidr host bits", "2001:db8::1/32", "dropped"},
		{"mapped addr", "::ffff:192.0.2.1", "dropped"}, // #1531: unmapped, so the IPv4 reserved filter drops it
		{"mapped cidr", "::ffff:192.0.2.0/120", "::ffff:192.0.2.0/120"},
		{"zoned addr", "2001:db8::1%eth0", "dropped"},
		{"zoned cidr", "2001:db8::1%eth0/64", "dropped"},
		{"v4 slash0", "0.0.0.0/0", "dropped"},
		{"v6 slash0", "::/0", "dropped"},
		{"spaces addr", " 192.0.2.1 ", "dropped"},
		{"spaces cidr", " 192.0.2.0/24 ", "dropped"},
		{"empty", "", "dropped"},
		{"garbage", "not-an-ip", "dropped"},
		{"v4 bits 33", "192.0.2.1/33", "dropped"},
	}
	for _, c := range cases {
		if got := run1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
