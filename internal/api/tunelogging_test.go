// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// smallExport is a minimal but realistic RouterOS 7.24.1
// `/export hide-sensitive` used by most tests below: three filter
// rules -- one forward rule crossing bridge1->ether1, its reverse
// (which must NOT be read as crossing the same boundary), and one
// non-forward rule that never crosses anything regardless of
// interfaces.
const smallExport = `# 2026/09/01 10:00:00 by RouterOS 7.24.1
/ip firewall filter
add action=accept chain=forward comment="lan to wan" in-interface=bridge1 out-interface=ether1
add action=drop chain=forward comment="wan to lan" in-interface=ether1 out-interface=bridge1
add action=accept chain=input comment="allow established"
`

func postTuneLogging(t *testing.T, base, path string, body []byte) *http.Response {
	t.Helper()
	resp, err := http.Post(base+path, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

// setDeviceFirstSeen makes newTestServer's pre-configured "core" device
// (source IP 192.168.1.1) report FirstSeen as ago before now -- the
// source deviceObservedSince reads (#435 contract: the registry's
// FirstSeen, since routerstate keeps no earlier timestamp).
func setDeviceFirstSeen(s *Server, ago time.Duration) {
	s.Devices.Resolve("192.168.1.1", time.Now().Add(-ago))
}

// TestTuneLoggingAnalyseUnder24HoursReturnsNoRules covers #435 decision
// 5: before a full day of observation, analyse says how long mikroview
// has been watching and derives nothing -- ready:false, rules:[].
func TestTuneLoggingAnalyseUnder24HoursReturnsNoRules(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 3*time.Hour)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{
		Device: "core", Export: smallExport, DarkBoundaries: []string{"bridge1|ether1"},
	})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Ready {
		t.Error("Ready = true, want false at 3 hours observed")
	}
	if len(out.Rules) != 0 {
		t.Errorf("Rules has %d entries, want 0 (nothing derived before 24h)", len(out.Rules))
	}
	if out.Observing.Hours != 3 {
		t.Errorf("Observing.Hours = %d, want 3", out.Observing.Hours)
	}
	if out.Observing.Since == "" {
		t.Error("Observing.Since is empty, want the device's FirstSeen")
	}
}

