// SPDX-License-Identifier: AGPL-3.0-only

// #1628: a router export is read the way RouterOS wrote it. A physical line
// ending in a backslash continues on the next with nothing added between
// them, escapes inside double quotes are decoded, and a rewritten rule keeps
// every word it was written with. testdata/wrapped-7.23.3.rsc is a real
// 7.23.3 export (a script and twelve filter rules, most of them wrapped); the
// expected values below are written out by hand from the router's own
// transcript, never read back from Parse.
package export

import (
	"errors"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

func loadWrapped1628(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("testdata/wrapped-7.23.3.rsc")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func crlf1628(s string) string { return strings.ReplaceAll(s, "\n", "\r\n") }

// The two forms every fixture test runs in: LF and CRLF files read the same.
var eol1628 = []struct {
	name string
	conv func(string) string
}{
	{"LF", func(s string) string { return s }},
	{"CRLF", crlf1628},
}

// wantRule1628 is one filter rule of the fixture, from the router's push
// (chain, action, comment, interfaces, lists, connection-state) and from the
// export's own line numbers. An action the router never set is "" here.
type wantRule1628 struct {
	chain, action, comment string
	inIf, inIfList, outIf  string
	connState              string
	disabled               bool
	line, lineEnd          int // 1-based, in testdata/wrapped-7.23.3.rsc
}

var wrappedRules1628 = []wantRule1628{
	{chain: "input", action: "accept", comment: "est", connState: "established,related,untracked", line: 24, lineEnd: 25},
	{chain: "input", line: 26, lineEnd: 26},
	{chain: "input", action: "accept", line: 27, lineEnd: 27},
	{chain: "input", action: "accept", inIf: "br lan", line: 28, lineEnd: 29},
	{chain: "input", action: "accept", inIfList: "!LAN", line: 30, lineEnd: 31},
	{chain: "forward", action: "drop", outIf: "ether1", disabled: true, line: 32, lineEnd: 33},
	{chain: "forward", action: "drop", comment: "say \"hi\" $x \\ caf\u00e9", line: 34, lineEnd: 34},
	{chain: "forward", action: "drop", inIfList: "LAN", connState: "new", line: 35, lineEnd: 36},
	{chain: "forward", action: "fasttrack-connection", connState: "established,related", line: 37, lineEnd: 38},
	{chain: "forward", action: "reject", line: 39, lineEnd: 40},
	{chain: "forward", action: "accept", comment: "defconf: accept established,related, untracked", connState: "established,related,untracked", line: 41, lineEnd: 43},
	{chain: "forward", action: "drop", comment: "a long comment that runs on past the width of one exported line so that it has to be broken somewhere in the middle", inIf: "br lan", line: 44, lineEnd: 46},
}

func checkWrappedRules1628(t *testing.T, ex *Export) {
	t.Helper()
	if len(ex.FilterRules) != len(wrappedRules1628) {
		t.Fatalf("parsed %d filter rules, want %d", len(ex.FilterRules), len(wrappedRules1628))
	}
	for i, w := range wrappedRules1628 {
		r := ex.FilterRules[i]
		got := wantRule1628{r.Chain, r.Action, r.Comment, r.InInterface, r.InInterfaceList, r.OutInterface, r.ConnectionState, r.Disabled, r.Line, r.LineEnd}
		if got != w {
			t.Errorf("rule %d:\n got  %+v\n want %+v", i, got, w)
		}
	}
}

// TestParseWrappedFixture1628: the whole export parses, the script section
// included, and every rule reads as the router's own push says (behaviour 1,
// 5; section 1.1 for the joins and 1.2 for the escapes in rule 6).
func TestParseWrappedFixture1628(t *testing.T) {
	for _, form := range eol1628 {
		t.Run(form.name, func(t *testing.T) {
			text := form.conv(loadWrapped1628(t))
			ex, err := Parse(text)
			if err != nil {
				t.Fatalf("Parse = error %v, want success", err)
			}
			checkWrappedRules1628(t, ex)
		})
	}
}

// TestParseWrappedFixtureRoundTripsByteIdentical: nothing is rewritten by
// Parse alone. Passes today.
func TestParseWrappedFixtureRoundTripsByteIdentical1628(t *testing.T) {
	for _, form := range eol1628 {
		text := form.conv(loadWrapped1628(t))
		ex, err := Parse(text)
		if err != nil {
			t.Fatalf("%s: Parse = error %v", form.name, err)
		}
		if ex.Text() != text {
			t.Errorf("%s: Text() differs from the parsed text", form.name)
		}
	}
}

var unwrap1628 = regexp.MustCompile(`\\\r?\n[ \t]*`)

// TestRenderWrappedFixtureEveryRule1628 is behaviour 2: render every rule and
// compare with an independent reading of the file -- each rule's physical
// lines with `\`, the line break and the next line's indent removed, then
// ` log=yes log-prefix="D|t|"` -- so no value is lost, changed or split.
func TestRenderWrappedFixtureEveryRule1628(t *testing.T) {
	const prefix = "D|t|"
	all := make([]int, len(wrappedRules1628))
	for i := range all {
		all[i] = i
	}
	prefixFor := func(Rule) string { return prefix }

	t.Run("LF", func(t *testing.T) {
		text := loadWrapped1628(t)
		lines := strings.Split(text, "\n")
		var want []string
		pos := 0
		for _, w := range wrappedRules1628 {
			want = append(want, lines[pos:w.line-1]...)
			logical := unwrap1628.ReplaceAllString(strings.Join(lines[w.line-1:w.lineEnd], "\n"), "")
			want = append(want, logical+` log=yes log-prefix="`+prefix+`"`)
			pos = w.lineEnd
		}
		want = append(want, lines[pos:]...)

		ex, err := Parse(text)
		if err != nil {
			t.Fatal(err)
		}
		got, changed := ex.Render(all, prefixFor)
		if changed != len(all) {
			t.Errorf("changed = %d, want %d", changed, len(all))
		}
		if wantText := strings.Join(want, "\n"); got != wantText {
			gl, wl := strings.Split(got, "\n"), want
			for i := 0; i < len(gl) && i < len(wl); i++ {
				if gl[i] != wl[i] {
					t.Fatalf("rendered text differs at line %d:\n got  %q\n want %q", i+1, gl[i], wl[i])
				}
			}
			t.Fatalf("rendered text has %d lines, want %d", len(gl), len(wl))
		}
		after, err := Parse(got)
		if err != nil {
			t.Fatalf("re-parsing the render: %v", err)
		}
		if !LoggingOnlyDiff(ex, after) {
			t.Error("LoggingOnlyDiff = false for a render that only switched logging on")
		}
	})

	// CRLF: the rewritten rules need not keep the file's line ending, but
	// every value must come back as read, with logging on and nothing else
	// changed.
	t.Run("CRLF", func(t *testing.T) {
		ex, err := Parse(crlf1628(loadWrapped1628(t)))
		if err != nil {
			t.Fatal(err)
		}
		got, _ := ex.Render(all, prefixFor)
		after, err := Parse(got)
		if err != nil {
			t.Fatalf("re-parsing the render: %v", err)
		}
		if len(after.FilterRules) != len(wrappedRules1628) {
			t.Fatalf("render has %d rules, want %d", len(after.FilterRules), len(wrappedRules1628))
		}
		for i, w := range wrappedRules1628 {
			r := after.FilterRules[i]
			if r.Chain != w.chain || r.Action != w.action || r.Comment != w.comment || r.InInterface != w.inIf ||
				r.InInterfaceList != w.inIfList || r.OutInterface != w.outIf || r.ConnectionState != w.connState || r.Disabled != w.disabled {
				t.Errorf("rendered rule %d changed a value: %+v", i, r)
			}
			if !r.Log || r.LogPrefix != prefix {
				t.Errorf("rendered rule %d: log=%v log-prefix=%q, want yes and %q", i, r.Log, r.LogPrefix, prefix)
			}
		}
		if !LoggingOnlyDiff(ex, after) {
			t.Error("LoggingOnlyDiff = false for a render that only switched logging on")
		}
	})
}

// rule1628 parses `/ip firewall filter` plus the given physical lines and
// returns the one rule they hold.
func rule1628(t *testing.T, physical ...string) Rule {
	t.Helper()
	ex, err := Parse("/ip firewall filter\n" + strings.Join(physical, "\n") + "\n")
	if err != nil {
		t.Fatalf("Parse(%q) = error %v", physical, err)
	}
	if len(ex.FilterRules) != 1 {
		t.Fatalf("Parse(%q) found %d rules, want 1", physical, len(ex.FilterRules))
	}
	return ex.FilterRules[0]
}

// TestWrapJoinsWithNothingBetween1628 is section 1.1: the next line's own
// indent goes, nothing is added, blanks before the backslash stay.
func TestWrapJoinsWithNothingBetween1628(t *testing.T) {
	// Today the pieces are joined with a space, which splits the value.
	if r := rule1628(t, `add chain=input connection-state=\`, `    new`); r.ConnectionState != "new" {
		t.Errorf("connection-state=\\ + new: ConnectionState = %q, want %q", r.ConnectionState, "new")
	}
	// Blanks after the backslash do not count.
	if r := rule1628(t, "add chain=input connection-state=\\  \t", `    new`); r.ConnectionState != "new" {
		t.Errorf("backslash then blanks: ConnectionState = %q, want %q", r.ConnectionState, "new")
	}
	// Three lines.
	if r := rule1628(t, `add chain=input connection-state=\`, `    es\`, `    tablished`); r.ConnectionState != "established" {
		t.Errorf("three lines: ConnectionState = %q, want %q", r.ConnectionState, "established")
	}
	// A blank before the backslash is kept, so these are two words (passes today).
	r := rule1628(t, `add chain=input comment=x \`, `    disabled=yes`)
	if r.Comment != "x" || !r.Disabled {
		t.Errorf("comment=x + disabled=yes: Comment = %q, Disabled = %v, want x and true", r.Comment, r.Disabled)
	}
	if len(r.tokens) != 3 {
		t.Errorf("%d words, want 3 (chain, comment, disabled)", len(r.tokens))
	}
}

// TestWrapBackslashOnTheLastLine1628: a backslash on the last line of the text
// ends the line; there is nothing to join (passes today).
func TestWrapBackslashOnTheLastLine1628(t *testing.T) {
	for _, text := range []string{
		"/ip firewall filter\nadd chain=input comment=x \\",
		"/ip firewall filter\nadd chain=input comment=x \\\n",
		"/ip firewall filter\r\nadd chain=input comment=x \\",
	} {
		ex, err := Parse(text)
		if err != nil {
			t.Fatalf("Parse(%q) = error %v", text, err)
		}
		if len(ex.FilterRules) != 1 || ex.FilterRules[0].Chain != "input" || ex.FilterRules[0].Comment != "x" {
			t.Errorf("Parse(%q) = %+v, want one input rule commented x", text, ex.FilterRules)
		}
	}
}

// TestWrapInsideAComment1628 is behaviour 4: a wrap inside a comment, before
// a `\_`, and straight after `comment=`; each is read, and rendered, as the
// value RouterOS would have.
func TestWrapInsideAComment1628(t *testing.T) {
	cases := []struct {
		name     string
		physical []string
		comment  string
	}{
		{"inside the comment", []string{`add action=drop chain=forward comment="ab\`, `    cd ef"`}, "abcd ef"},
		{"before an escaped space", []string{`add action=drop chain=forward comment="one\`, `    \_two"`}, "one two"},
		{"straight after comment=", []string{`add action=drop chain=forward comment=\`, `    "x y"`}, "x y"},
		{"bare value", []string{`add action=drop chain=forward comment=ab\`, `    cd`}, "abcd"},
	}
	for _, tc := range cases {
		for _, form := range eol1628 {
			t.Run(tc.name+"/"+form.name, func(t *testing.T) {
				text := form.conv("/ip firewall filter\n" + strings.Join(tc.physical, "\n") + "\n")
				ex, err := Parse(text)
				if err != nil {
					t.Fatal(err)
				}
				if len(ex.FilterRules) != 1 {
					t.Fatalf("%d rules, want 1", len(ex.FilterRules))
				}
				if got := ex.FilterRules[0].Comment; got != tc.comment {
					t.Errorf("Comment = %q, want %q", got, tc.comment)
				}
				annotated, changed := ex.Render([]int{0}, func(Rule) string { return "D|t|" })
				if changed != 1 {
					t.Fatalf("changed = %d", changed)
				}
				after, err := Parse(annotated)
				if err != nil {
					t.Fatal(err)
				}
				if after.FilterRules[0].Comment != tc.comment || !after.FilterRules[0].Log {
					t.Errorf("rendered rule: Comment = %q, Log = %v, want %q and true", after.FilterRules[0].Comment, after.FilterRules[0].Log, tc.comment)
				}
				if !LoggingOnlyDiff(ex, after) {
					t.Error("LoggingOnlyDiff = false")
				}
			})
		}
	}
}

// TestWrapReadsLFAndCRLFTheSame1628: the same wrapped text in both line
// endings gives the same rules, word for word and line for line.
func TestWrapReadsLFAndCRLFTheSame1628(t *testing.T) {
	lf, err := Parse(loadWrapped1628(t))
	if err != nil {
		t.Fatal(err)
	}
	cr, err := Parse(crlf1628(loadWrapped1628(t)))
	if err != nil {
		t.Fatal(err)
	}
	if len(lf.FilterRules) != len(cr.FilterRules) {
		t.Fatalf("LF has %d rules, CRLF %d", len(lf.FilterRules), len(cr.FilterRules))
	}
	for i := range lf.FilterRules {
		a, b := lf.FilterRules[i], cr.FilterRules[i]
		if a.Line != b.Line || a.LineEnd != b.LineEnd || !reflect.DeepEqual(a.tokens, b.tokens) {
			t.Errorf("rule %d differs between LF and CRLF:\n LF   %+v\n CRLF %+v", i, a, b)
		}
	}
}

// TestWrapKeepsLineNumbers1628: Line and LineEnd still name the first and
// last physical line of each statement, wrapped or not (passes today).
func TestWrapKeepsLineNumbers1628(t *testing.T) {
	text := strings.Join([]string{
		"# 2026/09/01 10:00:00 by RouterOS 7.24.1", // 1
		"/ip firewall filter",                      // 2
		"add chain=input \\",                       // 3
		"    comment=a",                            // 4
		"add chain=forward",                        // 5
		"add chain=output \\",                      // 6
		"    comment=b \\",                         // 7
		"    disabled=yes",                         // 8
	}, "\n") + "\n"
	ex, err := Parse(text)
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]int{{3, 4}, {5, 5}, {6, 8}}
	if len(ex.FilterRules) != len(want) {
		t.Fatalf("%d rules, want %d", len(ex.FilterRules), len(want))
	}
	for i, w := range want {
		if r := ex.FilterRules[i]; r.Line != w[0] || r.LineEnd != w[1] {
			t.Errorf("rule %d: Line..LineEnd = %d..%d, want %d..%d", i, r.Line, r.LineEnd, w[0], w[1])
		}
	}
}

// TestEscapesInsideQuotes1628 is section 1.2, one row per escape.
func TestEscapesInsideQuotes1628(t *testing.T) {
	cases := []struct {
		name, raw, want string
	}{
		{`\"`, `a\"b`, `a"b`},
		{`\\`, `a\\b`, `a\b`},
		{`\$`, `a\$b`, `a$b`},
		{`\?`, `a\?b`, `a?b`},
		{`\n`, `a\nb`, "a\nb"},
		{`\r`, `a\rb`, "a\rb"},
		{`\t`, `a\tb`, "a\tb"},
		{`\a`, `a\ab`, "a\ab"},
		{`\b`, `a\bb`, "a\bb"},
		{`\f`, `a\fb`, "a\fb"},
		{`\v`, `a\vb`, "a\vb"},
		{`\_`, `a\_b`, "a b"},
		{`hex pair`, `caf\C3\A9`, "caf\u00e9"},
		{`hex newline`, `a\0Ab`, "a\nb"},
		{`hex single byte`, `a\FFb`, "a\xffb"},
		{`hex NUL`, `a\00b`, "a\x00b"},
		// Not escapes: the character after the backslash, as today (pass today).
		{`unknown escape`, `a\qb`, "aqb"},
		{`lower-case hex is not hex`, `a\c3b`, "ac3b"},
		{`one digit is not hex`, `a\Cb`, "aCb"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := rule1628(t, `add chain=forward comment="`+tc.raw+`"`)
			if r.Comment != tc.want {
				t.Errorf("comment=%q read as %q, want %q", tc.raw, r.Comment, tc.want)
			}
		})
	}
}

// TestBareValuesAreNotDecoded1628: only a double-quoted value is decoded
// (passes today).
func TestBareValuesAreNotDecoded1628(t *testing.T) {
	r := rule1628(t, `add chain=forward comment=a\_b`)
	if r.Comment != `a\_b` {
		t.Errorf("bare comment = %q, want %q", r.Comment, `a\_b`)
	}
}

// TestControlCharsRefusedRawAcceptedEscaped1628 is section 1.3 and behaviour
// 7: a raw control character in a value refuses the export in every section;
// an escaped one is data, and an export with scripts (source="...\r\n...")
// must be accepted.
func TestControlCharsRefusedRawAcceptedEscaped1628(t *testing.T) {
	refused := []struct{ name, text string }{
		{"filter comment, CR", "/ip firewall filter\nadd chain=input comment=\"a\rb\"\n"},
		{"filter comment, NUL", "/ip firewall filter\nadd chain=input comment=\"a\x00b\"\n"},
		{"filter comment, tab", "/ip firewall filter\nadd chain=input comment=\"a\tb\"\n"},
		{"script source, 0x01", "/system script\nadd name=s source=\"a\x01b\"\n"},
		{"nat comment, DEL", "/ip firewall nat\nadd chain=srcnat comment=\"a\x7fb\"\n"},
		{"wrapped value", "/ip firewall filter\nadd chain=input comment=\"a\\\n    b\rc\"\n"},
	}
	for _, tc := range refused {
		_, err := Parse(tc.text)
		var cc *ControlCharError
		if !errors.As(err, &cc) {
			t.Errorf("%s: Parse error = %v, want a *ControlCharError (passes today)", tc.name, err)
		}
	}

	// A filter rule whose comment holds \n and \0A: accepted, and the
	// comment is the decoded text.
	for _, raw := range []string{`line1\nline2`, `line1\0Aline2`} {
		r := rule1628(t, `add chain=input comment="`+raw+`"`)
		if r.Comment != "line1\nline2" {
			t.Errorf("comment=%q read as %q, want %q", raw, r.Comment, "line1\nline2")
		}
	}

	// A script's source is full of escaped \r\n; the whole export parses.
	script := "/system script\nadd name=s source=\":put 1\\r\\n:put 2\\r\\n\"\n"
	if _, err := Parse(script); err != nil {
		t.Errorf("an escaped \\r\\n in a script source: Parse = error %v, want success", err)
	}
}

// TestRewrittenRuleKeepsEveryWord1628 is section 1.4 and behaviour 6: a word
// that is not key=value, such as `!connection-bytes` in an /export verbose,
// survives a render, in its place.
func TestRewrittenRuleKeepsEveryWord1628(t *testing.T) {
	cases := []struct{ name, line, want string }{
		{
			"bang word between attributes",
			`add action=accept chain=forward !connection-bytes comment=x`,
			`add action=accept chain=forward !connection-bytes comment=x log=yes log-prefix="D|t|"`,
		},
		{
			"several bang words and a wrapped line",
			"add action=drop chain=input !connection-bytes !connection-limit \\\n    disabled=no",
			`add action=drop chain=input !connection-bytes !connection-limit disabled=no log=yes log-prefix="D|t|"`,
		},
		{
			"log and log-prefix replaced in place, the bang word kept",
			`add action=drop chain=input !connection-bytes log=no log-prefix=old comment=x`,
			`add action=drop chain=input !connection-bytes log=yes log-prefix="D|t|" comment=x`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ex, err := Parse("/ip firewall filter\n" + tc.line + "\n")
			if err != nil {
				t.Fatal(err)
			}
			got, changed := ex.Render([]int{0}, func(Rule) string { return "D|t|" })
			if changed != 1 {
				t.Fatalf("changed = %d", changed)
			}
			if want := "/ip firewall filter\n" + tc.want + "\n"; got != want {
				t.Errorf("rendered:\n got  %q\n want %q", got, want)
			}
			after, err := Parse(got)
			if err != nil {
				t.Fatal(err)
			}
			if !LoggingOnlyDiff(ex, after) {
				t.Error("LoggingOnlyDiff = false for a render that kept every word")
			}
		})
	}
}

// TestLoggingOnlyDiffSeesAWordLostAddedOrChanged1628: a word that is not
// key=value counts like any other (behaviour 6).
func TestLoggingOnlyDiffSeesAWordLostAddedOrChanged1628(t *testing.T) {
	parse := func(line string) *Export {
		t.Helper()
		ex, err := Parse("/ip firewall filter\n" + line + "\n")
		if err != nil {
			t.Fatal(err)
		}
		return ex
	}
	const base = `add action=accept chain=forward !connection-bytes comment=x`
	if !LoggingOnlyDiff(parse(base), parse(base+` log=yes log-prefix="D|t|"`)) {
		t.Error("LoggingOnlyDiff = false for a rule that only gained logging")
	}
	cases := []struct{ name, after string }{
		{"word lost", `add action=accept chain=forward comment=x log=yes`},
		{"word changed", `add action=accept chain=forward !connection-limit comment=x log=yes`},
		{"word added", `add action=accept chain=forward !connection-bytes !connection-limit comment=x log=yes`},
		{"word moved", `add action=accept chain=forward comment=x !connection-bytes log=yes`},
	}
	for _, tc := range cases {
		if LoggingOnlyDiff(parse(base), parse(tc.after)) {
			t.Errorf("%s: LoggingOnlyDiff = true, want false", tc.name)
		}
	}
	// And a lost word where the only other difference is logging.
	if LoggingOnlyDiff(parse(`add action=accept chain=forward !connection-bytes`), parse(`add action=accept chain=forward`)) {
		t.Error("a bare word dropped with nothing else changed: LoggingOnlyDiff = true, want false")
	}
}

// TestRenderUnwrappedUnchanged1628: an unwrapped export renders exactly as
// before -- words separated by one blank, quoting kept, everything outside
// the rule copied (passes today).
func TestRenderUnwrappedUnchanged1628(t *testing.T) {
	in := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/interface list\nadd name=LAN\n" +
		"/ip firewall filter\n" +
		"add   action=drop   chain=forward comment=\"a  b\" log=yes log-prefix=\"D|old|\"\n" +
		"add action=accept chain=input\n"
	want := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n" +
		"/interface list\nadd name=LAN\n" +
		"/ip firewall filter\n" +
		"add action=drop chain=forward comment=\"a  b\" log=yes log-prefix=\"D|new|\"\n" +
		"add action=accept chain=input\n"
	ex, err := Parse(in)
	if err != nil {
		t.Fatal(err)
	}
	got, changed := ex.Render([]int{0}, func(Rule) string { return "D|new|" })
	if changed != 1 || got != want {
		t.Errorf("changed = %d, rendered:\n got  %q\n want %q", changed, got, want)
	}
}

// TestQuoteWritesNonPrintableBytesAsHex1628 is section 1.6: every byte
// outside 0x20-0x7E is written as a backslash and two upper-case hex digits
// of its UTF-8 bytes; the three escapes stay.
func TestQuoteWritesNonPrintableBytesAsHex1628(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"caf\u00e9", `"caf\C3\A9"`},
		{"\u65e5", `"\E6\97\A5"`},
		{"\u20ac", `"\E2\82\AC"`},
		{"a\nb", `"a\0Ab"`},
		{"a\tb", `"a\09b"`},
		{"\x7f", `"\7F"`},
		{"\x00", `"\00"`},
		{"\xff", `"\FF"`},
		{`say "hi" $x \ caf` + "\u00e9", `"say \"hi\" \$x \\ caf\C3\A9"`},
		{"plain ~ !", `"plain ~ !"`}, // 0x7E and 0x20 stay as they are (passes today)
		{"", `""`},
	} {
		if got := Quote(tc.in); got != tc.want {
			t.Errorf("Quote(%q) = %s, want %s", tc.in, got, tc.want)
		}
	}
}

// TestQuoteRoundTripEveryByte1628: reading back what Quote wrote gives the
// same string, for every single byte value and for mixed strings -- through
// the decoder itself and through Parse (which must also accept the escaped
// control characters).
func TestQuoteRoundTripEveryByte1628(t *testing.T) {
	var cases []string
	for b := 0; b < 256; b++ {
		cases = append(cases, string([]byte{byte(b)}))
	}
	cases = append(cases,
		"caf\u00e9", "\u65e5\u672c\u8a9e", "a\x00b", "\x00\x01\x02\x1f\x7f\x80\xff",
		`say "hi" $x \ caf`+"\u00e9", "tab\tnew\nline\rret", "\u2028\u2029", "\x85",
		"C3A9 \\C3 \\\\C3", "ends in backslash \\", "$[/user print]")
	for _, s := range cases {
		q := Quote(s)
		if got := unquote(q); got != s {
			t.Errorf("unquote(Quote(%q)) = %q", s, got)
		}
		ex, err := Parse("/ip firewall filter\nadd chain=forward comment=" + q + "\n")
		switch {
		case err != nil:
			t.Errorf("Parse of comment=%s (from %q) = error %v", q, s, err)
		case len(ex.FilterRules) != 1 || ex.FilterRules[0].Comment != s:
			t.Errorf("Parse of comment=%s gave %+v, want the comment %q", q, ex.FilterRules, s)
		}
		for i := 0; i < len(q); i++ {
			if c := q[i]; c < 0x20 || c > 0x7e {
				t.Errorf("Quote(%q) = %q still holds the byte 0x%02X", s, q, c)
				break
			}
		}
	}
}
