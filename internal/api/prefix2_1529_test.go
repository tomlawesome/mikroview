// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// #1529 part 2, review fixes: odd actions through the rules endpoint, and
// `renames` only for enabled, logging rules.

type rulesTable1529 struct {
	Available bool              `json:"available"`
	Prefixes  map[string]string `json:"prefixes"`
	Renames   []int             `json:"renames"`
}

func pushAndGetRules1529(t *testing.T, push string) (*httptest.Server, rulesTable1529) {
	t.Helper()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)
	if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	t.Cleanup(ts.Close)
	res, err := http.Get(ts.URL + "/api/routeros/core/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var table rulesTable1529
	if err := json.NewDecoder(res.Body).Decode(&table); err != nil {
		t.Fatal(err)
	}
	if !table.Available {
		t.Fatal("rules endpoint: available = false, want the pushed table")
	}
	return ts, table
}

// TestRulesEndpointOddActions1529: the action comes from the router's text;
// a mis-cased, empty or object-property-shaped one gets no class prefix, and
// an upper-case action's own D|drop| is an operator's prefix and is kept.
func TestRulesEndpointOddActions1529(t *testing.T) {
	t.Parallel()
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"input","action":"DROP","comment":"a","logPrefix":"","log":false},` +
		`{"ordinal":1,"chain":"input","action":"__proto__","comment":"b","logPrefix":"","log":false},` +
		`{"ordinal":2,"chain":"input","action":"","comment":"c","logPrefix":"","log":false},` +
		`{"ordinal":3,"chain":"input","action":"tarpit","comment":"d","logPrefix":"","log":false},` +
		`{"ordinal":4,"chain":"input","action":"DROP","comment":"e","logPrefix":"D|drop|","log":true},` +
		`{"ordinal":5,"chain":"input","action":"drop","comment":"a","logPrefix":"","log":false}` +
		`]}`
	_, table := pushAndGetRules1529(t, push)
	want := map[string]string{"0": "", "1": "", "2": "A|c|", "3": "", "4": "D|drop|", "5": "D|a|"}
	for k, w := range want {
		if got := table.Prefixes[k]; got != w {
			t.Errorf("prefixes[%s] = %q, want %q", k, got, w)
		}
	}
	if len(table.Renames) != 0 {
		t.Errorf("renames = %v, want none (ordinal 4 is not a class-prefixed drop)", table.Renames)
	}
}

const renamesNeedLoggingPush1529 = `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
	`{"ordinal":0,"chain":"input","action":"drop","comment":"a","logPrefix":"D|drop|","log":true},` +
	`{"ordinal":1,"chain":"input","action":"drop","comment":"b","logPrefix":"D|drop|","log":false},` +
	`{"ordinal":2,"chain":"input","action":"drop","comment":"c","logPrefix":"D|drop|","log":true,"disabled":true}` +
	`]}`

const renamesNeedLoggingExport1529 = `# 2026/09/01 10:00:00 by RouterOS 7.24.1
/ip firewall filter
add action=drop chain=input comment=a log=yes log-prefix="D|drop|"
add action=drop chain=input comment=b log-prefix="D|drop|"
add action=drop chain=input comment=c disabled=yes log=yes log-prefix="D|drop|"
`

// TestRenamesNeedLoggingOn1529: a rename changes the label of a rule that
// already writes lines; it is never what switches logging on, and a disabled
// rule writes nothing to rename. Prefixes are unchanged for such rules.
func TestRenamesNeedLoggingOn1529(t *testing.T) {
	t.Parallel()
	ts, table := pushAndGetRules1529(t, renamesNeedLoggingPush1529)
	if len(table.Renames) != 1 || table.Renames[0] != 0 {
		t.Errorf("rules endpoint renames = %v, want [0]", table.Renames)
	}
	wantPrefix := map[string]string{"0": "D|a|", "1": "D|b|", "2": "D|c|"}
	for k, w := range wantPrefix {
		if got := table.Prefixes[k]; got != w {
			t.Errorf("rules endpoint prefixes[%s] = %q, want %q", k, got, w)
		}
	}

	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: renamesNeedLoggingExport1529})
	aresp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer aresp.Body.Close()
	if aresp.StatusCode != http.StatusOK {
		t.Fatalf("analyse: status = %d, want 200", aresp.StatusCode)
	}
	var analysed struct {
		Rules []struct {
			ID      int    `json:"id"`
			Prefix  string `json:"prefix"`
			Renames bool   `json:"renames"`
		} `json:"rules"`
	}
	if err := json.NewDecoder(aresp.Body).Decode(&analysed); err != nil {
		t.Fatal(err)
	}
	if len(analysed.Rules) != 3 {
		t.Fatalf("analyse: %d rules, want 3", len(analysed.Rules))
	}
	for i, wantRename := range []bool{true, false, false} {
		r := analysed.Rules[i]
		if r.Renames != wantRename {
			t.Errorf("analyse rule %d: renames = %v, want %v", i, r.Renames, wantRename)
		}
		if want := wantPrefix[string(rune('0'+i))]; r.Prefix != want {
			t.Errorf("analyse rule %d: prefix = %q, want %q", i, r.Prefix, want)
		}
	}

	// A hand tick still renames: rule 1 gets its name and logging on.
	body, _ = json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: renamesNeedLoggingExport1529, Selected: []int{1}})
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
	if len(ex.FilterRules) != 3 {
		t.Fatalf("annotated export has %d rules, want 3", len(ex.FilterRules))
	}
	if got := ex.FilterRules[1].LogPrefix; got != "D|b|" {
		t.Errorf("render of rule 1: log-prefix %q, want %q", got, "D|b|")
	}
	if !ex.FilterRules[1].Log {
		t.Error("render of rule 1: log is off, want log=yes")
	}
	if !strings.Contains(rendered.Annotated, `log-prefix="D|b|"`) {
		t.Errorf("annotated export lacks log-prefix=\"D|b|\":\n%s", rendered.Annotated)
	}
}