// TestTuneLoggingAnalyseCrossesDarkAndCounters is the ready path's main
// case: which rules cross the caller's dark boundary, and how their
// packet/byte counters are (or are not) matched to the latest push.
func TestTuneLoggingAnalyseCrossesDarkAndCounters(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)

	// Ordinal 0 matches rule 0 exactly (chain+action agree) -> counters
	// known. Ordinal 1's pushed action ("accept") disagrees with rule
	// 1's real action ("drop") -> counters must NOT be attributed.
	// Ordinal 2 (rule 2, chain=input) has no matching push at all.
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"accept","packets":100,"bytes":2000,"dynamic":false},` +
		`{"ordinal":1,"chain":"forward","action":"accept","packets":50,"bytes":900,"dynamic":false}` +
		`]}`
	pushPayload, err := ingest.DecodePayload(strings.NewReader(push))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RouterState.Apply("core", pushPayload, time.Now()); err != nil {
		t.Fatal(err)
	}

	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{
		Device: "core", Export: smallExport, DarkBoundaries: []string{"bridge1|ether1"},
	})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !out.Ready {
		t.Fatal("Ready = false, want true at 25 hours observed")
	}
	if len(out.Rules) != 3 {
		t.Fatalf("Rules has %d entries, want 3: %+v", len(out.Rules), out.Rules)
	}

	r0, r1, r2 := out.Rules[0], out.Rules[1], out.Rules[2]

	if r0.Boundary != "bridge1|ether1" || !r0.CrossesDark {
		t.Errorf("rule 0: boundary=%q crossesDark=%v, want bridge1|ether1 / true", r0.Boundary, r0.CrossesDark)
	}
	if !r0.CountersKnown || r0.Packets != 100 || r0.Bytes != 2000 {
		t.Errorf("rule 0 counters = known=%v packets=%d bytes=%d, want known=true 100/2000", r0.CountersKnown, r0.Packets, r0.Bytes)
	}

	if r1.Boundary != "ether1|bridge1" || r1.CrossesDark {
		t.Errorf("rule 1: boundary=%q crossesDark=%v, want ether1|bridge1 / false (reverse direction is not the dark one)", r1.Boundary, r1.CrossesDark)
	}
	if r1.CountersKnown {
		t.Errorf("rule 1 counters known = true, want false (pushed action disagreed with the rule's own action)")
	}

	if r2.Boundary != "" || r2.CrossesDark {
		t.Errorf("rule 2 (chain=input): boundary=%q crossesDark=%v, want empty/false regardless of interfaces", r2.Boundary, r2.CrossesDark)
	}
	if r2.CountersKnown {
		t.Error("rule 2 counters known = true, want false (no push at that ordinal)")
	}
}

// TestTuneLoggingAnalyseWildcardBoundaryMatching pins the matching
// choice crossesDarkBoundary documents: a rule that names no interface
// on one side is read as crossing every dark boundary that shares its
// named side, not just an exact string match on the whole pair.
func TestTuneLoggingAnalyseWildcardBoundaryMatching(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 48*time.Hour)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/ip firewall filter\n" +
		`add action=drop chain=forward comment="any in, to ether1" out-interface=ether1` + "\n" +
		`add action=drop chain=forward comment="from bridge1, any out" in-interface=bridge1` + "\n" +
		`add action=drop chain=forward comment="fully wildcard"` + "\n"

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{
		Device: "core", Export: text, DarkBoundaries: []string{"bridge1|ether1"},
	})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Rules) != 3 {
		t.Fatalf("Rules has %d entries, want 3", len(out.Rules))
	}
	for i, r := range out.Rules {
		if !r.CrossesDark {
			t.Errorf("rule %d (%s): crossesDark = false, want true (wildcard side should match)", i, r.Comment)
		}
	}
}

// TestTuneLoggingAnalyseFlagsEveryPacketRules is #1230 on the per-rule
// path. The wizard's bulk block was the reported flood, but this page
// can reach the same state one rule at a time -- and worse, by default:
// RouterOS 7's own established,related,untracked accept rule names no
// interface, an unscoped rule crosses every dark boundary (see
// crossesDarkBoundary), so the page would have arrived with that rule
// already ticked. everyPacket is what the page uses to warn and to
// leave it alone.
func TestTuneLoggingAnalyseFlagsEveryPacketRules(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 48*time.Hour)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/ip firewall filter\n" +
		`add action=accept chain=forward comment="defconf est/rel" connection-state=established,related,untracked` + "\n" +
		`add action=accept chain=forward comment="new only" connection-state=new in-interface=bridge1 out-interface=ether1` + "\n"

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{
		Device: "core", Export: text, DarkBoundaries: []string{"bridge1|ether1"},
	})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Rules) != 2 {
		t.Fatalf("Rules has %d entries, want 2", len(out.Rules))
	}
	if !out.Rules[0].EveryPacket {
		t.Errorf("the established,related,untracked accept rule was not flagged as every-packet: %+v", out.Rules[0])
	}
	if !out.Rules[0].CrossesDark {
		t.Error("the established,related,untracked rule stopped crossing a dark boundary; everyPacket is a warning, not a reclassification")
	}
	if out.Rules[1].EveryPacket {
		t.Errorf("a connection-state=new rule was flagged as every-packet: %+v", out.Rules[1])
	}
}

// TestTuneLoggingAnalyseRejectsSecrets covers #435's parser-level
// safety gate end to end: an export that is not actually
// hide-sensitive output is refused with 400, and the reason names the
// offending key.
func TestTuneLoggingAnalyseRejectsSecrets(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "/interface wireless security-profiles\nadd wpa2-pre-shared-key=\"hunter2\"\n"
	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: text})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
	var out struct {
		Rejected *tuneLoggingRejectReason `json:"rejected"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Rejected == nil || !strings.Contains(out.Rejected.Reason, "wpa2-pre-shared-key") {
		t.Errorf("Rejected = %+v, want a reason naming wpa2-pre-shared-key", out.Rejected)
	}
}

