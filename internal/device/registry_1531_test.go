// SPDX-License-Identifier: AGPL-3.0-only

package device

import (
	"github.com/tomlawesome/mikroview/internal/config"
	"strings"
	"testing"
)

func run1531(in string) string {
	r := NewRegistry([]config.Device{{ID: "d", SourceIP: in}})
	got := r.OwnPrefixes()
	if len(got) == 0 {
		return "none"
	}
	s := make([]string, len(got))
	for i, p := range got {
		s[i] = p.String()
	}
	return strings.Join(s, ",")
}

// Characterisation (#1531): pins what Registry.OwnPrefixes makes of a
// configured device's SourceIP today (registry construction runs it through
// normalizeIP, then OwnPrefixes parses it and keeps IPv4 only).
func TestOwnPrefixesAddressPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "192.0.2.1/32"},
		{"bare v4 b", "198.51.100.7", "198.51.100.7/32"},
		{"bare v4 c", "203.0.113.9", "203.0.113.9/32"},
		{"bare v6", "2001:db8::1", "none"},
		{"v4 cidr host bits", "192.0.2.77/24", "none"},
		{"v4 cidr clean", "192.0.2.0/24", "none"},
		{"v6 cidr", "2001:db8::/32", "none"},
		{"v6 cidr host bits", "2001:db8::1/32", "none"},
		{"mapped addr", "::ffff:192.0.2.1", "192.0.2.1/32"},
		{"mapped cidr", "::ffff:192.0.2.0/120", "none"},
		{"zoned addr", "2001:db8::1%eth0", "none"},
		{"zoned cidr", "2001:db8::1%eth0/64", "none"},
		{"v4 slash0", "0.0.0.0/0", "none"},
		{"v6 slash0", "::/0", "none"},
		{"spaces addr", " 192.0.2.1 ", "192.0.2.1/32"},
		{"spaces cidr", " 192.0.2.0/24 ", "none"},
		{"empty", "", "none"},
		{"garbage", "not-an-ip", "none"},
		{"v4 bits 33", "192.0.2.1/33", "none"},
	}
	for _, c := range cases {
		if got := run1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
