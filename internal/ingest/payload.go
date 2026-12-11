// SPDX-License-Identifier: AGPL-3.0-only

// Package ingest is the payload schema and validation for issue #186's
// RouterOS push ingest (step 2): what a router-side script may POST to
// POST /api/ingest/routeros, and the strict decoding that stands between
// that attacker-shaped input and the rest of mikroview.
//
// This package only knows how to turn bytes into validated Go values. It
// has no opinion on what happens to those values afterward -- applying
// them (step 4, additive-only) is the API handler's job, not this
// package's, the same separation internal/routeros draws between parsing
// a log line and deciding what a detector does with it.
package ingest

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/tomlawesome/mikroview/internal/portspec"
)

// Kind identifies which RouterOS data source a payload's records came
// from -- issue #186 step 4b's survey of what a read,test script can see
// on a real router. Deliberately closed rather than an open string: this
// is the full set of pushable data this build understands, and an
// unrecognised Kind is refused by DecodePayload rather than silently
// accepted and then never applied to anything.
type Kind string

const (
	KindAddressList        Kind = "address-list"
	KindFilterRule         Kind = "filter-rule"
	KindNATRule            Kind = "nat-rule"
	KindDNSStatic          Kind = "dns-static"
	KindDHCPLease          Kind = "dhcp-lease"
	KindARP                Kind = "arp"
	KindWireguardInterface Kind = "wireguard-interface"
	KindWireguardPeer      Kind = "wireguard-peer"
	KindIPAddress          Kind = "ip-address"
	// KindPPPActive is issue #874's second table: /ppp/active print
	// as-value, one row per currently connected PPP session -- L2TP,
	// PPTP, SSTP and OVPN alike, since RouterOS surfaces all four
	// through the same /ppp/active menu. Unlike the WireGuard tables,
	// there is no separate "configured tunnels" table backing this one:
	// a session exists here only while it is up, which is exactly the
	// presence-means-up reading #874 settled on.
	KindPPPActive Kind = "ppp-active"
	// KindLogging is #1241's setup-report page: not a table of router
	// data at all, but what the router has of *mikroview's own* logging
	// setup -- the `mikroview` logging action and the rules feeding it,
	// and nothing else from /system logging. It is how a router says
	// what the pasted wizard script left behind, so mikroview can tell
	// a setup that is behind the current wizard from one that is
	// current, without ever connecting to the router to look
	// (docs/decisions/upgrade-framework.md, "Router-side drift joins
	// the framework").
	KindLogging Kind = "logging"
	// KindIPService is issue #1329's table: one row per /ip/service entry
	// -- telnet, ftp, www, www-ssl, ssh, api, api-ssl, winbox -- so
	// mikroview shows the router's own management services as observed
	// rather than inferred from traffic. See IPServiceEntry's own doc
	// comment for what each row carries and why.
	KindIPService Kind = "ip-service"
	// KindRawRule is issue #1360's: /ip/firewall/raw and
	// /ipv6/firewall/raw in one page, where the blocklist builder's drop
	// rules sit. See RawRule.
	KindRawRule Kind = "raw-rule"
	// KindAddressListCount is issue #1360's other kind: how many entries
	// each of the blocklist builder's address lists (mv-bl-*) holds, sent
	// instead of the entries, which would not fit a push. See
	// AddressListCount.
	KindAddressListCount Kind = "address-list-count"
	// KindInterfaceListMember is issue #1548's: /interface/list/member, one
	// row per (list, interface), so an in-interface-list firewall or NAT
	// rule can be judged against the WAN interface. See InterfaceListMember.
	KindInterfaceListMember Kind = "interface-list-member"
)