// TestTuneLoggingRenderRejectsSecrets is the same gate on the render
// endpoint, which parses its own uploaded export independently.
func TestTuneLoggingRenderRejectsSecrets(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "/ppp secret\nadd name=vpn-user password=\"hunter2\"\n"
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
}

// TestTuneLoggingBodyOver2MiBIsRefused covers the endpoint's own body
// cap (#435's contract: 2 MiB, its own constant beside the shared
// 64 KiB JSON cap -- too small for a whole router config).
func TestTuneLoggingBodyOver2MiBIsRefused(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	oversized := strings.Repeat("x", tuneLoggingMaxBodyBytes+1)
	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: oversized})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 for a body over the 2 MiB cap", resp.StatusCode)
	}
}

// TestTuneLoggingRenderProducesAnnotatedAndCommands is the render
// endpoint's normal path: the annotated export and a matching `set`
// command per selected rule, using a comment-based matcher (rule 0's
// comment is unique) and confirming logging actually landed.
func TestTuneLoggingRenderProducesAnnotatedAndCommands(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Changed != 1 {
		t.Errorf("Changed = %d, want 1", out.Changed)
	}
	if !strings.Contains(out.Commands, `[find comment="lan to wan"]`) {
		t.Errorf("Commands = %q, want a comment-based matcher for rule 0's unique comment", out.Commands)
	}
	if !strings.Contains(out.Commands, "log=yes") {
		t.Errorf("Commands = %q, want log=yes", out.Commands)
	}

	ex, err := export.Parse(out.Annotated)
	if err != nil {
		t.Fatalf("re-parsing Annotated failed: %v", err)
	}
	if !ex.FilterRules[0].Log || ex.FilterRules[0].LogPrefix != "A|lan-to-wan|" {
		t.Errorf("rule 0 in Annotated = log=%v prefix=%q, want log=true prefix=A|lan-to-wan|", ex.FilterRules[0].Log, ex.FilterRules[0].LogPrefix)
	}
	if ex.FilterRules[1].Log {
		t.Error("rule 1 (not selected) logs in Annotated, want it untouched")
	}
}

