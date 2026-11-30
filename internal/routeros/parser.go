// SPDX-License-Identifier: AGPL-3.0-only

// Package routeros decodes the body of a RouterOS firewall log message
// (the part after the syslog envelope has already been stripped) into
// structured fields.
package routeros

import (
	"strconv"
	"strings"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/portspec"
	"github.com/tomlawesome/mikroview/internal/store"
)

// Parsed holds the fields decoded from a single firewall log line. It
// deliberately mirrors the subset of store.Event that this package has
// enough information to fill in; the caller (which knows the device,
// receive time, etc.) assembles the full Event.
type Parsed struct {
	Action    store.Action
	RuleLabel string
	Chain     string

	// ActionFromPrefix records that Action was declared by the rule's
	// log-prefix, rather than inferred from the line or left unknown.
	//
	// Not part of store.Event, unlike every other field here: it is
	// about how this line was read, not about the packet. The setup
	// wizard is what needs it (#320 step 3) -- "events are arriving but
	// your rules carry no log-prefix" is a real and easily-missed state,
	// and once the parser can classify some untagged lines on its own
	// (#437's NAT inference) a plain "did we get an action?" check would
	// report that configuration as healthy.
	ActionFromPrefix bool

	InInterface  string
	OutInterface string
	ConnState    string
	Protocol     string
	SrcMAC       string

	SrcIP   string
	SrcPort int
	DstIP   string
	DstPort int

	// NatIP/NatPort/NatRaw: see store.Event's fields of the same name.
	NatIP   string
	NatPort int
	NatRaw  string

	Length int
	Flags  string

	Raw string
}

// Parse decodes a single RouterOS firewall log message body into its
// structured fields. It never errors: firewall log shape varies across
// chains, protocols, and RouterOS versions (ICMP has no ports, some chains
// omit src-mac, etc.), so this extracts whatever fields it recognizes and
// leaves the rest zero-valued rather than rejecting the line.
// maxFieldLen caps every string field Parse extracts. The parser's
// input is an unauthenticated syslog line -- anything able to reach the
// syslog port chooses these bytes, up to the 64KB line limit the TCP
// listener allows. Uncapped, a single crafted line puts a 40KB "MAC
// address" into a flag's Target and Detail, into detector map keys, into
// the persisted flags file, and into every notification sent about it.
//
// 256 is far above any real value: MACs are 17 characters, interface
// names and rule labels are RouterOS identifiers, and IPs are at most 45
// (IPv6 with an embedded IPv4). Anything longer is malformed by
// definition, so truncating loses nothing genuine -- and Raw keeps the
// untouched line regardless, so nothing is actually lost for
// investigation.
const maxFieldLen = 256

// clampField truncates s to maxFieldLen bytes. Byte-oriented rather than
// rune-oriented on purpose: the cap exists to bound memory, and a
// truncated multi-byte sequence is harmless here (these fields are
// compared and displayed, never decoded).
func clampField(s string) string {
	if len(s) > maxFieldLen {
		return s[:maxFieldLen]
	}
	return s
}

