// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"go.yaml.in/yaml/v4"
)

// Change is one thing Carry forward did to a config text, for the
// editor's Problems rail to list (#1347).
//
//apitype:export ConfigChange
type Change struct {
	// Kind is "header" (the four header lines added or brought up to
	// date), "removed" (a key this build no longer reads was dropped),
	// "renamed" (a key was given its new name, value unchanged) or
	// "moved" (a top-level section was moved into its place in the
	// layout). The API adds "snapshot" for the copy it keeps of the text
	// before the rewrite (internal/api/configeditor.go).
	Kind string `json:"kind"`
	Key  string `json:"key"`
	// To is the new name of a renamed key; empty otherwise.
	To string `json:"to"`
	// Line is the 1-based line in the text Carry forward was given, 0
	// when the change is not about one line (the header).
	Line int `json:"line"`
	// LineIn says which text Line is in: "before" (the text Carry forward
	// was given) or "after" (the text it returned). Empty when Line is 0.
	// Every line Carry forward reports today is in the text it was given.
	LineIn string `json:"lineIn"`
	Note   string `json:"note"`
}

// layoutSections is layout 1 (owner, 2026-09-25): every top-level key in
// the order deploy/config.example.yaml lays it out, grouped into its
// three sections. TestExampleConfigIsInTheLayout holds the example to
// this table and TestLayoutCoversEveryTopLevelKey holds the table to
// Config, so neither can gain a key the other lacks.
var layoutSections = []struct {
	Name   string
	Banner string
	Keys   []string
}{
	{
		Name: "the settings that must be set",
		Banner: rulerLine + "\n" +
			"#  REQUIRED -- set these for your install\n" +
			rulerLine + "\n" +
			"# MikroView starts with no config at all; the one thing it cannot guess\n" +
			"# is which router is which, so name yours under devices: below.\n" +
			"# Behind a reverse proxy only, also set listen.trustedProxies (in the\n" +
			"# defaults section at the bottom).",
		Keys: []string{"devices"},
	},
	{
		Name: "optional features",
		Banner: rulerLine + "\n" +
			"#  OPTIONAL FEATURES -- uncomment a block to use it\n" +
			rulerLine,
		Keys: []string{
			"ui", "geoip", "reputation", "history", "backup", "blocklist", "netClass", "networks", "oui",
			"ruleNames", "hostNames", "publicUrl", "notify", "oidc", "postgres",
		},
	},
	{
		Name: "the defaults",
		Banner: rulerLine + "\n" +
			rulerLine + "\n" +
			"# ==                                                                  ==\n" +
			"# ==  DEFAULTS -- ONLY UNCOMMENT A SETTING BELOW TO CHANGE IT         ==\n" +
			"# ==                                                                  ==\n" +
			"# ==  Everything from here down restates a built-in default. The live ==\n" +
			"# ==  listen: and store: blocks do too: leaving them as they are, or  ==\n" +
			"# ==  deleting them, changes nothing.                                 ==\n" +
			"# ==                                                                  ==\n" +
			rulerLine + "\n" +
			rulerLine,
		Keys: []string{
			"listen", "store", "watchlist", "log", "flags", "deviceMac", "deviceRegistry", "engine",
			"snapshot", "droplist", "prefs", "entities", "coverage", "hosts", "seen", "baseline",
			"audit", "setup", "auth", "tls",
		},
	},
}

// rulerLine opens every banner the layout draws. Carry forward treats a
// comment paragraph starting with exactly this line as layout, not as
// the operator's own words, and redraws it: that is how an earlier
// layout's banners (and the pre-#1347 "HEADER -- DO NOT DELETE" block)
// are replaced rather than duplicated.
const rulerLine = "# ======================================================================"

// commentedKeyPattern matches a commented-out top-level key -- "# oidc:"
// or "#oidc:" -- and not an indented one ("#   smtp:"), which belongs to
// the block above it.
var commentedKeyPattern = regexp.MustCompile(`^#\s?([a-zA-Z][a-zA-Z0-9]*):(\s|$)`)