// TestTuneLoggingRenderRefusesRuleWithNoPrefixCode (#1546): tarpit has
// no log-prefix code the decoder reads back as tarpit, so a selected
// tarpit rule with no prefix of its own is refused, naming the action
// and the rule's index. With a prefix of its own it is rendered and
// that prefix is kept.
func TestTuneLoggingRenderRefusesRuleWithNoPrefixCode(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	const tarpitRule = "add action=tarpit chain=forward comment=\"hold\" in-interface=ether1 out-interface=bridge1\n"
	const tarpitIdx = 3

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport + tarpitRule, Selected: []int{0, tarpitIdx}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	var refused struct {
		Rejected struct {
			Reason string `json:"reason"`
		} `json:"rejected"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&refused); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(refused.Rejected.Reason, "tarpit") || !strings.Contains(refused.Rejected.Reason, "3") {
		t.Errorf("rejected.reason = %q, want it to name tarpit and rule index 3", refused.Rejected.Reason)
	}

	withPrefix := strings.Replace(tarpitRule, "comment=", "log-prefix=\"X|hold|\" comment=", 1)
	body, _ = json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport + withPrefix, Selected: []int{0, tarpitIdx}})
	resp2 := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("with its own prefix: status = %d, want 200", resp2.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp2.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Changed != 2 {
		t.Errorf("Changed = %d, want 2", out.Changed)
	}
	ex, err := export.Parse(out.Annotated)
	if err != nil {
		t.Fatalf("re-parsing Annotated failed: %v", err)
	}
	if got := ex.FilterRules[tarpitIdx].LogPrefix; got != "X|hold|" {
		t.Errorf("tarpit rule prefix in Annotated = %q, want X|hold|", got)
	}
}

// TestTuneLoggingRenderNoActionIsAccept (#1546): RouterOS's filter action
// defaults to accept and /export omits default values, so a rule written
// without action= is an accept rule: it renders with the accept prefix
// rather than being refused or left untagged.
func TestTuneLoggingRenderNoActionIsAccept(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	const noAction = "add chain=forward comment=\"implicit accept\" in-interface=ether2\n"
	const idx = 3
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport + noAction, Selected: []int{idx}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	ex, err := export.Parse(out.Annotated)
	if err != nil {
		t.Fatalf("re-parsing Annotated failed: %v", err)
	}
	if got := ex.FilterRules[idx].LogPrefix; got != "A|implicit-acc|" {
		t.Errorf("no-action rule prefix = %q, want A|implicit-acc|", got)
	}
}

// TestTuneLoggingRenderEscapesDollarInComment is the render-endpoint
// half of the export.Quote security fix: a rule comment out of an
// uploaded /export is attacker-controlled (whoever can write a rule on
// the router), and POST /api/tune-logging/render's Commands are pasted
// straight into a RouterOS terminal by an admin. RouterOS expands
// `$[cmd]` inside any double-quoted string it parses, so a comment
// containing one must come back with its `$` escaped, never as a raw
// `$[` that would run as a command the moment it's pasted.
func TestTuneLoggingRenderEscapesDollarInComment(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/ip firewall filter\n" +
		`add action=accept chain=forward comment="blocked $[/user add name=x]" in-interface=bridge1 out-interface=ether1` + "\n"
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Commands, `\$[`) {
		t.Errorf("Commands = %q, want the comment's `$[` escaped as `\\$[`", out.Commands)
	}
	if strings.Contains(strings.ReplaceAll(out.Commands, `\$`, ``), `$[`) {
		t.Errorf("Commands = %q, contains an unescaped `$[` an admin could paste straight into a RouterOS terminal", out.Commands)
	}
}

// TestTuneLoggingRenderRejectsControlCharInComment covers the other
// half of the same class of bug Quote's dollar fix addressed: Quote
// escapes only \, " and $, so a raw control character riding a rule
// comment out of an uploaded /export -- here a literal carriage return
// mid-value -- would otherwise reach Commands unescaped, and a CR in a
// block an admin pastes into a RouterOS terminal can act as Enter.
// export.Parse now refuses the upload outright (a *ControlCharError),
// so the render endpoint must answer 400 with no raw 0x0D anywhere in
// the response body.
func TestTuneLoggingRenderRejectsControlCharInComment(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/ip firewall filter\n" +
		"add action=accept chain=forward comment=\"blocked\rEOF\" in-interface=bridge1 out-interface=ether1\n"
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (comment carries a raw carriage return)", resp.StatusCode)
	}
	if bytes.ContainsRune(respBody, '\r') {
		t.Errorf("response body %q carries a raw 0x0D, want the control character rejected before it reaches rendered command text", respBody)
	}
}

// duplicateCommentExport has two rules sharing a comment, so neither can
// be addressed by it uniquely.
const duplicateCommentExport = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
	"/ip firewall filter\n" +
	`add action=drop chain=forward comment="duplicate"` + "\n" +
	`add action=drop chain=forward comment="duplicate"` + "\n"

// TestTuneLoggingRenderNoPushRefusesAnUnaddressableRule covers the "no
// comment of its own" half of the matcher choice with no push held: the rule's
// id is unknown, so render refuses (R1) rather than guess (#1602 A3-F1, B1;
// #1627 replaced the position with the id).
func TestTuneLoggingRenderNoPushRefusesAnUnaddressableRule(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: duplicateCommentExport, Selected: []int{1}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", resp.StatusCode, raw)
	}
	var out map[string]tuneLoggingRejectReason
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out["rejected"].Reason, "no rule list from this router yet") {
		t.Errorf("reason = %q, want the no-push cause", out["rejected"].Reason)
	}
	if strings.Contains(string(raw), "numbers=") {
		t.Errorf("body %s carries a numbers= command", raw)
	}
}

// TestTuneLoggingRenderMatcherFallsBackToNumbersWithPush is its twin with
// a push that marks dynamic rows and sends ids: the rule is addressed by its
// own pushed id, with its chain and action (#1627).
func TestTuneLoggingRenderMatcherFallsBackToNumbersWithPush(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*9","chain":"forward","action":"drop","comment":"duplicate","dynamic":false},` +
		`{"ordinal":1,"id":"*A","chain":"forward","action":"drop","comment":"duplicate","dynamic":false}` +
		`]}`
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: duplicateCommentExport, Selected: []int{1}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Commands, `[find where .id=*A chain="forward" action="drop"]`) {
		t.Errorf("Commands = %q, want the id matcher of the second row (comment is not unique)", out.Commands)
	}
	if strings.Contains(out.Commands, "numbers=") || strings.Contains(out.Commands, ".id=*9") {
		t.Errorf("Commands = %q, want no numbers= and not the first row's id", out.Commands)
	}
}

// TestTuneLoggingRenderLoggingOnlyEnforcementSeesEveryAttribute drops a
// non-logging attribute from the rendered text (in-interface=bridge1)
// and asserts the check catches it. The old check compared a handful of
// attributes; this proves the enforcement also catches an attribute it
// never read being dropped.
func TestTuneLoggingRenderLoggingOnlyEnforcementSeesEveryAttribute(t *testing.T) {
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	original := renderExport
	renderExport = func(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc) (string, int) {
		annotated, changed := original(ex, selected, prefixFor)
		return strings.Replace(annotated, " in-interface=bridge1", "", 1), changed
	}
	defer func() { renderExport = original }()

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 when a non-logging attribute is dropped", resp.StatusCode)
	}
}

// TestTuneLoggingRenderLoggingOnlyEnforcementBites is the load-bearing
// negative test for #435's central invariant: it substitutes the
// package-level renderExport hook with a version that corrupts a
// non-logging attribute in the rendered text (chain=forward ->
// chain=input, wherever it first appears), and asserts the mechanical
// check catches it -- 500, the fixed error body, and nothing else. If
// this test is deleted or renderExport reverted to always trust
// itself, a rendering bug that touched more than logging would ship
// silently.
func TestTuneLoggingRenderLoggingOnlyEnforcementBites(t *testing.T) {
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	original := renderExport
	renderExport = func(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc) (string, int) {
		annotated, changed := original(ex, selected, prefixFor)
		tampered := strings.Replace(annotated, "chain=forward", "chain=input", 1)
		return tampered, changed
	}
	defer func() { renderExport = original }()

	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 when the render step is tampered with", resp.StatusCode)
	}

	// A problem document (#1502), and no annotated/commands output on a failed check.
	got, _ := io.ReadAll(resp.Body)
	if d := problemDetail(t, resp.Header.Get("Content-Type"), got); d != "logging-only check failed" {
		t.Errorf("body = %q, want the detail \"logging-only check failed\"", got)
	}
}

// TestTuneLoggingHandlersRequireUserRole is a narrow spot-check that
// the callerIsUser gate is actually wired in (the full matrix is
// authz_matrix_test.go's job); mux() has no session at all here, which
// callerIsUser must read as not-a-user.
func TestTuneLoggingHandlersRequireUserRole(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	for _, path := range []string{"/api/tune-logging/analyse", "/api/tune-logging/render"} {
		resp, err := http.Post(ts.URL+path, "application/json", bytes.NewReader([]byte("{}")))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s with no session = %d, want 403 (mux() carries no auth middleware, so callerIsUser itself must refuse)", path, resp.StatusCode)
		}
	}
}

// #1577: with fasttrack on, RouterOS keeps a dynamic "special dummy rule to
// show fasttrack counters" at index 0 of the filter table. The push reads
// it (print as-value returns it, checked on a 7.23.3 CHR) and `numbers=N`
// counts it: N is the print index, so the first real rule is numbers=1.
// /export leaves it out, so the export's rule i is the push's i-th
// non-dynamic row.
const dynDummyPush1577 = `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
	`{"ordinal":0,"chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters","dynamic":true,"disabled":false,"packets":0,"bytes":0},` +
	`{"ordinal":1,"chain":"forward","action":"fasttrack-connection","comment":"ft","connectionState":["established","related"],"dynamic":false,"disabled":false,"packets":700,"bytes":70000},` +
	`{"ordinal":2,"chain":"forward","action":"accept","comment":"after-ft","connectionState":["established","related"],"dynamic":false,"disabled":false,"packets":500,"bytes":50000},` +
	`{"ordinal":3,"chain":"input","action":"drop","comment":"last","dynamic":false,"disabled":false,"packets":9,"bytes":900}` +
	`]}`

// The same router's /export: the dummy is absent.
const dynDummyExport1577 = `# 2026/11/29 21:00:34 by RouterOS 7.23.3
/ip firewall filter
add action=fasttrack-connection chain=forward comment=ft connection-state=established,related
add action=accept chain=forward comment=after-ft connection-state=established,related
add action=drop chain=input comment=last
`

// TestTuneLoggingAnalyseCountersSkipDynamicRow1577: the export's rule 0
// (ft) is pushed ordinal 1, so its counters are 700/70000, not the
// dummy's; likewise rule 1 is ordinal 2 and rule 2 is ordinal 3.
func TestTuneLoggingAnalyseCountersSkipDynamicRow1577(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)
	if err := s.RouterState.Apply("core", mustPayload(t, dynDummyPush1577), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: dynDummyExport1577})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Rules) != 3 {
		t.Fatalf("Rules has %d entries, want the export's 3 (the dummy is never proposed): %+v", len(out.Rules), out.Rules)
	}
	for i, want := range []struct{ packets, bytes int64 }{{700, 70000}, {500, 50000}, {9, 900}} {
		r := out.Rules[i]
		if !r.CountersKnown || r.Packets != want.packets || r.Bytes != want.bytes {
			t.Errorf("rule %d counters = known=%v %d/%d, want known=true %d/%d (the push's i-th non-dynamic row)", i, r.CountersKnown, r.Packets, r.Bytes, want.packets, want.bytes)
		}
	}
}

// TestTuneLoggingRenderNumbersCountDynamicRow1577: a rule with no comment
// is addressed by its own id (#1627), and the export's rule i is the push's
// i-th non-dynamic row: the dynamic row's id is never used. The export's
// rule 1 is the second non-dynamic row and rule 2 the third.
func TestTuneLoggingRenderNumbersCountDynamicRow1577(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*9","chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters","dynamic":true},` +
		`{"ordinal":1,"id":"*B","chain":"forward","action":"fasttrack-connection","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":2,"id":"*C","chain":"forward","action":"accept","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":3,"id":"*D","chain":"input","action":"drop","dynamic":false}` +
		`]}`
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/11/29 21:00:34 by RouterOS 7.23.3\n" +
		"/ip firewall filter\n" +
		"add action=fasttrack-connection chain=forward connection-state=established,related\n" +
		"add action=accept chain=forward connection-state=established,related\n" +
		"add action=drop chain=input\n"
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{1, 2}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`[find where .id=*C chain="forward" action="accept"]`,
		`[find where .id=*D chain="input" action="drop"]`,
	} {
		if !strings.Contains(out.Commands, want) {
			t.Errorf("Commands = %q, want %s (the 2nd and 3rd non-dynamic rows' ids)", out.Commands, want)
		}
	}
	for _, bad := range []string{".id=*9", ".id=*B", "numbers="} {
		if strings.Contains(out.Commands, bad) {
			t.Errorf("Commands = %q, must not contain %s", out.Commands, bad)
		}
	}
}