// safeField is clampField plus logging.Printable: bounded in length, and
// free of control characters, ANSI escapes and Unicode format characters.
//
// The length cap alone was not enough. These fields are attacker-authored
// -- anything able to reach the syslog port controls them entirely -- and
// they do not stay inside mikroview's own UI, where Svelte's escaping
// would be the whole answer. They become a flag's Target and Detail, and
// from there they are written into flags.json, into the watchlist match
// log, into an SMTP body and into a Pushover message. A terminal
// rendering `cat flags.json` executes an ANSI escape sequence; that is
// the CVE class this codebase already cites elsewhere, and
// logging.Printable already exists for it -- it was simply applied only
// to usernames, at seven call sites, and never on the event path.
//
// Doing it here rather than at each sink is deliberate: a sink is easy to
// add and easy to forget, and internal/watchlist/invert.go had already
// reasoned itself into writing an unvalidated address on the grounds
// that it was "already derived from a real event" -- which is the wrong
// test, since the event itself is attacker-authored. One choke point on
// the way in makes that reasoning correct rather than merely common.
//
// None of these fields can legitimately contain a control character:
// they are IPs, MAC addresses, RouterOS identifiers and protocol names.
// See #285.
//
// Order matters here and is easy to get backwards: logging.Printable runs
// first, clampField second. Printable replaces each invalid rune with the
// 3-byte U+FFFD, so it can grow a string -- a run of stray continuation
// bytes (attacker-chosen, not valid UTF-8 by construction) is decoded one
// invalid byte at a time and each becomes a 3-byte replacement, up to 3x
// longer than the input. Clamping before sanitising bounds the input to
// maxFieldLen but not the output, which can then land back above it --
// found by FuzzParse once the fuzz target started asserting the clamp
// itself (#369) rather than only panics and port ranges. Clamping last
// makes the maxFieldLen guarantee hold regardless of what Printable does
// to the byte count.
func safeField(s string) string {
	return clampField(logging.Printable(s))
}

// clampAll applies safeField to every extracted string field. Raw is
// deliberately excluded -- it is already bounded by the listeners' own
// read limits, and it is the verbatim evidence an operator needs, which
// is worth exactly nothing if this rewrites it before they see it.
func (p *Parsed) clampAll() {
	p.RuleLabel = safeField(p.RuleLabel)
	p.Chain = safeField(p.Chain)
	p.InInterface = safeField(p.InInterface)
	p.OutInterface = safeField(p.OutInterface)
	p.ConnState = safeField(p.ConnState)
	p.Protocol = safeField(p.Protocol)
	p.SrcMAC = safeField(p.SrcMAC)
	p.SrcIP = safeField(p.SrcIP)
	p.DstIP = safeField(p.DstIP)
	p.NatIP = safeField(p.NatIP)
	p.NatRaw = safeField(p.NatRaw)
	p.Flags = safeField(p.Flags)
}

// The named return matters: clampAll runs in a defer, and with an
// unnamed return Go copies the result *before* defers execute, so the
// truncation would silently never reach the caller. Verified -- an
// unnamed return left a 40,000-byte RuleLabel intact.
func Parse(msg string) (p Parsed) {
	p = Parsed{Raw: msg}
	defer p.clampAll()
	msg = stripTopics(msg)

	action, label, rest := stripPrefix(msg)
	p.Action, p.RuleLabel = action, label
	p.ActionFromPrefix = action != ""

	chain, body, ok := strings.Cut(rest, ":")
	if ok {
		p.Chain = strings.TrimSpace(chain)
		rest = strings.TrimSpace(body)
	} else {
		rest = strings.TrimSpace(rest)
	}

	for _, seg := range splitTopLevel(rest, ", ") {
		seg = strings.TrimSpace(seg)
		if strings.HasPrefix(seg, "connection-state:") {
			parseConnState(seg, &p)
			continue
		}
		applyField(seg, &p)
	}

	if p.Action == "" {
		p.Action = inferAction(p)
	}

	return p
}

