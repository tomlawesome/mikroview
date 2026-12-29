// SPDX-License-Identifier: AGPL-3.0-only

// #1627: Log every rule addresses a rule with no comment of its own by the id
// RouterOS gave it (`[find where .id=*9 chain="forward" action="drop"]`), read
// from the router's last push, and refuses when it cannot be sure which pushed
// row is the export's rule. The expected lines and refusal texts are written
// out by hand from the specification.
package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// Refusal texts, as the specification words them.
const (
	whyR1_1627 = "it has no rule list from this router yet (one arrives with each push, about every 20 minutes, and none is kept across a MikroView restart). Wait for the next push, then render again"
	whyR2_1627 = "this router is still running an older setup block, whose push does not send each rule's id. Paste the setup block again on the router (Re-enrol… on its card in Entities gives it), wait for its next push (about 20 minutes), then render again"
	whyR3_1627 = "the router's last push and this export do not show the same rule at this place in the list. Export again, wait for the router's next push (about 20 minutes), then render again"
)

// refusal1627 is the whole refusal sentence for one rule.
func refusal1627(index int, action, comment, why string) string {
	return fmt.Sprintf("rule %d (action=%s, comment %q) has no comment of its own to be found by, and MikroView cannot be sure of its id on the router: %s; or untick the rule, or give it a comment no other rule has and export again.", index, action, comment, why)
}

// strField1627 reads a string-like field (or a list joined with ",") from a
// struct by name, "" when the struct has no such field yet, so the helpers
// compile before the fields exist.
func strField1627(v any, name string) string {
	f := reflect.ValueOf(v).FieldByName(name)
	if !f.IsValid() {
		return ""
	}
	if f.Kind() == reflect.Slice {
		var parts []string
		for i := 0; i < f.Len(); i++ {
			parts = append(parts, f.Index(i).String())
		}
		return strings.Join(parts, ",")
	}
	return f.String()
}

func pushField1627(p ingest.FilterRule, name string) string { return strField1627(p, name) }

// agree1627 is the specification's comparison of an export rule with a pushed
// row (an empty action on either side counts as accept).
func agree1627(r export.Rule, p ingest.FilterRule) bool {
	eff := func(a string) string {
		if a == "" {
			return "accept"
		}
		return a
	}
	if r.Chain != p.Chain || eff(r.Action) != eff(p.Action) || r.Comment != p.Comment ||
		r.InInterface != p.InInterface || r.InInterfaceList != p.InInterfaceList || r.OutInterface != p.OutInterface ||
		r.ConnectionState != strField1627(p, "ConnectionState") {
		return false
	}
	for _, name := range []string{"SrcAddress", "SrcAddressList", "DstAddress", "Protocol", "DstPort"} {
		if strField1627(r, name) != strField1627(p, name) {
			return false
		}
	}
	return true
}

// pushJSON1627 is a one-page filter-rule push of the given records.
func pushJSON1627(recs ...map[string]any) string {
	b, _ := json.Marshal(map[string]any{"kind": "filter-rule", "page": 1, "pages": 1, "records": recs})
	return string(b)
}

// row1627 is a pushed row, non-dynamic unless over says otherwise.
func row1627(ordinal int, id string, over map[string]any) map[string]any {
	m := map[string]any{"ordinal": ordinal, "dynamic": false}
	if id != "" {
		m["id"] = id
	}
	for k, v := range over {
		if v == nil {
			delete(m, k)
			continue
		}
		m[k] = v
	}
	return m
}

// renderPush1627 renders the selected rules of text beside a push (empty =
// none held) and returns the status and body.
func renderPush1627(t *testing.T, push, text string, selected []int) (int, []byte) {
	t.Helper()
	return post1628(t, "/api/tune-logging/render", text, selected, func(s *Server) {
		if push == "" {
			return
		}
		if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
			t.Fatal(err)
		}
	})
}

func commands1627(t *testing.T, status int, raw []byte) string {
	t.Helper()
	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", status, raw)
	}
	var out tuneLoggingRenderResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.Commands, "numbers=") {
		t.Errorf("Commands holds numbers=: %q", out.Commands)
	}
	return out.Commands
}