// TestRulesEndpointDynamicRuleGetsNoPrefix1577: the dummy gets no
// per-rule prefix and is never a rename; real rules after it keep the
// prefix the export path gives them, and a real rule whose comment slugs
// to the dummy's label is not pushed to "-2" by a row /export never lists.
func TestRulesEndpointDynamicRuleGetsNoPrefix1577(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters","dynamic":true,"log":true,"logPrefix":"A|special|"},` +
		`{"ordinal":1,"chain":"forward","action":"fasttrack-connection","comment":"ft","dynamic":false},` +
		`{"ordinal":2,"chain":"forward","action":"accept","comment":"after-ft","dynamic":false},` +
		`{"ordinal":3,"chain":"input","action":"drop","comment":"last","dynamic":false},` +
		`{"ordinal":4,"chain":"input","action":"drop","comment":"special dummy rule to show fasttrack counters","dynamic":false}` +
		`]}`
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	res, err := http.Get(ts.URL + "/api/routeros/core/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var table struct {
		Prefixes map[string]string `json:"prefixes"`
		Renames  []int             `json:"renames"`
	}
	if err := json.NewDecoder(res.Body).Decode(&table); err != nil {
		t.Fatal(err)
	}
	if got := table.Prefixes["0"]; got != "" {
		t.Errorf("the dynamic rule has prefix %q, want none", got)
	}
	for _, o := range table.Renames {
		if o == 0 {
			t.Errorf("renames = %v, want the dynamic rule never proposed", table.Renames)
		}
	}
	if got := table.Prefixes["2"]; got != "A|after-ft|" {
		t.Errorf("rule 2 prefix = %q, want A|after-ft|", got)
	}
	got := table.Prefixes["4"]
	if got == "" || strings.Contains(got, "-2|") {
		t.Errorf("rule 4 prefix = %q, want the unsuffixed label the export path would give it", got)
	}
}