// inferAction classifies a line whose log-prefix did not declare an
// action -- an untagged rule, or one tagged with a code this parser does
// not know. It runs last, because what it reads (the chain, and whether
// RouterOS annotated the line with a translation) is only known once the
// body has been parsed.
//
// The bar is deliberately high: this returns a class only where the line
// *states* it, never where the shape merely suggests it. An operator who
// looks at the unknown bucket is entitled to find genuinely
// unclassifiable lines there rather than ones this guessed wrong about,
// so everything below is a rule about what the line proves.
//
// What qualifies:
//
//   - srcnat/dstnat chain carrying a "NAT (...)" annotation ->
//     ActionNatted. Those two chain names exist only in
//     /ip firewall nat, and the annotation is RouterOS reporting that
//     this packet was translated. Both halves are required. The chain
//     alone is not enough, because a NAT-table rule can be action=accept
//     or action=log (a masquerade exemption, say), and those translate
//     nothing -- and correspondingly get no annotation, so requiring one
//     rules them out rather than mislabelling them. The annotation alone
//     is not enough either: a *filter* rule in the forward chain logs
//     the annotation too, for a translation some earlier NAT rule
//     performed, and that line's action belongs to the filter rule.
//
// What does not, and why:
//
//   - postrouting exists only in /ip firewall mangle, so a line there is
//     certainly a mangle rule -- but mangle's actions include change-mss,
//     change-ttl, set-priority, sniff-tzsp and a dozen more besides the
//     three mark actions, and nothing in the line says which. "marked"
//     would be a coin flip dressed as a fact.
//   - prerouting is shared between mangle and raw, and input/forward/
//     output between filter, mangle and raw, so the chain narrows
//     nothing at all.
//
// Mangle therefore reaches ActionMarked only through the M log-prefix
// code (see prefix.go), which is the operator stating it -- the same
// mechanism that already carries accept-versus-drop, and for the same
// reason: RouterOS does not put it in the line.
func inferAction(p Parsed) store.Action {
	if isNATChain(p.Chain) && p.NatRaw != "" {
		return store.ActionNatted
	}
	return store.ActionUnknown
}

// isNATChain reports whether chain is one of the two /ip firewall nat
// chains. Case-insensitive: RouterOS emits these lower-case, and a
// classification that silently stopped working on a firmware that did
// not is the sort of thing #273 found for src-mac.
func isNATChain(chain string) bool {
	return strings.EqualFold(chain, "srcnat") || strings.EqualFold(chain, "dstnat")
}

// applyField applies one comma-separated segment of the message body.
//
// Every field except connection-state, which the caller handles: a real
// RouterOS glues other fields onto the connection-state segment without
// a separating comma, so parseConnState splits those off and calls back
// here for them. Leaving connection-state out of this switch is what
// keeps that one level deep instead of recursive -- these lines are
// attacker-authored (anything that can reach the syslog port writes
// them), and a crafted line repeating "connection-state:" a few thousand
// times inside the 64KB limit would otherwise recurse once per
// repetition.
func applyField(seg string, p *Parsed) {
	switch {
	case strings.HasPrefix(seg, "in:"):
		parseInOut(seg, p)
	case strings.HasPrefix(seg, "out:"):
		p.OutInterface = strings.TrimSpace(strings.TrimPrefix(seg, "out:"))
	case strings.HasPrefix(seg, "src-mac "):
		p.SrcMAC = strings.TrimSpace(strings.TrimPrefix(seg, "src-mac "))
	case strings.HasPrefix(seg, "proto "):
		parseProto(seg, p)
	case strings.HasPrefix(seg, "len "):
		if n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(seg, "len "))); err == nil {
			p.Length = n
		}
	case strings.HasPrefix(seg, "NAT "):
		// Must be checked before the generic "->" case below: a NAT
		// annotation also contains "->" internally, and would
		// otherwise be misparsed as (and overwrite) the main address
		// pair.
		parseNAT(seg, p)
	case strings.Contains(seg, "->"):
		parseAddrPair(seg, p)
	}
}

// IsFirewallLine reports whether msg (a syslog message body) is a
// firewall log line: every one RouterOS writes, from any table and
// chain, names the chain and then the in-interface -- "<chain>: in:" --
// after whatever log-prefix the rule carries (seen on CHR 7.23.3 for
// output, and in every real line this package's tests hold).
//
// It exists for #1589's enrol-line rule (topics=script on the mikroview
// action): that rule stays on the router and forwards every script line,
// not just the marker. RouterOS puts no topic in a remote-log-format=
// syslog line (CHR 7.23.3: "<30>Nov 30 08:04:30 CHR probe-console-info"),
// so the shape is the only thing that tells such a line from a firewall
// one. The enrol marker itself never reaches here: the listener's gate
// consumes it (internal/syslog's gateAllows).
func IsFirewallLine(msg string) bool {
	return strings.Contains(msg, ": in:")
}

