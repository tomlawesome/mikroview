// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/tomlawesome/mikroview/internal/hub"
	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros"
)

// ingestLimiterThreshold/Window bound how often one ingest token may call
// this endpoint. Sized around a full push, not a single request: #186
// step 0 measured pagination as whole records per page (e.g. 4 pages for
// 200 filter rules), and a real push can cover up to eight independent
// kinds (address lists, filter/NAT rules, DNS, DHCP, ARP, WireGuard
// interfaces/peers) in the same scheduler run, each potentially
// paginated -- dozens of requests arriving within seconds of each other
// is the expected shape of ONE push, not abuse. 120 requests per 15
// minutes gives a large push generous headroom while still meaningfully
// bounding a token used for anything else: #186 step 3 itself notes a
// 15-30 minute scheduler cadence is ample, so a sustained triple-digit
// request rate has no legitimate source.
const (
	ingestLimiterThreshold = 120
	ingestLimiterWindow    = 15 * time.Minute
)

// ingestAckResponse is deliberately minimal -- it echoes back what was
// accepted (never the payload's own content), which is enough for a
// router-side script to log "pushed N records of kind K, page P/M"
// without mikroview handing back anything an attacker holding the token
// could use to learn about mikroview's own state.
type ingestAckResponse struct {
	Kind    ingest.Kind `json:"kind"`
	Page    int         `json:"page"`
	Pages   int         `json:"pages"`
	Records int         `json:"records"`
}

// handleIngestRouterOS is issue #186 step 3: the push endpoint a
// router-side script POSTs to. Reachable only via an ingest bearer token
// -- see Routes in gauntlet.go and ingestRoutes -- there is
// no session-based path to it at all, matching #186's design: mikroview
// never holds RouterOS credentials, and a router pushing its own state is
// the only way data arrives here.
//
// A validated push lands in RouterState (issue #186 step 4), keyed by
// the token's own Device -- never by anything the payload claims about
// itself, so a router cannot report state for any device but the one
// its credential is scoped to. What that data then feeds -- host names
// via naming.Resolver, the rule/NAT table endpoints -- is display and
// attribution only; internal/routerstate's isolation test guarantees
// pushed data cannot reach a suspicion signal in either direction.

// ingestAuditInterval is how long a device may keep pushing the same
// kind with the same outcome before it is worth another audit row. A
// heartbeat, not a record of each push.
const ingestAuditInterval = 24 * time.Hour

// ingestAuditKey is one device's pushes of one kind. Both halves are
// bounded: device comes from an admin-issued token, and kind is checked
// against a fixed set by ingest.DecodePayload before it reaches here (an
// empty kind stands for a payload that never decoded).
type ingestAuditKey struct {
	device string
	kind   string
}

type ingestAuditState struct {
	lastAt time.Time
	lastOK bool
}

// noteIngest reports whether this push is worth an audit row.
//
// Every push used to write one. A scheduled RouterOS push runs every
// 15-30 minutes, and the audit log is pruned FIFO at 10,000 entries, so
// at the shipped rate limit (120 per 15 minutes) one ingest token
// produced 11,520 rows a day and rolled the *entire* admin trail --
// token.create, user.create, admin transfers -- in about 21 hours. Write
// cost at the cap was measured at 52.2 ms per record under the store's
// write lock, blocking GET /api/audit, for roughly 25.7 GiB of rewrites
// a day. #186 already documents that any RouterOS user holding the
// built-in read policy can print an ingest token out of a script.
//
// A successful, scheduled push is not an accountability event; what it
// erases is. So a row is written only when something changed:
//
//   - the first push of a kind from a device, which is genuinely new
//     information about the deployment;
//   - the outcome flipping, so a device that starts being refused (or
//     recovers) is on the record;
//   - ingestAuditInterval elapsing, so a long-running device still
//     leaves a periodic trace rather than falling silent in the log.
//
// Refusals go through the same gate deliberately. Auditing every refusal
// would just move the flood one branch over: a decode error is entirely
// caller-controlled and far cheaper to produce than a valid push.
//
// Rows are therefore bounded by devices x kinds x (1 + 1/day), and both
// factors are outside an attacker's control. Owner decision recorded on
// #285.
func (s *Server) noteIngest(device, kind string, ok bool, now time.Time) bool {
	s.ingestAuditMu.Lock()
	defer s.ingestAuditMu.Unlock()
	if s.ingestAudit == nil {
		s.ingestAudit = make(map[ingestAuditKey]ingestAuditState)
	}

	key := ingestAuditKey{device: device, kind: kind}
	prev, seen := s.ingestAudit[key]
	notable := !seen || prev.lastOK != ok || now.Sub(prev.lastAt) >= ingestAuditInterval
	if notable {
		s.ingestAudit[key] = ingestAuditState{lastAt: now, lastOK: ok}
	}
	return notable
}

