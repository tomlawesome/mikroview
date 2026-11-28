// SPDX-License-Identifier: AGPL-3.0-only

// Package ipscope is the one inside/outside classifier for event
// addresses (#1481). Packages used to keep their own stateless copy of
// the predicate; networks.home gives it configured state, and copies of
// state drift, so they share this one.
//
// It is also the one home (#1531) for three rules about address text:
//
//   - ClassOf: is this address text internal or external? store's scope
//     filter, engine's scope matching, its dispatch index and its
//     compiled conditions all ask here, so the index can never skip a
//     definition its own conditions would match.
//   - Canonical: the text an address is keyed by (device registry,
//     syslog's configured-source set, the API's peer address, config's
//     device ids and duplicate check).
//   - ParsePrefixOrAddr: a bare address or a CIDR as a prefix (config's
//     address lists, droplist's drift comparison, netclass and blocklist
//     feeds, engine's decommission coverage). Each caller keeps its own
//     floor, trimming and family rules on top. Two keep their own parser:
//     droplist.parseCIDR, because Validate must see an IPv4-mapped
//     address as IPv6 to refuse it and its result is not masked until
//     after the width check; and device.Registry.OwnPrefixes, which takes
//     bare IPv4 addresses only and would need two checks on top (no CIDR,
//     no mapped address) to keep its answers.
//
// It is deliberately not an outbound-dial guard: geoip.IsPublicUnicast
// and oui's isPublicUnicast stay separate and stricter. A home set only
// ever makes addresses internal, so it can never widen what is dialled.
//
// # Every public-address rule in the repo
//
// They serve different purposes and are not merged (#1437, #1531). Each
// row says what its code does; "the reserved table" is the list
// geoip, oui and netclass each carry (equal sets, checked by a test in
// internal/netclass): this-network, RFC 1918, CGNAT (RFC 6598),
// loopback, link-local, IETF protocol assignments, the three RFC 5737
// documentation ranges, benchmarking (RFC 2544), multicast and the
// future-use block for IPv4; loopback, unspecified, unique local,
// link-local, multicast and 2001:db8::/32 for IPv6.
//
//	purpose                   function                        rule
//	------------------------  ------------------------------  ------------------------------------------
//	event address             ipscope (*Scope).IsPublic,      public unless private (RFC 1918, unique
//	inside/outside: store     ClassOf                         local), loopback, unspecified or link-
//	and engine scope, geo                                     local (unicast or multicast), or in
//	lookup, reputation                                        networks.home; a mapped address is
//	                                                          unmapped first. CGNAT, documentation
//	                                                          ranges and other multicast count as
//	                                                          public. ClassOf gives no class to a zoned
//	                                                          or unparsable address.
//
//	host register, mirroring  hosts.isPublicIP                dotted-quad IPv4 text only, octets not
//	the browser's isPublicIp                                  range-checked; anything else (IPv6, empty)
//	                                                          is not public. Not public if RFC 1918,
//	                                                          loopback, link-local or this-network by
//	                                                          its leading octets, or in networks.home.
//
//	dossier peer display      dossier.scopeOf                 "local" if private, loopback, link-local
//	scope                                                     unicast, any multicast, unspecified or in
//	                                                          networks.home; "unknown" if unparsable;
//	                                                          otherwise "internet".
//
//	what may become a         droplist.Validate, isPublic     IPv4 only (a mapped address is refused),
//	droplist entry pushed to                                  no wider than /24; refuses private,
//	the router                                                loopback, link-local, multicast and
//	                                                          unspecified, and nonPublicRanges: this-
//	                                                          network, CGNAT, IETF protocol assignments,
//	                                                          documentation, benchmarking, future use.
//
//	outbound dial guard       geoip.IsPublicUnicast           refuses unspecified, loopback, multicast,
//	(SSRF), and the filter                                    link-local, private and interface-local
//	on GET /api/geo/lookup                                    multicast, and anything in the reserved
//	                                                          table; unmaps first.
//
//	outbound dial guard       oui.isPublicUnicast             the same rule, with its own copy of the
//	(SSRF)                                                    table; the caller unmaps.
//
//	outbound dial guard       netclass.isPublicUnicast        the same rule, through netclass's table
//	(SSRF)                                                    (overlapsReserved); the caller unmaps.
//
//	blocklist lines, checked  routeros specialV4, specialV6   refuses this-network, RFC 1918, CGNAT,
//	on the router by the      (blocklist_loader.go)           loopback, link-local and everything from
//	generated loader script                                   multicast up for IPv4; ::/8, unique local,
//	                                                          link-local and multicast for IPv6; and
//	                                                          anything wider than /8 (IPv4) or /16
//	                                                          (IPv6). Documentation ranges are not
//	                                                          refused.
//
//	the "private" trusted-    config.privateProxyRanges       trusts loopback, RFC 1918, CGNAT and link-
//	proxy shorthand                                           local, and IPv6 loopback, unique local and
//	                                                          link-local.
//
//	discovery traffic that    watchlist.isStructurallyExempt  limited broadcast, multicast, link-local
//	inverted watchlist        (invert.go)                     unicast and multicast; not a
//	entries skip                                              public/private rule, listed so it is not
//	                                                          mistaken for one.
//
// CGNAT (RFC 6598) is public to ipscope.IsPublic -- an event from or to
// it is external -- but reserved to droplist, the three dial guards and
// the router-side blocklist check, and trusted by the "private" proxy
// shorthand. The disagreement is kept on purpose (owner decision,
// 2026-11-18, question 8a on #1437).
package ipscope

