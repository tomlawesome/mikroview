// SPDX-License-Identifier: AGPL-3.0-only

package blocklist

import (
	"strings"
	"testing"
)

func run1531(in string) string {
	got, _, err := parseEmergingThreatsCompromised([]byte(in))
	if err != nil {
		return "err"
	}
	if len(got) == 0 {
		return "skipped"
	}
	s := make([]string, len(got))
	for i, p := range got {
		s[i] = p.String()
	}
	return strings.Join(s, ",")
}

// Characterisation (#1531): pins what the bare-address-to-prefix step in
// parseEmergingThreatsCompromised yields today for one line.
func TestEmergingThreatsBareAddressPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "192.0.2.1/32"},
		{"bare v4 b", "198.51.100.7", "198.51.100.7/32"},
		{"bare v4 c", "203.0.113.9", "203.0.113.9/32"},
		{"bare v6", "2001:db8::1", "2001:db8::1/128"},
		{"v4 cidr host bits", "192.0.2.77/24", "skipped"},
		{"v4 cidr clean", "192.0.2.0/24", "skipped"},
		{"v6 cidr", "2001:db8::/32", "skipped"},
		{"v6 cidr host bits", "2001:db8::1/32", "skipped"},
		{"mapped addr", "::ffff:192.0.2.1", "192.0.2.1/32"}, // #1531: unmapped
		{"mapped cidr", "::ffff:192.0.2.0/120", "skipped"},
		{"zoned addr", "2001:db8::1%eth0", "2001:db8::1/128"},
		{"zoned cidr", "2001:db8::1%eth0/64", "2001:db8::1/128"},
		{"v4 slash0", "0.0.0.0/0", "skipped"},
		{"v6 slash0", "::/0", "skipped"},
		{"spaces addr", " 192.0.2.1 ", "192.0.2.1/32"},
		{"spaces cidr", " 192.0.2.0/24 ", "skipped"},
		{"empty", "", "skipped"},
		{"garbage", "not-an-ip", "skipped"},
		{"v4 bits 33", "192.0.2.1/33", "skipped"},
	}
	for _, c := range cases {
		if got := run1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