// layoutPosition is where a top-level key goes: its section, and its
// place within the section. A key the layout does not know (a typo,
// which ValidateText reports) goes after everything else.
func layoutPosition(key string) (section, index int) {
	for s, sec := range layoutSections {
		for i, k := range sec.Keys {
			if k == key {
				return s, i
			}
		}
	}
	return len(layoutSections), 0
}

// CarryForward rewrites a config text for this build (#1347): keys a
// release removed are dropped, renamed ones get their new name, every
// top-level section moves into its place in layout 1 under the layout's
// banners, and the four header lines are written for CurrentSchema and
// writtenBy (the running release, "v0.6.1"). Every value, comment and
// blank line of the operator's own is kept; what changed is listed, and
// the problems are ValidateText's verdict on the result.
//
// It works on the text, not on a re-encoding of parsed YAML: the yaml package can
// re-emit a document, but it moves comments between nodes and loses
// blank lines, and "keeps the operator's comments" has to mean all of
// them, where they were. The parser is used only to find where each key
// sits. A section is the key's lines plus the comment lines directly
// above it; a commented-out section ("# oidc:" and the lines under it)
// is a section too, so an example-derived file keeps its commented
// blocks with the features they describe.
//
// Text that does not parse, or whose top level is not a block of
// "key: value" lines, is returned unchanged with the problems saying
// why: rearranging a file whose structure cannot be read would be
// guessing.
func CarryForward(text, writtenBy string) (string, []Change, []TextProblem) {
	out, changes, own := rewriteForward(text, writtenBy)
	return out, changes, append(own, ValidateText(out)...)
}

