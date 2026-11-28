// SPDX-License-Identifier: AGPL-3.0-only

// #1529 part 2: one per-rule log-prefix, built by Go. These tests pin the
// slug rule (shared with the browser through testdata/slug_label_cases.json,
// which frontend/src/lib/slug.1529.test.ts also reads), the label a rule
// gets from its comment, interfaces or chain, the table-wide assignment, and
// the class prefix the setup guide's bulk block writes.
package routeros

import (
	"regexp"
	"strings"
	"testing"
)

type slugLabelCase struct {
	Text   string `json:"text"`
	Budget int    `json:"budget"`
	Slug   string `json:"slug"`
}

// TestSlugLabelSharedCases1529 holds slugLabel to the shared table: ASCII
// letters lowered, a-z and 0-9 kept, everything else (non-ASCII included,
// with no Unicode folding) one hyphen per run, trimmed, cut to the budget,
// trimmed again.
func TestSlugLabelSharedCases1529(t *testing.T) {
	var cases []slugLabelCase
	readCases1529(t, "slug_label_cases.json", &cases)
	if len(cases) < 12 {
		t.Fatalf("slug_label_cases.json has %d rows, want at least 12", len(cases))
	}
	for _, tc := range cases {
		if got := slugLabel(tc.Text, tc.Budget); got != tc.Slug {
			t.Errorf("slugLabel(%q, %d) = %q, want %q", tc.Text, tc.Budget, got, tc.Slug)
		}
	}
}

// checkDecodes asserts prefix fits the RouterOS limit and that the decoder
// reads back the action its code letter names and the given label.
func checkDecodes(t *testing.T, prefix, wantLabel string) {
	t.Helper()
	if len(prefix) > maxLogPrefixLen {
		t.Errorf("prefix %q is %d bytes, want at most %d", prefix, len(prefix), maxLogPrefixLen)
	}
	if prefix == "" {
		t.Errorf("prefix is empty, want one that decodes to label %q", wantLabel)
		return
	}
	action, label, _ := stripPrefix(prefix)
	wantAction, ok := actionFromCode(prefix[0])
	if !ok {
		t.Errorf("prefix %q starts with a code the decoder does not know", prefix)
		return
	}
	if action != wantAction {
		t.Errorf("stripPrefix(%q) action = %q, want %q", prefix, action, wantAction)
	}
	if label != wantLabel {
		t.Errorf("stripPrefix(%q) label = %q, want %q", prefix, label, wantLabel)
	}
}

// TestLogPrefixForRule1529 pins the label a single rule gets: its comment,
// else its interfaces, else its chain, else "rule"; the class code from its
// action; an operator's own prefix untouched; a prefix that is just the
// class prefix counted as unnamed.
func TestLogPrefixForRule1529(t *testing.T) {
	for _, tc := range []struct {
		name string
		rule PrefixRule
		want string
	}{
		{"drop with comment", PrefixRule{Action: "drop", Comment: "Block SSH brute force from WAN", Chain: "input"}, "D|block-ssh-br|"},
		{"drop, interfaces in and out", PrefixRule{Action: "drop", Chain: "forward", InInterface: "ether1", OutInterface: "bridge"}, "D|ether1-bridg|"},
		{"drop, in-interface only", PrefixRule{Action: "drop", Chain: "forward", InInterface: "ether1"}, "D|ether1|"},
		{"drop, chain only", PrefixRule{Action: "drop", Chain: "input"}, "D|input|"},
		{"drop, comment slugs to nothing, no chain", PrefixRule{Action: "drop", Comment: "!!!", Chain: ""}, "D|rule|"},
		{"tarpit has no code", PrefixRule{Action: "tarpit", Comment: "hold", Chain: "input"}, ""},
		{"empty action has no code (callers normalise)", PrefixRule{Action: "", Comment: "hold", Chain: "input"}, ""},
		{"jump is a logs-without-deciding rule", PrefixRule{Action: "jump", Comment: "to guard", Chain: "forward"}, "L|to-guard|"},
		{"operator prefix on an accept is kept", PrefixRule{Action: "accept", Comment: "something else", Chain: "input", LogPrefix: "A|my-name|"}, "A|my-name|"},
		{"operator prefix on a codeless action is kept", PrefixRule{Action: "tarpit", Comment: "hold", Chain: "input", LogPrefix: "D|odd|"}, "D|odd|"},
		{"class prefix on a drop is unnamed", PrefixRule{Action: "drop", Comment: "wan in", Chain: "forward", LogPrefix: "D|drop|"}, "D|wan-in|"},
		{"class prefix on an accept is unnamed", PrefixRule{Action: "accept", Chain: "input", LogPrefix: "A|accept|"}, "A|input|"},
	} {
		got := LogPrefixForRule(tc.rule, map[string]bool{})
		if got != tc.want {
			t.Errorf("%s: LogPrefixForRule = %q, want %q", tc.name, got, tc.want)
			continue
		}
		if got == "" {
			continue
		}
		_, wantLabel, _ := stripPrefix(tc.want)
		checkDecodes(t, got, wantLabel)
	}
}

