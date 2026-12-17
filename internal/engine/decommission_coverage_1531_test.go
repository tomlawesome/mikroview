// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"github.com/tomlawesome/mikroview/internal/ingest"
	"net/netip"
	"strings"
	"testing"
)

// prefixes1531 are the fixed prefixes every spelling is asked about, in
// the order the answer string lists them.
var prefixes1531 = []netip.Prefix{
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.0.2.128/25"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("2001:db8::/32"),
}

func run1531(in string) string {
	out := make([]string, len(prefixes1531))
	for i, p := range prefixes1531 {
		switch elementCoversPrefix(in, p) {
		case ingest.Covers:
			out[i] = "covers"
		case ingest.Excludes:
			out[i] = "excludes"
		case ingest.Unknown:
			out[i] = "unknown"
		default:
			out[i] = "?"
		}
	}
	return strings.Join(out, " ")
}

// Characterisation (#1531): pins what elementCoversPrefix answers today for
// each spelling of an address element, against four fixed prefixes in the
// order 192.0.2.0/24, 192.0.2.128/25, 198.51.100.0/24, 2001:db8::/32.
func TestElementCoversPrefixPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "covers excludes excludes excludes"},
		{"bare v4 b", "198.51.100.7", "excludes excludes covers excludes"},
		{"bare v4 c", "203.0.113.9", "excludes excludes excludes excludes"},
		{"bare v6", "2001:db8::1", "excludes excludes excludes covers"},
		{"v4 cidr host bits", "192.0.2.77/24", "covers covers excludes excludes"},
		{"v4 cidr clean", "192.0.2.0/24", "covers covers excludes excludes"},
		{"v6 cidr", "2001:db8::/32", "excludes excludes excludes covers"},
		{"v6 cidr host bits", "2001:db8::1/32", "excludes excludes excludes covers"},
		{"mapped addr", "::ffff:192.0.2.1", "covers excludes excludes excludes"},
		{"mapped cidr", "::ffff:192.0.2.0/120", "excludes excludes excludes excludes"},
		{"zoned addr", "2001:db8::1%eth0", "excludes excludes excludes excludes"},
		{"zoned cidr", "2001:db8::1%eth0/64", "excludes excludes excludes excludes"},
		{"v4 slash0", "0.0.0.0/0", "covers covers covers excludes"},
		{"v6 slash0", "::/0", "excludes excludes excludes covers"},
		{"spaces addr", " 192.0.2.1 ", "unknown unknown unknown unknown"},
		{"spaces cidr", " 192.0.2.0/24 ", "unknown unknown unknown unknown"},
		{"empty", "", "unknown unknown unknown unknown"},
		{"garbage", "not-an-ip", "unknown unknown unknown unknown"},
		{"v4 bits 33", "192.0.2.1/33", "unknown unknown unknown unknown"},
		{"dash range", "192.0.2.1-192.0.2.9", "covers excludes excludes excludes"},
		{"dash range outside", "198.51.100.1-198.51.100.9", "excludes excludes covers excludes"},
		{"dash range mapped", "::ffff:192.0.2.1-::ffff:192.0.2.9", "covers excludes excludes excludes"},
		{"dash range spaces", "192.0.2.1 - 192.0.2.9", "covers excludes excludes excludes"},
	}
	for _, c := range cases {
		if got := run1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
