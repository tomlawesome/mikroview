// SPDX-License-Identifier: AGPL-3.0-only

package droplist

import (
	"errors"
	"testing"
)

func errClass1531(err error) string {
	switch {
	case err == nil:
		return "ok"
	case errors.Is(err, ErrInvalidCIDR):
		return "ErrInvalidCIDR"
	case errors.Is(err, ErrNotIPv4):
		return "ErrNotIPv4"
	case errors.Is(err, ErrTooBroad):
		return "ErrTooBroad"
	case errors.Is(err, ErrNotPublic):
		return "ErrNotPublic"
	case errors.Is(err, ErrRouterOwn):
		return "ErrRouterOwn"
	}
	return "other:" + err.Error()
}

func runParseCIDR1531(in string) string {
	p, err := parseCIDR(in)
	if err != nil {
		return errClass1531(err)
	}
	return p.String()
}

func runValidate1531(in string) string {
	p, err := Validate(in, nil)
	if err != nil {
		return errClass1531(err)
	}
	return p.String()
}

// Characterisation (#1531): pins what droplist.parseCIDR returns today.
func TestParseCIDRPins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "192.0.2.1/32"},
		{"bare v4 b", "198.51.100.7", "198.51.100.7/32"},
		{"bare v4 c", "203.0.113.9", "203.0.113.9/32"},
		{"bare v6", "2001:db8::1", "2001:db8::1/128"},
		{"v4 cidr host bits", "192.0.2.77/24", "192.0.2.77/24"},
		{"v4 cidr clean", "192.0.2.0/24", "192.0.2.0/24"},
		{"v6 cidr", "2001:db8::/32", "2001:db8::/32"},
		{"v6 cidr host bits", "2001:db8::1/32", "2001:db8::1/32"},
		{"mapped addr", "::ffff:192.0.2.1", "::ffff:192.0.2.1/128"},
		{"mapped cidr", "::ffff:192.0.2.0/120", "::ffff:192.0.2.0/120"},
		{"zoned addr", "2001:db8::1%eth0", "2001:db8::1/128"},
		{"zoned cidr", "2001:db8::1%eth0/64", "2001:db8::1/128"},
		{"v4 slash0", "0.0.0.0/0", "0.0.0.0/0"},
		{"v6 slash0", "::/0", "::/0"},
		{"spaces addr", " 192.0.2.1 ", "ErrInvalidCIDR"},
		{"spaces cidr", " 192.0.2.0/24 ", "ErrInvalidCIDR"},
		{"empty", "", "ErrInvalidCIDR"},
		{"garbage", "not-an-ip", "ErrInvalidCIDR"},
		{"v4 bits 33", "192.0.2.1/33", "ErrInvalidCIDR"},
	}
	for _, c := range cases {
		if got := runParseCIDR1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

// Characterisation (#1531): pins what droplist.Validate (parseCIDR plus the
// IPv4-only refusal and the later gates) returns today. Documentation ranges
// are non-public, so an IPv4 row that passes the IPv4 and /24 gates ends in
// ErrNotPublic.
func TestValidatePins1531(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"bare v4 a", "192.0.2.1", "ErrNotPublic"},
		{"bare v4 b", "198.51.100.7", "ErrNotPublic"},
		{"bare v4 c", "203.0.113.9", "ErrNotPublic"},
		{"bare v6", "2001:db8::1", "ErrNotIPv4"},
		{"v4 cidr host bits", "192.0.2.77/24", "ErrNotPublic"},
		{"v4 cidr clean", "192.0.2.0/24", "ErrNotPublic"},
		{"v6 cidr", "2001:db8::/32", "ErrNotIPv4"},
		{"v6 cidr host bits", "2001:db8::1/32", "ErrNotIPv4"},
		{"mapped addr", "::ffff:192.0.2.1", "ErrNotIPv4"},
		{"mapped cidr", "::ffff:192.0.2.0/120", "ErrNotIPv4"},
		{"zoned addr", "2001:db8::1%eth0", "ErrNotIPv4"},
		{"zoned cidr", "2001:db8::1%eth0/64", "ErrNotIPv4"},
		{"v4 slash0", "0.0.0.0/0", "ErrTooBroad"},
		{"v6 slash0", "::/0", "ErrNotIPv4"},
		{"spaces addr", " 192.0.2.1 ", "ErrInvalidCIDR"},
		{"spaces cidr", " 192.0.2.0/24 ", "ErrInvalidCIDR"},
		{"empty", "", "ErrInvalidCIDR"},
		{"garbage", "not-an-ip", "ErrInvalidCIDR"},
		{"v4 bits 33", "192.0.2.1/33", "ErrInvalidCIDR"},
	}
	for _, c := range cases {
		if got := runValidate1531(c.in); got != c.want {
			t.Errorf("case %q (%q): got %q, want %q", c.name, c.in, got, c.want)
		}
	}
}
