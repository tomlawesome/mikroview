// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
	"github.com/tomlawesome/mikroview/internal/textcheck"
)

// tuneLoggingMaxBodyBytes bounds POST /api/tune-logging/{analyse,render}
// request bodies -- its own constant beside maxJSONBodyBytes rather than
// raising the shared cap, because this is the one API surface whose
// body is a whole router config export rather than small structured
// data: the 64 KiB JSON cap every other endpoint uses is too small for
// that (#435's contract). 2 MiB is generous headroom over any real
// RouterOS filter table.
const tuneLoggingMaxBodyBytes = 2 * 1024 * 1024

// tuneLoggingObserving is #435 decision 5's honesty bound: the page is
// always reachable, but says how long mikroview has been watching
// rather than pretending to have an opinion before it has one.
type tuneLoggingObserving struct {
	Since string `json:"since"`
	Hours int    `json:"hours"`
}

// tuneLoggingRouterOS mirrors POST /api/setup/commands' own picked-
// version shape (#436): the version read off the export's own header
// line, its standing against the dialect table, and the dialect that
// standing resolves to.
type tuneLoggingRouterOS struct {
	Version  string                `json:"version"`
	Standing routeros.StandingName `json:"standing"`
	Dialect  string                `json:"dialect"`
}

type tuneLoggingRejectReason struct {
	Reason string `json:"reason"`
}

// tuneLoggingRule is one boundary-crossing (or not) filter rule, as
// POST /api/tune-logging/analyse's contract states field for field.
//
//apitype:export TuneLoggingRule
type tuneLoggingRule struct {
	ID               int    `json:"id"`
	Chain            string `json:"chain"`
	Action           string `json:"action"`
	Comment          string `json:"comment"`
	InInterface      string `json:"inInterface"`
	OutInterface     string `json:"outInterface"`
	InInterfaceList  string `json:"inInterfaceList"`
	OutInterfaceList string `json:"outInterfaceList"`
	Boundary         string `json:"boundary"`
	CrossesDark      bool   `json:"crossesDark"`
	// EveryPacket is #1230's per-rule warning: this rule's
	// connection-state names established or related, so logging it
	// writes a line per packet rather than per connection. The page says
	// so beside the rule and leaves it unticked by default, even when it
	// crosses a dark boundary -- the flood the wizard's bulk block caused
	// is reachable one rule at a time from here otherwise, and a rule
	// with no interface scoping crosses every dark boundary, so the
	// default selection would have ticked it.
	EveryPacket bool   `json:"everyPacket"`
	Log         bool   `json:"log"`
	LogPrefix   string `json:"logPrefix"`
	// Prefix is the log-prefix render would leave this rule with: its
	// per-rule one from routeros.AssignLogPrefixes, or an operator's own
	// prefix unchanged; "" for a rule with no code and no prefix (#1529).
	Prefix string `json:"prefix"`
	// Renames is true for an enabled, logging rule still wearing its
	// action's class prefix (the setup guide's bootstrap, D|drop|),
	// which render replaces with Prefix (#1529).
	Renames       bool  `json:"renames"`
	Packets       int64 `json:"packets"`
	Bytes         int64 `json:"bytes"`
	CountersKnown bool  `json:"countersKnown"`
	Line          int   `json:"line"`
}

//apitype:export TuneLoggingAnalyseRequest
type tuneLoggingAnalyseRequest struct {
	Device         string   `json:"device"`
	Export         string   `json:"export"`
	DarkBoundaries []string `json:"darkBoundaries"`
}

//apitype:export TuneLoggingAnalyseResponse
type tuneLoggingAnalyseResponse struct {
	Ready     bool                     `json:"ready"`
	Observing tuneLoggingObserving     `json:"observing"`
	RouterOS  tuneLoggingRouterOS      `json:"routeros"`
	Rules     []tuneLoggingRule        `json:"rules"`
	Rejected  *tuneLoggingRejectReason `json:"rejected"`
}

//apitype:export TuneLoggingRenderRequest
type tuneLoggingRenderRequest struct {
	Device   string `json:"device"`
	Export   string `json:"export"`
	Selected []int  `json:"selected"`
}

//apitype:export TuneLoggingRenderResponse
type tuneLoggingRenderResponse struct {
	Annotated string              `json:"annotated"`
	Commands  string              `json:"commands"`
	Changed   int                 `json:"changed"`
	RouterOS  tuneLoggingRouterOS `json:"routeros"`
}

