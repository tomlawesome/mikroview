// SPDX-License-Identifier: AGPL-3.0-only

// Package routerstate holds the most recent state each router pushed via
// POST /api/ingest/routeros (issue #186 step 4): its firewall rule table,
// NAT table, and the host-identity records (DNS static entries, DHCP
// leases, WireGuard peers) that give addresses the operator's own names.
//
// Deliberately in-memory only, with no persistence path at all. That is
// step 5 ("never persist raw payloads wholesale") satisfied by
// construction rather than by review: this data is reconnaissance-grade
// router config, the router re-pushes it on a 15-30 minute schedule
// anyway, and everything built on it degrades to syslog-only behaviour
// when it is absent -- so a restart losing it costs one push interval of
// enrichment, not correctness. There is nothing to redact from a backup
// because it is never in one.
//
// Pushed data is applied whole-records-per-page with no reassembly: a
// page replaces its own slot and the current view is the union of
// whatever pages have arrived. A missing page means less enrichment,
// never "those records were deleted" -- absence of evidence is not
// evidence, the same rule every other external signal in this codebase
// follows.
//
// Nothing in here imports internal/flags or internal/detect, and a test
// enforces that in both directions: pushed data structurally cannot
// raise, lower, clear or suppress a suspicion signal. If a future change
// wants router data to contribute a signal, it goes through an explicit,
// narrow caller that argues its case (the shape internal/detect's
// netclass.go established), not through this package growing a path.
//
// One stated exception, so the sentence above is not read wider than it
// holds: watchlist *coverage* reads pushed filter rules
// (internal/watchlist.Coverage). Coverage is not a suspicion signal --
// it raises nothing and scores nothing -- but it is the answer to "could
// anything have fed this entry at all", and pushed rules decide it. See
// that function's own comment, and #333, for what that means for a
// leaked ingest token.
package routerstate

import (
	"fmt"
	"net/netip"
	"sort"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
)

// maxDevices bounds how many distinct devices this store tracks -- same
// explicit-ceiling convention as every other unbounded-growth-risk map
// in this codebase (detect's maxTrackedSources, auth's
// maxLoginLimiterKeys). Devices only enter via an admin-issued ingest
// token, so this is a safety net against token misuse, not a limit a
// real deployment approaches.
var maxDevices = 256

// maxRecordsPerKind bounds the union of all pages for one (device, kind)
// pair. The ingest schema already caps a page at 1000 records and pages
// at 1000, but 1000 pages x 1000 records is a million records nothing
// legitimate produces -- #186 measured ~500 rules as a large real
// deployment. 5000 is generous headroom over that while keeping the
// worst case an ingest token can hold resident to a bounded, boring
// number.
var maxRecordsPerKind = 5000

// maxVersionHints bounds versionHints the same way internal/setup's
// maxSources bounds its own source-keyed maps: the key is the requester's
// source IP, chosen by whoever connects, since /ca.crt is deliberately
// public (#436 step 3). Evict the least-recently-hinted rather than
// refuse outright, so a flood cannot permanently blot out the hint for
// the router an operator is actually setting up.
var maxVersionHints = 256

// Store is safe for concurrent use: Apply takes the write lock, every
// read takes the read lock. Construct with New.
type Store struct {
	mu      sync.RWMutex
	devices map[string]*deviceState
	// versionHints holds what an unauthenticated /ca.crt?ros= fetch
	// claimed as its RouterOS version, keyed by the request's source IP
	// rather than by device -- there is no device identity at all at
	// that point in the wizard, only an address (#436 step 3). See
	// NoteVersionHint and VersionHint.
	versionHints map[string]versionHint
}

// versionHint is one source address's unauthenticated claim about its
// own RouterOS version, and when it was last made.
type versionHint struct {
	version string
	at      time.Time
}