func reason1627(t *testing.T, status int, raw []byte) string {
	t.Helper()
	if status != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", status, raw)
	}
	var out map[string]tuneLoggingRejectReason
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "/ip firewall filter set") || strings.Contains(string(raw), "numbers=") {
		t.Errorf("a refusal carries commands: %s", raw)
	}
	return out["rejected"].Reason
}

// The one-rule table: no comment of its own (a dynamic row shares "dup"), so
// the rule is found by id. Every compared field is set.
const oneRuleExport1627 = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
	`add action=drop chain=forward comment=dup connection-state=new dst-address=203.0.113.5 dst-port=80 ` +
	`in-interface=ether2 in-interface-list=LAN log=yes log-prefix="X|a|" out-interface=ether1 protocol=tcp ` +
	"src-address=192.0.2.1 src-address-list=bad\n"

func dynRow1627() map[string]any {
	return row1627(0, "*1", map[string]any{"chain": "forward", "action": "passthrough", "comment": "dup", "dynamic": true})
}

func baseRow1627(over map[string]any) map[string]any {
	m := row1627(1, "*9", map[string]any{
		"chain": "forward", "action": "drop", "comment": "dup", "connectionState": []string{"new"},
		"dstAddress": "203.0.113.5", "dstPort": "80", "inInterface": "ether2", "inInterfaceList": "LAN",
		"outInterface": "ether1", "protocol": "tcp", "srcAddress": "192.0.2.1", "srcAddressList": "bad",
	})
	for k, v := range over {
		m[k] = v
	}
	return m
}

const baseLine1627 = `/ip firewall filter set [find where .id=*9 chain="forward" action="drop"] log=yes log-prefix="X|a|"`

// TestRenderByIDWhenAgreeing1627 is behaviours 3 and 6: no comment of its own
// (here a dynamic row has the comment too), the push agrees, the line is the
// exact id form.
func TestRenderByIDWhenAgreeing1627(t *testing.T) {
	t.Parallel()
	status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(nil)), oneRuleExport1627, []int{0})
	if got := commands1627(t, status, raw); got != baseLine1627 {
		t.Errorf("Commands:\n got  %s\n want %s", got, baseLine1627)
	}
}

// TestRenderSharedCommentsEachGetTheirOwnID1627 is behaviour 4.
func TestRenderSharedCommentsEachGetTheirOwnID1627(t *testing.T) {
	t.Parallel()
	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action=drop chain=forward comment=shared log=yes log-prefix="X|a|"` + "\n" +
		`add action=accept chain=input comment=shared log=yes log-prefix="X|b|"` + "\n"
	push := pushJSON1627(
		row1627(0, "*3", map[string]any{"chain": "forward", "action": "drop", "comment": "shared"}),
		row1627(1, "*1A", map[string]any{"chain": "input", "action": "accept", "comment": "shared"}))
	status, raw := renderPush1627(t, push, text, []int{0, 1})
	want := `/ip firewall filter set [find where .id=*3 chain="forward" action="drop"] log=yes log-prefix="X|a|"` + "\n" +
		`/ip firewall filter set [find where .id=*1A chain="input" action="accept"] log=yes log-prefix="X|b|"`
	if got := commands1627(t, status, raw); got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
}

// TestRenderSkipsTheDynamicRow1627 is behaviour 5: fasttrack's dynamic row is
// first, and export rule 0 gets the first non-dynamic row's id.
func TestRenderSkipsTheDynamicRow1627(t *testing.T) {
	t.Parallel()
	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action=fasttrack-connection chain=forward connection-state=established,related log=yes log-prefix="X|a|"` + "\n"
	push := pushJSON1627(
		row1627(0, "*9", map[string]any{"chain": "forward", "action": "passthrough", "comment": "special dummy rule to show fasttrack counters", "dynamic": true}),
		row1627(1, "*B", map[string]any{"chain": "forward", "action": "fasttrack-connection", "connectionState": []string{"established", "related"}}))
	status, raw := renderPush1627(t, push, text, []int{0})
	want := `/ip firewall filter set [find where .id=*B chain="forward" action="fasttrack-connection"] log=yes log-prefix="X|a|"`
	if got := commands1627(t, status, raw); got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
}