// handleTuneLoggingAnalyse is POST /api/tune-logging/analyse (#435):
// parses the uploaded export, reports how long mikroview has observed
// this device, and -- once that reaches 24 hours -- every filter rule
// that crosses one of the caller's dark boundaries, with its packet/
// byte counters from the latest push where they can be matched.
//
// Nothing about req.Export is logged, persisted, or echoed back beyond
// this response: it lives in memory for the duration of this call and
// nowhere else, per the issue's own "never persisted" invariant.
func (s *Server) handleTuneLoggingAnalyse(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}

	var req tuneLoggingAnalyseRequest
	if !decodeJSONBodyMax(w, r, &req, tuneLoggingMaxBodyBytes) {
		return
	}

	ex, err := export.Parse(req.Export)
	if err != nil {
		writeTuneLoggingRejection(w, err)
		return
	}

	dialect := defaultDialect()
	standing := routeros.VersionStanding(ex.Version).Name()
	if row, ok := routeros.RowFor(ex.Version); ok {
		dialect = row.Dialect
	}

	since, hasSince := deviceObservedSince(s, req.Device)
	var observing tuneLoggingObserving
	ready := false
	if hasSince {
		observing.Since = since.UTC().Format(time.RFC3339)
		elapsed := time.Since(since)
		observing.Hours = int(elapsed.Hours())
		ready = elapsed >= 24*time.Hour
	}

	rules := make([]tuneLoggingRule, 0)
	if ready {
		rules = buildTuneLoggingRules(s, req.Device, ex, req.DarkBoundaries)
	}

	writeJSON(w, http.StatusOK, tuneLoggingAnalyseResponse{
		Ready:     ready,
		Observing: observing,
		RouterOS:  tuneLoggingRouterOS{Version: ex.Version, Standing: standing, Dialect: dialect},
		Rules:     rules,
		Rejected:  nil,
	})
}

// renderExport is Export.Render behind a package-level variable so a
// test can substitute a deliberately broken implementation and prove
// handleTuneLoggingRender's mechanical logging-only check actually
// bites -- see tunelogging_test.go.
var renderExport = func(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc) (string, int) {
	return ex.Render(selected, prefixFor)
}

// handleTuneLoggingRender is POST /api/tune-logging/render (#435):
// switches logging on for the selected rules in the uploaded export,
// and renders the same change as one `set` command per rule.
//
// The output is mechanically checked before it is ever returned: the
// annotated text is re-parsed, every line outside a rule and every
// rule token other than log/log-prefix is compared against the input's, and any
// difference -- meaning something other than logging changed -- refuses
// the whole response with a 500 rather than shipping a config edit
// nobody asked for. See export.LoggingOnlyDiff.
func (s *Server) handleTuneLoggingRender(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}

	var req tuneLoggingRenderRequest
	if !decodeJSONBodyMax(w, r, &req, tuneLoggingMaxBodyBytes) {
		return
	}

	before, err := export.Parse(req.Export)
	if err != nil {
		writeTuneLoggingRejection(w, err)
		return
	}

	dialect := defaultDialect()
	standing := routeros.VersionStanding(before.Version).Name()
	if row, ok := routeros.RowFor(before.Version); ok {
		dialect = row.Dialect
	}
	prefixFor := renderPrefixFunc(before)

	if reason := noPrefixCodeReason(before, req.Selected, prefixFor); reason != "" {
		writeJSON(w, http.StatusBadRequest, map[string]tuneLoggingRejectReason{
			"rejected": {Reason: reason},
		})
		return
	}

	var pushed []ingest.FilterRule
	havePushed := false
	if s.RouterState != nil {
		pushed, _, havePushed = s.RouterState.FilterRules(req.Device)
	}
	commands, reason := buildTuneLoggingCommands(before, req.Selected, prefixFor, pushed, havePushed)
	if reason != "" {
		writeJSON(w, http.StatusBadRequest, map[string]tuneLoggingRejectReason{
			"rejected": {Reason: reason},
		})
		return
	}

	annotated, changed := renderExport(before, req.Selected, prefixFor)

	after, err := export.Parse(annotated)
	if err != nil || !export.LoggingOnlyDiff(before, after) {
		writeProblem(w, http.StatusInternalServerError, "logging-only check failed")
		return
	}

	writeJSON(w, http.StatusOK, tuneLoggingRenderResponse{
		Annotated: annotated,
		Commands:  commands,
		Changed:   changed,
		RouterOS:  tuneLoggingRouterOS{Version: before.Version, Standing: standing, Dialect: dialect},
	})
}

