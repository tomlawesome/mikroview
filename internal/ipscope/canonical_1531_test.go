// SPDX-License-Identifier: AGPL-3.0-only

package ipscope

import (
	"net/netip"
	"testing"
)

// Assumed API (#1531): ClassOf is a method on *Scope, not a package
// function, because internal and external depend on the configured home
// prefixes (a nil *Scope is the default rule, as for IsPublic). Class is a
// named type with the constants Internal and External.
func TestClassOf(t *testing.T) {
	home, err := New([]string{"198.51.100.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		scope  *Scope
		in     string
		want   Class
		wantOK bool
	}{
		{"public v4 is external", nil, "192.0.2.8", External, true},
		{"loopback v4 is internal", nil, "127.0.0.1", Internal, true},
		{"mapped public v4 is external", nil, "::ffff:192.0.2.8", External, true},
		{"mapped loopback v4 is internal", nil, "::ffff:127.0.0.1", Internal, true},
		{"public v6 is external", nil, "2001:db8::1", External, true},
		{"home prefix is internal with the scope", home, "198.51.100.66", Internal, true},
		{"home prefix is external without the scope", nil, "198.51.100.66", External, true},
		{"outside the home prefix stays external", home, "203.0.113.44", External, true},
		{"unparsable has no class", nil, "not-an-ip", "", false},
		{"empty has no class", nil, "", "", false},
		{"a CIDR has no class", nil, "192.0.2.0/24", "", false},
		{"zoned has no class", nil, "2001:db8::1%eth0", "", false},
		{"zoned has no class under a home scope", home, "2001:db8::1%eth0", "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, ok := c.scope.ClassOf(c.in)
			if ok != c.wantOK {
				t.Fatalf("ClassOf(%q) ok = %v, want %v", c.in, ok, c.wantOK)
			}
			if ok && got != c.want {
				t.Errorf("ClassOf(%q) = %v, want %v", c.in, got, c.want)
			}
		})
	}
}

func TestCanonical(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"plain v4 unchanged", "192.0.2.1", "192.0.2.1"},
		{"surrounding spaces trimmed", " 192.0.2.1 ", "192.0.2.1"},
		{"tab and newline trimmed", "\t192.0.2.1\n", "192.0.2.1"},
		{"mapped v4 unmapped", "::ffff:192.0.2.1", "192.0.2.1"},
		{"mapped v4 with spaces", " ::ffff:192.0.2.1 ", "192.0.2.1"},
		{"v6 expanded form shortened", "2001:0db8:0000::1", "2001:db8::1"},
		{"v6 upper case lowered", "2001:DB8::1", "2001:db8::1"},
		{"v6 loopback", "0:0:0:0:0:0:0:1", "::1"},
		{"zone is kept, as netip keeps it", "2001:db8::1%eth0", "2001:db8::1%eth0"},
		{"unparsable returned unchanged", "not-an-ip", "not-an-ip"},
		{"unparsable with spaces returned unchanged", " not-an-ip ", " not-an-ip "},
		{"empty returned unchanged", "", ""},
		{"a CIDR is not an address, returned unchanged", "192.0.2.0/24", "192.0.2.0/24"},
		{"host:port returned unchanged", "192.0.2.1:514", "192.0.2.1:514"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Canonical(c.in); got != c.want {
				t.Errorf("Canonical(%q) = %q, want %q", c.in, got, c.want)
			}
		})
	}
}

// Rows pin config.parseAddressEntry's verdicts (internal/config/config.go)
// one for one; the same rows are pinned there so the move cannot change them.
func TestParsePrefixOrAddr(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		want    string // "" means an error
		wantErr bool
	}{
		{"bare v4 is a /32", "192.0.2.1", "192.0.2.1/32", false},
		{"bare v6 is a /128", "2001:db8::1", "2001:db8::1/128", false},
		{"bare v6 is lowered", "2001:0DB8::1", "2001:db8::1/128", false},
		{"v4 CIDR", "192.0.2.0/24", "192.0.2.0/24", false},
		{"CIDR is masked", "192.0.2.5/24", "192.0.2.0/24", false},
		{"v6 CIDR", "2001:db8::/32", "2001:db8::/32", false},
		{"mapped bare address is unmapped", "::ffff:192.0.2.1", "192.0.2.1/32", false},
		{"mapped CIDR is left as written", "::ffff:192.0.2.0/120", "::ffff:192.0.2.0/120", false},
		{"zoned bare address loses its zone", "2001:db8::1%eth0", "2001:db8::1/128", false},
		{"a /0 is accepted (unlike Parse)", "0.0.0.0/0", "0.0.0.0/0", false},
		{"leading space is refused", " 192.0.2.1", "", true},
		{"empty is refused", "", "", true},
		{"unparsable is refused", "not-an-ip", "", true},
		{"bad prefix length is refused", "192.0.2.1/33", "", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := ParsePrefixOrAddr(c.in)
			if (err != nil) != c.wantErr {
				t.Fatalf("ParsePrefixOrAddr(%q) err = %v, wantErr %v", c.in, err, c.wantErr)
			}
			if c.wantErr {
				if got != (netip.Prefix{}) {
					t.Errorf("ParsePrefixOrAddr(%q) = %v with an error, want the zero Prefix", c.in, got)
				}
				return
			}
			if got.String() != c.want {
				t.Errorf("ParsePrefixOrAddr(%q) = %v, want %v", c.in, got, c.want)
			}
		})
	}
}