// rewriteForward is CarryForward without the check of the result: the
// problems are only the ones the rewrite itself met, on the lines of the
// text it was given.
func rewriteForward(text, writtenBy string) (string, []Change, []TextProblem) {
	// A byte-order mark at the very start carries no meaning in UTF-8 and
	// the YAML reader skips it, so it is dropped (#1659); kept, it would
	// end up after the header the rewrite puts above it. A refusal hands
	// back the text as given.
	given := text
	text = strings.TrimPrefix(text, "\ufeff")
	if p := otherLineBreaks(text); len(p) > 0 {
		return given, nil, p
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		return given, nil, nil
	}
	if root := documentRoot(&doc); root != nil && (root.Kind != yaml.MappingNode || root.Style&yaml.FlowStyle != 0) {
		return given, nil, []TextProblem{{
			Line: root.Line, Severity: TextFatal,
			Message: "Carry forward needs the file's top level to be settings, one per line (key: value) -- nothing was changed",
		}}
	}

	lines := splitLines(text)
	if bad, ok := positionsAgree(&doc, lines); !ok {
		return given, nil, []TextProblem{misreadProblem(bad)}
	}
	origLine := make([]int, len(lines))
	for i := range origLine {
		origLine[i] = i + 1
	}
	inValue0, keep0, valueEnd := valueLines(documentRoot(&doc), lines)
	if !strings.HasSuffix(text, "\n") {
		stripFinalChomping(documentRoot(&doc), lines, valueEnd)
	}

	var changes []Change
	var stuck []TextProblem
	if old, ok := ParseHeader(text); ok {
		if old.Schema != CurrentSchema || old.WrittenBy != "v"+strings.TrimPrefix(writtenBy, "v") || old.Layout != CurrentLayout {
			changes = append(changes, Change{Kind: "header", Note: fmt.Sprintf(
				"header brought up to date: schema %d -> %d, written by %s -> %s, layout %d -> %d",
				old.Schema, CurrentSchema, old.WrittenBy, "v"+strings.TrimPrefix(writtenBy, "v"), old.Layout, CurrentLayout)})
		}
	} else {
		changes = append(changes, Change{Kind: "header", Note: fmt.Sprintf(
			"added the four header lines: schema %d, written by %s, layout %d", CurrentSchema, "v"+strings.TrimPrefix(writtenBy, "v"), CurrentLayout)})
	}

	// Removed and renamed keys, found by path anywhere in the tree.
	drop := map[int]bool{}
	owners := nodeLineOwners(&doc)
	var visit func(n *yaml.Node, prefix string)
	visit = func(n *yaml.Node, prefix string) {
		if n.Kind != yaml.MappingNode {
			return
		}
		for i := 0; i+1 < len(n.Content); i += 2 {
			k, v := n.Content[i], n.Content[i+1]
			path := k.Value
			if prefix != "" {
				path = prefix + "." + k.Value
			}
			removed, ok := removedOrRenamedKeys[path]
			if !ok {
				visit(v, path)
				continue
			}
			first, last := k.Line, maxNodeLine(v, k.Line, valueEnd)
			if n.Style&yaml.FlowStyle != 0 || sharesLines(owners, first, last, k, v) {
				stuck = append(stuck, TextProblem{Line: k.Line, Key: path, Severity: TextFatal, Message: fmt.Sprintf(
					"%s shares its line with other settings, so Carry forward left it for you to take out by hand: it was removed in %s: %s",
					path, removed.Version, removed.Why)})
				continue
			}
			if to := removed.RenamedTo; to != "" && parentPath(to) == prefix && renameKeyInPlace(lines, k, lastPathPart(to)) {
				changes = append(changes, Change{Kind: "renamed", Key: path, To: to, Line: k.Line, LineIn: "before", Note: fmt.Sprintf(
					"renamed in %s: %s", removed.Version, removed.Why)})
				continue
			}
			for l := first; l <= last; l++ {
				drop[l-1] = true
			}
			changes = append(changes, Change{Kind: "removed", Key: path, To: removed.RenamedTo, Line: k.Line, LineIn: "before", Note: fmt.Sprintf(
				"removed in %s: %s", removed.Version, removed.Why)})
		}
	}
	if root := documentRoot(&doc); root != nil {
		visit(root, "")
	}
	// A blank line after a removed key belongs to no value, but once the
	// key's lines go it would follow a |+ or >+ block directly and join
	// that value (#1658), so it goes with them.
	lastKept := -1
	for i := 0; i < len(lines); i++ {
		if !drop[i] {
			lastKept = i
			continue
		}
		if lastKept < 0 || !keep0[lastKept] {
			continue
		}
		for i+1 < len(lines) && (drop[i+1] || strings.TrimSpace(lines[i+1]) == "" && !inValue0[i+1]) {
			i++
			drop[i] = true
		}
	}
	if len(drop) > 0 {
		var kept []string
		var keptOrig []int
		for i, l := range lines {
			if !drop[i] {
				kept = append(kept, l)
				keptOrig = append(keptOrig, origLine[i])
			}
		}
		lines, origLine = kept, keptOrig
	}

	// Where each top-level section starts, live or commented out.
	var doc2 yaml.Node
	if err := yaml.Unmarshal([]byte(joinLines(lines)), &doc2); err != nil {
		return given, nil, []TextProblem{{Severity: TextFatal,
			Message: "Carry forward could not read the file back after removing old keys (" + err.Error() + ") -- nothing was changed"}}
	}
	if bad, ok := positionsAgree(&doc2, lines); !ok {
		if bad >= 1 && bad <= len(origLine) {
			bad = origLine[bad-1]
		} else {
			bad = 0
		}
		return given, nil, []TextProblem{misreadProblem(bad)}
	}
	inValue, keep, _ := valueLines(documentRoot(&doc2), lines)
	topLevel := map[string]bool{}
	for _, sec := range layoutSections {
		for _, k := range sec.Keys {
			topLevel[k] = true
		}
	}
	anchorKey := map[int]string{}
	if root := documentRoot(&doc2); root != nil {
		for i := 0; i+1 < len(root.Content); i += 2 {
			anchorKey[root.Content[i].Line-1] = root.Content[i].Value
		}
	}
	for i, l := range lines {
		if _, live := anchorKey[i]; live {
			continue
		}
		if m := commentedKeyPattern.FindStringSubmatch(l); m != nil && topLevel[m[1]] && nextCodeLineIsTopLevel(lines, i) {
			anchorKey[i] = m[1]
		}
	}

	// Layout lines to redraw rather than keep: the header, and every
	// comment paragraph that opens with the ruler.
	chrome := map[int]bool{}
	if start, end, _, ok := headerSpan(lines); ok {
		for i := start; i < end; i++ {
			chrome[i] = true
		}
	}
	for i := 0; i < len(lines); i++ {
		if lines[i] != rulerLine {
			continue
		}
		for ; i < len(lines) && isTopComment(lines[i]); i++ {
			if _, anchor := anchorKey[i]; anchor {
				break
			}
			chrome[i] = true
		}
	}

	// Sections: each anchor plus the comment lines directly above it,
	// through to where the next section starts. An anchor whose comment
	// lines run straight up into the section above (no blank line
	// between, as "# ruleNames:" and "# hostNames:" share one commented
	// block) stays part of that section rather than splitting it.
	type section struct {
		key    string
		start  int
		lines  []textLine
		origAt int
	}
	at := func(l int) textLine { return textLine{s: lines[l], inValue: inValue[l], keep: keep[l]} }
	var anchors []int
	for i := range anchorKey {
		anchors = append(anchors, i)
	}
	sort.Ints(anchors)
	var sections []section
	for _, a := range anchors {
		start := a
		merged := false
		for start > 0 && isTopComment(lines[start-1]) && !chrome[start-1] {
			if _, anchor := anchorKey[start-1]; anchor {
				merged = true
				break
			}
			start--
		}
		if merged {
			// The anchor above was handled first (anchors are in line
			// order), so its section is the last one appended.
			continue
		}
		sections = append(sections, section{key: anchorKey[a], start: start, origAt: origLine[a]})
	}
	end := len(lines)
	for i := len(sections) - 1; i >= 0; i-- {
		for l := sections[i].start; l < end; l++ {
			if !chrome[l] {
				sections[i].lines = append(sections[i].lines, at(l))
			}
		}
		end = sections[i].start
	}
	var preamble []textLine
	for l := 0; l < end; l++ {
		if !chrome[l] {
			preamble = append(preamble, at(l))
		}
	}

	// Order by the layout, keeping the file's own order among sections
	// that share a place (a live block and a commented copy of it).
	order := make([]int, len(sections))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool {
		sa, ia := layoutPosition(sections[order[a]].key)
		sb, ib := layoutPosition(sections[order[b]].key)
		if sa != sb {
			return sa < sb
		}
		return ia < ib
	})
	rank := make([]int, len(sections))
	for pos, i := range order {
		rank[i] = pos
	}
	stay := longestIncreasing(rank)
	for i, s := range sections {
		if stay[i] {
			continue
		}
		sec, _ := layoutPosition(s.key)
		where := "after the layout's sections (MikroView does not know this key)"
		if sec < len(layoutSections) {
			where = "into " + layoutSections[sec].Name
		}
		changes = append(changes, Change{Kind: "moved", Key: s.key, Line: s.origAt, LineIn: "before", Note: "moved " + where})
	}

	var out []textLine
	layout := func(text string) {
		for _, l := range splitLines(text) {
			out = append(out, textLine{s: l})
		}
		out = append(out, textLine{})
	}
	layout(HeaderLines(Header{Schema: CurrentSchema, WrittenBy: writtenBy, Layout: CurrentLayout}))
	if body := trimBlank(preamble); len(body) > 0 {
		out = append(out, body...)
		out = append(out, textLine{})
	}
	next := 0
	for s := range layoutSections {
		layout(layoutSections[s].Banner)
		for ; next < len(order); next++ {
			if sec, _ := layoutPosition(sections[order[next]].key); sec != s {
				break
			}
			out = append(out, trimBlank(sections[order[next]].lines)...)
			out = append(out, textLine{})
		}
	}
	for ; next < len(order); next++ {
		out = append(out, trimBlank(sections[order[next]].lines)...)
		out = append(out, textLine{})
	}
	var kept []string
	for _, l := range collapseBlankRuns(trimBlank(out)) {
		kept = append(kept, l.s)
	}
	result := joinLines(kept)

	sort.SliceStable(changes, func(a, b int) bool { return changes[a].Line < changes[b].Line })
	return result, changes, stuck
}

