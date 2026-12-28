// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

// chars1824 is one character from each part of isControlRune's set. A line
// feed is missing on purpose: Parse splits the text on it, so no word can
// hold one.
var chars1824 = []struct{ name, char string }{
	{"NUL", "\x00"},
	{"tab", "\t"},
	{"vertical tab", "\v"},
	{"carriage return", "\r"},
	{"escape", "\x1b"},
	{"DEL", "\x7f"},
	{"C1 NEL", "\u0085"},
	{"C1 CSI", "\u009b"},
	{"line separator", string(rune(0x2028))},
	{"paragraph separator", string(rune(0x2029))},
}

// wantRefused1824 parses text and requires a *ControlCharError at line whose
// message is safe to print.
func wantRefused1824(t *testing.T, text string, line int) {
	t.Helper()
	_, err := Parse(text)
	var cc *ControlCharError
	if !errors.As(err, &cc) {
		t.Errorf("Parse(%q) error = %v, want a *ControlCharError", text, err)
		return
	}
	if cc.Line != line {
		t.Errorf("Parse(%q) error names line %d, want %d", text, cc.Line, line)
	}
	msg := cc.Error()
	if !strings.Contains(msg, fmt.Sprintf("line %d ", line)) || !strings.Contains(msg, "control character") {
		t.Errorf("message %q does not name the line and the reason", msg)
	}
	if strings.ContainsFunc(msg, isControlRune) {
		t.Errorf("message %q holds the raw character", msg)
	}
}

// TestControlCharInAnyWordIsRefused1824: every word of a statement follows
// the rule a key=value word's value does, whatever its shape or section.
func TestControlCharInAnyWordIsRefused1824(t *testing.T) {
	const filter = "/ip firewall filter\n"
	places := []struct {
		name, format string // %s is the character
		line         int
		noTab        bool // a tab outside quotes separates words
	}{
		{"bare word", filter + "add chain=forward !connection%s-bytes comment=x\n", 2, true},
		{"last bare word", filter + "add chain=forward !connection%s-bytes\n", 2, true},
		{"quoted bare word", filter + "add chain=forward \"a %s b\" comment=x\n", 2, false},
		{"bare word on a continued line", filter + "add chain=forward \\\n    !connection%s-bytes\n", 2, true},
		{"bare word split by a continuation", filter + "add chain=forward !conn\\\n    ection%s-bytes\n", 2, true},
		{"quoted word split by a continuation", filter + "add chain=forward \"a \\\n    b%sc\"\n", 2, false},
		{"name of a key=value word", filter + "add chain=forward com%sment=x\n", 2, true},
		{"the verb", filter + "a%sdd chain=forward\n", 2, true},
		{"a section header", "/ip firewall fil%ster\nadd chain=forward\n", 1, true},
		{"a bare word in another section", "/ip firewall nat\nadd chain=srcnat !to%s-ports\n", 2, true},
		{"value of a key=value word (passes today)", filter + "add chain=forward comment=\"a%sb\"\n", 2, false},
	}
	for _, p := range places {
		t.Run(p.name, func(t *testing.T) {
			for _, c := range chars1824 {
				if c.char == "\t" && p.noTab {
					continue
				}
				t.Run(c.name, func(t *testing.T) {
					wantRefused1824(t, fmt.Sprintf(p.format, c.char), p.line)
				})
			}
		})
	}
}

// TestControlCharOutsideStatementsIsRefused1824: comment lines, and lines of
// nothing but such characters, are copied into Render's output like any
// other, so they follow the same rule. A tab there is left open.
func TestControlCharOutsideStatementsIsRefused1824(t *testing.T) {
	places := []struct {
		name, format string
		line         int
	}{
		{"header comment", "# 2026/09/01 10:00:00 by RouterOS 7.24%s.1\n/ip firewall filter\nadd chain=forward\n", 1},
		{"later comment", "/ip firewall filter\n# note%s here\nadd chain=forward\n", 2},
		{"indented comment", "/ip firewall filter\n  # note%s here\nadd chain=forward\n", 2},
		{"before a comment's mark", "/ip firewall filter\n%s# note\nadd chain=forward\n", 2},
		{"otherwise blank line", "/ip firewall filter\n %s x\nadd chain=forward\n", 2},
	}
	for _, p := range places {
		t.Run(p.name, func(t *testing.T) {
			for _, c := range chars1824 {
				if c.char == "\t" {
					continue
				}
				t.Run(c.name, func(t *testing.T) {
					wantRefused1824(t, fmt.Sprintf(p.format, c.char), p.line)
				})
			}
		})
	}
	for _, c := range []string{"\v", "\f", "\u0085", string(rune(0x2028)), string(rune(0x2029))} {
		t.Run(fmt.Sprintf("line of only %q", c), func(t *testing.T) {
			wantRefused1824(t, "/ip firewall filter\n"+c+"\nadd chain=forward\n", 2)
		})
	}
}

// TestOrdinaryExportsStillParse1824: what a router really writes is accepted
// and kept byte for byte (passes today).
func TestOrdinaryExportsStillParse1824(t *testing.T) {
	const export = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"# software id = ABCD-1234\n" +
		"\n" +
		"/ip firewall filter\n" +
		"add action=accept chain=forward !connection-bytes \\\n" +
		"    !connection-limit comment=\"lan to wan\"\n" +
		"add action=drop chain=input \"a bare \\1B\\r\\n\\00 word\" comment=café\n" +
		"/system script\n" +
		"add name=s source=\":put 1\\r\\n:put 2\\r\\n\"\n"
	for _, tc := range []struct{ name, text string }{
		{"LF line ends", export},
		{"CRLF line ends", strings.ReplaceAll(export, "\n", "\r\n")},
		{"tabs between words and as indentation", strings.NewReplacer("    !", "\t!", "add ", "add\t").Replace(export)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ex, err := Parse(tc.text)
			if err != nil {
				t.Fatalf("Parse = error %v, want success", err)
			}
			if ex.Text() != tc.text {
				t.Errorf("Text() = %q, want the input %q", ex.Text(), tc.text)
			}
			if ex.Version != "7.24.1" {
				t.Errorf("Version = %q, want 7.24.1", ex.Version)
			}
			if len(ex.FilterRules) != 2 {
				t.Fatalf("%d filter rules, want 2", len(ex.FilterRules))
			}
			if got := ex.FilterRules[0]; got.Comment != "lan to wan" || len(got.tokens) != 5 {
				t.Errorf("rule 0 = %+v, want its comment and 5 words", got)
			}
			if got := ex.FilterRules[1]; got.Comment != "café" || len(got.tokens) != 4 {
				t.Errorf("rule 1 = %+v, want its comment and 4 words", got)
			}
		})
	}
}