import (
	"fmt"
	"net/netip"
	"strings"
)

// Class is an address's side of the inside/outside line.
type Class string

// The two classes ClassOf gives an address.
const (
	Internal Class = "internal"
	External Class = "external"
)

// Scope is the default address-only rule plus the configured home
// prefixes. A nil *Scope is the default rule alone.
type Scope struct {
	home []netip.Prefix
}

// New parses the networks.home entries. A /0 is refused: it would make
// every address internal and silently switch off every outside-facing
// detection, which is never what someone listing their inside means.
func New(prefixes []string) (*Scope, error) {
	s := &Scope{home: make([]netip.Prefix, 0, len(prefixes))}
	for _, p := range prefixes {
		pfx, err := Parse(p)
		if err != nil {
			return nil, err
		}
		s.home = append(s.home, pfx)
	}
	return s, nil
}

// Parse checks one networks.home entry, so config validation and New
// reject exactly the same inputs.
func Parse(s string) (netip.Prefix, error) {
	pfx, err := netip.ParsePrefix(s)
	if err != nil {
		return netip.Prefix{}, fmt.Errorf("%q is not a CIDR prefix: %w", s, err)
	}
	if pfx.Bits() == 0 {
		return netip.Prefix{}, fmt.Errorf("%q covers every address; list the inside networks instead", s)
	}
	return pfx.Masked(), nil
}

// IsPublic reports whether addr is outside: not private, loopback,
// unspecified or link-local (today's rule, unchanged), and not in a
// configured home prefix.
func (s *Scope) IsPublic(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() ||
		addr.IsPrivate() ||
		addr.IsLoopback() ||
		addr.IsUnspecified() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() {
		return false
	}
	return !s.InHome(addr)
}

// InHome reports whether addr is in a configured home prefix, for the
// callers that keep their own base rule (hosts mirrors the browser's,
// the dossier counts multicast as local) and add only the home set.
func (s *Scope) InHome(addr netip.Addr) bool {
	if s == nil {
		return false
	}
	addr = addr.Unmap()
	for _, p := range s.home {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// ClassOf classifies the address text s as Internal or External under
// this scope (a nil scope is the default rule). It reports false, with no
// class, for text that is not an address -- including padded text, a CIDR
// and a zoned address (2001:db8::1%eth0). Refusing the zone is the
// long-standing store rule (net.ParseIP refuses one), and every
// classifier that answers "internal or external" for a string asks here,
// so the engine's dispatch index and its compiled conditions cannot
// disagree about an address (#1531).
func (s *Scope) ClassOf(str string) (Class, bool) {
	addr, err := netip.ParseAddr(str)
	if err != nil || addr.Zone() != "" {
		return "", false
	}
	if s.IsPublic(addr) {
		return External, true
	}
	return Internal, true
}

// Canonical is the one text form an address is keyed by: surrounding
// space trimmed, an IPv4-mapped IPv6 address unmapped, and IPv6 written
// in its RFC 5952 form ("::ffff:192.0.2.1" and " 192.0.2.1 " both become
// "192.0.2.1"). A zone is kept, as netip keeps it. Text that does not
// parse as an address comes back exactly as given, spaces included, so
// a host name or other non-address key is never altered.
func Canonical(s string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(s))
	if err != nil {
		return s
	}
	return addr.Unmap().String()
}

// ParsePrefixOrAddr reads a CIDR or a bare address as a prefix. A CIDR is
// masked (192.0.2.5/24 is 192.0.2.0/24) and otherwise left as written, an
// IPv4-mapped one included; a bare address becomes a single-host prefix,
// unmapped first so "::ffff:192.0.2.1" is 192.0.2.1/32 -- the form
// internal/api reports a mapped peer in -- and with any zone dropped.
// Nothing is trimmed and no width is refused: a /0 parses. Callers add
// their own floor, trimming and family rules on top.
func ParsePrefixOrAddr(s string) (netip.Prefix, error) {
	if p, err := netip.ParsePrefix(s); err == nil {
		return p.Masked(), nil
	}
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Prefix{}, fmt.Errorf("%q is not an address or a CIDR prefix", s)
	}
	addr = addr.Unmap()
	return netip.PrefixFrom(addr, addr.BitLen()), nil
}