func (s *Server) handleIngestRouterOS(w http.ResponseWriter, r *http.Request) {
	tok := ingestTokenFromContext(r)
	if tok == nil {
		// Unreachable in practice: ingestRoutes is only ever dispatched to
		// by the gate for an ingest token, and withToken always sets this
		// first. Guarded anyway rather than trusting that invariant
		// silently -- the alternative is a nil-pointer panic on tok.ID
		// below.
		writeUnauthorized(w, "unauthorized")
		return
	}

	now := time.Now()
	if !s.IngestLimiter.Reserve(tok.ID, now) {
		writeProblem(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}

	// Issue #1281: an ingest token names a device, never an address --
	// "any RouterOS user holding the built-in read policy can print an
	// ingest token out of a script" (see noteIngest's own doc comment),
	// so the token alone is not enough to say a push actually came from
	// the router it claims to be. It must also arrive from that device's
	// own enrolled address (config.yaml's sourceIp, or a redeemed
	// enrolment token's acceptedIp) -- the same evidence bar syslog
	// attribution holds pushes to, closing a gap a stolen token used to
	// leave open: pushing fabricated router state from anywhere at all.
	if s.Devices != nil && !s.Devices.IsEnrolledAt(tok.Device, s.ClientIP(r)) {
		// Same noteIngest throttle as the decode-error and cap-refusal
		// branches below: a repeatedly refused push is exactly the flood
		// noteIngest exists to keep off the audit trail (see its own doc
		// comment), and this refusal is just as caller-controlled and
		// just as cheap to produce as a decode error.
		if s.noteIngest(tok.Device, "", false, now) {
			s.Audit.Record("device:"+tok.Device, "ingest.routeros.refused", tok.Device,
				fmt.Sprintf("push refused: %s is not %s's enrolled address", s.ClientIP(r), tok.Device))
		}
		writeProblem(w, http.StatusForbidden, "this address is not enrolled for that device")
		return
	}

	// Same 64KiB bound every other JSON body on this API is held to (see
	// maxJSONBodyBytes) -- it also happens to be the number RouterOS's
	// own /tool fetch enforces client-side, so this can never be the
	// tighter of the two limits a real push runs into.
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	payload, err := ingest.DecodePayload(r.Body)
	if err != nil {
		// err is safe to echo: it describes a problem with the caller's
		// own request (an unknown field, an oversized value, a bad page
		// number), never anything about mikroview's existing state --
		// the same reasoning a validation error on any other request body
		// here relies on.
		if s.noteIngest(tok.Device, "", false, now) {
			s.Audit.Record("device:"+tok.Device, "ingest.routeros.refused", tok.Device,
				fmt.Sprintf("payload rejected: %v", err))
		}
		writeProblem(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := s.RouterState.Apply(tok.Device, payload, now); err != nil {
		// A cap refusal (too many records/devices) -- the caller's own
		// push is what's oversized, and the message names only numbers
		// and the kind, nothing about other devices' state.
		if s.noteIngest(tok.Device, string(payload.Kind), false, now) {
			s.Audit.Record("device:"+tok.Device, "ingest.routeros.refused", tok.Device,
				fmt.Sprintf("kind=%s: %v", payload.Kind, err))
		}
		writeProblem(w, http.StatusBadRequest, err.Error())
		return
	}

	// #1632: a comment with an unsafe character was cleaned, not refused.
	// One line per page, counts only: the comment itself never reaches the
	// log.
	if payload.CommentsAltered > 0 {
		apiLog.Warn("pushed comments had unsafe characters replaced",
			"device", tok.Device, "kind", string(payload.Kind),
			"page", payload.Page, "altered", payload.CommentsAltered, "records", payload.RecordCount())
	}

	// #1170: the push is what puts this router in the one device
	// registry every count reads. The token's own Device is the
	// identity -- the operator minted it for one router and the wizard
	// wrote it into that router -- so a router that pushes is a router
	// mikroview knows about, whether or not its syslog has arrived yet
	// and whether or not config.yaml declares it. Before this, a push
	// had no effect on the list at all, and Watchlist could name five
	// routers while Entities showed one.
	if s.Devices != nil {
		s.Devices.Ensure(tok.Device, now)
	}

	// Tell every open screen the pushed tables moved, so an answer
	// derived from them refetches now instead of on its own poll. The
	// visible one is watchlist coverage: before this, an operator who
	// switched logging on for a rule and let the router push watched the
	// ring sit there claiming nothing could feed the watch, for up to a
	// minute, with no way to tell a slow poll from a change that had not
	// registered. Nil-guarded like every other optional store here -- a
	// Server built without a hub simply has nobody to tell.
	if s.Hub != nil {
		s.Hub.Notify(hub.ChangeRouterState)
	}
	// A filter table is the only push that can change whether a retiring
	// segment could be seen at all, so a decommission watch's broken/
	// holding answer is re-derived here rather than on a timer (#460):
	// switching logging on for a rule clears a broken ghost on the next
	// push, not at some arbitrary later moment.
	if payload.Kind == ingest.KindFilterRule {
		s.refreshDecommissionCoverage()
	}

	// #1241's setup report: the one page that is not router data at all
	// but the router's account of what the wizard left on it. Kept in
	// the setup ledger rather than in RouterState, because it must
	// survive a restart -- a router whose script predates the page never
	// sends one, and with nothing on disk mikroview could not tell that
	// router from one whose next push is simply not due yet. Keyed by
	// the token's own device, like everything else here.
	if payload.Kind == ingest.KindLogging && s.Setup != nil {
		s.Setup.NoteLoggingReport(tok.Device, payload, now)
	}

	// #1360's record 8: the first push reporting a blocklist list with
	// entries in it witnesses the first-run tail.
	s.noteBlocklistWitness(tok.Device, payload, now)

	// #186 step 5: never persist a raw payload wholesale. RouterState
	// above is in-memory only by design, and nothing here logs the
	// decoded records themselves either -- only their shape -- for the
	// same reason: this is reconnaissance-grade router config, and the
	// audit log is readable by every admin, not scoped to the one that
	// issued this token.
	if s.noteIngest(tok.Device, string(payload.Kind), true, now) {
		s.Audit.Record("device:"+tok.Device, "ingest.routeros", tok.Device,
			fmt.Sprintf("kind=%s page=%d/%d records=%d", payload.Kind, payload.Page, payload.Pages, payload.RecordCount()))
	}

	writeJSON(w, http.StatusOK, ingestAckResponse{
		Kind:    payload.Kind,
		Page:    payload.Page,
		Pages:   payload.Pages,
		Records: payload.RecordCount(),
	})
}

// routerTableResponse is the shape both table endpoints return.
// Available distinguishes "this device has never pushed this table"
// from "it pushed an empty one" -- the UI renders the former as "no
// data pushed yet" rather than an empty table pretending to be real,
// the same absence-is-not-evidence framing internal/routerstate's own
// accessors use.
//
//apitype:export RouterTableResponse
type routerTableResponse struct {
	Available bool       `json:"available"`
	UpdatedAt *time.Time `json:"updatedAt,omitempty"`
	Rules     any        `json:"rules"`
	// Prefixes and Renames are the filter table's only (#1529): the
	// per-rule log-prefix routeros.AssignLogPrefixes gives each rule,
	// keyed by ordinal ("" for a rule with no code and no prefix), and the
	// ordinals of enabled, logging rules still wearing their action's
	// class prefix, which the wizard's tune step proposes renaming. Absent when nothing is pushed.
	Prefixes map[string]string `json:"prefixes,omitempty"`
	Renames  []int             `json:"renames,omitempty"`
}

// handleRouterOSRules serves device's pushed firewall filter table in
// RouterOS's own display order (issue #186 step 4c: "here is the table,
// go look at rule 7 in RouterOS"). Reads only mikroview's own
// RouterState store -- nothing contacts the router on request, which is
// the entire point of the push model (#110's rejected pull design would
// have needed a live RouterOS credential right here).
func (s *Server) handleRouterOSRules(w http.ResponseWriter, r *http.Request) {
	device := r.PathValue("device")
	rules, updatedAt, ok := s.RouterState.FilterRules(device)
	resp := routerTableResponse{Available: ok, Rules: rules}
	if ok {
		resp.UpdatedAt = &updatedAt
		resp.Prefixes, resp.Renames = pushedRulePrefixes(rules)
	}
	if rules == nil {
		resp.Rules = []ingest.FilterRule{}
	}
	writeJSON(w, http.StatusOK, resp)
}

// pushedRulePrefixes is routeros.AssignLogPrefixes over a pushed filter
// table, in its order: the same rule the Log every rule render reads from
// an export, so both paths give a rule the same prefix (#1529). A
// dynamic row (#1577: fasttrack's dummy rule) is not in /export, so it
// takes no label slot here either: it gets "" and is never a rename.
func pushedRulePrefixes(all []ingest.FilterRule) (map[string]string, []int) {
	prefixes := make(map[string]string, len(all))
	for _, r := range all {
		if r.Dynamic {
			prefixes[strconv.Itoa(int(r.Ordinal))] = ""
		}
	}
	rules := nonDynamicFilterRules(all)
	in := make([]routeros.PrefixRule, len(rules))
	for i, r := range rules {
		in[i] = routeros.PrefixRule{
			Action:       effectiveFilterAction(r.Action),
			Comment:      r.Comment,
			Chain:        r.Chain,
			InInterface:  r.InInterface,
			OutInterface: r.OutInterface,
			LogPrefix:    r.LogPrefix,
		}
	}
	assigned := routeros.AssignLogPrefixes(in)
	var renames []int
	for i, r := range rules {
		ord := int(r.Ordinal)
		prefixes[strconv.Itoa(ord)] = assigned[i]
		if r.Log && !r.Disabled && routeros.IsClassPrefix(r.LogPrefix, in[i].Action) {
			renames = append(renames, ord)
		}
	}
	return prefixes, renames
}

// handleRouterOSNAT is handleRouterOSRules for the NAT table -- the
// display-table-only shape #186 step 4c settled on for NAT, since a log
// line carries a translation result, never which rule performed it.
func (s *Server) handleRouterOSNAT(w http.ResponseWriter, r *http.Request) {
	device := r.PathValue("device")
	rules, updatedAt, ok := s.RouterState.NATRules(device)
	resp := routerTableResponse{Available: ok, Rules: rules}
	if ok {
		resp.UpdatedAt = &updatedAt
	}
	if rules == nil {
		resp.Rules = []ingest.NATRule{}
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleRouterOSAddresses is handleRouterOSRules for the pushed
// /ip/address table (issue #627) -- an interface's own configured
// address, distinct from the ARP/DHCP tables' observed-elsewhere
// addresses.
func (s *Server) handleRouterOSAddresses(w http.ResponseWriter, r *http.Request) {
	device := r.PathValue("device")
	addrs, updatedAt, ok := s.RouterState.IPAddresses(device)
	resp := routerTableResponse{Available: ok, Rules: addrs}
	if ok {
		resp.UpdatedAt = &updatedAt
	}
	if addrs == nil {
		resp.Rules = []ingest.IPAddressEntry{}
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleRouterOSServices is handleRouterOSRules for the pushed
// /ip/service table (issue #1329) -- the router's own management
// services, observed from what it pushed rather than inferred from
// traffic, and read-only here the same way every other table on this
// file is: nothing contacts the router on request.
func (s *Server) handleRouterOSServices(w http.ResponseWriter, r *http.Request) {
	device := r.PathValue("device")
	services, updatedAt, ok := s.RouterState.IPServices(device)
	resp := routerTableResponse{Available: ok, Rules: services}
	if ok {
		resp.UpdatedAt = &updatedAt
	}
	if services == nil {
		resp.Rules = []ingest.IPServiceEntry{}
	}
	writeJSON(w, http.StatusOK, resp)
}