// TestRenderEmptyActionAndChain1627 is behaviour 7 and the empty-chain half of
// 1.2: a pushed action that is null or empty is left out of the matcher and
// never filled in as accept; an export that says action=accept agrees with it.
func TestRenderEmptyActionAndChain1627(t *testing.T) {
	t.Parallel()
	head := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n"
	dup := head + "%s log=yes log-prefix=\"X|a|\"\n"
	for _, c := range []struct {
		name, line string
		over       map[string]any
		want       string
	}{
		{"null action, no action= in the export", "add chain=forward comment=dup", map[string]any{"action": nil},
			`[find where .id=*9 chain="forward"]`},
		{"empty action, no action= in the export", "add chain=forward comment=dup", map[string]any{"action": ""},
			`[find where .id=*9 chain="forward"]`},
		{"null action, action=accept in the export", "add action=accept chain=forward comment=dup", map[string]any{"action": nil},
			`[find where .id=*9 chain="forward"]`},
		{"no chain", "add action=drop comment=dup", map[string]any{"chain": nil},
			`[find where .id=*9 action="drop"]`},
	} {
		t.Run(c.name, func(t *testing.T) {
			over := map[string]any{"connectionState": nil, "dstAddress": nil, "dstPort": nil, "inInterface": nil, "inInterfaceList": nil,
				"outInterface": nil, "protocol": nil, "srcAddress": nil, "srcAddressList": nil}
			for k, v := range c.over {
				over[k] = v
			}
			status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(over)), fmt.Sprintf(dup, c.line), []int{0})
			want := "/ip firewall filter set " + c.want + ` log=yes log-prefix="X|a|"`
			if got := commands1627(t, status, raw); got != want {
				t.Errorf("Commands:\n got  %s\n want %s", got, want)
			}
		})
	}
}

// TestRenderEscapesChainAndAction1627 is behaviour 8: a chain or action with a
// quote, a backslash, a dollar or a non-ASCII character is written the way a
// comment is.
func TestRenderEscapesChainAndAction1627(t *testing.T) {
	t.Parallel()
	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action="dr\"o\\p\$" chain="caf\C3\A9" comment=dup log=yes log-prefix="X|a|"` + "\n"
	over := map[string]any{"chain": "café", "action": `dr"o\p$`, "connectionState": nil, "dstAddress": nil, "dstPort": nil,
		"inInterface": nil, "inInterfaceList": nil, "outInterface": nil, "protocol": nil, "srcAddress": nil, "srcAddressList": nil}
	status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(over)), text, []int{0})
	want := `/ip firewall filter set [find where .id=*9 chain="caf\C3\A9" action="dr\"o\\p\$"] log=yes log-prefix="X|a|"`
	if got := commands1627(t, status, raw); got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
}

// TestRenderRefusalR1NoPush1627 is behaviour 11, with the new sentence.
func TestRenderRefusalR1NoPush1627(t *testing.T) {
	t.Parallel()
	// The rule has no comment of its own: a unique comment would render with
	// no push at all (behaviour 20).
	noComment := strings.Replace(oneRuleExport1627, "comment=dup ", "", 1)
	status, raw := renderPush1627(t, "", noComment, []int{0})
	if got, want := reason1627(t, status, raw), refusal1627(0, "drop", "", whyR1_1627); got != want {
		t.Errorf("reason:\n got  %s\n want %s", got, want)
	}
}

