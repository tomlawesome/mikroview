// SPDX-License-Identifier: AGPL-3.0-only

package export

// The ingest-time redaction pass (#895). The router already runs
// `/export hide-sensitive`, which is RouterOS's own pass; this is
// mikroview's second net, run over the arriving text *before* anything
// parses it or writes it down. A value that gets past hide-sensitive --
// a key it does not cover, a router on a version that misses one, an
// operator's script that dropped the flag -- is replaced here, so the
// readable copy mikroview keeps never had the secret in it at all.
//
// Removal is visible, never silent: the marker sits where the value
// was, and a comment at the top of the file says how many went and on
// which lines. An operator reading a redacted export can see that
// something was there; they just cannot read it.
//
// This is not Parse's SecretFieldError, which refuses the whole text
// and belongs to #435's paste helper -- refusing a scheduled backup
// would throw away the one copy of the config that arrived. The backup
// path redacts and keeps; the paste path refuses and asks again.

import (
	"fmt"
	"strconv"
	"strings"
)

// RemovedValue is what a secret's value is replaced by: a quoted
// literal, so the redacted line is still a well-formed RouterOS token
// and still reads as "a value lived here".
const RemovedValue = `"<removed>"`

// RulesVersion names the secret rule in force: the list in secretKeys,
// the pattern in isSecretKey, and where Redact looks for them. Raise it
// whenever any of these changes. Version 2: public-key is not secret,
// and secrets inside quoted script bodies are blanked (#1633). Version
// 3: inside script bodies, also Authorization header values, URL
// passwords, secret query parameters and Telegram bot tokens in the
// script's own strings, and variable and array-key names matched after
// normalising (apiKey, api_key, API_KEY); isSecretKey is unchanged.
// Version 4: pass and pwd count as names inside scripts, X-Auth-Key and
// X-API-Key headers are blanked like Authorization, a header value
// outside a string stops where a value would, and regexp= values are not
// searched. The
// router-backup vault records, for each stored text export, the version
// that last cleaned it, and cleans every copy recorded under an older
// one again (#1633), so a widened rule reaches copies stored before it.
const RulesVersion = 4

// Marker wordings: ingest is a fresh export cleaned on arrival; later
// is a stored copy cleaned again, whose values may have gone at either
// time.
const (
	markerIngest = "removed at ingest"
	markerLater  = "removed at ingest or later"
)

// markerPrefix starts every marker line Redact or Reclean writes.
const markerPrefix = "# mikroview: "

// Redaction reports what Redact took out. Lines are 1-based line
// numbers **in the returned text**, not in the text handed in: the
// marker comment occupies line 1, and a value spread over continuation
// lines is rewritten onto one, so the input's numbering is not the
// numbering whoever reads the redacted copy will be counting.
//
// Count is the values this call removed. Total is every removed value
// the returned text holds, including those an earlier pass blanked, and
// Lines names every line holding one: it is what the marker reports.
type Redaction struct {
	Count int
	Total int
	Lines []int

	wording string
}

// Marker is the comment Redact prepends, and is empty for a Redaction
// that removed nothing.
func (r Redaction) Marker() string {
	if r.Count == 0 {
		return ""
	}
	nums := make([]string, len(r.Lines))
	for i, n := range r.Lines {
		nums[i] = strconv.Itoa(n)
	}
	total, wording := r.Total, r.wording
	if total < r.Count {
		total = r.Count
	}
	if wording == "" {
		wording = markerIngest
	}
	return fmt.Sprintf("%s%d secret values %s (lines %s)", markerPrefix, total, wording, strings.Join(nums, ", "))
}

// Redact replaces the value of every `key=value` token whose key is
// secret (isSecretKey), and of every secret pair inside a quoted script
// body (scriptSecrets), and prepends the marker comment when it removed
// anything. It is the ingest pass; Reclean is the same pass over a copy
// already stored.
//
// Text with nothing to remove comes back byte-identical, marker
// comment included: a file that never carried a secret is not annotated
// to say so, and a cleaned copy cleaned again changes nothing.
//
// Text that already starts with a marker (a copy cleaned under older
// rules) has it rebuilt, never stacked: when something new is removed,
// the old marker line is dropped and one new one counts every removed
// value in the text, old and new (#1633).
//
// Continuation lines are followed the same way Parse follows them, so a
// value wrapped across two physical lines is caught whole. The one
// visible cost is that a wrapped line *that carried a secret* is
// rewritten onto a single line -- the alternative, splicing a
// replacement back across the wrap, risks leaving half a secret behind
// on the second line, which is the one outcome this pass exists to
// prevent. Lines with nothing removed are copied through untouched.
func Redact(text string) (string, Redaction) {
	return redact(text, markerIngest)
}

// Reclean is Redact for a stored copy being cleaned again with the
// rules in force (#1633): the same cleaning, but a rebuilt marker says
// the values went at ingest or later, since some may have gone now.
func Reclean(text string) (string, Redaction) {
	return redact(text, markerLater)
}

