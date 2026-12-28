// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"errors"
	"strings"
	"testing"
)

// TestRealExportShapesStillParse1824: ways a saved export differs from the
// plain ASCII one, none of which holds a raw control character.
func TestRealExportShapesStillParse1824(t *testing.T) {
	const head = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n"
	const rule = "/ip firewall filter\nadd chain=forward comment=x\n"
	for _, tc := range []struct{ name, text string }{
		{"UTF-8 byte order mark", "\xef\xbb\xbf" + head + rule},
		{"tab in a comment line", head + "# a\tnote\t\n" + rule},
		{"tabs on a blank line", head + "\t\t\n" + rule},
		{"tab before the continuation mark", head + "/ip firewall filter\nadd chain=forward\t\\\n\tcomment=x\n"},
		{"tab at a line's end", head + "/ip firewall filter\t\nadd chain=forward comment=x\t\n"},
		{"CRLF with a blank line and a continuation", strings.ReplaceAll(head+"\n/ip firewall filter\nadd chain=forward \\\n    comment=x\n", "\n", "\r\n")},
		{"CRLF, last line ending in a lone CR", head + "/ip firewall filter\r\nadd chain=forward comment=x\r"},
		{"UTF-8 comment lines", head + "# żółć, Größe, Кириллица, 日本語\n" + rule},
		{"Latin-1 comment line", head + "# Gr\xf6\xdfe caf\xe9\n" + rule},
		{"Latin-1 value", head + "/ip firewall filter\nadd chain=forward comment=\"Gr\xf6\xdfe\"\n"},
		{"Windows-1252 quotes and dash", head + "# \x93a\x94 \x96 b\n" + rule},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ex, err := Parse(tc.text)
			if err != nil {
				t.Fatalf("Parse = error %v, want success", err)
			}
			if len(ex.FilterRules) != 1 || ex.Text() != tc.text {
				t.Errorf("%d filter rules, text %q; want 1 and the input", len(ex.FilterRules), ex.Text())
			}
		})
	}
}

// TestRealExportShapesRefused1824: files the rule refuses although somebody
// could plausibly have saved one.
func TestRealExportShapesRefused1824(t *testing.T) {
	const rule = "/ip firewall filter\nadd chain=forward comment=x\n"
	for _, tc := range []struct {
		name, text string
		line       int
	}{
		{"doubled CR on a comment", "# note\r\r\n" + rule, 1},
		{"doubled CR on a blank line", "\r\r\n" + rule, 1},
		{"doubled CR on a statement", "/ip firewall filter\r\r\nadd chain=forward\r\r\n", 1},
		{"doubled CR on a continued line", "/ip firewall filter\nadd chain=forward \\\r\n    disabled=no \\\r\r\n    log=no\r\n", 2},
		{"doubled CR after a lone continuation mark", "\\\n\r\r\n" + rule, 1},
		{"doubled CR on a lone continuation mark", rule + "\\\r\r\n\r\n", 3},
		{"UTF-8 text encoded twice, in a comment line", "# itâ\u0080\u0099s\n" + rule, 1},
		{"Ctrl-Z end-of-file mark", rule + "\x1a", 3},
		{"terminal colours", "/ip firewall filter\n\x1b[1madd\x1b[0m chain=forward\n", 2},
		{"UTF-16 text", "/\x00i\x00p\x00\n\x00", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			wantRefused1824(t, tc.text, tc.line)
		})
	}
}

// TestControlCharErrorNamesTheSetting1824: Key and message for each shape of
// word.
func TestControlCharErrorNamesTheSetting1824(t *testing.T) {
	const generic = "export: line 1 has a control character"
	for _, tc := range []struct{ name, text, key, msg string }{
		{"value", "add comment=\"a\x1bb\"", "comment", generic + ` in the "comment" setting`},
		{"name", "add com\x1bment=x", "com\x1bment", generic + ` in the "com\x1bment" setting`},
		{"bare word", "add !a\x1bb", "", generic},
		{"quoted word holding an equals sign", "add \"a=\x1bb\"", "", generic},
		{"comment line", "# a=\x1bb", "", generic},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse(tc.text)
			var cc *ControlCharError
			if !errors.As(err, &cc) {
				t.Fatalf("Parse error = %v, want a *ControlCharError", err)
			}
			if cc.Key != tc.key || cc.Error() != tc.msg {
				t.Errorf("Key %q, message %q; want %q, %q", cc.Key, cc.Error(), tc.key, tc.msg)
			}
		})
	}
}