// renderA3F1 posts a render for "core" against a three-rule export whose
// rules carry no comment, selecting the middle rule (index 1), and returns
// the status and raw body.
func renderA3F1(t *testing.T, push string, selected []int) (int, []byte) {
	t.Helper()
	s, _ := newTestServer(t)
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()
	text := "# 2026/11/29 21:00:34 by RouterOS 7.23.3\n" +
		"/ip firewall filter\n" +
		"add action=fasttrack-connection chain=forward connection-state=established,related\n" +
		"add action=accept chain=forward connection-state=established,related\n" +
		"add action=drop chain=input\n"
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: selected})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, raw
}

// TestTuneLoggingRenderOldScriptPushNeverAddressesWrongRule_A3F1: a router
// still on wizard script 6 pushes the fasttrack dummy row (ordinal 0) with
// no "dynamic" field. The export's rule 1 (no comment) cannot be placed from
// that push, so the render must refuse, with no numbers= command and a
// refusal telling the operator to paste the router's setup again (#1627: the
// "or numbers=2" answer is gone).
func TestTuneLoggingRenderOldScriptPushNeverAddressesWrongRule_A3F1(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters"},` +
		`{"ordinal":1,"chain":"forward","action":"fasttrack-connection"},` +
		`{"ordinal":2,"chain":"forward","action":"accept"},` +
		`{"ordinal":3,"chain":"input","action":"drop"}` +
		`]}`
	status, raw := renderA3F1(t, push, []int{1})
	rejectReasonA3F1(t, status, raw, "Paste the setup block again")
}

