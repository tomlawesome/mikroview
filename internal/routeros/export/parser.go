// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/tomlawesome/mikroview/internal/routeros"
)

// filterSectionPath is /ip firewall filter, normalized to its
// slash-path form -- the form isFilterSection compares every section
// header against, whichever of the two forms the export actually used.
const filterSectionPath = "/ip/firewall/filter"

// secretKeys is the fixed set from #435's design record: a value
// present for any of these means the text handed in is not
// `/export hide-sensitive` output, since hide-sensitive is documented
// to omit exactly these keys' values.
var secretKeys = map[string]bool{
	"password":            true,
	"secret":              true,
	"private-key":         true,
	"preshared-key":       true,
	"pre-shared-key":      true,
	"community":           true,
	"wpa-pre-shared-key":  true,
	"wpa2-pre-shared-key": true,
	"passphrase":          true,
	"key":                 true,
	"psk":                 true,
}

// isSecretKey is the one test of whether an export setting is secret,
// shared by Redact and Parse's refusal so the two cannot drift (#1633):
// the part of the name after its last dot must be on secretKeys,
// exactly. RouterOS 7 writes some settings with a prefix
// (`security.passphrase`), which a whole-name match missed; matching
// only the last part keeps `security.keyring` or `key.size` out.
func isSecretKey(name string) bool {
	return secretKeys[name[strings.LastIndexByte(name, '.')+1:]]
}

// SecretFieldError reports that Parse found a value for a key RouterOS's
// hide-sensitive export is documented to omit -- the sign that the text
// handed in is a plain, unredacted /export instead. Key (the setting's
// name as written, prefix included) and Line (the source's 1-based line
// number) name where.
type SecretFieldError struct {
	Key  string
	Line int
}

func (e *SecretFieldError) Error() string {
	return fmt.Sprintf("export: line %d sets %q, which /export hide-sensitive is documented to omit -- re-export with hide-sensitive", e.Line, e.Key)
}

// ControlCharError reports that Parse found a control character inside
// an attribute value. RouterOS writes those escaped (`\n`, `\0A`), which
// is accepted, so a raw one means the text is not an export as the
// router wrote it. Key and Line (the source's 1-based line number) name
// where.
type ControlCharError struct {
	Key  string
	Line int
}

func (e *ControlCharError) Error() string {
	return fmt.Sprintf("export: line %d has a control character in %q's value", e.Line, e.Key)
}

// isControlRune reports whether r is a control character no attribute
// value may carry: the C0 set (0x00-0x1F) and DEL (0x7F), C1 (0x80-0x9F,
// e.g. NEL) -- a terminal can act on all of these the same way it acts
// on CR/LF -- and the Unicode line and paragraph separators U+2028 and
// U+2029, which split a line without being either.
func isControlRune(r rune) bool {
	return (r >= 0x00 && r <= 0x1F) || r == 0x7F || (r >= 0x80 && r <= 0x9F) || r == 0x2028 || r == 0x2029
}

// versionPattern reads the RouterOS version out of the export's header
// comment, e.g. "# 2026/09/01 10:00:00 by RouterOS 7.24.1".
var versionPattern = regexp.MustCompile(`by RouterOS (\S+)`)

// Parse reads text as a RouterOS `/export hide-sensitive` and returns
// the decoded Export, or a *SecretFieldError if a secret-shaped key
// carries a value (see secretKeys).
//
// Every line is kept verbatim in the returned Export.Lines; only
// /ip firewall filter's add lines (in either the space-separated
// "/ip firewall filter" or slash-path "/ip/firewall/filter" section
// header form) are decoded further. Everything else -- other sections,
// comments, blank lines -- passes through opaque and untouched.
func Parse(text string) (*Export, error) {
	lines := strings.Split(text, "\n")
	e := &Export{Lines: lines}

	currentSection := ""
	filterIndex := 0

	for i := 0; i < len(lines); {
		trimmed := strings.TrimSpace(strings.TrimRight(lines[i], "\r"))

		if trimmed == "" {
			i++
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if e.Version == "" {
				if m := versionPattern.FindStringSubmatch(trimmed); m != nil {
					e.Version = m[1]
				}
			}
			i++
			continue
		}

		logical, lastLine := joinContinuation(lines, i)
		toks := tokenize(logical)
		if len(toks) == 0 {
			i = lastLine + 1
			continue
		}

		if err := scanForSecrets(toks, i+1); err != nil {
			return nil, err
		}
		if err := scanForControlChars(toks, i+1); err != nil {
			return nil, err
		}

		if strings.HasPrefix(toks[0], "/") {
			currentSection = normalizeSection(logical)
			i = lastLine + 1
			continue
		}

		if currentSection == filterSectionPath && toks[0] == "add" {
			rule := parseRule(toks[1:])
			rule.Index = filterIndex
			rule.Line = i + 1
			rule.LineEnd = lastLine + 1
			e.FilterRules = append(e.FilterRules, rule)
			filterIndex++
		}

		i = lastLine + 1
	}

	return e, nil
}