// AddressListEntry mirrors /ip/firewall/address-list. Dynamic separates
// operator-authored entries from ones a rule (e.g. a port-scan blocklist
// action) generated -- see issue #186 step 4b.
type AddressListEntry struct {
	List           string `json:"list"`
	Address        string `json:"address"`
	Comment        string `json:"comment"`
	CommentAltered bool   `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered
	Dynamic        bool   `json:"dynamic"`
}

// FilterRule mirrors one /ip/firewall/filter rule. Ordinal is RouterOS's
// own display order (0-based, as `print` shows it) -- a display
// affordance only, since it shifts whenever rules are added, removed or
// reordered and never appears in a log line (see issue #186 step 4c).
// LogPrefix is what actually resolves a log line back to a rule, and
// only when the operator has set one.
//
// DstPort and Protocol were added for issue #243 slice 5 (suggesting
// watchlist entries from a rule's already-blocked ports). DstPort is
// RouterOSPortSpec, not a plain string -- verified against a real
// RouterOS 7.23.3 router: a rule with a single numeric port
// (dst-port=3389) serialises that as a JSON *number* (3389.000000, the
// same float-landmine RouterOSInt exists for), while a rule with a list
// or range (dst-port=22,23 or 1000-2000) serialises as a JSON *string*.
// A plain Go string field rejects the numeric shape outright, which
// would mean this schema refuses real payloads from real routers for
// every rule that scopes exactly one port -- the common case.
//
// Log, DstAddress and SrcAddress were added for #274 item 1 (telling an
// operator when a watchlist entry can never match, because no rule logs
// traffic in its scope). All three verified against a real RouterOS
// 7.23.3 before being added, since the DstPort case above is the
// standing warning against assuming a shape:
//
//   - Log is the field that actually decides whether a rule can feed
//     mikroview anything, and it was the missing one. #274 framed the
//     blocker as the absent destination address, and that is real, but a
//     rule with log=no produces nothing regardless of its addresses.
//     LogPrefix's presence was the only available proxy and it is a bad
//     one in both directions -- a logging rule with no prefix produces
//     events (as action "unknown"), and there is no prefix without
//     logging only by convention.
//
//     Absent means false. A non-logging rule omits the key entirely
//     rather than serialising "log":false, which is why this is a plain
//     bool: encoding/json leaves it zero, which is the right answer.
//
//   - DstAddress/SrcAddress are always JSON *strings*, unlike DstPort,
//     in every shape RouterOS accepts: a bare address ("203.0.113.9"),
//     a CIDR ("198.51.100.0/24"), a range ("198.51.100.1-198.51.100.5") and a negated
//     form ("!198.51.100.0/24"). A bare IPv4 contains dots, so it cannot
//     serialise as a number the way a single port does. Absent when
//     unset, which means "any address" -- not "no addresses", and the
//     difference decides whether a rule covers an entry.
//
// ConnectionState, InInterface and OutInterface were added for issue
// #408, and nothing reads them yet -- that is deliberate, and the issue
// says so: the field has to be flowing before the consumer designed
// against it (#392's coverage model, phase 2) has any real pushed data
// to be shaped by rather than assumed ones.
//
//   - ConnectionState is RouterOSList, not a plain string, for the same
//     reason WireguardPeer.AllowedAddress is: RouterOS holds
//     connection-state as a *set* (established,related is two values,
//     not one string), and #443 is this schema's paid-for lesson about
//     what a set serialises as -- an array through :serialize to=json,
//     which a plain string field refuses outright. The list type takes
//     the array shape and the joined-string shape both, so neither a
//     RouterOS-native push nor a script that joins by hand is refused,
//     and a negated state ("!invalid") is just an element.
//
//     Absent means unset, which means "any state" -- deliberately not
//     Log's absent-means-false convention, because "matched no state"
//     and "did not match on state at all" are different claims and only
//     the second is true of a rule that carries no connection-state.
//
//   - InInterface/OutInterface are single interface names, so they are
//     plain strings: a rule matches at most one of each, and a name
//     cannot serialise as a number the way a single port does. Negation
//     ("!ether1") is part of the string. InInterfaceList is the separate
//     RouterOS in-interface-list property, added for the doors panel
//     (v0.7.0 pre-release audit, A4-F1): `accept in-interface-list=LAN`
//     used to arrive with InInterface "" and read as "any interface,
//     the WAN included". Absent means not yet reported, the same
//     reading Disabled documents below -- a push from a script that
//     predates the field leaves it "", and the doors panel then lists
//     the rule as it did before; re-pasting the script corrects it.
//
//apitype:export RouterFilterRule
type FilterRule struct {
	Ordinal RouterOSInt `json:"ordinal"`
	// ID is RouterOS's own .id for the rule ("*1A"), kept exactly as sent
	// (#1627): a rule with no comment of its own is found by it, and it is
	// printed unquoted in a command, so validate holds it to that shape.
	// "" means an older setup block that does not send it.
	ID      string `json:"id"`
	Comment string `json:"comment"`
	// CommentAltered is true when ingest replaced an unsafe character in
	// Comment with U+FFFD (#1632): Comment is then not the router's text,
	// so no command may find the rule by it. Set only by the decoder; a
	// pushed value is overwritten.
	CommentAltered  bool             `json:"commentAltered,omitempty"`
	Chain           string           `json:"chain"`
	Action          string           `json:"action"`
	SrcAddressList  string           `json:"srcAddressList"`
	LogPrefix       string           `json:"logPrefix"`
	DstPort         RouterOSPortSpec `json:"dstPort"`
	Protocol        string           `json:"protocol"`
	Log             bool             `json:"log"`
	DstAddress      string           `json:"dstAddress"`
	SrcAddress      string           `json:"srcAddress"`
	ConnectionState RouterOSList     `json:"connectionState"`
	InInterface     string           `json:"inInterface"`
	InInterfaceList string           `json:"inInterfaceList"`
	OutInterface    string           `json:"outInterface"`
	// Disabled is what lets a count of this table mean "rules doing
	// something" rather than "rules present" (#701 fact 2). NATRule has
	// carried it since #445; the filter table was never asked for it.
	// A push made before the field was added omits it, which decodes as
	// false -- enabled -- so an old push over-counts rather than
	// under-counts, and re-pushing corrects it.
	Disabled bool `json:"disabled"`
	// Packets and Bytes were added for #435: RouterOS keeps a per-rule
	// hit counter whether or not the rule logs, so the Log every rule
	// helper can show "fired 41,000 times in the last day" beside a
	// tick-box before any logging is switched on -- cost, from the
	// router's own evidence, ahead of the decision to watch. A push made
	// before this field existed omits it, which decodes as 0 -- the same
	// "absent means not yet reported" reading Disabled documents above,
	// not "fired zero times".
	//
	// Both are RouterOSInt64, WireguardPeer.RX/TX's type, since #1409.
	// #435 chose a plain int32 range, but no push ever carried a counter
	// to test that against: the script read them off `print as-value`,
	// which leaves them out on every RouterOS release checked, so every
	// push sent null. The script now reads them with `get`, and a busy
	// rule passes 2 GiB without doing anything unusual -- int32 would
	// refuse that router's whole filter page.
	Packets RouterOSInt64 `json:"packets"`
	Bytes   RouterOSInt64 `json:"bytes"`
	// Dynamic marks a row RouterOS made, not the operator (#1577): with
	// fasttrack on, a "special dummy rule to show fasttrack counters"
	// sits first in the table. /export never lists it, so the row is kept
	// and skipped wherever a rule is labelled, proposed or matched to an
	// export. A push from an older script omits the key,
	// which decodes as false; DynamicKnown tells that case apart.
	Dynamic bool `json:"dynamic"`

	// dynamicKeyAbsent is decode-time bookkeeping for DynamicKnown, set
	// by UnmarshalJSON only when the pushed JSON carried no "dynamic"
	// key. A struct literal leaves it false and so reads as known, the
	// same default IPServiceEntry's dynamicKeyAbsent gives.
	dynamicKeyAbsent bool
}

// UnmarshalJSON decodes one /ip/firewall/filter record and records
// whether it carried a "dynamic" key at all (#1602 A3-F1). Like
// IPServiceEntry.UnmarshalJSON it delegates to an alias type and keeps
// its own strict decoder (DisallowUnknownFields), since encoding/json no
// longer enforces decodeRecords' option once a type has its own
// UnmarshalJSON.
func (r *FilterRule) UnmarshalJSON(data []byte) error {
	type filterRuleAlias FilterRule
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode((*filterRuleAlias)(r)); err != nil {
		return err
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal(data, &probe); err != nil {
		return err
	}
	if _, ok := probe["dynamic"]; !ok {
		r.dynamicKeyAbsent = true
	}
	return nil
}

// IsDynamic reports a row RouterOS made, not the operator (#1577, #1590):
// readers that count or group the operator's rules skip it.
func (r FilterRule) IsDynamic() bool { return r.Dynamic }

// DynamicKnown reports whether r's Dynamic is the router's own answer:
// false for a record pushed by a setup script older than the "dynamic"
// field (#1577), whose fasttrack dummy row then reads as an operator
// rule and puts every later rule one place off (#1602 A3-F1).
func (r FilterRule) DynamicKnown() bool { return !r.dynamicKeyAbsent }

// NATRule mirrors one /ip/firewall/nat rule.
//
// #186 step 4c ruled that a NAT log line "gives a translation result,
// never which rule performed it", and read that as meaning NAT could
// only ever be a display table. #445 kept the observation and dropped
// the conclusion. The line does not name the rule -- but neither does a
// filter line, and filter events resolve anyway, through the log-prefix
// the operator chose to put on the rule. LogPrefix is that same
// operator-set join, and it says exactly as much for NAT as it does for
// filter: the router did not identify the rule, the operator labelled
// it. A rule with no LogPrefix stays unanswerable for a translation, and
// #445's popup says so rather than guessing.
//
// Everything from ToAddresses down was added for issue #408 as #445's
// stated prerequisite, and #445 now reads it: an *unlogged* translation
// cannot name a rule, so the popup instead partitions the table by what
// the event positively contradicts (wrong chain, wrong protocol, a port
// outside dst-port, a disabled rule) and shows the reason against each
// exclusion. The old ordinal/chain/action/comment shape gives that
// nothing to compute, since every rule is equally consistent with
// everything -- which is the state the popup's layer-3 floor detects and
// says out loud.
//
// Shapes follow FilterRule's already-verified ones rather than fresh
// assumptions, since these are the same RouterOS properties on a sibling
// menu: ports through RouterOSPortSpec (a single port serialises as a
// JSON number, a list or range as a string), addresses and interface
// names as plain strings (dots and names cannot become numbers), and
// Disabled/Dynamic as plain bools where an absent key means false the
// way FilterRule.Log already documents.
//
//apitype:export RouterNatRule
type NATRule struct {
	Ordinal         RouterOSInt      `json:"ordinal"`
	Comment         string           `json:"comment"`
	CommentAltered  bool             `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered
	Chain           string           `json:"chain"`
	Action          string           `json:"action"`
	LogPrefix       string           `json:"logPrefix"`
	ToAddresses     string           `json:"toAddresses"`
	ToPorts         RouterOSPortSpec `json:"toPorts"`
	DstPort         RouterOSPortSpec `json:"dstPort"`
	Protocol        string           `json:"protocol"`
	InInterface     string           `json:"inInterface"`
	InInterfaceList string           `json:"inInterfaceList"`
	OutInterface    string           `json:"outInterface"`
	SrcAddress      string           `json:"srcAddress"`
	DstAddress      string           `json:"dstAddress"`
	Disabled        bool             `json:"disabled"`
	Dynamic         bool             `json:"dynamic"`
}

