// SPDX-License-Identifier: AGPL-3.0-only

// Coverage for behaviour the package's comments promise and no other test
// pins: script-body edge cases (#1633), Diff's size guard and empty sides,
// LoggingOnlyDiff's refusals and the marker's wording rules (#1632).
// Every secret here is a placeholder.
package export

import (
	"fmt"
	"strings"
	"testing"
)

// redactScript1633 redacts a script whose decoded body is body, written
// inside source="...", and returns the script's line as it comes back.
func redactScript1633(t *testing.T, body string) (line string, red Redaction, in string) {
	t.Helper()
	in = "/system script\n" + scriptLine1633("source", escapeBody1633(body)) + "\n"
	out, red := Redact(in)
	lines := strings.Split(body1633(out), "\n")
	if len(lines) < 2 {
		t.Fatalf("output lost its lines: %q", out)
	}
	return lines[1], red, in
}

func TestScriptBodyEdgeCasesCover(t *testing.T) {
	cases := []struct {
		name  string
		body  string
		leaks []string // must not survive
		keeps []string // must survive
		count int
	}{
		{"variable name with nothing after it is left alone", `:local apiKey `, nil, []string{":local apiKey "}, 0},
		{"a string inside a value's bracket does not close it", `:local token [:tostr "a)b"]; :put ok`, []string{"a)b"}, []string{":put ok"}, 1},
		{"an unclosed bracket runs the value to the end", `:local token [:tostr leakme`, []string{"leakme"}, []string{":local token "}, 1},
		{"bare Authorization header: scheme and token both go", `/tool fetch http-header-field=Authorization: Bearer abc123 ; :put done`, []string{"abc123"}, []string{":put done"}, 1},
		{"bare Authorization header already removed is kept, not counted", `x Authorization: <removed> ; :put done`, nil, []string{"Authorization: <removed> ; :put done"}, 0},
		{"URL in a string ends at a blank", `:put "https://user:pw9@host/path rest"`, []string{"pw9"}, []string{"@host/path rest\""}, 1},
		{"telegram segment with no token is left alone", `:put "https://api.example/bot123:/send"`, nil, []string{"bot123:/send"}, 0},
		{"telegram segment with no digits is left alone", `:put "https://api.example/bot:abc/send"`, nil, []string{"bot:abc/send"}, 0},
		{"a # ends the query", `:put "https://h/p?token=abc123#frag"`, []string{"abc123"}, []string{"#frag"}, 1},
		{"a secret inside a secret's bracket is blanked once", `password=[:put "https://u:pw9@h/"]; :put done`, []string{"pw9", "u:"}, []string{":put done"}, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			line, red, in := redactScript1633(t, tc.body)
			if red.Count != tc.count {
				t.Errorf("Count = %d, want %d (%q)", red.Count, tc.count, line)
			}
			for _, l := range tc.leaks {
				if strings.Contains(line, escapeBody1633(l)) || strings.Contains(line, l) {
					t.Errorf("secret %q survived: %q", l, line)
				}
			}
			for _, k := range tc.keeps {
				if !strings.Contains(line, escapeBody1633(k)) && !strings.Contains(line, k) {
					t.Errorf("text %q was lost: %q", k, line)
				}
			}
			if tc.count == 0 {
				if want := strings.Split(in, "\n")[1]; line != want {
					t.Errorf("nothing to remove, but the line changed:\ngot  %q\nwant %q", line, want)
				}
			}
		})
	}
}

func numberedLines(prefix string, n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "%s%d\n", prefix, i)
	}
	return b.String()
}

// Two sides that each fit under the cap but together do not, with nothing
// in common, are answered whole: every old line removed, every new one added.
func TestDiffTwoMidsOverCapAreWholesaleCover(t *testing.T) {
	n := maxDiffLines/2 + 1
	got := Diff(numberedLines("old ", n), numberedLines("new ", n))
	removed, added := 0, 0
	for _, d := range got {
		switch d.Op {
		case DiffRemoved:
			removed++
			if !strings.HasPrefix(d.Text, "old ") {
				t.Fatalf("removed line is not from the old side: %+v", d)
			}
		case DiffAdded:
			added++
			if !strings.HasPrefix(d.Text, "new ") {
				t.Fatalf("added line is not from the new side: %+v", d)
			}
		}
	}
	if removed != n || added != n {
		t.Fatalf("removed %d, added %d, want %d of each", removed, added, n)
	}
}

// An empty side has no lines: everything on the other side is an addition
// or a removal, numbered from 1.
func TestDiffAgainstEmptySideCover(t *testing.T) {
	if got := Diff("", "a\nb\n"); len(got) != 2 ||
		got[0] != (DiffLine{Op: DiffAdded, Line: 1, Text: "a"}) ||
		got[1] != (DiffLine{Op: DiffAdded, Line: 2, Text: "b"}) {
		t.Errorf("Diff(empty, ab) = %+v", got)
	}
	if got := Diff("a\n", ""); len(got) != 1 || got[0] != (DiffLine{Op: DiffRemoved, Line: 1, Text: "a"}) {
		t.Errorf("Diff(a, empty) = %+v", got)
	}
	if got := Diff("", ""); got == nil || len(got) != 0 {
		t.Errorf("Diff(empty, empty) = %#v, want an empty non-nil slice", got)
	}
}

func TestLoggingOnlyDiffRefusalsCover(t *testing.T) {
	e := mustParse(t, loggingOnlyBase)
	if LoggingOnlyDiff(nil, e) || LoggingOnlyDiff(e, nil) {
		t.Error("a nil export must never be a logging-only change")
	}
	// A line added outside the rules changes the line count outside them.
	extra := mustParse(t, strings.Replace(loggingOnlyBase, "add name=WAN\n", "add name=WAN\nadd name=LAN\n", 1))
	if LoggingOnlyDiff(e, extra) {
		t.Error("an extra line outside the filter rules is not a logging-only change")
	}
}

// The marker names the removed values; a Total below Count (a Redaction
// built by hand) is raised to Count, and no wording means ingest.
func TestRedactionMarkerWordingCover(t *testing.T) {
	r := Redaction{Count: 2, Total: 1, Lines: []int{2, 5}}
	want := "# mikroview: 2 secret values removed at ingest (lines 2, 5)"
	if got := r.Marker(); got != want {
		t.Errorf("Marker = %q, want %q", got, want)
	}
}

// Text that is only a marker line has nothing under it to clean: it comes
// back as it was and counts nothing.
func TestRedactMarkerOnlyTextCover(t *testing.T) {
	in := "# mikroview: 1 secret values removed at ingest (lines 2)"
	out, red := Redact(in)
	if red.Count != 0 || strings.Contains(out, "\n") {
		t.Errorf("Redact(marker only) = %q, %+v", out, red)
	}
}