// placeByKey moves each problem about a setting to the line that setting
// is on in text, where the rewrite may have put it somewhere else.
func placeByKey(problems []TextProblem, text string) []TextProblem {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		return problems
	}
	lines := keyLines(&doc)
	for i, p := range problems {
		if l, ok := lines[p.Key]; ok {
			problems[i].Line = l
		}
	}
	return problems
}

// documentRoot is the top-level node of doc, nil for an empty document.
func documentRoot(doc *yaml.Node) *yaml.Node {
	if doc.Kind == yaml.DocumentNode && len(doc.Content) > 0 {
		return doc.Content[0]
	}
	return nil
}

// maxNodeLine is the last line n's text reaches, at least min: the last
// line any node under it starts on, or a scalar's last line by end
// (valueLines), whichever is later (#1658).
func maxNodeLine(n *yaml.Node, min int, end map[*yaml.Node]int) int {
	m := min
	if n.Line > m {
		m = n.Line
	}
	if e := end[n]; e > m {
		m = e
	}
	for _, c := range n.Content {
		m = maxNodeLine(c, m, end)
	}
	return m
}

// stripFinalChomping marks strip (-) the | or > block whose text runs to
// the last line of lines, when that line is not blank and the text has
// no final line break (#1658). With no break after its last line, keep,
// clip and strip read the same value; the rewrite ends every line with a
// break, which keep or clip would take into the value, and strip does not.
func stripFinalChomping(root *yaml.Node, lines []string, end map[*yaml.Node]int) {
	if root == nil || len(lines) == 0 || strings.TrimSpace(lines[len(lines)-1]) == "" {
		return
	}
	var walk func(n *yaml.Node)
	walk = func(n *yaml.Node) {
		for _, c := range n.Content {
			walk(c)
		}
		if n.Kind != yaml.ScalarNode || n.Style&(yaml.LiteralStyle|yaml.FoldedStyle) == 0 || end[n] != len(lines) {
			return
		}
		r := []rune(lines[n.Line-1])
		c := n.Column - 1
		for ; c >= 0 && c < len(r) && r[c] != '|' && r[c] != '>'; c++ {
		}
		if c < 0 || c >= len(r) {
			return
		}
	indicators:
		for h := c + 1; h < len(r); h++ {
			switch {
			case r[h] == '-':
				return
			case r[h] == '+':
				r[h] = '-'
				lines[n.Line-1] = string(r)
				return
			case r[h] < '0' || r[h] > '9':
				break indicators
			}
		}
		lines[n.Line-1] = string(r[:c+1]) + "-" + string(r[c+1:])
	}
	walk(root)
}

