// SPDX-License-Identifier: AGPL-3.0-only

// #1529 part 2: the Log every rule render and the wizard's rules endpoint
// both ask Go for a rule's log-prefix, so a rule must get the same one
// either way. The fixture is one firewall twice over: as the export text
// the render and analyse endpoints read, and as the table the router
// pushed, rule for rule.
package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// Ordinal: 0 plain accept; 1 drop wearing the class prefix; 2 and 3 share a
// comment; 4 no comment; 5 tarpit (no code); 6 an operator's own prefix.
const perRuleExport1529 = `# 2026/09/01 10:00:00 by RouterOS 7.24.1
/ip firewall filter
add action=accept chain=forward comment="allow lan" in-interface=bridge1 out-interface=ether1
add action=drop chain=forward comment="wan in" in-interface=ether1 out-interface=bridge1 log=yes log-prefix="D|drop|"
add action=drop chain=input comment=shared
add action=accept chain=input comment=shared
add action=accept chain=input
add action=tarpit chain=input comment=hold
add action=accept chain=forward comment=vpn in-interface=bridge1 out-interface=ether1 log=yes log-prefix="A|my-name|"
`

const perRulePush1529 = `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
	`{"ordinal":0,"id":"*1","chain":"forward","action":"accept","comment":"allow lan","inInterface":"bridge1","outInterface":"ether1","logPrefix":"","log":false,"dynamic":false},` +
	`{"ordinal":1,"id":"*2","chain":"forward","action":"drop","comment":"wan in","inInterface":"ether1","outInterface":"bridge1","logPrefix":"D|drop|","log":true,"dynamic":false},` +
	`{"ordinal":2,"id":"*3","chain":"input","action":"drop","comment":"shared","logPrefix":"","log":false,"dynamic":false},` +
	`{"ordinal":3,"id":"*4","chain":"input","action":"accept","comment":"shared","logPrefix":"","log":false,"dynamic":false},` +
	`{"ordinal":4,"id":"*5","chain":"input","action":"accept","comment":"","logPrefix":"","log":false,"dynamic":false},` +
	`{"ordinal":5,"id":"*6","chain":"input","action":"tarpit","comment":"hold","logPrefix":"","log":false,"dynamic":false},` +
	`{"ordinal":6,"id":"*7","chain":"forward","action":"accept","comment":"vpn","inInterface":"bridge1","outInterface":"ether1","logPrefix":"A|my-name|","log":true,"dynamic":false}` +
	`]}`

// The one answer all three readings must give.
var perRuleWant1529 = []string{"A|allow-lan|", "D|wan-in|", "D|shared|", "A|shared-2|", "A|input|", "", "A|my-name|"}

// The prefix a render writes for each taggable rule (every rule but the
// tarpit, which has no code and no prefix of its own).
var perRuleTaggable1529 = []int{0, 1, 2, 3, 4, 6}

// TestPerRulePrefixAgreesAcrossPaths1529: the annotated export Log every
// rule writes, the rules endpoint's `prefixes`, and analyse's per-rule
// `prefix` all say the same prefix for the same rule; an operator's own
// prefix survives; the rule wearing the class prefix is the only rename.
func TestPerRulePrefixAgreesAcrossPaths1529(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)
	if err := s.RouterState.Apply("core", mustPayload(t, perRulePush1529), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	// Path 1: render with every taggable rule selected.
	body, _ := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: perRuleExport1529, Selected: perRuleTaggable1529})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("render: status = %d, want 200", resp.StatusCode)
	}
	var rendered tuneLoggingRenderResponse
	if err := json.NewDecoder(resp.Body).Decode(&rendered); err != nil {
		t.Fatal(err)
	}
	ex, err := export.Parse(rendered.Annotated)
	if err != nil {
		t.Fatalf("re-parsing Annotated: %v", err)
	}
	if len(ex.FilterRules) != len(perRuleWant1529) {
		t.Fatalf("annotated export has %d rules, want %d", len(ex.FilterRules), len(perRuleWant1529))
	}

	// Path 2: the wizard's rules endpoint, read as raw JSON so the test
	// does not depend on the Go field names the build picks.
	res, err := http.Get(ts.URL + "/api/routeros/core/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var table struct {
		Available bool              `json:"available"`
		Prefixes  map[string]string `json:"prefixes"`
		Renames   []int             `json:"renames"`
	}
	if err := json.NewDecoder(res.Body).Decode(&table); err != nil {
		t.Fatal(err)
	}
	if !table.Available {
		t.Fatal("rules endpoint: available = false, want the pushed table")
	}

	// Path 3: analyse.
	body, _ = json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: perRuleExport1529})
	aresp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer aresp.Body.Close()
	if aresp.StatusCode != http.StatusOK {
		t.Fatalf("analyse: status = %d, want 200", aresp.StatusCode)
	}
	var analysed struct {
		Ready bool `json:"ready"`
		Rules []struct {
			ID      int    `json:"id"`
			Prefix  string `json:"prefix"`
			Renames bool   `json:"renames"`
		} `json:"rules"`
	}
	if err := json.NewDecoder(aresp.Body).Decode(&analysed); err != nil {
		t.Fatal(err)
	}
	if !analysed.Ready || len(analysed.Rules) != len(perRuleWant1529) {
		t.Fatalf("analyse: ready=%v with %d rules, want ready with %d", analysed.Ready, len(analysed.Rules), len(perRuleWant1529))
	}

	for i, want := range perRuleWant1529 {
		if want == "" {
			continue // the tarpit: no prefix on any path
		}
		if got := ex.FilterRules[i].LogPrefix; got != want {
			t.Errorf("rule %d: annotated export has %q, want %q", i, got, want)
		}
		if got := table.Prefixes[strconv.Itoa(i)]; got != want {
			t.Errorf("rule %d: rules endpoint prefixes has %q, want %q", i, got, want)
		}
		if got := analysed.Rules[i].Prefix; got != want {
			t.Errorf("rule %d: analyse prefix is %q, want %q", i, got, want)
		}
	}
	if got := table.Prefixes["5"]; got != "" {
		t.Errorf("rules endpoint gives the tarpit %q, want no prefix", got)
	}
	if got := analysed.Rules[5].Prefix; got != "" {
		t.Errorf("analyse gives the tarpit prefix %q, want none", got)
	}

	// Only the rule wearing the class prefix is a rename, on both endpoints.
	if len(table.Renames) != 1 || table.Renames[0] != 1 {
		t.Errorf("rules endpoint renames = %v, want [1]", table.Renames)
	}
	for _, r := range analysed.Rules {
		if want := r.ID == 1; r.Renames != want {
			t.Errorf("analyse rule %d: renames = %v, want %v", r.ID, r.Renames, want)
		}
	}
	if analysed.Rules[6].Renames {
		t.Error("analyse: the operator-prefixed rule is flagged renames, want it left alone")
	}
}

// TestRulesEndpointHasNoPrefixesWithoutAPushedTable1529: no pushed table,
// nothing to assign from, so neither key is in the response.
func TestRulesEndpointHasNoPrefixesWithoutAPushedTable1529(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	res, err := http.Get(ts.URL + "/api/routeros/core/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var raw map[string]json.RawMessage
	if err := json.NewDecoder(res.Body).Decode(&raw); err != nil {
		t.Fatal(err)
	}
	if string(raw["available"]) != "false" {
		t.Fatalf("available = %s, want false", raw["available"])
	}
	for _, key := range []string{"prefixes", "renames"} {
		if v, present := raw[key]; present {
			t.Errorf("%q present (%s) on an unavailable table, want it absent", key, strings.TrimSpace(string(v)))
		}
	}
}