// TestRenderRefusalR2OlderSetupBlock1627 is behaviours 12, 13 and 17.
func TestRenderRefusalR2OlderSetupBlock1627(t *testing.T) {
	t.Parallel()
	two := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		"add action=drop chain=forward\nadd action=accept chain=input\n"
	d := map[string]any{"chain": "forward", "action": "drop"}
	a := map[string]any{"chain": "input", "action": "accept"}
	for _, c := range []struct {
		name, push string
		text       string
		selected   []int
		index      int
		action     string
	}{
		{"no dynamic key, with ids", pushJSON1627(row1627(0, "*1", d), row1627(1, "*2", map[string]any{"chain": "input", "action": "accept", "dynamic": nil})), two, []int{0}, 0, "drop"},
		{"dynamic, no ids", pushJSON1627(row1627(0, "", d), row1627(1, "", a)), two, []int{0}, 0, "drop"},
		{"null ids", pushJSON1627(row1627(0, "", map[string]any{"chain": "forward", "action": "drop", "id": nil}), row1627(1, "", map[string]any{"chain": "input", "action": "accept", "id": nil})), two, []int{0}, 0, "drop"},
		{"empty ids", pushJSON1627(row1627(0, "", map[string]any{"chain": "forward", "action": "drop", "id": ""}), row1627(1, "", map[string]any{"chain": "input", "action": "accept", "id": ""})), two, []int{0}, 0, "drop"},
		{"one non-dynamic row of two lacks its id", pushJSON1627(row1627(0, "*1", d), row1627(1, "", a)), two, []int{0}, 0, "drop"},
		{"ids missing and the tables disagree", pushJSON1627(row1627(0, "", map[string]any{"chain": "input", "action": "reject"})), two, []int{1}, 1, "accept"},
	} {
		t.Run(c.name, func(t *testing.T) {
			status, raw := renderPush1627(t, c.push, c.text, c.selected)
			if got, want := reason1627(t, status, raw), refusal1627(c.index, c.action, "", whyR2_1627); got != want {
				t.Errorf("reason:\n got  %s\n want %s", got, want)
			}
		})
	}
}

// TestRenderDynamicRowWithoutIDIsNotARefusal1627 is the last line of behaviour
// 13: a missing id on the dynamic row alone.
func TestRenderDynamicRowWithoutIDIsNotARefusal1627(t *testing.T) {
	t.Parallel()
	dyn := dynRow1627()
	delete(dyn, "id")
	status, raw := renderPush1627(t, pushJSON1627(dyn, baseRow1627(nil)), oneRuleExport1627, []int{0})
	if got := commands1627(t, status, raw); got != baseLine1627 {
		t.Errorf("Commands:\n got  %s\n want %s", got, baseLine1627)
	}
}

// TestRenderRefusalR3RowCount1627 is behaviour 14: fewer rows, and more rows,
// than the export.
func TestRenderRefusalR3RowCount1627(t *testing.T) {
	t.Parallel()
	want := refusal1627(0, "drop", "dup", whyR3_1627)
	for name, push := range map[string]string{
		"fewer rows": pushJSON1627(dynRow1627()),
		"more rows":  pushJSON1627(dynRow1627(), baseRow1627(nil), baseRow1627(map[string]any{"ordinal": 2, "id": "*A"})),
	} {
		t.Run(name, func(t *testing.T) {
			status, raw := renderPush1627(t, push, oneRuleExport1627, []int{0})
			if got := reason1627(t, status, raw); got != want {
				t.Errorf("reason:\n got  %s\n want %s", got, want)
			}
		})
	}
}

// TestRenderRefusalR3EachField1627 is behaviour 15: the same number of rows and
// the selected row differing in any one compared field, one case per field.
// The agreeing push is the control, so a refusal is about that field alone.
func TestRenderRefusalR3EachField1627(t *testing.T) {
	t.Parallel()
	status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(nil)), oneRuleExport1627, []int{0})
	commands1627(t, status, raw)

	want := refusal1627(0, "drop", "dup", whyR3_1627)
	for field, over := range map[string]map[string]any{
		"chain":           {"chain": "input"},
		"action":          {"action": "accept"},
		"comment":         {"comment": "dup2"},
		"srcAddress":      {"srcAddress": "192.0.2.2"},
		"srcAddressList":  {"srcAddressList": "other"},
		"dstAddress":      {"dstAddress": "203.0.113.6"},
		"protocol":        {"protocol": "udp"},
		"dstPort":         {"dstPort": "81"},
		"inInterface":     {"inInterface": "ether3"},
		"inInterfaceList": {"inInterfaceList": "WAN"},
		"outInterface":    {"outInterface": "ether9"},
		"connectionState": {"connectionState": []string{"new", "related"}},
	} {
		t.Run(field, func(t *testing.T) {
			status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(over)), oneRuleExport1627, []int{0})
			if got := reason1627(t, status, raw); got != want {
				t.Errorf("reason:\n got  %s\n want %s", got, want)
			}
		})
	}
}