// stripTopics removes a leading RouterOS topic tag (e.g. "firewall,info ")
// if the message starts with one. Whether topics are included as literal
// text in the forwarded syslog message body -- ahead of our own
// log-prefix -- turns out to depend on the router (observed on a real
// device sending "firewall,info A|r21| forward: ..."), so this can't
// assume either way; it detects the shape instead.
func stripTopics(msg string) string {
	sp := strings.IndexByte(msg, ' ')
	if sp <= 0 {
		return msg
	}
	for _, word := range strings.Split(msg[:sp], ",") {
		if !isTopicWord(word) {
			return msg
		}
	}
	return msg[sp+1:]
}

func isTopicWord(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func parseInOut(seg string, p *Parsed) {
	v := strings.TrimPrefix(seg, "in:")
	if in, out, found := strings.Cut(v, " out:"); found {
		p.InInterface = strings.TrimSpace(in)
		p.OutInterface = strings.TrimSpace(out)
		return
	}
	p.InInterface = strings.TrimSpace(v)
}

// parseConnState reads the connection-state segment, which RouterOS
// does not reliably terminate with a comma before the next field.
//
// Both of these come off a real RouterOS 7.23.3 (#273), and only the
// first has the comma:
//
//	connection-state:new, proto TCP (SYN), 172.17.0.1:55134->10.0.2.15:15902, len 44
//	connection-state:new,dnat src-mac 52:55:0A:00:02:02, proto TCP (SYN), ...
//	connection-state:new proto ICMP (type 8, code 0), 192.168.88.1->192.168.88.100, len 56
//
// The state itself never contains a space -- "new", "related",
// "new,dnat" -- so the first space ends it and whatever follows is
// another field that happens to have been glued on. Handing that
// remainder back to applyField covers src-mac and proto alike, and
// anything else RouterOS glues on later, rather than needing a special
// case per field.
//
// This was a special case for src-mac only, so a real ICMP line put
// "new proto ICMP (type 8, code 0)" in ConnState and left Protocol
// empty. That is worse than a display problem: ConnState is what
// isTrackableConnState gates on in both internal/watchlist and
// internal/detect, and neither "" nor "new" matches that string, so
// every ICMP event was silently invisible to the watchlist -- including
// to the inverted entries whose whole purpose is noticing a device
// reaching somewhere it should not.
func parseConnState(seg string, p *Parsed) {
	v := strings.TrimPrefix(seg, "connection-state:")
	state, rest, glued := strings.Cut(v, " ")
	p.ConnState = strings.TrimSpace(state)
	if glued {
		applyField(strings.TrimSpace(rest), p)
	}
}

func parseProto(seg string, p *Parsed) {
	v := strings.TrimPrefix(seg, "proto ")
	if proto, detail, found := strings.Cut(v, " ("); found {
		p.Protocol = strings.TrimSpace(proto)
		p.Flags = strings.TrimSuffix(detail, ")")
		return
	}
	p.Protocol = strings.TrimSpace(v)
}

// parseAddrPair handles "src:port->dst:port" (IPv4/TCP/UDP), bracketed
// IPv6 "[src]:port->[dst]:port", and portless pairs like ICMP's
// "src->dst".
func parseAddrPair(seg string, p *Parsed) {
	left, right, ok := strings.Cut(seg, "->")
	if !ok {
		return
	}
	p.SrcIP, p.SrcPort = splitHostPort(strings.TrimSpace(left))
	p.DstIP, p.DstPort = splitHostPort(strings.TrimSpace(right))
}

// parseNAT decodes the "NAT (...)" annotation RouterOS appends to a
// srcnat/dstnat chain's log line for a connection that has been
// translated. MikroTik doesn't document a fixed grammar for this
// annotation, and real-world examples disagree on where the translated
// address sits relative to the original tuple and any parentheses, so
// this doesn't assume a position: it extracts every address:port token in
// the segment and picks whichever one does NOT match the already-parsed
// main src/dst tuple (parseAddrPair runs on an earlier segment before
// this one, since it appears earlier in the raw line) -- that's the
// translated address, regardless of the annotation's exact shape. NatRaw
// keeps the verbatim text too, so nothing is lost if this guess is wrong.
func parseNAT(seg string, p *Parsed) {
	detail := strings.TrimSpace(strings.TrimPrefix(seg, "NAT "))
	p.NatRaw = detail

	for _, tok := range strings.Split(detail, "->") {
		tok = strings.Trim(strings.TrimSpace(tok), "()")
		if tok == "" {
			continue
		}
		ip, port := splitHostPort(tok)
		if ip == "" {
			continue
		}
		if ip == p.SrcIP && port == p.SrcPort {
			continue
		}
		if ip == p.DstIP && port == p.DstPort {
			continue
		}
		p.NatIP, p.NatPort = ip, port
	}
}

// splitHostPort handles IPv4/hostname "host:port", bracketed IPv6
// "[addr]:port" or "[addr]", and bare hosts with no port. Bare
// (unbracketed) IPv6 addresses are not reliably split from a trailing
// port, since the address itself contains colons — RouterOS brackets IPv6
// in its ip6 firewall logs, so this is not expected to occur in practice.
func splitHostPort(s string) (string, int) {
	if strings.HasPrefix(s, "[") {
		if end := strings.IndexByte(s, ']'); end >= 0 {
			host := s[1:end]
			if port, ok := strings.CutPrefix(s[end+1:], ":"); ok {
				if n, ok := parsePort(port); ok {
					return host, n
				}
			}
			return host, 0
		}
	}
	if idx := strings.LastIndexByte(s, ':'); idx >= 0 {
		if n, ok := parsePort(s[idx+1:]); ok {
			return s[:idx], n
		}
	}
	return s, 0
}

// parsePort accepts only a legal TCP/UDP port. strconv.Atoi alone
// happily returns -1 or 99999, and this parser's input is entirely
// attacker-controlled -- the syslog listeners are unauthenticated, so
// anything that can reach port 514 chooses these bytes. An impossible
// port doesn't stay cosmetic: it becomes a detector key (port-scan
// distinct-port sets, critical-port comparisons) and a flag target, so
// it pollutes detection state and the UI with values no real packet
// could carry. Out-of-range reads as "no port parsed" (0), matching
// what splitHostPort already returns for input it can't parse at all.
func parsePort(s string) (int, bool) {
	n, err := strconv.Atoi(s)
	if err != nil || !portspec.Valid(n) {
		return 0, false
	}
	return n, true
}

// splitTopLevel splits s on sep, but never inside parentheses — needed
// because ICMP's "proto ICMP (type 8, code 0)" contains the field
// separator ", " inside its own parenthetical detail.
func splitTopLevel(s, sep string) []string {
	if strings.Count(s, "(") != strings.Count(s, ")") {
		// Unbalanced parens (e.g. a truncated log line) would otherwise
		// leave depth stuck above 0 for the rest of the string, silently
		// merging every remaining field into one segment. Falling back to a
		// naive split loses paren-awareness for this line, but that's a far
		// smaller loss than dropping every field after the break.
		return strings.Split(s, sep)
	}

	var out []string
	depth := 0
	start := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '(':
			depth++
		case ')':
			if depth > 0 {
				depth--
			}
		}
		if depth == 0 && strings.HasPrefix(s[i:], sep) {
			out = append(out, s[start:i])
			i += len(sep) - 1
			start = i + 1
		}
	}
	out = append(out, s[start:])
	return out
}