// TestLogPrefixForRuleOperatorPrefixIgnoresTaken1529: an operator's own
// prefix comes back unchanged whatever the table already holds.
func TestLogPrefixForRuleOperatorPrefixIgnoresTaken1529(t *testing.T) {
	taken := map[string]bool{"my-name": true, "odd": true}
	if got := LogPrefixForRule(PrefixRule{Action: "accept", Comment: "x", Chain: "input", LogPrefix: "A|my-name|"}, taken); got != "A|my-name|" {
		t.Errorf("accept with own prefix = %q, want A|my-name|", got)
	}
	if got := LogPrefixForRule(PrefixRule{Action: "tarpit", Chain: "input", LogPrefix: "D|odd|"}, taken); got != "D|odd|" {
		t.Errorf("tarpit with own prefix = %q, want D|odd|", got)
	}
}

// TestLogPrefixForRuleStaysUnique1529: a label already taken gets -2, then
// -3, the base cut so the whole label still fits the 12-character budget.
func TestLogPrefixForRuleStaysUnique1529(t *testing.T) {
	guest := PrefixRule{Action: "drop", Comment: "Guest → LAN", Chain: "forward"}
	taken := map[string]bool{"guest-lan": true}
	got := LogPrefixForRule(guest, taken)
	if got != "D|guest-lan-2|" {
		t.Fatalf("with guest-lan taken: %q, want D|guest-lan-2|", got)
	}
	checkDecodes(t, got, "guest-lan-2")
	taken["guest-lan-2"] = true
	got = LogPrefixForRule(guest, taken)
	if got != "D|guest-lan-3|" {
		t.Fatalf("with guest-lan and guest-lan-2 taken: %q, want D|guest-lan-3|", got)
	}
	checkDecodes(t, got, "guest-lan-3")

	long := PrefixRule{Action: "drop", Comment: "drop everything else", Chain: "forward"}
	got = LogPrefixForRule(long, map[string]bool{"drop-everyth": true})
	if got != "D|drop-every-2|" {
		t.Fatalf("with drop-everyth taken: %q, want D|drop-every-2|", got)
	}
	checkDecodes(t, got, "drop-every-2")
	got = LogPrefixForRule(long, map[string]bool{"drop-everyth": true, "drop-every-2": true})
	if got != "D|drop-every-3|" {
		t.Fatalf("with drop-everyth and drop-every-2 taken: %q, want D|drop-every-3|", got)
	}
	checkDecodes(t, got, "drop-every-3")
}

