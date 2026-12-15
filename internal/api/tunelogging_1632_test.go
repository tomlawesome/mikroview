// SPDX-License-Identifier: AGPL-3.0-only

// #1632: a rule whose comment the server had to clean (an unsafe character
// replaced by U+FFFD at ingest) is never addressed by that comment, because
// `[find comment=...]` would not match the router's real text. It is found by
// id, or refused; and its comment takes no part in the uniqueness of any other
// rule's. The marker is read from JSON, so this file compiles before the field
// exists. The push carries the raw comment ("a\nb"); the server cleans it.
package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/textcheck"
)

const (
	head1632    = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n"
	cleaned1632 = "a�b"
	// the quoted form of cleaned1632 in a command
	findCleaned1632 = `[find comment="a\EF\BF\BDb"]`
)

func noUnsafe1632(t *testing.T, s string) {
	t.Helper()
	for _, r := range s {
		if r != '\n' && textcheck.UnsafeRune(r) {
			t.Errorf("unsafe rune %U in %q", r, s)
		}
	}
}

func dropRow1632(ordinal int, id, comment string) map[string]any {
	over := map[string]any{"chain": "forward", "action": "drop", "comment": comment}
	return row1627(ordinal, id, over)
}

func rule1632(comment string) string {
	return `add action=drop chain=forward comment="` + comment + `" log=yes log-prefix="X|a|"` + "\n"
}

// An altered comment, unique in the export, is addressed by id.
func TestAlteredCommentIsAddressedByID1632(t *testing.T) {
	t.Parallel()
	status, raw := renderPush1627(t, pushJSON1627(dropRow1632(0, "*9", "a\nb")), head1632+rule1632(cleaned1632), []int{0})
	want := `/ip firewall filter set [find where .id=*9 chain="forward" action="drop"] log=yes log-prefix="X|a|"`
	got := commands1627(t, status, raw)
	if got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
	if strings.Contains(got, "find comment=") {
		t.Errorf("an altered comment was used as a matcher: %s", got)
	}
	noUnsafe1632(t, got)
}

// An altered comment with no id to fall back on gives the refusal a rule with
// no usable matcher gets today (an older setup block's push: no ids).
func TestAlteredCommentWithoutIDIsRefused1632(t *testing.T) {
	t.Parallel()
	push := pushJSON1627(dropRow1632(0, "", "a\nb"))
	status, raw := renderPush1627(t, push, head1632+rule1632(cleaned1632), []int{0})
	if got := reason1627(t, status, raw); !strings.Contains(got, whyR2_1627) {
		t.Errorf("reason = %q, want it to give %q", got, whyR2_1627)
	}
}

// A clean rule whose comment equals an altered rule's cleaned text is still
// found by its comment: the altered rule does not count against it.
func TestAlteredCommentDoesNotBreakAnotherRulesUniqueness1632(t *testing.T) {
	t.Parallel()
	text := head1632 + rule1632(cleaned1632) + rule1632(cleaned1632)
	push := pushJSON1627(dropRow1632(0, "*1", "a\nb"), dropRow1632(1, "*2", cleaned1632))
	status, raw := renderPush1627(t, push, text, []int{0, 1})
	want := `/ip firewall filter set [find where .id=*1 chain="forward" action="drop"] log=yes log-prefix="X|a|"` + "\n" +
		`/ip firewall filter set ` + findCleaned1632 + ` log=yes log-prefix="X|a|"`
	if got := commands1627(t, status, raw); got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
}

// Control: two clean rules sharing a comment still go by id (today's rule).
func TestCleanSharedCommentStillGoesByID1632(t *testing.T) {
	t.Parallel()
	text := head1632 + rule1632("dup") + rule1632("dup")
	push := pushJSON1627(dropRow1632(0, "*1", "dup"), dropRow1632(1, "*2", "dup"))
	status, raw := renderPush1627(t, push, text, []int{0, 1})
	want := `/ip firewall filter set [find where .id=*1 chain="forward" action="drop"] log=yes log-prefix="X|a|"` + "\n" +
		`/ip firewall filter set [find where .id=*2 chain="forward" action="drop"] log=yes log-prefix="X|a|"`
	if got := commands1627(t, status, raw); got != want {
		t.Errorf("Commands:\n got  %s\n want %s", got, want)
	}
}

// Spec point 3 at the API level: the rules the browser gets carry the cleaned
// comment and commentAltered true for the changed rule only.
func TestAlteredCommentReachesTheBrowserMarked1632(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")
	resp := postIngest(t, ts, raw, `{"kind":"filter-rule","page":1,"pages":1,"records":[`+
		`{"ordinal":0,"comment":"a\nb","chain":"input","action":"accept","dynamic":false},`+
		`{"ordinal":1,"comment":"fine","chain":"input","action":"drop","dynamic":false}]}`)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}
	rules := getTableRules1651(t, ts.URL, "/api/routeros/router-7/rules")
	if len(rules) != 2 {
		t.Fatalf("%d rules, want 2", len(rules))
	}
	if rules[0]["comment"] != cleaned1632 || rules[1]["comment"] != "fine" {
		t.Errorf("comments = %q, %q", rules[0]["comment"], rules[1]["comment"])
	}
	if rules[0]["commentAltered"] != true {
		t.Errorf("commentAltered = %v on the changed rule, want true", rules[0]["commentAltered"])
	}
	if v, ok := rules[1]["commentAltered"]; ok && v != false {
		t.Errorf("commentAltered = %v on a clean rule, want false or absent", v)
	}
}
