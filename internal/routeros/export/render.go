// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"sort"
	"strings"
)

// LogPrefixFunc gives the log-prefix Render writes on a selected rule, or
// "" to leave the rule's own log-prefix exactly as it is. The production
// implementation (internal/api) answers from routeros.AssignLogPrefixes
// over the whole export (#1529); Render takes it as a parameter rather
// than reaching into that rule, so this package's only use of
// internal/routeros is the quoting rule (see Quote).
type LogPrefixFunc func(r Rule) string

// Render returns e's text with logging switched on for every rule in
// selected (by Index), and how many rules were actually changed -- an
// id with no matching rule is silently skipped, since the caller is
// expected to have validated selected against its own earlier Analyse
// call.
//
// For each selected rule: log is set to yes; log-prefix is set to
// prefixFor(rule) when that is non-empty and differs from the rule's own
// log-prefix, otherwise left exactly as it was, token and quoting
// included. Every other
// attribute's original token text -- including its original quoting --
// is reused verbatim, and every line outside a selected rule's own
// Line..LineEnd range is copied through completely unchanged. That is
// what keeps the result's diff against the input scoped to logging
// attributes: Render never rewrites, reorders or reflows anything it
// was not asked to change.
func (e *Export) Render(selected []int, prefixFor LogPrefixFunc) (annotated string, changed int) {
	want := make(map[int]bool, len(selected))
	for _, id := range selected {
		want[id] = true
	}

	byIndex := make(map[int]Rule, len(e.FilterRules))
	for _, r := range e.FilterRules {
		byIndex[r.Index] = r
	}

	var edited []Rule
	for id := range want {
		if r, ok := byIndex[id]; ok {
			edited = append(edited, r)
		}
	}
	sort.Slice(edited, func(i, j int) bool { return edited[i].Line < edited[j].Line })

	var out []string
	pos := 0 // 0-based index into e.Lines, first line not yet copied
	for _, r := range edited {
		start := r.Line - 1
		out = append(out, e.Lines[pos:start]...)
		out = append(out, r.setLogging(prefixFor(r)))
		pos = r.LineEnd
		changed++
	}
	out = append(out, e.Lines[pos:]...)

	return joinLines(out), changed
}

// setLogging returns r's add line rewritten with log=yes and, when
// prefix is non-empty and differs from r's own log-prefix,
// log-prefix=prefix. An empty prefix, or one equal to what the token
// already says, leaves the log-prefix token as it was. Every other
// attribute is reused from r's original tokens verbatim, in their
// original order; log/log-prefix are appended at the end when r did
// not already carry them.
func (r Rule) setLogging(prefix string) string {
	toks := append([]ruleToken(nil), r.tokens...)
	logSet, prefixSet := false, false
	for i, t := range toks {
		switch t.key {
		case "log":
			toks[i].raw = "yes"
			logSet = true
		case "log-prefix":
			prefixSet = true
			if prefix != "" && unquote(t.raw) != prefix {
				toks[i].raw = Quote(prefix)
			}
		}
	}
	if !logSet {
		toks = append(toks, ruleToken{key: "log", raw: "yes"})
	}
	if !prefixSet && prefix != "" {
		toks = append(toks, ruleToken{key: "log-prefix", raw: Quote(prefix)})
	}

	var b strings.Builder
	b.WriteString("add")
	for _, t := range toks {
		b.WriteByte(' ')
		b.WriteString(t.key)
		b.WriteByte('=')
		b.WriteString(t.raw)
	}
	return b.String()
}