type deviceState struct {
	kinds map[ingest.Kind]*kindState
	// routerosVersion is the last version this device reported on a push
	// envelope, and when it reported it (#436's derived source, carried
	// by #408's schema). Per device, like everything else here: a router
	// says what *it* runs, never what another one does.
	routerosVersion   string
	routerosVersionAt time.Time
	// hostsExact/hostsCIDR are the identity index rebuilt whenever an
	// identity-carrying kind changes -- see rebuildIdentityLocked. Kept
	// per device rather than globally so one device's re-push doesn't
	// rebuild every other's.
	hostsExact map[string]hostName
	hostsCIDR  []cidrName
	// departures is this device's address-table baseline and its pending
	// decommission offers (#460) -- nil until a first *complete*
	// ip-address cycle has arrived. See departures.go, which is entirely
	// about why that word "complete" carries the design.
	departures *departureState
	// rawSamples is #1360's per-raw-rule-comment counter history: one
	// (at, packets) sample per raw-rule push, kept rawSampleWindow deep,
	// so the blocklist ledger can say how often a rule fired today. See
	// noteRawSamplesLocked.
	rawSamples map[string][]RawRuleSample
}

// hostName is one resolved router-supplied name plus which pushed table
// supplied it. The source travels with the name because a caller that
// only learns "the router named this" cannot tell an operator where to
// go and change it -- and #413's editor has to name that place, since
// the name it displays is the one that wins (see internal/naming's
// RouterOS-always-wins precedence).
type hostName struct {
	name   string
	source string
}

type cidrName struct {
	prefix netip.Prefix
	name   string
}

// Host name sources, as reported by HostNameSource -- which pushed
// table a name came out of, named after the ingest kind that carried
// it so the two never drift apart.
const (
	HostSourceDNSStatic     = "dns-static"
	HostSourceDHCPLease     = "dhcp-lease"
	HostSourceWireguardPeer = "wireguard-peer"
)

type kindState struct {
	// pages holds each arrived page's full validated payload, keyed by
	// page number. Self-contained whole records per page is what makes
	// out-of-order arrival a non-event -- nothing is ever reassembled.
	pages     map[int]ingest.Payload
	pagesSeen int // the Pages total the current cycle declared
	updatedAt time.Time
}

func New() *Store {
	return &Store{
		devices:      make(map[string]*deviceState),
		versionHints: make(map[string]versionHint),
	}
}

// Reset drops every device's pushed tables and every unauthenticated
// version hint, putting the Store back to what New returns. Written for
// the test-only POST /api/test/reset (#1064): a filter or NAT table a
// sibling scenario pushed is the residue that makes the next one's
// coverage answer depend on which scenarios ran before it.
//
// In-memory only by this package's design, so there is nothing to
// persist and nothing on disk to tidy up -- a real router simply pushes
// again on its next cycle.
func (s *Store) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.devices = make(map[string]*deviceState)
	s.versionHints = make(map[string]versionHint)
}

// Apply stores one validated page of pushed state for device. The
// payload has already been strictly decoded and validated by
// internal/ingest -- this only decides where it lands.
//
// A page whose Pages total differs from the pages already held for that
// kind starts a fresh cycle: the old pages are dropped rather than mixed
// with the new ones, since a table that shrank from 4 pages to 2 would
// otherwise permanently serve two stale pages alongside two fresh ones.
func (s *Store) Apply(device string, p ingest.Payload, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	ds, ok := s.devices[device]
	if !ok {
		if len(s.devices) >= maxDevices {
			return fmt.Errorf("routerstate: %d devices already tracked -- refusing a new one", len(s.devices))
		}
		ds = &deviceState{kinds: make(map[ingest.Kind]*kindState), hostsExact: make(map[string]hostName)}
		s.devices[device] = ds
	}

	ks, ok := ds.kinds[p.Kind]
	if !ok {
		ks = &kindState{pages: make(map[int]ingest.Payload)}
		ds.kinds[p.Kind] = ks
	}
	if ks.pagesSeen != p.Pages {
		ks.pages = make(map[int]ingest.Payload)
		ks.pagesSeen = p.Pages
	}

	// Count what the union would hold with this page in place, before
	// committing it -- a page that would blow the ceiling is refused
	// whole, mirroring internal/ingest's own refuse-don't-trim stance.
	total := p.RecordCount()
	for page, existing := range ks.pages {
		if page == p.Page {
			continue
		}
		total += existing.RecordCount()
	}
	if total > maxRecordsPerKind {
		return fmt.Errorf("routerstate: %d records for %s would exceed the %d cap for one device", total, p.Kind, maxRecordsPerKind)
	}

	ks.pages[p.Page] = p
	ks.updatedAt = now

	// A push that names a version replaces what this device reported; a
	// push that omits it leaves the last answer alone rather than
	// clearing it. Absence of evidence is not evidence here either -- an
	// operator who reverts to an older push script has not downgraded
	// RouterOS, and forgetting on the strength of a silent page would
	// invent a state change nothing observed.
	if p.RouterOSVersion != "" {
		ds.routerosVersion = p.RouterOSVersion
		ds.routerosVersionAt = now
	}

	switch p.Kind {
	case ingest.KindDNSStatic, ingest.KindDHCPLease, ingest.KindWireguardPeer:
		ds.rebuildIdentityLocked()
	case ingest.KindIPAddress:
		// A segment "goes" when a later complete push stops carrying it
		// (#460). Only a complete cycle is ever compared -- see
		// departures.go -- so this is a no-op for every page but the one
		// that finishes a table.
		ds.noteAddressCycleLocked(device, p, now)
	case ingest.KindRawRule:
		ds.noteRawSamplesLocked(ks, now)
	}
	return nil
}