// TestAssignLogPrefixes1529 pins the table-wide assignment: one prefix per
// rule in table order, an operator prefix kept and its label reserved, a
// rule sharing a comment with an earlier one numbered, a class prefix
// replaced, a codeless action left at "".
func TestAssignLogPrefixes1529(t *testing.T) {
	table := func() []PrefixRule {
		return []PrefixRule{
			{Action: "drop", Comment: "wan in", Chain: "forward", LogPrefix: "D|wan-in|"},
			{Action: "drop", Comment: "wan in", Chain: "forward"},
			{Action: "accept", Chain: "input"},
			{Action: "drop", Comment: "default", Chain: "input", LogPrefix: "D|drop|"},
			{Action: "tarpit", Comment: "hold", Chain: "input"},
		}
	}
	want := []string{"D|wan-in|", "D|wan-in-2|", "A|input|", "D|default|", ""}
	got := AssignLogPrefixes(table())
	if len(got) != len(want) {
		t.Fatalf("AssignLogPrefixes returned %d prefixes, want %d: %q", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("rule %d: %q, want %q", i, got[i], want[i])
		}
	}
	// Selection is not an input: the same table gives the same answer
	// however the caller goes on to use it.
	again := AssignLogPrefixes(table())
	if strings.Join(again, "\x00") != strings.Join(got, "\x00") {
		t.Errorf("second call gave %q, first gave %q", again, got)
	}
}

// TestIsClassPrefix1529 pins the check that tells a bulk-tagged rule (still
// wearing the class prefix for its action) from one an operator named.
func TestIsClassPrefix1529(t *testing.T) {
	for _, tc := range []struct {
		prefix, action string
		want           bool
	}{
		{"D|drop|", "drop", true},
		{"D|drop|", "accept", false},
		{"L|fasttrack|", "fasttrack-connection", true},
		{"D|input|", "drop", false},
		{"", "drop", false},
	} {
		if got := IsClassPrefix(tc.prefix, tc.action); got != tc.want {
			t.Errorf("IsClassPrefix(%q, %q) = %v, want %v", tc.prefix, tc.action, got, tc.want)
		}
	}
}

// TestBulkTaggingPrefixesAreClassPrefixes1529: the setup guide's bulk block
// is the bootstrap the two per-rule paths replace, so every prefix it writes
// must be the class prefix for the action its find names.
func TestBulkTaggingPrefixesAreClassPrefixes1529(t *testing.T) {
	action := regexp.MustCompile(`\baction=([a-z-]+)`)
	prefix := regexp.MustCompile(`log-prefix="([^"]*)"`)
	seen := map[string]string{}
	for _, line := range strings.Split(RuleTaggingCommands("a"), "\n") {
		p := prefix.FindStringSubmatch(line)
		if p == nil || p[1] == "" {
			continue // a comment line, or a repair line that clears the prefix
		}
		a := action.FindStringSubmatch(line)
		if a == nil {
			t.Fatalf("line writes prefix %q but names no action: %s", p[1], line)
		}
		seen[a[1]] = p[1]
		if !IsClassPrefix(p[1], a[1]) {
			t.Errorf("RuleTaggingCommands writes %q for action=%s, which IsClassPrefix does not call the class prefix", p[1], a[1])
		}
	}
	if len(seen) != 3 {
		t.Errorf("found prefixes for %v, want exactly drop, reject and accept", seen)
	}
}