// effectiveFilterAction (#1546): RouterOS's filter action defaults to
// accept and /export omits default values, so a rule with no action= is an
// accept rule.
func effectiveFilterAction(action string) string {
	if action == "" {
		return "accept"
	}
	return action
}

// exportPrefixRule is r as routeros.PrefixRule reads it, the omitted
// accept action filled in.
func exportPrefixRule(r export.Rule) routeros.PrefixRule {
	return routeros.PrefixRule{
		Action:       effectiveFilterAction(r.Action),
		Comment:      r.Comment,
		Chain:        r.Chain,
		InInterface:  r.InInterface,
		OutInterface: r.OutInterface,
		LogPrefix:    r.LogPrefix,
	}
}

// assignExportPrefixes is routeros.AssignLogPrefixes over ex's whole
// filter section, keyed by rule Index: the same answer for a rule however
// many of the others are selected (#1529).
func assignExportPrefixes(ex *export.Export) map[int]string {
	rules := make([]routeros.PrefixRule, len(ex.FilterRules))
	for i, r := range ex.FilterRules {
		rules[i] = exportPrefixRule(r)
	}
	assigned := routeros.AssignLogPrefixes(rules)
	out := make(map[int]string, len(assigned))
	for i, r := range ex.FilterRules {
		out[r.Index] = assigned[i]
	}
	return out
}

// renderPrefixFunc is the prefix render writes (#1529): the rule's
// per-rule prefix when its own is empty or its class prefix, and "" --
// leave it alone -- for a prefix an operator chose.
func renderPrefixFunc(ex *export.Export) export.LogPrefixFunc {
	assigned := assignExportPrefixes(ex)
	return func(r export.Rule) string {
		if r.LogPrefix == "" || routeros.IsClassPrefix(r.LogPrefix, effectiveFilterAction(r.Action)) {
			return assigned[r.Index]
		}
		return ""
	}
}

// noPrefixCodeReason (#1546) names the first selected rule that has no
// log-prefix of its own and whose action has no code MikroView can read
// back (prefixFor gives ""), or "" when every selected rule can be tagged.
func noPrefixCodeReason(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc) string {
	want := make(map[int]bool, len(selected))
	for _, id := range selected {
		want[id] = true
	}
	for _, r := range ex.FilterRules {
		if want[r.Index] && r.LogPrefix == "" && prefixFor(r) == "" {
			return fmt.Sprintf("rule %d (action=%s, comment %q) has no log-prefix code MikroView can read back; untick it or give it a log-prefix yourself", r.Index, effectiveFilterAction(r.Action), r.Comment)
		}
	}
	return ""
}

// writeTuneLoggingRejection answers a *export.SecretFieldError with the
// contract's 400 {"rejected":{"reason":...}} shape (application/json, the
// one documented JSON refusal on this route; the frontend reads it as
// text); any other error is a plain 400. A *export.ControlCharError's names
// the line only (#1824): its Key is text from the file, so it stays out.
func writeTuneLoggingRejection(w http.ResponseWriter, err error) {
	var secretErr *export.SecretFieldError
	if errors.As(err, &secretErr) {
		writeJSON(w, http.StatusBadRequest, map[string]tuneLoggingRejectReason{
			"rejected": {Reason: secretErr.Error()},
		})
		return
	}
	var ctrlErr *export.ControlCharError
	if errors.As(err, &ctrlErr) {
		writeProblem(w, http.StatusBadRequest, fmt.Sprintf("invalid export: line %d has a control character", ctrlErr.Line))
		return
	}
	writeProblem(w, http.StatusBadRequest, "invalid export")
}

// deviceObservedSince is #435 contract's "observed since" source: the
// device registry's FirstSeen. The contract's preferred source -- the
// updatedAt of a device's *earliest* push -- is not actually kept
// anywhere: internal/routerstate.Store only tracks each kind's latest
// update, overwritten on every push, so there is no earliest to read.
// FirstSeen is the fallback the contract names for exactly that case,
// and it is what this always uses. ok is false when the device is
// unknown to the registry, or has never actually been seen (FirstSeen
// zero) -- both read as "nothing to say yet", not as ready.
func deviceObservedSince(s *Server, deviceID string) (time.Time, bool) {
	if s.Devices == nil {
		return time.Time{}, false
	}
	for _, info := range s.Devices.List() {
		if info.ID == deviceID {
			if info.FirstSeen.IsZero() {
				return time.Time{}, false
			}
			return info.FirstSeen, true
		}
	}
	return time.Time{}, false
}