// rawSampleWindow is how far back the raw-rule counter samples reach:
// "fired N today" needs everything since local midnight, which is at
// most a day ago in any timezone, plus the margin a late push and a
// timezone at the far edge of UTC can ask for (BUILD.md part 2: 36 h).
const rawSampleWindow = 36 * time.Hour

// maxRawSamplesPerComment bounds one comment's ring. A push every five
// minutes -- four times the wizard's default rate -- fills 36 h with 432
// samples; past this the oldest are dropped first, so a router pushing
// faster than that keeps a shorter window rather than unbounded memory.
var maxRawSamplesPerComment = 512

// maxRawSampleComments bounds how many distinct comments one device's
// samples are kept for. The blocklist builder writes at most fifteen
// raw rules; an operator's own commented raw rules share the budget, and
// a comment beyond it is simply not sampled.
var maxRawSampleComments = 64

// RawRuleSample is one push's reading of a raw rule's packet counter.
type RawRuleSample struct {
	At      time.Time
	Packets int64
}

// noteRawSamplesLocked records one sample per commented raw rule from
// the raw-rule pages now held, and forgets what has aged out.
//
// Keyed by comment, the one name a rule keeps across a re-paste (its
// ordinal shifts whenever rules are added above it). Rules sharing a
// comment -- an IPv4 rule and its IPv6 twin, say -- are summed: the
// ledger asks how often the rule its comment names fired, not which
// family carried it. A rule with no comment is not sampled; nothing
// could ask for it by name.
func (ds *deviceState) noteRawSamplesLocked(ks *kindState, now time.Time) {
	sums := make(map[string]int64)
	for _, p := range ks.pages {
		for _, r := range p.RawRules {
			if r.Comment == "" {
				continue
			}
			sums[r.Comment] += int64(r.Packets)
		}
	}
	if ds.rawSamples == nil {
		ds.rawSamples = make(map[string][]RawRuleSample)
	}
	cutoff := now.Add(-rawSampleWindow)
	for comment, ring := range ds.rawSamples {
		ring = trimSamples(ring, cutoff)
		if len(ring) == 0 {
			delete(ds.rawSamples, comment)
			continue
		}
		ds.rawSamples[comment] = ring
	}
	// Sorted so which comments miss out at the cap does not depend on
	// map order.
	comments := make([]string, 0, len(sums))
	for c := range sums {
		comments = append(comments, c)
	}
	sort.Strings(comments)
	for _, c := range comments {
		ring, held := ds.rawSamples[c]
		if !held && len(ds.rawSamples) >= maxRawSampleComments {
			continue
		}
		ring = append(ring, RawRuleSample{At: now, Packets: sums[c]})
		if over := len(ring) - maxRawSamplesPerComment; over > 0 {
			ring = append([]RawRuleSample(nil), ring[over:]...)
		}
		ds.rawSamples[c] = ring
	}
}

// trimSamples drops the samples taken before cutoff. Samples are
// appended in arrival order, so they are already oldest first.
func trimSamples(ring []RawRuleSample, cutoff time.Time) []RawRuleSample {
	i := 0
	for i < len(ring) && ring[i].At.Before(cutoff) {
		i++
	}
	if i == 0 {
		return ring
	}
	return append([]RawRuleSample(nil), ring[i:]...)
}