// DNSStaticEntry mirrors one /ip/dns/static entry.
type DNSStaticEntry struct {
	Name    string `json:"name"`
	Address string `json:"address"`
}

// DHCPLease mirrors one /ip/dhcp-server/lease entry -- the richest host
// identity source on a real LAN per issue #186 step 4b.
type DHCPLease struct {
	Hostname string `json:"hostname"`
	MAC      string `json:"mac"`
	Address  string `json:"address"`
}

// ARPEntry mirrors one /ip/arp entry -- the fallback identity source
// where DHCP is not in play (issue #186 step 4b).
type ARPEntry struct {
	Address string `json:"address"`
	MAC     string `json:"mac"`
}

// WireguardInterface mirrors one /interface/wireguard interface.
type WireguardInterface struct {
	Name           string      `json:"name"`
	Comment        string      `json:"comment"`
	CommentAltered bool        `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered
	PublicKey      string      `json:"publicKey"`
	ListenPort     RouterOSInt `json:"listenPort"`
}

// WireguardPeer mirrors one /interface/wireguard/peers entry.
// AllowedAddress is what maps a CIDR to a named peer (issue #186 step
// 4b: "so traffic from it can read 'branch office'"). Only public keys
// ever appear here -- confirmed against a real router that private keys
// are absent from a read,test script's view entirely (step 4b).
//
// AllowedAddress is RouterOSList because a peer holds *several* allowed
// addresses and RouterOS says so on the wire: /interface/wireguard/peers
// print as-value yields allowed-address as an array, so :serialize
// to=json emits a JSON array, and the string field this used to be
// refused it -- with the docs' own reference pattern producing the
// refused payload (issue #443, found on a real deployment: "json: cannot
// unmarshal array into Go struct field WireguardPeer.allowedAddress of
// type string"). Every CIDR is kept rather than the first, because
// naming traffic by peer is the whole point of the field and a peer's
// second subnet is not less named than its first.
//
// LastHandshake, CurrentEndpointAddress, RX, TX and Disabled were added
// for issue #874, City 9's ingest side: today's push says which peers
// are configured but nothing about whether a tunnel is carrying
// traffic. All five are optional, like every field added to this
// schema after its first release -- a push script that predates #874
// decodes fine and leaves them at their zero value, which this
// package's callers must read as "not reported," never as "peer is
// down" or "zero bytes."
//
//   - LastHandshake mirrors RouterOS's own last-handshake property
//     verbatim: a time-*since* string ("1m23s", "2h13m5s"), relative to
//     the router's own clock at push time, so no clock agreement
//     between mikroview and the router is needed to use it. Empty when
//     the peer has never handshaken -- RouterOS omits the property
//     entirely in that case rather than sending an empty string, and a
//     plain string field already reads an absent key as "", so no
//     special-case decoding is needed. Kept as an opaque string here
//     deliberately: turning it into a duration is interpretation, and
//     issue #874 puts that step "on the API side," not in this
//     decode-only package.
//
//   - CurrentEndpointAddress mirrors current-endpoint-address, the
//     address the last packet actually arrived from -- distinct from
//     EndpointAddress, which is the peer's *configured* endpoint and
//     may be a DNS name or simply unset for a road-warrior peer that
//     connects from wherever it currently is.
//
//   - RX and TX are RouterOSInt64, not RouterOSInt: a byte counter on a
//     long-lived or fast tunnel outgrows int32 (2^31 bytes is 2GiB)
//     long before it outgrows anything realistic, and :serialize
//     to=json emits these as floats the same way it does every other
//     RouterOS integer -- the same landmine RouterOSInt exists for, at
//     a width that actually fits a byte counter.
//
//   - Disabled follows FilterRule.Log's convention: RouterOS omits the
//     property rather than sending "disabled":false, so a plain bool
//     already reads "absent" as false, which is the correct reading
//     for a property that defaults to enabled.
//
// Interface was added afterward, once #874's own API layer found it had
// no way to attribute a peer to a specific WireGuard interface: RouterOS
// carries that as the peer's own "interface" property, mirrored here
// verbatim. Optional like the five above -- a push script that predates
// it (or #874 itself) leaves every peer's Interface empty, which
// internal/api reads as "attribution unavailable" and falls back to
// treating every peer as belonging to every interface, rather than as
// "this peer belongs to no interface."
type WireguardPeer struct {
	PublicKey       string       `json:"publicKey"`
	AllowedAddress  RouterOSList `json:"allowedAddress"`
	EndpointAddress string       `json:"endpointAddress"`
	Comment         string       `json:"comment"`
	CommentAltered  bool         `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered

	LastHandshake          string        `json:"lastHandshake,omitempty"`
	CurrentEndpointAddress string        `json:"currentEndpointAddress,omitempty"`
	RX                     RouterOSInt64 `json:"rx,omitempty"`
	TX                     RouterOSInt64 `json:"tx,omitempty"`
	Disabled               bool          `json:"disabled,omitempty"`
	Interface              string        `json:"interface,omitempty"`
}