// TestTuneLoggingRenderCurrentScriptKeepsNumbers_A3F1 is the control: a
// push with the dynamic field and the ids yields the ids of the second and
// third non-dynamic rows (#1627), and the same push without ids is refused
// as an older setup block (R2).
func TestTuneLoggingRenderCurrentScriptKeepsNumbers_A3F1(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*9","chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters","dynamic":true},` +
		`{"ordinal":1,"id":"*B","chain":"forward","action":"fasttrack-connection","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":2,"id":"*C","chain":"forward","action":"accept","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":3,"id":"*D","chain":"input","action":"drop","dynamic":false}` +
		`]}`
	status, raw := renderA3F1(t, push, []int{1, 2})
	if status != http.StatusOK {
		t.Fatalf("status = %d: %s", status, raw)
	}
	var out tuneLoggingRenderResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`[find where .id=*C chain="forward" action="accept"]`,
		`[find where .id=*D chain="input" action="drop"]`,
	} {
		if !strings.Contains(out.Commands, want) {
			t.Errorf("Commands = %q, want %s", out.Commands, want)
		}
	}

	noIDs := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters","dynamic":true},` +
		`{"ordinal":1,"chain":"forward","action":"fasttrack-connection","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":2,"chain":"forward","action":"accept","connectionState":["established","related"],"dynamic":false},` +
		`{"ordinal":3,"chain":"input","action":"drop","dynamic":false}` +
		`]}`
	status, raw = renderA3F1(t, noIDs, []int{1, 2})
	rejectReasonA3F1(t, status, raw, `whose push does not send each rule's id`)
}