// rebuildIdentityLocked rebuilds this device's host-identity index from
// its current pages. Precedence when two records name the same address:
// DNS static beats a DHCP lease's hostname (the former is the operator's
// own written intent, the latter is whatever name the device gave
// itself), and both beat a WireGuard peer's comment only in the sense
// that exact-address entries are consulted before CIDR containment --
// see Store.HostName.
//
// Rebuilt whole on every identity-kind page rather than incrementally:
// pushes arrive on a 15-30 minute schedule, and the index is a few
// thousand entries at most (maxRecordsPerKind), so simplicity wins over
// a delta scheme nothing needs.
func (ds *deviceState) rebuildIdentityLocked() {
	exact := make(map[string]hostName)
	var cidrs []cidrName

	// DHCP first, then DNS static over the top, so a static entry wins
	// the map slot when both name the same address.
	if ks, ok := ds.kinds[ingest.KindDHCPLease]; ok {
		for _, p := range ks.pages {
			for _, l := range p.DHCPLeases {
				if l.Address != "" && l.Hostname != "" {
					exact[l.Address] = hostName{name: l.Hostname, source: HostSourceDHCPLease}
				}
			}
		}
	}
	if ks, ok := ds.kinds[ingest.KindDNSStatic]; ok {
		for _, p := range ks.pages {
			for _, e := range p.DNSStatic {
				if e.Address != "" && e.Name != "" {
					exact[e.Address] = hostName{name: e.Name, source: HostSourceDNSStatic}
				}
			}
		}
	}
	if ks, ok := ds.kinds[ingest.KindWireguardPeer]; ok {
		for _, p := range ks.pages {
			for _, peer := range p.WireguardPeers {
				if peer.Comment == "" {
					continue
				}
				// Every allowed address the peer holds names the peer,
				// not just the first: a peer routing two branch subnets
				// is "branch office" on both (issue #443, which is where
				// this field stopped being a single string).
				for _, allowed := range peer.AllowedAddress {
					if allowed == "" {
						continue
					}
					prefix, err := netip.ParsePrefix(allowed)
					if err != nil {
						// A bare address is fine too -- same promotion
						// parse rule internal/netclass's plain-CIDR parser
						// applies.
						addr, aerr := netip.ParseAddr(allowed)
						if aerr != nil {
							continue
						}
						bits := 32
						if addr.Is6() {
							bits = 128
						}
						prefix = netip.PrefixFrom(addr, bits)
					}
					cidrs = append(cidrs, cidrName{prefix: prefix.Masked(), name: peer.Comment})
				}
			}
		}
	}
	// Most-specific-first, so a /32 peer wins over a /24 site range when
	// both contain the queried address.
	sort.Slice(cidrs, func(i, j int) bool { return cidrs[i].prefix.Bits() > cidrs[j].prefix.Bits() })

	ds.hostsExact = exact
	ds.hostsCIDR = cidrs
}

// HostName returns the name device pushed for ip, or "" -- exact
// DNS-static/DHCP entries first, then WireGuard peer ranges by most
// specific containment ("traffic from 10.10.0.0/24 reads 'branch
// office'", #186 step 4b).
//
// device scopes the answer, and that scoping is the point. This used to
// iterate every device that had ever pushed and return the first match,
// which broke the guarantee the gauntlet module's token.go states in its own
// words -- that an ingest token is scoped to one router precisely
// because "one compromised router could report state for every other
// device in the deployment" -- and that internal/api/ingest.go repeats:
// "a router cannot report state for any device but the one its
// credential is scoped to." For host names, it could.
//
// The holder of one router's token (which that file notes any RouterOS
// user with `read` can print out of a script) could push a dns-static
// record naming any address in the world, and that name became the
// displayed host name for that address on traffic seen through every
// other monitored router. A single WireGuard peer with AllowedAddress
// 0.0.0.0/0 became the catch-all name for every otherwise-unlabelled
// address in the deployment. The mildest version needs no attacker at
// all: two independently-administered routers both using 192.168.1.0/24
// cross-contaminate each other's displayed names.
//
// Every other read in this file was already scoped through
// kindLocked(device, kind), and TestDevicesAreIsolated already asserted
// it for the rule tables. HostName was the one accessor that never got
// the same treatment, and TestHostNamePrecedence only ever exercised a
// single device, so nothing exercised the gap. Found independently by
// two of #272's phase 2 reviewers and reproduced by a third; see #285,
// #283, #284.
//
// An empty device returns "" rather than searching every device: a
// caller that does not know which router an event came from must not be
// handed a name on the strength of some other router's claim.
//
// Called on the per-event ingest hot path via naming.Resolver, so it is
// one read lock, one map hit, and a linear scan of a small CIDR list
// only when the map misses.
func (s *Store) HostName(device, ip string) string {
	name, _ := s.HostNameSource(device, ip)
	return name
}

