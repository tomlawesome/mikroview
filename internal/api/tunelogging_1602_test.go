// SPDX-License-Identifier: AGPL-3.0-only

// #1602 P2-X1: render and analyse stay fast at the 2 MiB body cap, and
// buildTuneLoggingCommands is linear in the rule count with its output
// unchanged. refMatcherFor is a frozen copy of the pre-fix matcherFor.
package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// linearBound1602 is far above what a linear run needs (tens of
// milliseconds to well under a second) and far below the quadratic run
// (minutes), so host load cannot flip the verdict.
//
// The tests timed with within1602 do not call t.Parallel (#1698): beside
// the rest of the package's parallel tests under -race, the 5 s bound on
// the body-cap requests was overrun on a loaded host.
const linearBound1602 = 10 * time.Second

func within1602(limit time.Duration, fn func()) bool {
	done := make(chan struct{})
	go func() {
		fn()
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(limit * raceSlack1602):
		return false
	}
}

// refMatcherFor is matcherFor as the #1627 specification words it (the
// pre-#1602 shape, with the id matcher and the two new refusals): a comment
// found once; otherwise the id of the pushed row the export rule agrees with.
func refMatcherFor(rules []export.Rule, r export.Rule, pushed []ingest.FilterRule, havePushed bool) (matcher, why string) {
	if r.Comment != "" {
		count := 0
		for _, other := range rules {
			if other.Comment == r.Comment {
				count++
			}
		}
		for _, p := range pushed {
			if p.Dynamic && p.Comment == r.Comment {
				count++
			}
		}
		if count == 1 {
			return fmt.Sprintf("[find comment=%s]", export.Quote(r.Comment)), ""
		}
	}
	rows := nonDynamicFilterRules(pushed)
	noID := false
	for _, row := range rows {
		if pushField1627(row, "ID") == "" {
			noID = true
		}
	}
	switch {
	case !havePushed:
		return "", "it has no rule list from this router yet (one arrives with each push, about every 20 minutes, and none is kept across a MikroView restart). Wait for the next push, then render again"
	case !dynamicKnown(pushed) || noID:
		return "", "this router is still running an older setup block, whose push does not send each rule's id. Paste the setup block again on the router (Re-enrol… on its card in Entities gives it), wait for its next push (about 20 minutes), then render again"
	case len(rows) != len(rules) || r.Index < 0 || r.Index >= len(rows) || !agree1627(r, rows[r.Index]):
		return "", "the router's last push and this export do not show the same rule at this place in the list. Export again, wait for the router's next push (about 20 minutes), then render again"
	}
	row := rows[r.Index]
	m := "[find where .id=" + pushField1627(row, "ID")
	if row.Chain != "" {
		m += " chain=" + export.Quote(row.Chain)
	}
	if row.Action != "" {
		m += " action=" + export.Quote(row.Action)
	}
	return m + "]", ""
}

// refBuildCommands is buildTuneLoggingCommands as it stood before #1602.
func refBuildCommands(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc, pushed []ingest.FilterRule, havePushed bool) (commands, reason string) {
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
	for i := 1; i < len(ids); i++ { // insertion sort: small tables only
		for j := i; j > 0 && ids[j] < ids[j-1]; j-- {
			ids[j], ids[j-1] = ids[j-1], ids[j]
		}
	}
	var lines []string
	for _, id := range ids {
		r := byIndex[id]
		prefix := prefixFor(r)
		if prefix == "" {
			prefix = r.LogPrefix
		}
		matcher, why := refMatcherFor(ex.FilterRules, r, pushed, havePushed)
		if why != "" {
			return "", fmt.Sprintf("rule %d (action=%s, comment %q) has no comment of its own to be found by, and MikroView cannot be sure of its id on the router: %s; or untick the rule, or give it a comment no other rule has and export again.", r.Index, effectiveFilterAction(r.Action), r.Comment, why)
		}
		lines = append(lines, fmt.Sprintf("/ip firewall filter set %s log=yes log-prefix=%s", matcher, export.Quote(prefix)))
	}
	return strings.Join(lines, "\n"), ""
}

func rule1602(idx int, comment string) export.Rule {
	return export.Rule{Index: idx, Chain: "forward", Action: "drop", Comment: comment}
}

func pushRows1602(t *testing.T, recs string) []ingest.FilterRule {
	t.Helper()
	var p struct {
		Records []ingest.FilterRule `json:"records"`
	}
	if err := json.Unmarshal([]byte(`{"records":[`+recs+`]}`), &p); err != nil {
		t.Fatal(err)
	}
	return p.Records
}