// crossesDarkBoundary reports whether a rule scoped to (in, out) can
// carry traffic across any of darkBoundaries, each in the frontend's
// "${from}|${to}" form (frontend/src/lib/policy.svelte.ts).
//
// The matching choice (#435, no design record covers this beyond the
// contract's one-line gloss): a blank side, on either the rule or the
// boundary, is a wildcard. A rule with no in-interface scopes every
// inbound direction, so it crosses a dark boundary whose "from" side is
// unspecified or matches; symmetrically for out. This is what "the rule
// names no interface on a side (matches every boundary on that side)"
// in the contract means literally -- an unscoped side matches
// everything the other side allows, in both directions, rather than
// only an exact string match on the full pair.
func crossesDarkBoundary(in, out string, darkBoundaries []string) bool {
	for _, d := range darkBoundaries {
		df, dt, _ := strings.Cut(d, "|")
		inMatch := in == df || in == "" || df == ""
		outMatch := out == dt || out == "" || dt == ""
		if inMatch && outMatch {
			return true
		}
	}
	return false
}

// nonDynamicFilterRules is a pushed filter table (in ordinal order) with
// RouterOS's own dynamic rows left out (#1577): with fasttrack on, a
// "special dummy rule to show fasttrack counters" sits first in the
// pushed table but never in /export, so an export's rule i is the i-th
// row returned here.
func nonDynamicFilterRules(pushed []ingest.FilterRule) []ingest.FilterRule {
	out := make([]ingest.FilterRule, 0, len(pushed))
	for _, p := range pushed {
		if !p.Dynamic {
			out = append(out, p)
		}
	}
	return out
}

// dynamicKnown reports whether every row of pushed says whether RouterOS
// made it (#1602 A3-F1). A push from a setup script older than the
// "dynamic" field keeps fasttrack's dummy row as an operator rule, so
// every later row is one place off and none of them can be matched to an
// export rule by position.
func dynamicKnown(pushed []ingest.FilterRule) bool {
	for _, p := range pushed {
		if !p.DynamicKnown() {
			return false
		}
	}
	return true
}

// buildTuneLoggingRules derives every rule in ex's filter section into
// the wire shape, matching each against the device's latest push for
// its packet/byte counters (the export's rule i against the push's i-th
// non-dynamic row, chain and action agreeing -- the contract's stated
// match, with #1577's dynamic rows skipped). A push that does not say
// which rows are dynamic matches nothing (#1602 A3-F1).
func buildTuneLoggingRules(s *Server, device string, ex *export.Export, darkBoundaries []string) []tuneLoggingRule {
	var pushed []ingest.FilterRule
	havePushed := false
	if s.RouterState != nil {
		pushed, _, havePushed = s.RouterState.FilterRules(device)
	}
	rows := nonDynamicFilterRules(pushed)

	assigned := assignExportPrefixes(ex)
	out := make([]tuneLoggingRule, 0, len(ex.FilterRules))
	for _, rule := range ex.FilterRules {
		boundary := ""
		crosses := false
		if rule.Chain == "forward" {
			boundary = rule.InInterface + "|" + rule.OutInterface
			crosses = crossesDarkBoundary(rule.InInterface, rule.OutInterface, darkBoundaries)
		}

		var packets, bytesCount int64
		known := false
		if havePushed && dynamicKnown(pushed) && rule.Index >= 0 && rule.Index < len(rows) {
			if p := rows[rule.Index]; p.Chain == rule.Chain && p.Action == rule.Action {
				packets, bytesCount, known = int64(p.Packets), int64(p.Bytes), true
			}
		}

		out = append(out, tuneLoggingRule{
			ID:               rule.Index,
			Chain:            rule.Chain,
			Action:           rule.Action,
			Comment:          rule.Comment,
			InInterface:      rule.InInterface,
			OutInterface:     rule.OutInterface,
			InInterfaceList:  rule.InInterfaceList,
			OutInterfaceList: rule.OutInterfaceList,
			Boundary:         boundary,
			CrossesDark:      crosses,
			EveryPacket:      rule.LogsEveryPacket(),
			Log:              rule.Log,
			LogPrefix:        rule.LogPrefix,
			Prefix:           assigned[rule.Index],
			Renames:          rule.Log && !rule.Disabled && routeros.IsClassPrefix(rule.LogPrefix, effectiveFilterAction(rule.Action)),
			Packets:          packets,
			Bytes:            bytesCount,
			CountersKnown:    known,
			Line:             rule.Line,
		})
	}
	return out
}