// IPAddressEntry mirrors one /ip/address entry -- issue #627: an
// interface's own configured address, distinct from ARPEntry (what the
// router has observed answering) and DHCPLease (what it handed out).
// Address is the CIDR RouterOS shows (e.g. "192.0.2.1/24"); Network is
// the address's own network property, not derived from it here, since
// this package only decodes what a router says rather than recomputing
// it.
//
//apitype:export RouterIPAddress
type IPAddressEntry struct {
	Address        string `json:"address"`
	Network        string `json:"network"`
	Interface      string `json:"interface"`
	Comment        string `json:"comment"`
	CommentAltered bool   `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered
}

// PPPActiveSession mirrors one /ppp/active row -- issue #874's second
// table, the state source for L2TP, PPTP, SSTP and OVPN tunnels alike
// (RouterOS surfaces all four through this same menu). CallerID mirrors
// caller-id (the remote address or identifier RouterOS recorded for
// this session, protocol-dependent), and Uptime is a RouterOS
// time-*elapsed* string ("1m23s", "4w2d5h24m35s") the same shape and
// for the same reason WireguardPeer.LastHandshake is -- kept opaque
// here, interpreted where issue #874 puts that step.
//
// There is no companion "configured PPP tunnels" table: a row exists
// here only while RouterOS considers the session active, so presence
// in a page is itself the up signal, and absence is the down one --
// this package has nothing further to validate about that meaning.
type PPPActiveSession struct {
	Name     string `json:"name"`
	Service  string `json:"service"`
	Address  string `json:"address"`
	CallerID string `json:"callerId"`
	Uptime   string `json:"uptime"`
}

// LoggingEntry is one record of a KindLogging page (#1241): either the
// `mikroview` logging action itself (Type "action") or one
// /system logging rule pointing at it (Type "rule"). One record type
// for both, rather than two, because the page is a single list and the
// fields a rule leaves unset simply decode as empty -- the same
// absent-means-unset reading every other record here uses.
//
// The field set is closed on purpose and is the whole of what the
// router sends about its logging: the ratified document on #1206 says
// exactly these keys and nothing more. A router that sends anything
// else is refused by DecodePayload's DisallowUnknownFields, which is
// the point -- this page is a contract with the wizard's own script,
// not a general window into /system logging.
type LoggingEntry struct {
	Type string `json:"type"`
	// Name/Target and the four remote-* fields are the action's;
	// Topics/Action/Disabled are a rule's. Disabled is shared -- an
	// action has no disabled property, a rule does.
	Name   string `json:"name"`
	Target string `json:"target"`
	Remote string `json:"remote"`
	// RemotePort is a single port, the same shape as DstPort above:
	// RouterOS's :serialize to=json emits it as a JSON number (e.g.
	// 6514.000000), not the JSON string a self-authored fixture had
	// this decoding as before (v0.6.0 pre-release audit -- confirmed
	// against a real router, the same landmine RouterOSPortSpec exists
	// for generally).
	RemotePort       RouterOSPortSpec `json:"remotePort"`
	RemoteProtocol   string           `json:"remoteProtocol"`
	RemoteLogFormat  string           `json:"remoteLogFormat"`
	CheckCertificate RouterOSFlag     `json:"checkCertificate"`
	// Topics is a set RouterOS renders as "firewall,info", so it takes
	// RouterOSList like every other set-shaped field here and a caller
	// reads a []string whichever shape arrived.
	Topics   RouterOSList `json:"topics"`
	Action   string       `json:"action"`
	Disabled RouterOSFlag `json:"disabled"`
	// SrcAddress is the action's own src-address (#1373), added the day
	// the page carries it -- see routeros.LoggingSetup's comment on why
	// it was left off before. Omitted by a router still running a script
	// pasted before this field existed, which decodes as "" and is simply
	// not something a leftover check can say anything about for that
	// action.
	SrcAddress string `json:"srcAddress,omitempty"`
}

// LoggingEntry record types, as the page's own `type` key spells them.
const (
	LoggingTypeAction = "action"
	LoggingTypeRule   = "rule"
)

// IPServiceEntry mirrors one /ip/service row -- issue #1329: the
// router's own management services (telnet, ftp, www, www-ssl, ssh,
// api, api-ssl, winbox), pushed so mikroview shows what the router
// itself listens on rather than inferring it from traffic.
//
// A real router returns twelve /ip/service rows, not eight -- confirmed
// against a live CHR 7.23.3 router, #1405. The other four (dhcpclient,
// btest, discover, reverse-proxy) are RouterOS's own runtime services,
// never added, removed or reconfigured by an operator, and mikroview
// was never meant to show them beside the eight above. Dynamic and
// IsDynamic (below) are what tell the two apart; an earlier version of
// this comment said "exactly eight ... none is ever added or removed",
// which was never actually true, only unobserved. Paging still doesn't
// matter either way: twelve rows never approaches maxRecordsPerPage.
//
// Deliberately narrow otherwise, matching the owner-ratified scope on
// #1329: only what tells an operator "is this exposed, on what port,
// from where" -- Name identifies which service this is, Disabled and
// Port are self-explanatory, Address is RouterOS's own comma-separated
// allow-list (empty meaning no restriction -- reachable from anywhere,
// the case that matters most downstream), and Certificate is the
// certificate's *name* for the TLS services (www-ssl, api-ssl,
// reverse-proxy) -- never key material, which a read-policy script's
// view of this menu never carries in the first place, the same
// guarantee WireguardPeer's own comment already documents for private
// keys. A router reports "none" for a TLS service with no certificate
// set; UnmarshalJSON reads that as "", the same empty value a non-TLS
// service's absent certificate key decodes to.
//
// Address is RouterOSList rather than a plain string for the same
// shape-depends-on-content reason WireguardPeer.AllowedAddress is: a
// script that passes the property straight through gets whatever
// RouterOS's serializer gives it, and this type takes either shape
// without the caller needing to know which arrived. Absent or empty
// decodes to nil/no entries, which this schema (like RouterOSList
// everywhere else) reads as "unset" -- here that reads as "no
// restriction", not "restricted to nothing", matching RouterOS's own
// behaviour for an empty address property on one of the eight
// configurable services. On a real router the *dynamic* four never
// carry an address property at all -- see IsDynamic.
//
// RouterOS 7.24 renamed address to available-from (#1411; 7.18.2 to
// 7.23.3 say address, 7.24 and 7.24.4 say available-from, each checked
// on a real CHR). The push sends both, as "address" and
// "availableFrom", and UnmarshalJSON puts whichever the router filled
// into Address, so nothing downstream knows which release it was.
//
// Field names are RouterOS 7's documented /ip/service properties (name,
// port, address, certificate, disabled, dynamic), confirmed against a
// live CHR 7.23.3 router (#1405). tls-version and vrf exist on a real
// router too; neither is carried here, since nothing #1329 or #1405
// asks for reads them.
type IPServiceEntry struct {
	Name        string       `json:"name"`
	Disabled    bool         `json:"disabled"`
	Port        RouterOSInt  `json:"port"`
	Address     RouterOSList `json:"address"`
	Certificate string       `json:"certificate"`
	// Dynamic mirrors AddressListEntry.Dynamic: RouterOS's own "dynamic"
	// flag on the row, true for its own four runtime services rather
	// than something an operator configured -- #1405. Only present when
	// the pushed script requests it (blockSpecs["ip-service"]'s
	// "dynamic" mapping); a caller wanting the actual answer, including
	// on a router still running a script pasted before this field
	// existed, wants IsDynamic below, not this field directly.
	Dynamic bool `json:"dynamic"`

	// dynamicKeyAbsent and addressKeyAbsent are decode-time bookkeeping
	// for IsDynamic, set by UnmarshalJSON only when that decode
	// positively determined the named key was missing from the pushed
	// JSON. Left false (the zero value) for an entry built any other
	// way -- e.g. a struct literal in a test -- so IsDynamic then reads
	// Dynamic/Address at face value, the same "assume the current,
	// fully-specified shape" default every other zero-valued field here
	// already gets.
	dynamicKeyAbsent bool
	addressKeyAbsent bool
}

// UnmarshalJSON decodes one /ip/service record, on top of what the
// struct tags alone would give it: it records whether the pushed JSON
// carried a "dynamic" or "address" key at all (see the unexported fields
// above and IsDynamic below), and reads a certificate of the literal
// string "none" -- what a router reports for a TLS service with no
// certificate set -- as "", the same empty value an absent certificate
// already decodes to (#1405).
//
// Delegates to an identical alias type to avoid recursing back into this
// method, but keeps its own strict decoder (DisallowUnknownFields)
// rather than relying on decodeRecords' outer one: once a type
// implements json.Unmarshaler, encoding/json hands it the raw bytes for
// the whole record and no longer enforces that option itself.
func (e *IPServiceEntry) UnmarshalJSON(data []byte) error {
	type ipServiceEntryAlias IPServiceEntry
	// availableFrom is 7.24's name for address (#1411). It lands in
	// Address when address itself is empty -- a router has one or the
	// other, never both.
	wire := struct {
		*ipServiceEntryAlias
		AvailableFrom RouterOSList `json:"availableFrom"`
	}{ipServiceEntryAlias: (*ipServiceEntryAlias)(e)}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&wire); err != nil {
		return err
	}
	if len(e.Address) == 0 {
		e.Address = wire.AvailableFrom
	}

	var probe map[string]json.RawMessage
	if err := json.Unmarshal(data, &probe); err != nil {
		return err
	}
	if _, ok := probe["dynamic"]; !ok {
		e.dynamicKeyAbsent = true
	}
	_, hasAddress := probe["address"]
	_, hasAvailableFrom := probe["availableFrom"]
	if !hasAddress && !hasAvailableFrom {
		e.addressKeyAbsent = true
	}

	if e.Certificate == "none" {
		e.Certificate = ""
	}
	return nil
}

// IsDynamic reports whether e is one of RouterOS's own dynamic
// /ip/service rows -- dhcpclient, btest, discover, reverse-proxy -- so a
// caller can leave them out of what it calls a router's management
// services (#1405).
//
// A router running the current wizard script says so directly: the
// pushed record carries a "dynamic" key, true for the four and false for
// the other eight. A router still running a script pasted before that
// field existed sends no "dynamic" key on any record, so this falls back
// to RouterOS's own distinction instead -- a static, configurable
// service always carries an "address" key (an empty list when
// unrestricted), while a dynamic one carries none at all, a property of
// what /ip/service itself returns rather than something the wizard
// script adds.
func (e IPServiceEntry) IsDynamic() bool {
	if !e.dynamicKeyAbsent {
		return e.Dynamic
	}
	return e.addressKeyAbsent
}

// RouterOSFlag decodes a yes/no field that :serialize to=json may emit
// either as the string RouterOS prints ("yes"/"no") or as a JSON
// boolean, depending on how the property is typed internally -- the
// fourth member of the shape-depends-on-content family RouterOSInt,
// RouterOSPortSpec and RouterOSList already belong to. The ratified
// #1241 document spells both check-certificate and disabled as
// strings; a router that emits true/false instead would otherwise have
// its whole page refused over a field nothing compares. Normalised to
// "yes"/"no" so a reader never has to know which shape arrived.
type RouterOSFlag string

func (f *RouterOSFlag) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		*f = RouterOSFlag(s)
		return nil
	}
	var b bool
	if err := json.Unmarshal(data, &b); err != nil {
		return fmt.Errorf("ingest: expected a yes/no string or a boolean: %w", err)
	}
	if b {
		*f = "yes"
	} else {
		*f = "no"
	}
	return nil
}

// RawRule mirrors one /ip/firewall/raw or /ipv6/firewall/raw rule
// (#1360). The blocklist builder writes its drop rules here -- raw
// prerouting, placed first (owner, answer 11a) -- and the ledger reads
// their counters to say how often each fired. Field types are
// FilterRule's, for the same properties on a sibling menu; what is new
// is Family, which menu the rule came from, and DstAddressList, the list
// a "to" rule matches on.
//
// Ordinal is the position within its own family's table: an IPv4 rule
// and an IPv6 rule can both be 0.
//
// Shapes confirmed on a real CHR (TestDecodeRealRawRulePush): an unset
// property arrives as null rather than absent -- an enabled rule's
// disabled, an unlogged rule's log and log-prefix, a "from" rule's
// dst-address-list -- and decodes to the zero value. Packets and Bytes
// are read with `get` by the push script, since `print as-value` leaves
// them out (internal/routeros blockSpecs["raw-rule"]), and are 64-bit
// for the same reason FilterRule's are (#1409).
type RawRule struct {
	Ordinal        RouterOSInt   `json:"ordinal"`
	Family         string        `json:"family"`
	Comment        string        `json:"comment"`
	CommentAltered bool          `json:"commentAltered,omitempty"` // see FilterRule.CommentAltered
	Chain          string        `json:"chain"`
	Action         string        `json:"action"`
	SrcAddressList string        `json:"srcAddressList"`
	DstAddressList string        `json:"dstAddressList"`
	LogPrefix      string        `json:"logPrefix"`
	Log            bool          `json:"log"`
	Disabled       bool          `json:"disabled"`
	Packets        RouterOSInt64 `json:"packets"`
	Bytes          RouterOSInt64 `json:"bytes"`
}

// Address families a RawRule or AddressListCount may name: the RouterOS
// menu roots the push script reads, /ip and /ipv6.
const (
	FamilyIP   = "ip"
	FamilyIPv6 = "ipv6"
)

// AddressListCount is how many entries one of the blocklist builder's
// address lists holds on one family (#1360) -- the push sends a count
// for every mv-bl-* name the catalogue knows, on both families, rather
// than the entries: 15,000 of them would overflow the ~64 KiB body
// /tool fetch can POST. A name the router does not hold arrives with
// Count 0.
//
// LoadedAt is the router's own creation-time for the list's first entry,
// in the router's local time and RouterOS's own format ("2026-10-01
// 12:24:44" on 7.23 and later), or "" when the list is empty. Kept as
// the router wrote it: the router's clock and timezone are its own, and
// reading it as an instant is the ledger's call, not the schema's.
type AddressListCount struct {
	List     string      `json:"list"`
	Family   string      `json:"family"`
	Count    RouterOSInt `json:"count"`
	LoadedAt string      `json:"loadedAt"`
}

// InterfaceListMember is one /interface/list/member row (#1548): the
// interface Interface is in the list List. The doors panel reads these to
// decide whether an in-interface-list rule covers the WAN interface.
type InterfaceListMember struct {
	List      string `json:"list"`
	Interface string `json:"interface"`
}

// RouterOSInt decodes an integer that RouterOS's :serialize to=json may
// emit as a float -- e.g. a port field arrives as 443.000000, not 443
// (measured against a real router; see
// docs/decisions/routeros-ingest-spike.md's step 2 landmine note). A
// plain int field rejects that shape outright, which would mean this
// schema refuses real payloads from real routers. This accepts a JSON
// number in either shape and requires it represent a whole number in
// int32 range, which a genuinely fractional or oversized value never
// legitimately would -- so it still rejects garbage, just not RouterOS's
// own encoding of an integer.
type RouterOSInt int

func (n *RouterOSInt) UnmarshalJSON(data []byte) error {
	var f float64
	if err := json.Unmarshal(data, &f); err != nil {
		return err
	}
	if f != math.Trunc(f) {
		return fmt.Errorf("ingest: expected a whole number, got %v", f)
	}
	if f < math.MinInt32 || f > math.MaxInt32 {
		return fmt.Errorf("ingest: number %v out of range", f)
	}
	*n = RouterOSInt(f)
	return nil
}

// RouterOSInt64 is RouterOSInt for a field whose legitimate range
// outgrows int32 -- issue #874's WireguardPeer.RX/TX, a byte counter
// that a long-lived or fast tunnel pushes past 2GiB (int32's ceiling)
// without doing anything unusual. :serialize to=json still emits it as
// a JSON float the same way it does every RouterOSInt field, so the
// decoding is identical; only the accepted range changes. float64
// represents every integer up to 2^53 exactly, several orders of
// magnitude past any byte counter this schema will ever see, so the
// same whole-number check RouterOSInt uses is still exact here.
type RouterOSInt64 int64

func (n *RouterOSInt64) UnmarshalJSON(data []byte) error {
	var f float64
	if err := json.Unmarshal(data, &f); err != nil {
		return err
	}
	if f != math.Trunc(f) {
		return fmt.Errorf("ingest: expected a whole number, got %v", f)
	}
	if f < -(1<<53) || f > (1<<53) {
		return fmt.Errorf("ingest: number %v out of range", f)
	}
	*n = RouterOSInt64(f)
	return nil
}

// RouterOSPortSpec decodes a field that is a JSON *string* when RouterOS
// holds a list or range ("22,23", "1000-2000") and a JSON *number* when
// it holds exactly one port (:serialize to=json's usual float shape,
// e.g. 3389.000000) -- confirmed against a real RouterOS 7.23.3 router
// (issue #243 slice 5), the same kind of shape-depends-on-content
// landmine RouterOSInt exists for. Always decodes to a plain string
// value so a caller never needs to know which JSON shape it arrived as.
type RouterOSPortSpec string

// RouterOSList decodes a field RouterOS holds as a *set* of values: a
// WireGuard peer's allowed addresses, a rule's connection-state match.
// Such a field arrives as a JSON **array of strings** through
// :serialize to=json, which is what issue #443 cost a live deployment a
// refused push to establish -- the same shape-depends-on-content family
// RouterOSInt and RouterOSPortSpec exist for, and the third member of
// it this schema has met.
//
// A bare JSON string is accepted too, split on commas, for two real
// callers: a script that joins the array by hand (the workaround #443
// documented while the schema was still string-only), and RouterOS's own
// joined rendering of a set ("established,related"). Either way a caller
// reads a []string and never needs to know which shape it arrived as --
// the same promise RouterOSPortSpec makes.
//
// Absent decodes to nil, which means "unset" -- never "matches nothing".
// A nil list marshals back as [] rather than null, so a JSON consumer
// (the rule-table endpoints) always sees an array.
//
//apitype:as string[]
type RouterOSList []string

func (l *RouterOSList) UnmarshalJSON(data []byte) error {
	var items []string
	if err := json.Unmarshal(data, &items); err == nil {
		*l = items
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return fmt.Errorf("ingest: expected a list of strings or a comma-separated string: %w", err)
	}
	if strings.TrimSpace(s) == "" {
		*l = nil
		return nil
	}
	parts := strings.Split(s, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		out = append(out, p)
	}
	*l = out
	return nil
}

func (l RouterOSList) MarshalJSON() ([]byte, error) {
	if l == nil {
		return []byte("[]"), nil
	}
	return json.Marshal([]string(l))
}

// String renders the list the way RouterOS itself prints a set, for a
// caller that wants one displayable value rather than the elements.
func (l RouterOSList) String() string { return strings.Join(l, ",") }

func (p *RouterOSPortSpec) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		*p = RouterOSPortSpec(s)
		return nil
	}
	var f float64
	if err := json.Unmarshal(data, &f); err != nil {
		return fmt.Errorf("ingest: expected a port string or number: %w", err)
	}
	if f != math.Trunc(f) {
		return fmt.Errorf("ingest: expected a whole port number, got %v", f)
	}
	if f < 0 || f > portspec.Max {
		return fmt.Errorf("ingest: port %v out of range", f)
	}
	*p = RouterOSPortSpec(strconv.FormatFloat(f, 'f', 0, 64))
	return nil
}