// bigExport1602 is a 1.9 MiB export (the JSON body, with escaped newlines, lands just under the 2 MiB cap) of identical one-line drop
// rules, and the rule count.
func bigExport1602() (string, int) {
	var b strings.Builder
	b.WriteString("# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n")
	line := "add action=drop chain=forward comment=x\n"
	n := 0
	for b.Len()+len(line) < tuneLoggingMaxBodyBytes*95/100 {
		b.WriteString(line)
		n++
	}
	return b.String(), n
}

// TestTuneLoggingCommandsUnchanged1602 is statement 7, equality half: for a
// small table, the commands and refusal match the pre-fix code in every
// case the specification lists.
func TestTuneLoggingCommandsUnchanged1602(t *testing.T) {
	t.Parallel()
	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		"add action=drop chain=forward comment=uniq\n" + // 0
		"add action=drop chain=forward comment=shared\n" + // 1
		"add action=drop chain=forward comment=shared\n" + // 2
		"add action=drop chain=forward comment=dyn\n" + // 3
		"add action=drop chain=forward\n" + // 4 no comment
		"add action=accept chain=input comment=tail\n" // 5
	ex, err := export.Parse(text)
	if err != nil {
		t.Fatal(err)
	}
	prefixFor := renderPrefixFunc(ex)
	all := []int{0, 1, 2, 3, 4, 5}

	// Each row carries the export rule's own fields (the export's rule i is
	// the i-th non-dynamic row) and an id.
	full := pushRows1602(t, `{"ordinal":0,"id":"*F","chain":"forward","action":"drop","comment":"special","dynamic":true},`+
		`{"ordinal":1,"id":"*1","chain":"forward","action":"drop","comment":"uniq","dynamic":false},`+
		`{"ordinal":2,"id":"*2","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":3,"id":"*3","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":4,"id":"*4","chain":"forward","action":"drop","comment":"dyn","dynamic":false},`+
		`{"ordinal":5,"id":"*5","chain":"forward","action":"drop","dynamic":false},`+
		`{"ordinal":6,"id":"*6","chain":"input","action":"accept","comment":"tail","dynamic":false}`)
	dynShared := pushRows1602(t, `{"ordinal":0,"id":"*F","chain":"forward","action":"drop","comment":"dyn","dynamic":true},`+
		`{"ordinal":1,"id":"*1","chain":"forward","action":"drop","comment":"uniq","dynamic":false},`+
		`{"ordinal":2,"id":"*2","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":3,"id":"*3","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":4,"id":"*4","chain":"forward","action":"drop","comment":"dyn","dynamic":false},`+
		`{"ordinal":5,"id":"*5","chain":"forward","action":"drop","dynamic":false},`+
		`{"ordinal":6,"id":"*6","chain":"input","action":"accept","comment":"tail","dynamic":false}`)
	noIDs := pushRows1602(t, `{"ordinal":0,"chain":"forward","action":"drop","comment":"special","dynamic":true},`+
		`{"ordinal":1,"chain":"forward","action":"drop","comment":"uniq","dynamic":false},`+
		`{"ordinal":2,"chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":3,"chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":4,"chain":"forward","action":"drop","comment":"dyn","dynamic":false},`+
		`{"ordinal":5,"chain":"forward","action":"drop","dynamic":false},`+
		`{"ordinal":6,"chain":"input","action":"accept","comment":"tail","dynamic":false}`)
	// Rule 4 of the export is edited on the router: another chain.
	disagree := pushRows1602(t, `{"ordinal":0,"id":"*F","chain":"forward","action":"drop","comment":"special","dynamic":true},`+
		`{"ordinal":1,"id":"*1","chain":"forward","action":"drop","comment":"uniq","dynamic":false},`+
		`{"ordinal":2,"id":"*2","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":3,"id":"*3","chain":"forward","action":"drop","comment":"shared","dynamic":false},`+
		`{"ordinal":4,"id":"*4","chain":"forward","action":"drop","comment":"dyn","dynamic":false},`+
		`{"ordinal":5,"id":"*5","chain":"input","action":"drop","dynamic":false},`+
		`{"ordinal":6,"id":"*6","chain":"input","action":"accept","comment":"tail","dynamic":false}`)
	keyless := pushRows1602(t, `{"ordinal":0,"chain":"forward","action":"drop","comment":"uniq"},`+
		`{"ordinal":1,"chain":"forward","action":"drop","comment":"shared"}`)
	short := pushRows1602(t, `{"ordinal":0,"id":"*1","chain":"forward","action":"drop","comment":"uniq","dynamic":false},`+
		`{"ordinal":1,"id":"*2","chain":"forward","action":"drop","comment":"shared","dynamic":false}`)

	cases := []struct {
		name       string
		selected   []int
		pushed     []ingest.FilterRule
		havePushed bool
	}{
		{"unique comment, no push", []int{0}, nil, false},
		{"unique comment, with push", []int{0}, full, true},
		{"shared by two export rules", []int{1, 2}, full, true},
		{"shared by two export rules, no push", []int{1}, nil, false},
		{"shared with dynamic pushed row", []int{3}, dynShared, true},
		{"no comment with push", []int{4}, full, true},
		{"no comment without push", []int{4}, nil, false},
		{"push without the dynamic field", []int{1}, keyless, true},
		{"push without the dynamic field, unique", []int{0}, keyless, true},
		{"push shorter than export", []int{2}, short, true},
		{"no ids in the push", []int{1, 4}, noIDs, true},
		{"no ids, unique comment", []int{0}, noIDs, true},
		{"selected row disagrees", []int{4}, disagree, true},
		{"another row disagrees", []int{1, 2}, disagree, true},
		{"push shorter, first rule unique", []int{0, 1}, short, true},
		{"everything selected, full push", all, full, true},
		{"everything selected, no push", all, nil, false},
		{"duplicate and unknown ids", []int{2, 2, 99, -1, 0}, full, true},
	}
	for _, c := range cases {
		gotCmd, gotWhy := buildTuneLoggingCommands(ex, c.selected, prefixFor, c.pushed, c.havePushed)
		wantCmd, wantWhy := refBuildCommands(ex, c.selected, prefixFor, c.pushed, c.havePushed)
		if gotCmd != wantCmd || gotWhy != wantWhy {
			t.Errorf("%s:\n got  %q / %q\n want %q / %q", c.name, gotCmd, gotWhy, wantCmd, wantWhy)
		}
	}
}