// HostNameSource is HostName plus which pushed table the name came out
// of -- one of the HostSource* constants, or "" whenever name is "".
//
// The source exists for #413's inline editor, which must refuse an edit
// that would have no effect. Because RouterOS wins (internal/naming),
// a mikroview-side label for a router-named host is never displayed, so
// the editor disables the field and says where the name really comes
// from. "The router named it" is not enough to act on -- an operator
// told that still has to find *which* of dns-static, a DHCP lease or a
// WireGuard peer comment to go and change -- so the answer names the
// table.
//
// HostName is the hot-path caller and delegates here rather than the
// other way round: the work is identical (one map hit, or one scan of
// the small CIDR list), so there is no faster path to preserve, and one
// implementation cannot drift from the other.
func (s *Store) HostNameSource(device, ip string) (name, source string) {
	if device == "" || ip == "" {
		return "", ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	ds, ok := s.devices[device]
	if !ok {
		return "", ""
	}
	if v, ok := ds.hostsExact[ip]; ok {
		return v.name, v.source
	}
	if len(ds.hostsCIDR) > 0 {
		if addr, err := netip.ParseAddr(ip); err == nil {
			addr = addr.Unmap()
			for _, c := range ds.hostsCIDR {
				if c.prefix.Contains(addr) {
					return c.name, HostSourceWireguardPeer
				}
			}
		}
	}
	return "", ""
}

// FilterRules returns device's pushed firewall filter table in RouterOS's
// own display order (by ordinal -- the numbering an operator sees in
// `/ip/firewall/filter print`), with when it was last updated. ok is
// false when nothing has been pushed for that device+kind, which the UI
// renders as "no data pushed yet" -- not an error, and not an empty
// table pretending to be a real one.
func (s *Store) FilterRules(device string) (rules []ingest.FilterRule, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindFilterRule)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		rules = append(rules, p.FilterRules...)
	}
	sort.SliceStable(rules, func(i, j int) bool { return rules[i].Ordinal < rules[j].Ordinal })
	return rules, ks.updatedAt, true
}

// NATRules is FilterRules for the NAT table, in RouterOS's own display
// order. The whole table, unconditionally: #445's popup does its own
// prefix join and its own could-have/ruled-out partition client-side
// from exactly this table, and both of those need every rule -- the
// ruled-out half is shown, with its reasons, precisely so the operator
// can audit the partition rather than trust it.
func (s *Store) NATRules(device string) (rules []ingest.NATRule, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindNATRule)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		rules = append(rules, p.NATRules...)
	}
	sort.SliceStable(rules, func(i, j int) bool { return rules[i].Ordinal < rules[j].Ordinal })
	return rules, ks.updatedAt, true
}

// RulesForLogPrefix returns every filter rule on device whose LogPrefix
// is exactly prefix -- the event-to-rule join #186 step 4c settled:
// resolving an event back to a rule is only possible through an
// operator-set log-prefix (the ordinal never appears in a log line), its
// uniqueness is entirely the operator's convention, and when several
// rules share a prefix the honest answer is all of them, not a guess at
// one.
func (s *Store) RulesForLogPrefix(device, prefix string) []ingest.FilterRule {
	if prefix == "" {
		return nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindFilterRule)
	if !found {
		return nil
	}
	var out []ingest.FilterRule
	for _, p := range ks.pages {
		for _, r := range p.FilterRules {
			if r.LogPrefix == prefix {
				out = append(out, r)
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Ordinal < out[j].Ordinal })
	return out
}

// DHCPLeases returns device's pushed DHCP lease table, sorted by address
// for a stable, deterministic order (leases have no ordinal the way
// filter/NAT rules do). ok is false when nothing has been pushed for
// that device+kind yet -- same "no data yet" vs "empty table" distinction
// FilterRules makes.
func (s *Store) DHCPLeases(device string) (leases []ingest.DHCPLease, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindDHCPLease)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		leases = append(leases, p.DHCPLeases...)
	}
	sort.SliceStable(leases, func(i, j int) bool { return leases[i].Address < leases[j].Address })
	return leases, ks.updatedAt, true
}