// matcherFor picks how POST /api/tune-logging/render's per-rule `set`
// command addresses r: `[find comment=...]` when r's comment is set and no
// other rule has it, RouterOS's own dynamic rows included -- the readable
// choice, which needs no push -- and by RouterOS's id for every other
// rule (#1627).
//
// An export carries no ids, so r's comes from the push's r.Index-th
// non-dynamic row, and only when the push and the export agree about that
// rule (sameRule) and have the same number of rules. The row's own chain
// and action go into the matcher too: after a reboot RouterOS can give a
// deleted rule's id to another rule
// (docs/routeros-verification-logs/7.23.3-rule-id.log). With no push, a
// push from an older setup block, or one that disagrees, matcherFor
// returns no matcher and why, the cause the render refusal names.
//
// A comment ingest cleaned (#1632, m.altered) is never a matcher: it is
// not the router's text, so the rule goes by id or is refused.
func matcherFor(r export.Rule, m matchIndex) (matcher, why string) {
	if r.Comment != "" && !m.altered[r.Index] && m.comments[r.Comment] == 1 {
		return fmt.Sprintf("[find comment=%s]", export.Quote(r.Comment)), ""
	}
	switch {
	case !m.havePushed:
		return "", "it has no rule list from this router yet (one arrives with each push, about every 20 minutes, and none is kept across a MikroView restart). Wait for the next push, then render again"
	case !m.idsKnown:
		return "", "this router is still running an older setup block, whose push does not send each rule's id. Paste the setup block again on the router (Re-enrol… on its card in Entities gives it), wait for its next push (about 20 minutes), then render again"
	case !m.sameCount || r.Index < 0 || r.Index >= len(m.rows) || !sameRule(r, m.rows[r.Index]):
		return "", "the router's last push and this export do not show the same rule at this place in the list. Export again, wait for the router's next push (about 20 minutes), then render again"
	}
	return idMatcher(m.rows[r.Index]), ""
}

// idMatcher finds the pushed row p by its id, narrowed by the chain and
// action it was pushed with. An empty one is left out, never filled in:
// RouterOS does not match action=accept on a rule whose action was never
// set. .id has to come first in the where.
func idMatcher(p ingest.FilterRule) string {
	s := "[find where .id=" + p.ID
	if p.Chain != "" {
		s += " chain=" + export.Quote(p.Chain)
	}
	if p.Action != "" {
		s += " action=" + export.Quote(p.Action)
	}
	return s + "]"
}

// sameComment compares an export comment with a pushed one, cleaning the
// export's first when ingest cleaned the pushed one.
func sameComment(exported string, p ingest.FilterRule) bool {
	if p.CommentAltered {
		exported, _ = textcheck.Replace(exported)
	}
	return exported == p.Comment
}

// sameRule reports whether export rule r and pushed row p agree on every
// matcher both carry. disabled, logging and counters are left out: they
// change without making it another rule. A comment ingest cleaned
// (#1632) is not the router's text, so the export's comment is cleaned
// the same way before the two are compared.
func sameRule(r export.Rule, p ingest.FilterRule) bool {
	return r.Chain == p.Chain &&
		effectiveFilterAction(r.Action) == effectiveFilterAction(p.Action) &&
		sameComment(r.Comment, p) &&
		r.SrcAddress == p.SrcAddress &&
		r.SrcAddressList == p.SrcAddressList &&
		r.DstAddress == p.DstAddress &&
		r.Protocol == p.Protocol &&
		r.DstPort == string(p.DstPort) &&
		r.InInterface == p.InInterface &&
		r.InInterfaceList == p.InInterfaceList &&
		r.OutInterface == p.OutInterface &&
		r.ConnectionState == strings.Join(p.ConnectionState, ",")
}

