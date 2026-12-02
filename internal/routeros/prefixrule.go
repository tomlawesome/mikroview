// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import (
	"strconv"
	"strings"
)

// maxSlugLen is the label budget inside a log-prefix: maxLogPrefixLen
// less the one-letter code and the two bars.
const maxSlugLen = maxLogPrefixLen - 3

// PrefixRule is what the per-rule log-prefix is computed from: the fields
// both a RouterOS export and the pushed filter table carry. Interface
// lists stay out because the pushed table has no out-interface-list.
type PrefixRule struct {
	Action       string
	Comment      string
	Chain        string
	InInterface  string
	OutInterface string
	LogPrefix    string
}

// slugLabel is the one slug rule, shared with the browser's slugLabel
// (frontend/src/lib/slug.ts) through testdata/slug_label_cases.json:
// ASCII A-Z lowered, a-z and 0-9 kept, every other character (non-ASCII
// too, with no Unicode folding, so both languages agree) a hyphen, runs
// collapsed, hyphens trimmed both ends, cut to budget, trailing hyphen
// trimmed again.
func slugLabel(text string, budget int) string {
	var b strings.Builder
	dash := false
	for _, c := range text {
		switch {
		case c >= 'A' && c <= 'Z':
			b.WriteRune(c + ('a' - 'A'))
			dash = false
		case (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'):
			b.WriteRune(c)
			dash = false
		default:
			if !dash {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	s := strings.Trim(b.String(), "-")
	if budget < 0 {
		budget = 0
	}
	if len(s) > budget {
		s = s[:budget]
	}
	return strings.TrimRight(s, "-")
}

// IsClassPrefix reports whether prefix is the class prefix the setup
// guide's bulk block (RuleTaggingCommands) gives every rule of action:
// a bootstrap name that says nothing about which rule it is, which the
// per-rule paths replace.
func IsClassPrefix(prefix, action string) bool {
	return prefix != "" && prefix == LogPrefixForAction(action, "")
}

// ownPrefix reports whether r carries a log-prefix an operator chose: one
// that is set and is not its action's class prefix. Such a prefix is
// never replaced.
func ownPrefix(r PrefixRule) bool {
	return r.LogPrefix != "" && !IsClassPrefix(r.LogPrefix, r.Action)
}

// ruleLabelBase is the label a rule asks for before uniqueness: its
// comment, else its interfaces (in, then out), else its chain, else
// "rule".
func ruleLabelBase(r PrefixRule) string {
	if s := slugLabel(r.Comment, maxSlugLen); s != "" {
		return s
	}
	var ifaces []string
	for _, i := range []string{r.InInterface, r.OutInterface} {
		if i != "" {
			ifaces = append(ifaces, i)
		}
	}
	if s := slugLabel(strings.Join(ifaces, "-"), maxSlugLen); s != "" {
		return s
	}
	if s := slugLabel(r.Chain, maxSlugLen); s != "" {
		return s
	}
	return "rule"
}

// LogPrefixForRule is the per-rule log-prefix r gets: an operator's own
// prefix unchanged; "" for an action with no code (tarpit, an empty action
// the caller has not normalised) and no prefix of its own; otherwise the
// action's code and a label from ruleLabelBase made unique against taken
// with -2, -3, ..., the base cut so the label stays within the 12-character
// budget; a label that would spell the action's class prefix is skipped
// like a taken one. A rule wearing its class prefix counts as unnamed.
// taken is not changed; AssignLogPrefixes is what grows it across a table.
func LogPrefixForRule(r PrefixRule, taken map[string]bool) string {
	return logPrefixForRule(r, taken, nil)
}

// suffixBand names one run of suffixed candidates: the cut stem and the
// suffix's digit count. Every candidate cut+"-"+n with a w-digit n belongs
// to exactly one band, whichever base it was cut from (truncation makes
// different bases share bands).
type suffixBand struct {
	cut string
	w   int
}

// bandStart is the first suffix number of a w-digit band: 2 for one digit
// (the walk starts at -2), else 10^(w-1).
func bandStart(w int) int {
	if w == 1 {
		return 2
	}
	n := 1
	for ; w > 1; w-- {
		n *= 10
	}
	return n
}

// logPrefixForRule is LogPrefixForRule with an optional next-free cursor
// per suffixBand (#1602 P2-X1): the smallest n in the band not yet seen
// taken. The cursor is only a hint for where the walk resumes; every
// candidate is still checked against taken and the class-prefix test, so
// the label is the one the plain walk from -2 finds. That holds because
// taken only grows while a cursor map lives (one AssignLogPrefixes call):
// a candidate the cursor stepped over was taken then and is taken now. The
// cursor advances only past a taken candidate it stood on, never past one
// skipped for spelling the class prefix, which another action may still
// use. The unsuffixed base is always checked first, uncached: whether it
// is free depends on the action. With next nil this is the plain walk and
// writes nothing. With a cursor, a table costs time linear in its rules:
// each call checks at most one candidate per band plus the taken ones it
// steps over, and each taken candidate is stepped over once in all (a
// label belongs to exactly one band).
func logPrefixForRule(r PrefixRule, taken map[string]bool, next map[suffixBand]int) string {
	if ownPrefix(r) {
		return r.LogPrefix
	}
	code, ok := logPrefixCode[r.Action]
	if !ok {
		return ""
	}
	blocked := func(label string) bool {
		return taken[label] || IsClassPrefix(string(code)+"|"+label+"|", r.Action)
	}
	base := ruleLabelBase(r)
	if !blocked(base) {
		return string(code) + "|" + base + "|"
	}
	for n := 2; ; n++ {
		suffix := "-" + strconv.Itoa(n)
		cut := base
		if len(cut) > maxSlugLen-len(suffix) {
			cut = strings.TrimRight(cut[:maxSlugLen-len(suffix)], "-")
		}
		label := cut + suffix
		if next != nil {
			band := suffixBand{cut: cut, w: len(suffix) - 1}
			cur, seen := next[band]
			if !seen {
				cur = bandStart(band.w)
			}
			if cur > n {
				// Resume at the cursor. It may be the next band's first
				// number, so the next pass recomputes suffix and cut.
				n = cur - 1
				continue
			}
			if n == cur && taken[label] {
				next[band] = n + 1
			}
		}
		if !blocked(label) {
			return string(code) + "|" + label + "|"
		}
	}
}

// AssignLogPrefixes gives every rule of one router's table its per-rule
// log-prefix, in table order, independent of any selection: labels are
// unique per router, so the answer depends on the whole table. taken
// starts as every label an operator's own prefix already wears and grows
// with each label handed out; next holds the per-band cursors that keep a
// table with many repeated labels linear rather than quadratic (#1602
// P2-X1), without changing any label.
func AssignLogPrefixes(rules []PrefixRule) []string {
	taken := map[string]bool{}
	for _, r := range rules {
		if !ownPrefix(r) {
			continue
		}
		if a, label, _ := stripPrefix(r.LogPrefix); a != "" {
			taken[label] = true
		}
	}
	next := map[suffixBand]int{}
	out := make([]string, len(rules))
	for i, r := range rules {
		p := logPrefixForRule(r, taken, next)
		out[i] = p
		if p != "" && !ownPrefix(r) {
			if _, label, _ := stripPrefix(p); label != "" {
				taken[label] = true
			}
		}
	}
	return out
}