// ARPEntries returns device's pushed ARP table, sorted by address. The
// fallback identity source for devices with no DHCP lease -- see
// ingest.ARPEntry's own doc comment.
func (s *Store) ARPEntries(device string) (entries []ingest.ARPEntry, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindARP)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		entries = append(entries, p.ARP...)
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Address < entries[j].Address })
	return entries, ks.updatedAt, true
}

// AddressLists returns device's pushed /ip/firewall/address-list table,
// sorted by (list, address).
// InAddressList reports whether ip is currently in device's address
// list, from whatever that router last pushed (#274 item 2).
//
// "Currently" is the whole point: RouterOS edits these lists itself --
// its own rules add dynamic entries -- so a watchlist entry scoped to a
// list has to be resolved at match time. Answering from a copy taken
// when the entry was created would be stale the first time the list
// changed, silently.
//
// Compared as text, not as parsed addresses. A list entry can be a bare
// address, a CIDR or a range, and reading a range as a set of addresses
// here would quietly turn a display table into a matching engine. What
// this answers is "is this exact address listed", which is what the
// pushed table actually says; anything cleverer belongs behind a
// deliberate decision rather than arriving as a side effect.
func (s *Store) InAddressList(device, list, ip string) bool {
	if device == "" || list == "" || ip == "" {
		return false
	}
	entries, _, ok := s.AddressLists(device)
	if !ok {
		return false
	}
	for _, e := range entries {
		if e.List == list && e.Address == ip {
			return true
		}
	}
	return false
}

func (s *Store) AddressLists(device string) (entries []ingest.AddressListEntry, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindAddressList)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		entries = append(entries, p.AddressList...)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].List != entries[j].List {
			return entries[i].List < entries[j].List
		}
		return entries[i].Address < entries[j].Address
	})
	return entries, ks.updatedAt, true
}

// IPAddresses returns device's pushed /ip/address table, sorted by
// address -- issue #627, mirroring ARPEntries: an interface's own
// configured address rather than what the router has observed answering
// (ARP) or handed out (a DHCP lease).
func (s *Store) IPAddresses(device string) (entries []ingest.IPAddressEntry, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindIPAddress)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		entries = append(entries, p.IPAddresses...)
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Address < entries[j].Address })
	return entries, ks.updatedAt, true
}

// WireguardInterfaces returns device's pushed /interface/wireguard
// table, sorted by name. ok is false when the wireguard-interface kind
// has never been pushed for this device -- the same "no data yet"
// convention every other accessor here uses. Issue #874's city-9 ingest
// side: this and WireguardPeers/PPPActive are what the API layer
// derives per-tunnel up/down/unknown state from; this package only
// holds the pushed rows.
func (s *Store) WireguardInterfaces(device string) (interfaces []ingest.WireguardInterface, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindWireguardInterface)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		interfaces = append(interfaces, p.WireguardInterfaces...)
	}
	sort.SliceStable(interfaces, func(i, j int) bool { return interfaces[i].Name < interfaces[j].Name })
	return interfaces, ks.updatedAt, true
}

// WireguardPeers returns device's pushed /interface/wireguard/peers
// table, sorted by public key. ok is false when the wireguard-peer kind
// has never been pushed for this device.
func (s *Store) WireguardPeers(device string) (peers []ingest.WireguardPeer, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindWireguardPeer)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		peers = append(peers, p.WireguardPeers...)
	}
	sort.SliceStable(peers, func(i, j int) bool { return peers[i].PublicKey < peers[j].PublicKey })
	return peers, ks.updatedAt, true
}

// PPPActive returns device's pushed /ppp/active table (issue #874),
// sorted by name. ok is false when the ppp-active kind has never been
// pushed for this device -- distinct from "pushed, currently empty",
// which is every session on the device being down right now.
func (s *Store) PPPActive(device string) (sessions []ingest.PPPActiveSession, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindPPPActive)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		sessions = append(sessions, p.PPPActive...)
	}
	sort.SliceStable(sessions, func(i, j int) bool { return sessions[i].Name < sessions[j].Name })
	return sessions, ks.updatedAt, true
}