// TestLogPrefixForRuleOddActions1529: the action arrives from the router's
// own text and the code lookup is an exact-key map read, so a mis-cased,
// padded or object-property-shaped action misses and gets no prefix.
func TestLogPrefixForRuleOddActions1529(t *testing.T) {
	for _, tc := range []struct{ action, want string }{
		{"DROP", ""}, {"Drop", ""}, {"Accept", ""}, {"RETURN", ""},
		{"return", "L|wan|"}, {"passthrough", "L|wan|"},
		{"__proto__", ""}, {"constructor", ""}, {"toString", ""},
		{"", ""}, {" drop", ""}, {"drop ", ""}, {"accept\n", ""},
		{"fasttrack", ""}, // only fasttrack-connection has a code
		{"unknown-action", ""}, {"tarpit", ""},
	} {
		r := PrefixRule{Action: tc.action, Comment: "wan", Chain: "forward"}
		if got := LogPrefixForRule(r, map[string]bool{}); got != tc.want {
			t.Errorf("LogPrefixForRule(action %q) = %q, want %q", tc.action, got, tc.want)
		}
	}
	// A codeless rule takes no label, so the first real drop keeps the plain one.
	got := AssignLogPrefixes([]PrefixRule{
		{Action: "DROP", Comment: "wan"},
		{Action: "drop", Comment: "wan"},
		{Action: "", Comment: "wan"},
		{Action: "drop", Comment: "wan"},
	})
	want := []string{"", "D|wan|", "", "D|wan-2|"}
	if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Errorf("AssignLogPrefixes over odd actions = %q, want %q", got, want)
	}
}

// TestLogPrefixForRuleClassLabels1529: a label that would spell the action's
// own class prefix is skipped like a taken one; another action's class name
// is free.
func TestLogPrefixForRuleClassLabels1529(t *testing.T) {
	for _, tc := range []struct {
		name string
		rule PrefixRule
		want string
	}{
		{"drop commented drop", PrefixRule{Action: "drop", Comment: "drop", Chain: "input"}, "D|drop-2|"},
		{"reject commented Reject", PrefixRule{Action: "reject", Comment: "Reject", Chain: "input"}, "R|reject-2|"},
		{"accept commented drop", PrefixRule{Action: "accept", Comment: "drop", Chain: "input"}, "A|drop|"},
		{"fasttrack commented fasttrack", PrefixRule{Action: "fasttrack-connection", Comment: "fasttrack", Chain: "forward"}, "L|fasttrack-2|"},
		{"drop commented drop everything", PrefixRule{Action: "drop", Comment: "drop everything", Chain: "input"}, "D|drop-everyth|"},
	} {
		if got := LogPrefixForRule(tc.rule, map[string]bool{}); got != tc.want {
			t.Errorf("%s: LogPrefixForRule = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// TestClassLabelIsNeverHandedOut1529: no rule is given a prefix that
// IsClassPrefix reads as unnamed, so analyse never flags it as a rename on
// every visit; and feeding the answers back in as each rule's own prefix
// changes nothing.
func TestClassLabelIsNeverHandedOut1529(t *testing.T) {
	got := AssignLogPrefixes([]PrefixRule{
		{Action: "drop", Chain: "input", LogPrefix: "D|drop|"},
		{Action: "drop", Comment: "drop"},
	})
	if want := []string{"D|input|", "D|drop-2|"}; strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Errorf("AssignLogPrefixes = %q, want %q", got, want)
	}

	for action := range logPrefixCode {
		label := strings.TrimSuffix(strings.TrimPrefix(LogPrefixForAction(action, ""), string(logPrefixCode[action])+"|"), "|")
		r := PrefixRule{Action: action, Comment: label, Chain: "input"}
		p := LogPrefixForRule(r, map[string]bool{})
		if p == "" || IsClassPrefix(p, action) {
			t.Errorf("action %s, comment %q: got %q, want a prefix that is not the class prefix", action, label, p)
		}
	}

	table := []PrefixRule{
		{Action: "drop", Comment: "drop"},
		{Action: "drop", Comment: "drop"},
		{Action: "reject", Comment: "reject"},
		{Action: "accept", Comment: "accept"},
		{Action: "fasttrack-connection", Comment: "fasttrack"},
	}
	first := AssignLogPrefixes(table)
	fed := make([]PrefixRule, len(table))
	copy(fed, table)
	for i := range fed {
		fed[i].LogPrefix = first[i]
	}
	if again := AssignLogPrefixes(fed); strings.Join(again, "\x00") != strings.Join(first, "\x00") {
		t.Errorf("feeding the results back gave %q, first pass %q", again, first)
	}
}