// joinContinuation joins lines[start:] into one logical line the way
// RouterOS wrapped it: a physical line ending in "\" (before any "\r" and
// trailing blanks) continues on the next, whose indentation is not part
// of the text. Nothing is added between the two, because RouterOS breaks
// a line anywhere, inside a value or a key included (#1628); blanks
// before the "\" are kept. lastLine is the 0-based index of the last
// physical line consumed.
func joinContinuation(lines []string, start int) (logical string, lastLine int) {
	var b strings.Builder
	for i := start; ; i++ {
		piece := strings.TrimLeft(strings.TrimRight(lines[i], " \t\r"), " \t")
		piece, continues := strings.CutSuffix(piece, `\`)
		b.WriteString(piece)
		if !continues || i+1 >= len(lines) {
			return b.String(), i
		}
	}
}

// normalizeSection turns a section header's logical line -- either
// "/ip firewall filter" or "/ip/firewall/filter" -- into the
// slash-path form, so a caller need only ever compare against one
// shape.
func normalizeSection(logical string) string {
	return strings.ReplaceAll(strings.TrimSpace(logical), " ", "/")
}

// scanForSecrets checks every key=value token in toks with
// isSecretKey, refusing the whole parse on the first hit whose value is
// non-empty. An empty value (RouterOS's own redaction, or simply an
// unset property) is not a hit -- see secretKeys' doc comment. Neither
// is mikroview's own removal marker (#895): Redact has already taken
// the value out, and refusing the copy it produced would mean the
// readable half of a stored backup could never be parsed at all.
func scanForSecrets(toks []string, line int) error {
	for _, t := range toks {
		key, raw, ok := strings.Cut(t, "=")
		if !ok || !isSecretKey(key) {
			continue
		}
		if unquote(raw) == "" || raw == RemovedValue {
			continue
		}
		return &SecretFieldError{Key: key, Line: line}
	}
	return nil
}

// scanForControlChars checks every key=value token's value, as written,
// for a raw control character (isControlRune), refusing the whole parse
// on the first hit. An escaped one is data: a script's source="..." is
// full of \r\n (#1628).
// This is the one place every attribute value passes through in
// Parse's main loop, so it covers every section's add lines, not only
// /ip firewall filter's.
func scanForControlChars(toks []string, line int) error {
	for _, t := range toks {
		key, raw, ok := strings.Cut(t, "=")
		if !ok {
			continue
		}
		for _, r := range raw {
			if isControlRune(r) {
				return &ControlCharError{Key: key, Line: line}
			}
		}
	}
	return nil
}

// parseRule decodes one add line's words (with "add" itself already
// stripped) into a Rule, keeping every word's raw text for Render to
// reuse verbatim, those that are not key=value included.
func parseRule(toks []string) Rule {
	var r Rule
	for _, t := range toks {
		key, raw, ok := strings.Cut(t, "=")
		if !ok {
			r.tokens = append(r.tokens, ruleToken{raw: t, bare: true})
			continue
		}
		r.tokens = append(r.tokens, ruleToken{key: key, raw: raw})
		val := unquote(raw)
		switch key {
		case "chain":
			r.Chain = val
		case "action":
			r.Action = val
		case "comment":
			r.Comment = val
		case "in-interface":
			r.InInterface = val
		case "out-interface":
			r.OutInterface = val
		case "in-interface-list":
			r.InInterfaceList = val
		case "out-interface-list":
			r.OutInterfaceList = val
		case "connection-state":
			r.ConnectionState = val
		case "src-address":
			r.SrcAddress = val
		case "src-address-list":
			r.SrcAddressList = val
		case "dst-address":
			r.DstAddress = val
		case "protocol":
			r.Protocol = val
		case "dst-port":
			r.DstPort = val
		case "log":
			r.Log = val == "yes" || val == "true"
		case "log-prefix":
			r.LogPrefix = val
		case "disabled":
			r.Disabled = val == "yes" || val == "true"
		}
	}
	return r
}

// wordSpan is one word's byte range within its logical line.
type wordSpan struct{ start, end int }

// wordSpans splits a logical line on whitespace, treating a
// double-quoted span (its escapes included) as atomic even when it
// contains whitespace of its own -- e.g. `comment="lan to wan"` is one
// word, not three. Parse and Redact both split with this, so they cannot
// disagree about where a value ends.
func wordSpans(s string) []wordSpan {
	var out []wordSpan
	inQuotes := false
	start := -1
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c == ' ' || c == '\t') && !inQuotes {
			if start >= 0 {
				out = append(out, wordSpan{start, i})
				start = -1
			}
			continue
		}
		if start < 0 {
			start = i
		}
		switch {
		case c == '"':
			inQuotes = !inQuotes
		case c == '\\' && inQuotes && i+1 < len(s):
			i++
		}
	}
	if start >= 0 {
		out = append(out, wordSpan{start, len(s)})
	}
	return out
}

// tokenize returns a logical line's words as text.
func tokenize(s string) []string {
	var toks []string
	for _, w := range wordSpans(s) {
		toks = append(toks, s[w.start:w.end])
	}
	return toks
}

// letterEscapes are RouterOS's escapes inside double quotes whose letter
// stands for another character.
var letterEscapes = map[byte]byte{
	'n': '\n', 'r': '\r', 't': '\t', 'a': '\a', 'b': '\b', 'f': '\f', 'v': '\v', '_': ' ',
}

// unquote strips a raw token value's surrounding quotes (if any) and
// decodes RouterOS's escapes: the letters in letterEscapes, "\" and two
// upper-case hex digits for one byte, and any other character after a
// "\" for itself. A bare (unquoted) value is returned unchanged.
func unquote(raw string) string {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return raw
	}
	inner := raw[1 : len(raw)-1]
	var b strings.Builder
	for i := 0; i < len(inner); i++ {
		if inner[i] != '\\' || i+1 >= len(inner) {
			b.WriteByte(inner[i])
			continue
		}
		i++
		c := inner[i]
		if i+1 < len(inner) {
			hi, lo := strings.IndexByte(upperHex, c), strings.IndexByte(upperHex, inner[i+1])
			if hi >= 0 && lo >= 0 {
				b.WriteByte(byte(hi<<4 | lo))
				i++
				continue
			}
		}
		if ctrl, ok := letterEscapes[c]; ok {
			c = ctrl
		}
		b.WriteByte(c)
	}
	return b.String()
}

const upperHex = "0123456789ABCDEF"

// Quote renders s the way RouterOS quotes a value: wrapped in double
// quotes, escaped by routeros.QuoteScriptString -- '"', '\' and '$',
// the last because RouterOS expands `$name` and `$[cmd]` inside any
// double-quoted string, and a rule's comment comes out of an uploaded
// /export written by whoever can edit rules on the router, then lands
// in commands an admin pastes (POST /api/tune-logging/render). Every byte
// outside printable ASCII is written as "\" and two hex digits, as
// RouterOS's own export does: a terminal acts on a raw line break, and
// may not pass on a raw accented letter as the bytes the router holds
// (#1628). Exported so that caller quotes a value the same way this
// package does, rather than a second, possibly diverging implementation.
func Quote(s string) string {
	escaped := routeros.QuoteScriptString(s)
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(escaped); i++ {
		c := escaped[i]
		if c < 0x20 || c > 0x7E {
			b.WriteByte('\\')
			b.WriteByte(upperHex[c>>4])
			b.WriteByte(upperHex[c&0x0F])
			continue
		}
		b.WriteByte(c)
	}
	b.WriteByte('"')
	return b.String()
}

func joinLines(lines []string) string {
	return strings.Join(lines, "\n")
}