// IPServices returns device's pushed /ip/service table (issue #1329):
// the router's own management services -- telnet, ftp, www, www-ssl,
// ssh, api, api-ssl, winbox -- observed from what it pushed rather than
// inferred from traffic. Sorted by name, since RouterOS gives this table
// no ordinal of its own. ok is false when nothing has been pushed for
// that device+kind yet, the same "no data yet" convention every other
// accessor here uses.
//
// RouterOS's own dynamic /ip/service rows (dhcpclient, btest, discover,
// reverse-proxy) are left out here rather than stored filtered, so both
// callers of this accessor -- the /services endpoint and the WAN-edge
// panel -- get the same, already-correct list without each repeating the
// check (#1405). IsDynamic covers a router that hasn't re-pasted the
// current push script too.
func (s *Store) IPServices(device string) (services []ingest.IPServiceEntry, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindIPService)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		for _, svc := range p.IPServices {
			if svc.IsDynamic() {
				continue
			}
			services = append(services, svc)
		}
	}
	sort.SliceStable(services, func(i, j int) bool { return services[i].Name < services[j].Name })
	return services, ks.updatedAt, true
}

// RawRules returns device's pushed raw tables (#1360), IPv4 then IPv6,
// each in RouterOS's own display order -- the order an operator sees in
// `/ip/firewall/raw print` and `/ipv6/firewall/raw print`. ok is false
// when nothing has been pushed for that device+kind.
func (s *Store) RawRules(device string) (rules []ingest.RawRule, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindRawRule)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		rules = append(rules, p.RawRules...)
	}
	sort.SliceStable(rules, func(i, j int) bool {
		if rules[i].Family != rules[j].Family {
			// "ip" sorts before "ipv6", which is the order wanted.
			return rules[i].Family < rules[j].Family
		}
		return rules[i].Ordinal < rules[j].Ordinal
	})
	return rules, ks.updatedAt, true
}

// RawRuleSamples returns the packet-counter samples kept for the raw
// rule(s) carrying comment on device, oldest first, reaching back at
// most rawSampleWindow. Nil when none are held. A copy: the caller may
// keep it.
func (s *Store) RawRuleSamples(device, comment string) []RawRuleSample {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ds, ok := s.devices[device]
	if !ok || len(ds.rawSamples[comment]) == 0 {
		return nil
	}
	return append([]RawRuleSample(nil), ds.rawSamples[comment]...)
}

// AddressListCounts returns device's pushed blocklist counts (#1360),
// sorted by list then family. ok is false when nothing has been pushed
// for that device+kind -- which is not the same as every count being 0,
// the answer a router running the current push script with no
// blocklists loaded gives.
func (s *Store) AddressListCounts(device string) (counts []ingest.AddressListCount, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindAddressListCount)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		counts = append(counts, p.AddressListCounts...)
	}
	sort.SliceStable(counts, func(i, j int) bool {
		if counts[i].List != counts[j].List {
			return counts[i].List < counts[j].List
		}
		return counts[i].Family < counts[j].Family
	})
	return counts, ks.updatedAt, true
}

// InterfaceListMembers returns device's pushed /interface/list/member
// rows (#1548) from every page, sorted by list then interface. ok is false
// when nothing has been pushed for that device+kind, which is not the same
// as a pushed table with no rows.
func (s *Store) InterfaceListMembers(device string) (members []ingest.InterfaceListMember, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ks, found := s.kindLocked(device, ingest.KindInterfaceListMember)
	if !found {
		return nil, time.Time{}, false
	}
	for _, p := range ks.pages {
		members = append(members, p.InterfaceListMembers...)
	}
	sort.SliceStable(members, func(i, j int) bool {
		if members[i].List != members[j].List {
			return members[i].List < members[j].List
		}
		return members[i].Interface < members[j].Interface
	})
	return members, ks.updatedAt, true
}

// Devices returns every device with at least one pushed page, sorted by
// name -- the enumeration FilterRules/DHCPLeases/etc need a caller to
// already have a device name, this is how a caller (e.g. the suggestions
// generator, issue #243 slice 5) discovers what devices exist at all.
func (s *Store) Devices() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return sortedDeviceNamesLocked(s.devices)
}