// TestTuneLoggingCommandsLinear1602 is statement 7, timing half: 50,000
// rules with distinct comments, all selected.
func TestTuneLoggingCommandsLinear1602(t *testing.T) {
	const n = 50000
	ex := &export.Export{FilterRules: make([]export.Rule, n)}
	selected := make([]int, n)
	for i := range ex.FilterRules {
		ex.FilterRules[i] = rule1602(i, fmt.Sprintf("c%d", i))
		selected[i] = i
	}
	prefixFor := func(r export.Rule) string { return "D|x|" }
	var cmds, reason string
	if !within1602(linearBound1602, func() {
		cmds, reason = buildTuneLoggingCommands(ex, selected, prefixFor, nil, false)
	}) {
		t.Fatalf("buildTuneLoggingCommands over %d rules did not finish in %v: quadratic", n, linearBound1602)
	}
	if reason != "" {
		t.Fatalf("refused: %s", reason)
	}
	if got := strings.Count(cmds, "\n") + 1; got != n {
		t.Errorf("%d command lines, want %d", got, n)
	}
}

func postBig1602(t *testing.T, path string, setup func(*Server)) {
	t.Helper()
	text, n := bigExport1602()
	if len(text) >= tuneLoggingMaxBodyBytes-1000 || len(text) < tuneLoggingMaxBodyBytes*9/10 {
		t.Fatalf("export is %d bytes, want just under the %d cap", len(text), tuneLoggingMaxBodyBytes)
	}
	s, _ := newTestServer(t)
	if setup != nil {
		setup(s)
	}
	ts := httptest.NewServer(asUser(s.mux()))

	var body []byte
	if strings.HasSuffix(path, "render") {
		body, _ = json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{}})
	} else {
		body, _ = json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: text})
	}
	if len(body) >= tuneLoggingMaxBodyBytes {
		t.Fatalf("request body %d bytes is over the cap", len(body))
	}

	var status int
	var raw []byte
	ok := within1602(5*time.Second, func() {
		resp, err := http.Post(ts.URL+path, "application/json", strings.NewReader(string(body)))
		if err != nil {
			return
		}
		defer resp.Body.Close()
		status = resp.StatusCode
		raw, _ = io.ReadAll(resp.Body)
	})
	if !ok {
		// No ts.Close: it would wait for the still-running handler.
		t.Fatalf("POST %s with %d rules did not answer in 5s: quadratic", path, n)
	}
	ts.Close()
	if status != http.StatusOK {
		t.Fatalf("POST %s status = %d, want 200: %.200s", path, status, raw)
	}
}

// TestTuneLoggingRenderAtBodyCap1602 is statement 6.
func TestTuneLoggingRenderAtBodyCap1602(t *testing.T) {
	postBig1602(t, "/api/tune-logging/render", nil)
}

// TestTuneLoggingAnalyseAtBodyCap1602 is statement 8: a device observed
// for more than 24 hours, so analyse assigns prefixes.
func TestTuneLoggingAnalyseAtBodyCap1602(t *testing.T) {
	postBig1602(t, "/api/tune-logging/analyse", func(s *Server) {
		setDeviceFirstSeen(s, 48*time.Hour)
	})
}