// TestRenderIgnoresFieldsThatAreNotCompared1627 is behaviour 25.
func TestRenderIgnoresFieldsThatAreNotCompared1627(t *testing.T) {
	t.Parallel()
	over := map[string]any{"disabled": true, "log": false, "logPrefix": "Z|z|", "packets": 99, "bytes": 12345}
	status, raw := renderPush1627(t, pushJSON1627(dynRow1627(), baseRow1627(over)), oneRuleExport1627, []int{0})
	if got := commands1627(t, status, raw); got != baseLine1627 {
		t.Errorf("Commands:\n got  %s\n want %s", got, baseLine1627)
	}
}

// TestRenderOnlyTheSelectedRowIsCompared1627 is behaviours 16 and 18: a row
// that is not selected may differ; one addressable and one unaddressable
// rule selected together are refused, with no partial commands.
func TestRenderOnlyTheSelectedRowIsCompared1627(t *testing.T) {
	t.Parallel()
	two := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action=drop chain=forward log=yes log-prefix="X|a|"` + "\n" +
		`add action=accept chain=input log=yes log-prefix="X|b|"` + "\n"
	push := pushJSON1627(
		row1627(0, "*1", map[string]any{"chain": "forward", "action": "drop"}),
		row1627(1, "*2", map[string]any{"chain": "forward", "action": "reject"}))
	status, raw := renderPush1627(t, push, two, []int{0})
	if got, want := commands1627(t, status, raw), `/ip firewall filter set [find where .id=*1 chain="forward" action="drop"] log=yes log-prefix="X|a|"`; got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
	status, raw = renderPush1627(t, push, two, []int{0, 1})
	if got, want := reason1627(t, status, raw), refusal1627(1, "accept", "", whyR3_1627); got != want {
		t.Errorf("reason:\n got  %s\n want %s", got, want)
	}
}

// TestRenderUniqueCommentNeedsNoID1627 is behaviour 20: a unique comment is
// found by comment with no push, an old push, and a push that disagrees.
func TestRenderUniqueCommentNeedsNoID1627(t *testing.T) {
	t.Parallel()
	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action=drop chain=forward comment="lan to wan" log=yes log-prefix="X|a|"` + "\n"
	want := `/ip firewall filter set [find comment="lan to wan"] log=yes log-prefix="X|a|"`
	old := pushJSON1627(row1627(0, "", map[string]any{"chain": "forward", "action": "drop", "comment": "lan to wan", "dynamic": nil}))
	other := pushJSON1627(row1627(0, "*7", map[string]any{"chain": "input", "action": "reject", "comment": "elsewhere"}), row1627(1, "*8", nil))
	for name, push := range map[string]string{"no push": "", "old push": old, "push that disagrees": other} {
		t.Run(name, func(t *testing.T) {
			status, raw := renderPush1627(t, push, text, []int{0})
			if got := commands1627(t, status, raw); got != want {
				t.Errorf("Commands:\n got  %s\n want %s", got, want)
			}
		})
	}
}

// TestRenderChrTwelveRules1627 is the #1628 beside #1627 check: the 12 rules
// of the wrapped real 7.23.3 export beside the push the same router sent, ids
// included. Every rule without a unique comment gets its own id command and
// none is refused. The ids are the router's own.
func TestRenderChrTwelveRules1627(t *testing.T) {
	t.Parallel()
	push, err := os.ReadFile("testdata/chr-push-7.23.3.json")
	if err != nil {
		t.Fatal(err)
	}
	all := []int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}
	status, raw := renderPush1627(t, string(push), wrappedExport1628(t), all)
	got := strings.Split(commands1627(t, status, raw), "\n")
	const set = "/ip firewall filter set "
	want := []string{
		set + `[find comment="est"] log=yes`,
		set + `[find where .id=*E chain="input"] log=yes`,
		set + `[find where .id=*F chain="input" action="accept"] log=yes`,
		set + `[find where .id=*10 chain="input" action="accept"] log=yes`,
		set + `[find where .id=*11 chain="input" action="accept"] log=yes`,
		set + `[find where .id=*12 chain="forward" action="drop"] log=yes`,
		set + `[find comment="say \"hi\" \$x \\ caf\C3\A9"] log=yes`,
		set + `[find where .id=*14 chain="forward" action="drop"] log=yes`,
		set + `[find where .id=*15 chain="forward" action="fasttrack-connection"] log=yes`,
		set + `[find where .id=*17 chain="forward" action="reject"] log=yes`,
		set + `[find comment="defconf: accept established,related, untracked"] log=yes`,
		set + `[find comment="a long comment that runs on past the width of one exported line so that it has to be broken somewhere in the middle"] log=yes`,
	}
	if len(got) != len(want) {
		t.Fatalf("%d lines, want %d:\n%s", len(got), len(want), strings.Join(got, "\n"))
	}
	for i := range want {
		if !strings.HasPrefix(got[i], want[i]+" log-prefix=") {
			t.Errorf("rule %d:\n got  %s\n want %s log-prefix=...", i, got[i], want[i])
		}
	}
}