// RouterOSVersion reports what device last said it was running, and
// when it said it. ok is false when that device has never pushed a
// version at all -- which is every device whose push script predates
// issue #408's schema, and is not an error: it means "not stated", and a
// caller must not read it as old, unsupported, or anything else.
//
// The version is the router's own claim about itself, unverified by
// construction: mikroview never connects to a router (docs/decisions/observe-never-probe.md,
// "mikroview observes; it never scans or connects"), so there is nothing
// to check it against. Scoped to the pushing device for the same reason
// every other read here is -- see HostName.
//
// Nothing warns on a mismatch yet; that is #436's own work. This is the
// field arriving and being readable, which is what #408 carried.
func (s *Store) RouterOSVersion(device string) (version string, updatedAt time.Time, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ds, found := s.devices[device]
	if !found || ds.routerosVersion == "" {
		return "", time.Time{}, false
	}
	return ds.routerosVersion, ds.routerosVersionAt, true
}

// NoteVersionHint records what a source address's /ca.crt?ros= fetch
// claimed as its RouterOS version (#436 step 3) -- the wizard's first
// step, so mikroview can pick the right command dialect before that
// router has pushed anything at all.
//
// This is untrusted, unauthenticated text: /ca.crt is deliberately
// public, so anyone can hint anything for any address. It is stored
// anyway, because the one thing it is used for -- VersionHint, read only
// as a fallback when no push has reported a version -- costs nothing
// worse than showing the wrong (but never harmful) set of RouterOS
// commands to whoever is looking at the wizard from that address. main.go's
// handler validates the value before calling this (length and character
// class), but this method does not re-check that -- it only refuses an
// empty source or version, same as every other Note* method here.
func (s *Store) NoteVersionHint(sourceIP, version string, now time.Time) {
	if sourceIP == "" || version == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.versionHints[sourceIP]; !exists {
		evictOldestVersionHint(s.versionHints, maxVersionHints)
	}
	s.versionHints[sourceIP] = versionHint{version: version, at: now}
}

// VersionHint returns the version last hinted for sourceIP by an
// unauthenticated /ca.crt?ros= fetch, and when. ok is false when nothing
// has hinted for that address.
//
// Callers must prefer RouterOSVersion (an actual push) over this, and
// only fall back to it when RouterOSVersion reports ok=false -- a pushed
// version is real evidence from an authenticated router; this is a
// guess offered before that evidence exists, and must never override it.
func (s *Store) VersionHint(sourceIP string) (version string, at time.Time, ok bool) {
	if sourceIP == "" {
		return "", time.Time{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	h, ok := s.versionHints[sourceIP]
	if !ok {
		return "", time.Time{}, false
	}
	return h.version, h.at, true
}

// evictOldestVersionHint drops the least-recently-hinted entry when m is
// at cap, mirroring internal/setup's evictOldest -- one at a time, since
// this runs at most once per new source address.
func evictOldestVersionHint(m map[string]versionHint, cap int) {
	if len(m) < cap {
		return
	}
	var oldestKey string
	var oldest time.Time
	for k, v := range m {
		if oldestKey == "" || v.at.Before(oldest) {
			oldestKey, oldest = k, v.at
		}
	}
	delete(m, oldestKey)
}

// PushedKinds reports, for one device, every table it has pushed and
// when that table last arrived. The setup wizard (#320) uses it to say
// which blocks of the push script are working -- "filter rules yes,
// DHCP leases no" is actionable in a way that "pushes are happening" is
// not.
func (s *Store) PushedKinds(device string) map[ingest.Kind]time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ds, ok := s.devices[device]
	if !ok {
		return nil
	}
	out := make(map[ingest.Kind]time.Time, len(ds.kinds))
	for kind, ks := range ds.kinds {
		if len(ks.pages) == 0 {
			continue
		}
		out[kind] = ks.updatedAt
	}
	return out
}

func (s *Store) kindLocked(device string, kind ingest.Kind) (*kindState, bool) {
	ds, ok := s.devices[device]
	if !ok {
		return nil, false
	}
	ks, ok := ds.kinds[kind]
	if !ok || len(ks.pages) == 0 {
		return nil, false
	}
	return ks, true
}

func sortedDeviceNamesLocked(devices map[string]*deviceState) []string {
	names := make([]string, 0, len(devices))
	for n := range devices {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}