// matchIndex is what matcherFor reads, built once per render by
// newMatchIndex so each lookup is constant time (#1602 P2-X1: scanning
// every rule for every selected rule was quadratic). comments counts each
// comment across the export's filter rules and the push's dynamic rows;
// rows is the push's non-dynamic rows; idsKnown whether the push marks its
// dynamic rows and gives every other row its id; sameCount whether rows
// and the export have the same number of rules. altered holds, by export
// Index, the rules whose comment ingest cleaned (#1632); their comments are
// left out of comments, so they never count against another rule's.
type matchIndex struct {
	comments   map[string]int
	altered    map[int]bool
	rows       []ingest.FilterRule
	havePushed bool
	idsKnown   bool
	sameCount  bool
}

func newMatchIndex(rules []export.Rule, pushed []ingest.FilterRule, havePushed bool) matchIndex {
	rows := nonDynamicFilterRules(pushed)
	sameCount := len(rows) == len(rules)
	altered := exportCommentsAltered(rules, pushed, rows, sameCount && dynamicKnown(pushed))
	comments := make(map[string]int, len(rules))
	for _, r := range rules {
		if r.Comment != "" && !altered[r.Index] {
			comments[r.Comment]++
		}
	}
	for _, p := range pushed {
		if p.Dynamic && p.Comment != "" && !p.CommentAltered {
			comments[p.Comment]++
		}
	}
	idsKnown := dynamicKnown(pushed)
	for _, p := range rows {
		idsKnown = idsKnown && p.ID != ""
	}
	return matchIndex{
		comments:   comments,
		altered:    altered,
		rows:       rows,
		havePushed: havePushed,
		idsKnown:   idsKnown,
		sameCount:  sameCount,
	}
}

// exportCommentsAltered marks, by Index, the export rules whose comment is
// one ingest cleaned (#1632). When the push lines up with the export
// (aligned: same count, dynamic rows known), a rule sameRule matches at its
// place takes its row's flag. A rule it does not line up
// with cannot be told apart, so any whose comment equals a cleaned one is
// marked: an unsure answer costs a comment matcher, never a wrong command.
func exportCommentsAltered(rules []export.Rule, pushed, rows []ingest.FilterRule, aligned bool) map[int]bool {
	cleaned := make(map[string]bool)
	for _, p := range pushed {
		if p.CommentAltered {
			cleaned[p.Comment] = true
		}
	}
	if len(cleaned) == 0 {
		return nil
	}
	out := make(map[int]bool)
	for _, r := range rules {
		if aligned && r.Index >= 0 && r.Index < len(rows) && sameRule(r, rows[r.Index]) {
			if rows[r.Index].CommentAltered {
				out[r.Index] = true
			}
		} else if cleaned[r.Comment] {
			out[r.Index] = true
		}
	}
	return out
}

// buildTuneLoggingCommands renders the render response's "commands"
// field: one `/ip firewall filter set ... log=yes log-prefix=...` line
// per selected rule, using the identical prefix resolution Render
// itself used (prefixFor, else the rule's own) so the two outputs can
// never disagree about what a rule ends up logging as. pushed is the
// device's latest pushed filter table (nil when none) and havePushed
// whether one is held, for matcherFor's rule ids. reason is non-empty,
// and commands empty, when a selected rule cannot be addressed: the
// sentence for the first such rule (#1602 A3-F1).
func buildTuneLoggingCommands(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc, pushed []ingest.FilterRule, havePushed bool) (commands, reason string) {
	byIndex := make(map[int]export.Rule, len(ex.FilterRules))
	for _, r := range ex.FilterRules {
		byIndex[r.Index] = r
	}

	seen := make(map[int]bool, len(selected))
	var ids []int
	for _, id := range selected {
		if seen[id] {
			continue
		}
		seen[id] = true
		if _, ok := byIndex[id]; ok {
			ids = append(ids, id)
		}
	}
	sort.Ints(ids)

	m := newMatchIndex(ex.FilterRules, pushed, havePushed)
	var lines []string
	for _, id := range ids {
		r := byIndex[id]
		prefix := prefixFor(r)
		if prefix == "" {
			prefix = r.LogPrefix
		}
		matcher, why := matcherFor(r, m)
		if why != "" {
			return "", fmt.Sprintf("rule %d (action=%s, comment %q) has no comment of its own to be found by, and MikroView cannot be sure of its id on the router: %s; or untick the rule, or give it a comment no other rule has and export again.", r.Index, effectiveFilterAction(r.Action), r.Comment, why)
		}
		lines = append(lines, fmt.Sprintf("/ip firewall filter set %s log=yes log-prefix=%s", matcher, export.Quote(prefix)))
	}
	return strings.Join(lines, "\n"), ""
}