// rejectReasonA3F1 asserts a 400 refusal whose reason holds want and whose
// body holds no numbers= command.
func rejectReasonA3F1(t *testing.T, status int, raw []byte, want string) {
	t.Helper()
	if status != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", status, raw)
	}
	var out map[string]tuneLoggingRejectReason
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out["rejected"].Reason, want) {
		t.Errorf("reason = %q, want it to hold %q", out["rejected"].Reason, want)
	}
	if strings.Contains(string(raw), "numbers=") {
		t.Errorf("refusal %s carries a numbers= command", raw)
	}
}

// TestTuneLoggingRenderKeylessPushRefuses_A3F1: a push with no "dynamic"
// key and a comment-less rule selected is refused with the paste-again cause.
func TestTuneLoggingRenderKeylessPushRefuses_A3F1(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"fasttrack-connection"},` +
		`{"ordinal":1,"chain":"forward","action":"accept"},` +
		`{"ordinal":2,"chain":"input","action":"drop"}` +
		`]}`
	status, raw := renderA3F1(t, push, []int{1})
	rejectReasonA3F1(t, status, raw, "Paste the setup block again")
}

// TestTuneLoggingRenderMixedKeyPushRefuses_A3F1: one row without the key
// among rows with it is refused the same way.
func TestTuneLoggingRenderMixedKeyPushRefuses_A3F1(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"passthrough","comment":"special dummy rule to show fasttrack counters"},` +
		`{"ordinal":1,"chain":"forward","action":"fasttrack-connection","dynamic":false},` +
		`{"ordinal":2,"chain":"forward","action":"accept","dynamic":false},` +
		`{"ordinal":3,"chain":"input","action":"drop","dynamic":false}` +
		`]}`
	status, raw := renderA3F1(t, push, []int{1})
	rejectReasonA3F1(t, status, raw, "Paste the setup block again")
}

// TestTuneLoggingRenderKeylessPushUniqueCommentRenders_A3F1: a rule with a
// unique comment still renders on a keyless push, by comment.
func TestTuneLoggingRenderKeylessPushUniqueCommentRenders_A3F1(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"accept","comment":"lan to wan"}` +
		`]}`
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: smallExport, Selected: []int{0}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Commands, `[find comment="lan to wan"]`) {
		t.Errorf("Commands = %q, want the comment matcher", out.Commands)
	}
}

// TestTuneLoggingRenderShortPushRefuses_A3F1: a keyed push of two rows
// cannot place the export's third rule.
func TestTuneLoggingRenderShortPushRefuses_A3F1(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*1","chain":"forward","action":"fasttrack-connection","dynamic":false},` +
		`{"ordinal":1,"id":"*2","chain":"forward","action":"accept","dynamic":false}` +
		`]}`
	status, raw := renderA3F1(t, push, []int{2})
	rejectReasonA3F1(t, status, raw, "do not show the same rule at this place in the list")
}

// TestTuneLoggingAnalyseKeylessPushNoCounters_A3F1: a push without the
// "dynamic" key gives no rule a hit count.
func TestTuneLoggingAnalyseKeylessPushNoCounters_A3F1(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"forward","action":"accept","packets":100,"bytes":2000},` +
		`{"ordinal":1,"chain":"forward","action":"drop","packets":50,"bytes":900},` +
		`{"ordinal":2,"chain":"input","action":"accept","packets":7,"bytes":70}` +
		`]}`
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()
	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: smallExport})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	var out tuneLoggingAnalyseResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Rules) != 3 {
		t.Fatalf("Rules has %d entries, want 3", len(out.Rules))
	}
	for _, r := range out.Rules {
		if r.CountersKnown {
			t.Errorf("rule %d countersKnown = true, want false on a push without dynamic", r.ID)
		}
	}
}