// nodeLineOwners maps each line to the scalars (keys and values) that
// start on it. Mappings and lists are left out: one starts on the line
// of its own first entry, so counting it would make every first key look
// as though it shared its line with its parent.
func nodeLineOwners(doc *yaml.Node) map[int][]*yaml.Node {
	out := map[int][]*yaml.Node{}
	var walk func(n *yaml.Node)
	walk = func(n *yaml.Node) {
		if n.Kind == yaml.ScalarNode || n.Kind == yaml.AliasNode {
			out[n.Line] = append(out[n.Line], n)
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(doc)
	return out
}

// sharesLines reports whether any node outside the key k and its value v
// starts on a line from first to last -- the case where deleting those
// lines would take another setting with them.
func sharesLines(owners map[int][]*yaml.Node, first, last int, k, v *yaml.Node) bool {
	inside := map[*yaml.Node]bool{k: true}
	var mark func(n *yaml.Node)
	mark = func(n *yaml.Node) {
		inside[n] = true
		for _, c := range n.Content {
			mark(c)
		}
	}
	mark(v)
	for l := first; l <= last; l++ {
		for _, n := range owners[l] {
			if !inside[n] {
				return true
			}
		}
	}
	return false
}

// renameKeyInPlace swaps key k's name for name on its own line, leaving
// the value and any comment on that line as they were. False when the
// text at k's position is not the plain key it should be.
func renameKeyInPlace(lines []string, k *yaml.Node, name string) bool {
	l, c := k.Line-1, k.Column-1
	if l < 0 || l >= len(lines) || k.Style != 0 {
		return false
	}
	row := []rune(lines[l])
	if c < 0 || c+len([]rune(k.Value)) > len(row) || string(row[c:c+len([]rune(k.Value))]) != k.Value {
		return false
	}
	lines[l] = string(row[:c]) + name + string(row[c+len([]rune(k.Value)):])
	return true
}

func parentPath(path string) string {
	if i := strings.LastIndex(path, "."); i >= 0 {
		return path[:i]
	}
	return ""
}

func lastPathPart(path string) string {
	return path[strings.LastIndex(path, ".")+1:]
}

// isTopComment reports whether line is a comment starting in column 0.
func isTopComment(line string) bool { return strings.HasPrefix(line, "#") }

// nextCodeLineIsTopLevel reports whether the first line after i that is
// neither blank nor a comment starts in column 0 (or there is none) --
// that is, whether a commented-out key at i sits between top-level
// sections rather than in the middle of a live one, where moving it
// would take the live section's remaining lines with it.
func nextCodeLineIsTopLevel(lines []string, i int) bool {
	for _, l := range lines[i+1:] {
		t := strings.TrimSpace(l)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		// A list entry may sit in column 0 under its key ("devices:"
		// then "- id: ..."), and belongs to the section above.
		return !strings.HasPrefix(l, " ") && !strings.HasPrefix(l, "\t") && !strings.HasPrefix(l, "-")
	}
	return true
}

// textLine is one line of the rewrite, with what the YAML reader says
// about it (#1626). inValue: the line is part of a value that runs over
// several lines (a | or > block, or a quoted or plain value folded onto
// more lines), so it is kept exactly, blank or not. keep: the line is
// part of a |+ or >+ block, whose value would take in any blank line
// written after it.
type textLine struct {
	s       string
	inValue bool
	keep    bool
}

func (l textLine) blank() bool { return strings.TrimSpace(l.s) == "" }

// trimBlank drops leading and trailing blank lines that are not part of
// a value.
func trimBlank(lines []textLine) []textLine {
	for len(lines) > 0 && lines[0].blank() && !lines[0].inValue {
		lines = lines[1:]
	}
	for len(lines) > 0 && lines[len(lines)-1].blank() && !lines[len(lines)-1].inValue {
		lines = lines[:len(lines)-1]
	}
	return lines
}

// collapseBlankRuns turns every run of blank lines between settings into
// one, so a banner or key taken out does not leave a gap behind it.
// Blank lines inside a value stay as written, and no blank line is put
// after a |+ or >+ block, where it would become part of the value.
func collapseBlankRuns(lines []textLine) []textLine {
	var out []textLine
	for _, l := range lines {
		if l.blank() && !l.inValue && len(out) > 0 && (out[len(out)-1].blank() || out[len(out)-1].keep) {
			continue
		}
		out = append(out, l)
	}
	return out
}

// otherLineBreaks reports each line of text holding a character the YAML
// reader takes as a line break but splitLines does not (#1629): U+0085,
// U+2028, U+2029, or a carriage return not followed by a line feed. The
// reader then numbers lines differently from the text Carry forward
// rearranges, and inside a quoted value the character is part of the
// value, not a break, so no single numbering is right for both: such a
// file is refused rather than rewritten on a guess.
func otherLineBreaks(text string) []TextProblem {
	var out []TextProblem
	line, reported := 1, 0
	rs := []rune(text)
	for i, r := range rs {
		name := ""
		switch {
		case r == '\n':
			line++
		case r == '\r' && (i+1 == len(rs) || rs[i+1] != '\n'):
			name = "U+000D (a carriage return on its own)"
		case r == '\u0085':
			name = "U+0085 (next line)"
		case r == '\u2028':
			name = "U+2028 (line separator)"
		case r == '\u2029':
			name = "U+2029 (paragraph separator)"
		}
		if name == "" || reported == line {
			continue
		}
		reported = line
		hint := ""
		if r != '\r' {
			hint = fmt.Sprintf(" If the character belongs in a value, put the value in double quotes and write it as \\u%04X instead.", r)
		}
		out = append(out, TextProblem{Line: line, Severity: TextFatal, Message: fmt.Sprintf(
			"Line %d holds an unusual line-break character, %s, so Carry forward cannot safely rearrange this file -- nothing was changed. Delete or retype that character, then carry forward again.%s",
			line, name, hint)})
	}
	return out
}

// positionsAgree checks the YAML reader's positions against lines before
// any of them is used as an index (#1629): every node must start on a
// line lines has, and every plain top-level key must stand at its column
// as written. bad is the reader's line where they first disagree.
func positionsAgree(doc *yaml.Node, lines []string) (bad int, ok bool) {
	root := documentRoot(doc)
	if root == nil {
		// No settings (an empty, blank or comment-only file): the reader
		// gave no positions, so there are none to disagree with.
		return 0, true
	}
	bad = -1
	var walk func(n *yaml.Node)
	walk = func(n *yaml.Node) {
		if bad < 0 && (n.Line < 1 || n.Line > len(lines)) {
			bad = n.Line
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(root)
	if bad >= 0 {
		return bad, false
	}
	if root.Kind != yaml.MappingNode {
		return 0, true
	}
	for i := 0; i < len(root.Content); i += 2 {
		k := root.Content[i]
		if k.Kind != yaml.ScalarNode || k.Style != 0 || k.Anchor != "" {
			continue
		}
		row := lines[k.Line-1]
		if k.Line == 1 {
			row = strings.TrimPrefix(row, "\ufeff")
		}
		r := []rune(row)
		if c := k.Column - 1; c < 0 || c > len(r) || !strings.HasPrefix(string(r[c:]), k.Value) {
			return k.Line, false
		}
	}
	return 0, true
}

func misreadProblem(line int) TextProblem {
	where := "the file"
	if line > 0 {
		where = fmt.Sprintf("line %d", line)
	}
	return TextProblem{Line: line, Severity: TextFatal, Message: "Carry forward could not work out where the settings on " + where +
		" are, so nothing was changed: it would rather leave the file as it is than guess"}
}

// valueLines marks, by index into lines, the lines of every value that
// runs over more than one line, using where the YAML reader says each
// value starts and where the next node starts (#1626). inValue holds the
// lines after a value's first; keep holds every line of a |+ or >+
// block. The reader gives no end position, so a value's last line is
// worked out inside that span: for a | or > block, the last line
// indented deeper than the mapping or list holding it, then for keep
// chomping the blank lines after it; for a quoted value, the line of its
// closing quote; for a plain value, the last line that is not blank or
// a comment. Where that cannot be told, the whole span is marked: a blank
// line kept that could have gone is harmless, one taken out of a value
// changes it. end holds each scalar's last line, which is also how far a
// removed key's value reaches (#1658).
func valueLines(root *yaml.Node, lines []string) (inValue, keep map[int]bool, end map[*yaml.Node]int) {
	inValue, keep, end = map[int]bool{}, map[int]bool{}, map[*yaml.Node]int{}
	if root == nil {
		return inValue, keep, end
	}
	type pos struct{ line, col int }
	var starts []pos
	var collect func(n *yaml.Node)
	collect = func(n *yaml.Node) {
		starts = append(starts, pos{n.Line, n.Column})
		for _, c := range n.Content {
			collect(c)
		}
	}
	collect(root)
	sort.Slice(starts, func(a, b int) bool {
		if starts[a].line != starts[b].line {
			return starts[a].line < starts[b].line
		}
		return starts[a].col < starts[b].col
	})
	blank := func(l int) bool { return strings.TrimSpace(lines[l-1]) == "" }
	var walk func(n, parent *yaml.Node)
	walk = func(n, parent *yaml.Node) {
		for _, c := range n.Content {
			walk(c, n)
		}
		if n.Kind != yaml.ScalarNode || parent == nil {
			return
		}
		// limit is the line the next node starts on; the value ends before it.
		limit := len(lines) + 1
		if i := sort.Search(len(starts), func(i int) bool {
			p := starts[i]
			return p.line > n.Line || p.line == n.Line && p.col > n.Column
		}); i < len(starts) && starts[i].line < limit {
			limit = starts[i].line
		}
		lastNonBlank := n.Line
		for l := n.Line + 1; l < limit; l++ {
			if !blank(l) {
				lastNonBlank = l
			}
		}
		last := lastNonBlank
		isKeep := false
		switch {
		case n.Style&(yaml.LiteralStyle|yaml.FoldedStyle) != 0:
			// Content is indented deeper than the collection holding the
			// block; a list's entries may sit one column further in.
			threshold := parent.Column - 1
			if parent.Kind == yaml.SequenceNode {
				threshold--
			}
			last = n.Line
			for l := n.Line + 1; l < limit; l++ {
				if !blank(l) && len(lines[l-1])-len(strings.TrimLeft(lines[l-1], " ")) > threshold {
					last = l
				}
			}
			chomp, found := blockChomping(lines[n.Line-1], n.Column)
			isKeep = chomp == '+' || !found
			if isKeep {
				for last+1 < limit && blank(last+1) {
					last++
				}
			}
		case n.Style&(yaml.DoubleQuotedStyle|yaml.SingleQuotedStyle) != 0:
			if l, ok := closingQuoteLine(lines, n.Line, n.Column); ok && l < limit {
				last = l
			}
		default:
			last = n.Line
			for l := n.Line + 1; l < limit; l++ {
				if t := strings.TrimSpace(lines[l-1]); t != "" && !strings.HasPrefix(t, "#") {
					last = l
				}
			}
		}
		end[n] = last
		for l := n.Line + 1; l <= last; l++ {
			inValue[l-1] = true
		}
		if isKeep {
			for l := n.Line; l <= last; l++ {
				keep[l-1] = true
			}
		}
	}
	walk(root, nil)
	return inValue, keep, end
}

// blockChomping reads the chomping indicator of the block scalar whose
// header is on row at or after the reader's column: '+', '-' or 0 for
// none (clip). found is false when no | or > is there to read.
func blockChomping(row string, column int) (chomp rune, found bool) {
	r := []rune(row)
	for c := column - 1; c >= 0 && c < len(r); c++ {
		if r[c] != '|' && r[c] != '>' {
			continue
		}
		for _, h := range r[c+1:] {
			switch {
			case h == '+' || h == '-':
				return h, true
			case h < '0' || h > '9':
				return 0, true
			}
		}
		return 0, true
	}
	return 0, false
}

// closingQuoteLine is the line holding the closing quote of the quoted
// value that opens at line, column. ok is false when no quote opens
// there or none closes it.
func closingQuoteLine(lines []string, line, column int) (int, bool) {
	row := []rune(lines[line-1])
	c := column - 1
	if c < 0 || c >= len(row) || (row[c] != '"' && row[c] != '\'') {
		return 0, false
	}
	q := row[c]
	c++
	for l := line; l <= len(lines); l, c = l+1, 0 {
		if l > line {
			row = []rune(lines[l-1])
		}
		for ; c < len(row); c++ {
			switch {
			case q == '"' && row[c] == '\\':
				c++ // the escaped character; at the end of a line, the break
			case q == '\'' && row[c] == '\'' && c+1 < len(row) && row[c+1] == '\'':
				c++
			case row[c] == q:
				return l, true
			}
		}
	}
	return 0, false
}

// longestIncreasing marks the elements of seq on one longest strictly
// increasing subsequence: the sections that can stay where they are
// while the rest move around them, which is the fewest moves to report.
func longestIncreasing(seq []int) []bool {
	n := len(seq)
	length := make([]int, n)
	prev := make([]int, n)
	best := -1
	for i := range seq {
		length[i], prev[i] = 1, -1
		for j := 0; j < i; j++ {
			if seq[j] < seq[i] && length[j]+1 > length[i] {
				length[i], prev[i] = length[j]+1, j
			}
		}
		if best < 0 || length[i] > length[best] {
			best = i
		}
	}
	on := make([]bool, n)
	for i := best; i >= 0; i = prev[i] {
		on[i] = true
	}
	return on
}