func redact(text, wording string) (string, Redaction) {
	body := text
	if first, rest, ok := strings.Cut(text, "\n"); ok && isMarkerLine(first) {
		body = rest
	} else if !ok && isMarkerLine(text) {
		body = ""
	}
	lines := strings.Split(body, "\n")
	out := make([]string, 0, len(lines)+1)
	red := Redaction{wording: wording}

	for i := 0; i < len(lines); {
		trimmed := strings.TrimSpace(strings.TrimRight(lines[i], "\r"))
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			out = append(out, lines[i])
			i++
			continue
		}

		logical, lastLine := joinContinuation(lines, i)
		spans := secretSpans(logical)
		kept := removedCount(logical)
		if len(spans) == 0 {
			if kept > 0 {
				red.Total += kept
				red.Lines = append(red.Lines, len(out)+1)
			}
			out = append(out, lines[i:lastLine+1]...)
			i = lastLine + 1
			continue
		}

		var b strings.Builder
		b.WriteString(leadingBlank(lines[i]))
		prev := 0
		for _, sp := range spans {
			b.WriteString(logical[prev:sp.start])
			b.WriteString(sp.text)
			prev = sp.end
		}
		b.WriteString(logical[prev:])

		red.Count += len(spans)
		red.Total += len(spans) + kept
		red.Lines = append(red.Lines, len(out)+1)
		out = append(out, b.String())
		i = lastLine + 1
	}

	if red.Count == 0 {
		return text, Redaction{}
	}
	// Every recorded line shifts down by one, because the marker is
	// about to take line 1.
	for j := range red.Lines {
		red.Lines[j]++
	}
	return red.Marker() + "\n" + strings.Join(out, "\n"), red
}

// isMarkerLine reports whether line is a marker Redact or Reclean
// wrote: the prefix, a count, then "secret values removed".
func isMarkerLine(line string) bool {
	rest, ok := strings.CutPrefix(strings.TrimRight(line, "\r"), markerPrefix)
	if !ok {
		return false
	}
	n := 0
	for n < len(rest) && rest[n] >= '0' && rest[n] <= '9' {
		n++
	}
	return n > 0 && strings.HasPrefix(rest[n:], " secret values removed")
}

// removedCount is how many secret settings on a logical line already
// hold the removed marker, as an earlier pass wrote it, those inside a
// quoted script body included.
func removedCount(s string) int {
	n := 0
	for _, w := range wordSpans(s) {
		key, raw, ok := strings.Cut(s[w.start:w.end], "=")
		if !ok {
			continue
		}
		if isSecretKey(key) {
			if raw == RemovedValue {
				n++
			}
			continue
		}
		if isPatternKey(key) {
			continue
		}
		_, kept := scriptSecrets(raw)
		n += kept
	}
	return n
}

// isPatternKey reports a setting whose value is a pattern, not a
// script: a layer7 protocol's regexp= describes text such as `token=`
// to match, and is never searched for secrets of its own (#1633).
func isPatternKey(key string) bool {
	return key[strings.LastIndexByte(key, '.')+1:] == "regexp"
}

// secretSpan is one byte range of a logical line Redact must rewrite,
// and the text that replaces it: a whole secret `key=value` token, or
// one secret value inside a quoted script body.
type secretSpan struct {
	start, end int
	text       string
}

// secretSpans finds the secrets among a logical line's words, keeping
// each one's byte range so a replacement can be spliced into the
// original text rather than rebuilt from tokens, which would lose the
// line's own spacing. A word whose own name is not secret but whose
// value is quoted is searched for secrets of its own (scriptSecrets).
func secretSpans(s string) []secretSpan {
	var out []secretSpan
	for _, w := range wordSpans(s) {
		if sp, ok := secretSpanAt(s, w.start, w.end); ok {
			out = append(out, sp)
			continue
		}
		key, raw, ok := strings.Cut(s[w.start:w.end], "=")
		if !ok || isSecretKey(key) || isPatternKey(key) {
			continue
		}
		base := w.start + len(key) + 1
		inner, _ := scriptSecrets(raw)
		for _, r := range inner {
			out = append(out, secretSpan{start: base + r.start, end: base + r.end, text: r.text})
		}
	}
	return out
}

// secretSpanAt decides whether one token is a secret carrying a value.
// An empty value is left alone for the same reason scanForSecrets skips
// it: `password=""` is RouterOS's own redaction or simply an unset
// property, and counting it as a removal would claim a secret was there
// when none was. A value that is already RemovedValue, exactly as this
// pass writes it, is left alone too, so cleaning a cleaned export
// changes nothing and counts nothing (#1633).
func secretSpanAt(s string, start, end int) (secretSpan, bool) {
	key, raw, ok := strings.Cut(s[start:end], "=")
	if !ok || !isSecretKey(key) {
		return secretSpan{}, false
	}
	if unquote(raw) == "" || raw == RemovedValue {
		return secretSpan{}, false
	}
	return secretSpan{start: start, end: end, text: key + "=" + RemovedValue}, true
}

// leadingBlank is a line's own indentation, kept so a rewritten line
// still sits where its neighbours do.
func leadingBlank(s string) string {
	for i := 0; i < len(s); i++ {
		if s[i] != ' ' && s[i] != '\t' {
			return s[:i]
		}
	}
	return s
}