// TestAnalyseHitCountsDoNotNeedIDs1627 is behaviour 22: analyse reads the push
// as before, counters and all, with ids or without them (passes today for the
// push without ids).
func TestAnalyseHitCountsDoNotNeedIDs1627(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/chr-push-7.23.3.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	var plain []map[string]any
	for _, r := range doc["records"].([]any) {
		m := r.(map[string]any)
		delete(m, "id")
		plain = append(plain, m)
	}
	withoutIDs := pushJSON1627(plain...)
	for name, push := range map[string]string{"without ids": withoutIDs, "with ids": string(raw)} {
		t.Run(name, func(t *testing.T) {
			status, body := post1628(t, "/api/tune-logging/analyse", wrappedExport1628(t), nil, func(s *Server) {
				setDeviceFirstSeen(s, 25*time.Hour)
				if err := s.RouterState.Apply("core", mustPayload(t, push), time.Now()); err != nil {
					t.Fatal(err)
				}
			})
			if status != http.StatusOK {
				t.Fatalf("status = %d: %s", status, body)
			}
			var out tuneLoggingAnalyseResponse
			if err := json.Unmarshal(body, &out); err != nil {
				t.Fatal(err)
			}
			if len(out.Rules) != 12 {
				t.Fatalf("%d rules, want 12", len(out.Rules))
			}
			for i, r := range out.Rules {
				if !r.CountersKnown {
					t.Errorf("rule %d: counters unknown", i)
				}
			}
		})
	}
}

// TestTuneLoggingIDCommandsLinear1627 is behaviour 24 for the id path: 50,000
// rules with no comment, each addressed by id, all selected, finish in linear
// time.
func TestTuneLoggingIDCommandsLinear1627(t *testing.T) {
	const n = 50000
	var tb, pb strings.Builder
	tb.WriteString("# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n")
	for i := 0; i < n; i++ {
		tb.WriteString("add action=drop chain=forward\n")
		if i > 0 {
			pb.WriteString(",")
		}
		fmt.Fprintf(&pb, `{"ordinal":%d,"id":"*%X","chain":"forward","action":"drop","dynamic":false}`, i, i+1)
	}
	ex, err := export.Parse(tb.String())
	if err != nil {
		t.Fatal(err)
	}
	pushed := pushRows1602(t, pb.String())
	selected := make([]int, n)
	for i := range selected {
		selected[i] = i
	}
	var cmds, reason string
	if !within1602(linearBound1602, func() {
		cmds, reason = buildTuneLoggingCommands(ex, selected, func(export.Rule) string { return "D|x|" }, pushed, true)
	}) {
		t.Fatalf("buildTuneLoggingCommands over %d rules did not finish in %v: quadratic", n, linearBound1602)
	}
	if reason != "" {
		t.Fatalf("refused: %s", reason)
	}
	lines := strings.Split(cmds, "\n")
	if len(lines) != n {
		t.Fatalf("%d command lines, want %d", len(lines), n)
	}
	if want := `/ip firewall filter set [find where .id=*C350 chain="forward" action="drop"] log=yes log-prefix="D|x|"`; lines[n-1] != want {
		t.Errorf("last line = %s, want %s", lines[n-1], want)
	}
}
