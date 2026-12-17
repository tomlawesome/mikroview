// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"bytes"
	"sort"
	"strings"
)

// Secrets inside quoted script bodies (#1633). A setting such as
// /system script's source=, /system scheduler's on-event= or netwatch's
// up-script= and down-script= holds RouterOS commands, and those carry
// name=value pairs of their own: the mv-backup script docs/routeros-setup.md
// prints holds `/tool fetch ... password=\"<token>\"`. Redact searches
// every quoted value whose own name is not secret -- not only those four,
// so a script under a name not listed here is not missed -- and replaces
// each inner secret's value with RemovedValue written escaped,
// \"<removed>\", the only form a quote can take inside the outer quotes.
// Everything else in the body is left byte for byte.
//
// The body is decoded first (RouterOS's escapes: \" \\ \r \n, \ and two
// hex digits, ...), so an escape is never misread as a delimiter or a
// quote, and every decoded byte keeps the range of raw text it came
// from, so a replacement is spliced into the raw text exactly. A body
// that does not decode cleanly is left alone: guessing where it ends
// could corrupt the stored copy. Inside the decoded script, where a
// secret's value ends is unclear (an unclosed string or bracket), the
// value is taken to run to the end of the body: blanking too much is
// the safe side.

// escapedRemovedValue is RemovedValue as it is written inside a quoted
// value.
const escapedRemovedValue = `\"<removed>\"`

// rawSpan is a byte range within a raw token value and the raw text that
// replaces it.
type rawSpan struct {
	start, end int
	text       string
}

// scriptSecrets searches raw, one token's value as written, for secrets
// inside it: secret name=value pairs, variables and array keys
// (scriptValues), and Authorization headers, URL passwords, secret
// query parameters and Telegram bot tokens (stringSecrets). It returns
// the raw ranges to replace with their replacement, and how many such
// secrets already hold the removed marker. A value that is not a
// well-formed quoted string yields nothing.
func scriptSecrets(raw string) (found []rawSpan, kept int) {
	dec, at, ok := decodeQuoted(raw)
	if !ok {
		return nil, 0
	}
	var spans []valueSpan
	for _, v := range scriptValues(dec) {
		val := string(dec[v.start:v.end])
		switch val {
		case "", `""`:
			// Nothing to blank: an empty value, as at the top level.
		case RemovedValue:
			kept++
		default:
			v.text = escapedRemovedValue
			spans = append(spans, v)
		}
	}
	str, strKept := stringSecrets(dec)
	kept += strKept
	for _, v := range mergeSpans(append(spans, str...)) {
		found = append(found, rawSpan{at[v.start], at[v.end], v.text})
	}
	return found, kept
}

// decodeQuoted decodes a raw quoted value the way unquote does, and
// records for each decoded byte the raw offset it starts at; at has one
// more entry, the offset of the closing quote. ok is false unless raw is
// one quoted string from its first byte to its last: an unescaped quote
// before the end, or an escape that would swallow the closing quote,
// means the value is not one RouterOS wrote, and it is left alone.
func decodeQuoted(raw string) (dec []byte, at []int, ok bool) {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return nil, nil, false
	}
	end := len(raw) - 1
	for i := 1; i < end; {
		at = append(at, i)
		c := raw[i]
		switch {
		case c == '"':
			return nil, nil, false
		case c != '\\':
			dec = append(dec, c)
			i++
		case i+1 >= end:
			return nil, nil, false
		default:
			n := raw[i+1]
			if i+2 < end {
				hi, lo := indexUpperHex(n), indexUpperHex(raw[i+2])
				if hi >= 0 && lo >= 0 {
					dec = append(dec, byte(hi<<4|lo))
					i += 3
					continue
				}
			}
			if ctrl, isLetter := letterEscapes[n]; isLetter {
				n = ctrl
			}
			dec = append(dec, n)
			i += 2
		}
	}
	return dec, append(at, end), true
}

func indexUpperHex(c byte) int {
	for i := 0; i < len(upperHex); i++ {
		if upperHex[i] == c {
			return i
		}
	}
	return -1
}

// valueSpan is a secret's value within a decoded script, and the text
// that replaces it (set once the span is known to need replacing).
type valueSpan struct {
	start, end int
	text       string
}

// scriptValues finds, in a decoded script, the value of every pair whose
// name is secret (isScriptSecretName): `name=value` after a delimiter,
// an array key `"name"=value`, and the variable forms
// `:local name value`, `:global name value` and `:set name value`.
// Text inside the script's own strings is searched by stringSecrets.
func scriptValues(s []byte) []valueSpan {
	var out []valueSpan
	for j := 0; j < len(s); j++ {
		c := s[j]
		delim := j == 0 || isScriptDelim(s[j-1])
		if c == '"' {
			e := stringEnd(s, j)
			if delim && e < len(s) && s[e] == '=' && s[e-1] == '"' && e-1 > j+1 &&
				isScriptSecretName(string(s[j+1:e-1])) {
				end := scriptValueEnd(s, e+1)
				out = append(out, valueSpan{start: e + 1, end: end})
				e = end
			}
			j = e - 1
			continue
		}
		if !delim {
			continue
		}
		if c == ':' {
			if v, next, ok := variableValue(s, j); ok {
				out = append(out, v)
				j = next - 1
			}
			continue
		}
		if !isNameByte(c) {
			continue
		}
		k := j
		for k < len(s) && isNameByte(s[k]) {
			k++
		}
		if k >= len(s) || s[k] != '=' {
			j = k - 1
			continue
		}
		if !isScriptSecretName(string(s[j:k])) {
			// Keep searching from the "=": a bracketed value holds
			// commands of its own.
			j = k
			continue
		}
		end := scriptValueEnd(s, k+1)
		out = append(out, valueSpan{start: k + 1, end: end})
		j = end - 1
	}
	return out
}

// variableValue reads `:local name value` (or :global, :set) starting at
// the ":" at j, and returns the value's span when name is secret. next
// is where the search resumes, always past j.
func variableValue(s []byte, j int) (v valueSpan, next int, ok bool) {
	k := j + 1
	for k < len(s) && isNameByte(s[k]) {
		k++
	}
	switch string(s[j+1 : k]) {
	case "local", "global", "set":
	default:
		return valueSpan{}, k, false
	}
	n := skipBlank(s, k)
	if n == k {
		return valueSpan{}, k, false
	}
	m := n
	for m < len(s) && isNameByte(s[m]) {
		m++
	}
	if m == n || !isScriptSecretName(string(s[n:m])) {
		return valueSpan{}, m, false
	}
	vs := skipBlank(s, m)
	if vs == m || vs >= len(s) || isValueStop(s[vs]) {
		return valueSpan{}, m, false
	}
	end := scriptValueEnd(s, vs)
	return valueSpan{start: vs, end: end}, end, true
}

// scriptValueEnd is where a value starting at i ends: at the next blank,
// ";" or closing bracket outside any string or bracket of the value's
// own. A string or bracket left unclosed runs the value to the end of s.
func scriptValueEnd(s []byte, i int) int {
	t := i
	for t < len(s) && !isValueStop(s[t]) {
		switch s[t] {
		case '"':
			t = stringEnd(s, t)
		case '[', '(', '{':
			t = bracketEnd(s, t)
		default:
			t++
		}
	}
	return t
}

// stringEnd is the index just past the string opened by the quote at i,
// or len(s) if it is never closed. A "\" escapes the next byte.
func stringEnd(s []byte, i int) int {
	end, _ := stringClose(s, i)
	return end
}

// stringClose is stringEnd, and whether the string was closed.
func stringClose(s []byte, i int) (end int, closed bool) {
	for t := i + 1; t < len(s); t++ {
		switch s[t] {
		case '\\':
			t++
		case '"':
			return t + 1, true
		}
	}
	return len(s), false
}

// bracketEnd is the index just past the bracket opened at i and every
// bracket nested in it, strings skipped, or len(s) if it never closes.
func bracketEnd(s []byte, i int) int {
	depth := 0
	for t := i; t < len(s); {
		switch s[t] {
		case '"':
			t = stringEnd(s, t)
			continue
		case '[', '(', '{':
			depth++
		case ']', ')', '}':
			depth--
			if depth == 0 {
				return t + 1
			}
		}
		t++
	}
	return len(s)
}

func skipBlank(s []byte, i int) int {
	for i < len(s) && isScriptBlank(s[i]) {
		i++
	}
	return i
}

func isScriptBlank(c byte) bool {
	return c == ' ' || c == '\t' || c == '\r' || c == '\n'
}

// isScriptDelim reports whether c may come just before a name in a script.
func isScriptDelim(c byte) bool {
	return isScriptBlank(c) || c == ';' || c == '{' || c == '[' || c == '('
}

// isValueStop reports whether c ends a bare value.
func isValueStop(c byte) bool {
	return isScriptBlank(c) || c == ';' || c == ']' || c == ')' || c == '}'
}

func isNameByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == '_'
}

// Secrets inside a script's own text (#1633, second review): an
// Authorization, X-Auth-Key or X-API-Key header, a URL's userinfo password, a URL query parameter
// whose name is secret, and the token in a Telegram bot URL
// (/bot<digits>:<token>/). Each is replaced by the bare word <removed>,
// which needs no escaping inside a string or out of one.

// removedWord is RemovedValue without its quotes: what replaces a secret
// written inside a string, where a quote would end the string.
const removedWord = "<removed>"

// stringSecrets finds the secrets in a decoded script's text: each of
// the script's own strings is searched, and the text between them too
// (a comment value is plain text, not a string of the script). It
// returns their spans, and how many already hold removedWord.
func stringSecrets(s []byte) (out []valueSpan, kept int) {
	for i := 0; i < len(s); {
		if s[i] == '"' {
			e, closed := stringClose(s, i)
			end := e
			if closed {
				end-- // the closing quote is not part of the text
			}
			found, k := textSecrets(s, i+1, end, true)
			out, kept = append(out, found...), kept+k
			i = e
			continue
		}
		e := i
		for e < len(s) && s[e] != '"' {
			e++
		}
		found, k := textSecrets(s, i, e, false)
		out, kept = append(out, found...), kept+k
		i = e
	}
	return out, kept
}

// secretHeaders are the HTTP headers, written with their colon and in
// lower case, whose value is a credential. Proxy-Authorization ends in
// the first one and is caught by it.
var secretHeaders = []string{"authorization:", "x-auth-key:", "x-api-key:"}

// headerAt is the length of the secret header name at s[i:to], or 0.
func headerAt(s []byte, i, to int) int {
	for _, h := range secretHeaders {
		if i+len(h) <= to && strings.EqualFold(string(s[i:i+len(h)]), h) {
			return len(h)
		}
	}
	return 0
}

// textSecrets searches s[from:to], one string's text (inString) or the
// text between strings, for secret headers and URLs.
func textSecrets(s []byte, from, to int, inString bool) (out []valueSpan, kept int) {
	for i := from; i < to; i++ {
		if n := headerAt(s, i, to); n > 0 {
			vs := skipBlank(s, i+n)
			var end int
			if inString {
				end = headerValueEnd(s, vs, to)
			} else {
				var done bool
				end, done = bareHeaderValueEnd(s, vs)
				if done {
					kept++
					i = max(i, end-1)
					continue
				}
			}
			if vs < end {
				out, kept = addSpan(out, kept, s, vs, end)
			}
			i = max(i, end-1)
			continue
		}
		if i+3 <= to && s[i] == ':' && s[i+1] == '/' && s[i+2] == '/' && i > from && isASCIILetter(s[i-1]) {
			end := urlEnd(s, i+3, to, inString)
			for _, v := range urlSecrets(s, i+3, end) {
				out, kept = addSpan(out, kept, s, v.start, v.end)
			}
			i = max(i, end-1)
		}
	}
	return out, kept
}

// bareHeaderValueEnd is where a header value starting at vs outside any
// string ends: it is the scheme word and the token word after it
// (`Bearer abc`), or one word alone, each ending where a value would
// (scriptValueEnd: a blank, ";" or closing bracket). done reports a
// value that is already removedWord, which is left as it is.
func bareHeaderValueEnd(s []byte, vs int) (end int, done bool) {
	if vs >= len(s) || isValueStop(s[vs]) {
		return vs, false
	}
	end = scriptValueEnd(s, vs)
	if string(s[vs:end]) == removedWord {
		return end, true
	}
	if n := skipBlank(s, end); n > end && n < len(s) && !isValueStop(s[n]) {
		end = scriptValueEnd(s, n)
	}
	return end, false
}

// addSpan records s[start:end] as a secret replaced by removedWord, or
// counts it as kept when it already is removedWord.
func addSpan(out []valueSpan, kept int, s []byte, start, end int) ([]valueSpan, int) {
	if string(s[start:end]) == removedWord {
		return out, kept + 1
	}
	return append(out, valueSpan{start: start, end: end, text: removedWord}), kept
}

// headerValueEnd is where an Authorization value starting at i inside
// a string ends: at a "," that starts another header (`,Name:`), else
// at the end of the string, to.
func headerValueEnd(s []byte, i, to int) int {
	for t := i; t < to; t++ {
		if s[t] != ',' {
			continue
		}
		n := skipBlank(s, t+1)
		m := n
		for m < to && isHeaderNameByte(s[m]) {
			m++
		}
		if m > n && m < to && s[m] == ':' {
			return t
		}
	}
	return to
}

func isHeaderNameByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_'
}

func isASCIILetter(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// urlEnd is where a URL whose text after "://" starts at i ends: at a
// blank, or outside a string at a quote or anything that ends a bare
// value, else at to.
func urlEnd(s []byte, i, to int, inString bool) int {
	for t := i; t < to; t++ {
		if isScriptBlank(s[t]) || !inString && (s[t] == '"' || isValueStop(s[t])) {
			return t
		}
	}
	return to
}

// urlSecrets finds the secrets in the URL whose text after "://" is
// s[i:end]: the userinfo password, the value of each query parameter
// whose name is secret, and a Telegram bot token.
func urlSecrets(s []byte, i, end int) []valueSpan {
	var out []valueSpan
	// The query starts at the first "?" (or "#"); userinfo ends at the
	// last "@" before it. A password with a "/" in it is still caught,
	// since only a "/" before the first ":" means the "@" is in a path.
	q := end
	for t := i; t < end; t++ {
		if s[t] == '?' || s[t] == '#' {
			q = t
			break
		}
	}
	host := i
	if at := bytes.LastIndexByte(s[i:q], '@'); at >= 0 {
		user := s[i : i+at]
		colon := bytes.IndexByte(user, ':')
		slash := bytes.IndexByte(user, '/')
		if colon >= 0 && (slash < 0 || slash > colon) {
			if p := i + colon + 1; p < i+at {
				out = append(out, valueSpan{start: p, end: i + at})
			}
			host = i + at + 1
		}
	}
	// Path segments: a Telegram bot token, /bot<digits>:<token>.
	for t := host; t < q; {
		e := t
		for e < q && s[e] != '/' {
			e++
		}
		if tok, ok := telegramToken(s, t, e); ok {
			out = append(out, tok)
		}
		t = e + 1
	}
	if q < end && s[q] == '?' {
		out = append(out, querySecrets(s, q+1, end)...)
	}
	return out
}

// telegramToken reports the token in a path segment s[t:e] written
// bot<digits>:<token>.
func telegramToken(s []byte, t, e int) (valueSpan, bool) {
	if e-t < 5 || !strings.EqualFold(string(s[t:t+3]), "bot") {
		return valueSpan{}, false
	}
	d := t + 3
	for d < e && s[d] >= '0' && s[d] <= '9' {
		d++
	}
	if d == t+3 || d >= e || s[d] != ':' || d+1 >= e {
		return valueSpan{}, false
	}
	return valueSpan{start: d + 1, end: e}, true
}

// querySecrets finds, in the query s[i:end], the values of parameters
// whose name is secret. A "#" ends the query.
func querySecrets(s []byte, i, end int) []valueSpan {
	var out []valueSpan
	for t := i; t < end; {
		e := t
		for e < end && s[e] != '&' && s[e] != '#' {
			e++
		}
		if eq := bytes.IndexByte(s[t:e], '='); eq > 0 && t+eq+1 < e &&
			isScriptSecretName(string(s[t:t+eq])) {
			out = append(out, valueSpan{start: t + eq + 1, end: e})
		}
		if e < end && s[e] == '#' {
			break
		}
		t = e + 1
	}
	return out
}

// mergeSpans sorts spans and joins any that overlap or touch, so no
// byte is replaced twice and no two markers end up side by side, which a
// second pass would read differently. A joined span keeps the replacement of the one that
// starts first: it starts where that one does, so it sits in the same
// place, inside a string or out of one.
func mergeSpans(spans []valueSpan) []valueSpan {
	sort.Slice(spans, func(a, b int) bool {
		if spans[a].start != spans[b].start {
			return spans[a].start < spans[b].start
		}
		return spans[a].end > spans[b].end
	})
	var out []valueSpan
	for _, v := range spans {
		if n := len(out); n > 0 && v.start <= out[n-1].end {
			out[n-1].end = max(out[n-1].end, v.end)
			continue
		}
		out = append(out, v)
	}
	return out
}

// isScriptSecretName is isSecretKey for a name written in a script: a
// variable, an array key, a URL query parameter or a name=value pair
// inside a script body. Script authors spell names freely, so the name
// is normalised first (normaliseScriptName: apiKey, api_key and API_KEY
// are all api-key), and a name run together with token, or written
// apikey, accesskey or authkey, and pass or pwd (or ending in -pass,
// -pwd), count too. Top-level export settings
// keep isSecretKey's rule: RouterOS writes those itself.
func isScriptSecretName(name string) bool {
	n := normaliseScriptName(name)
	if isSecretKey(n) {
		return true
	}
	last := n[strings.LastIndexByte(n, '.')+1:]
	if strings.HasSuffix(last, "token") {
		return true
	}
	if lastWordIs(last, "pass") || lastWordIs(last, "pwd") {
		return true
	}
	for _, w := range []string{"apikey", "accesskey", "authkey"} {
		if last == w || strings.HasSuffix(last, "-"+w) {
			return true
		}
	}
	return false
}

// normaliseScriptName lower-cases name, writes "_" as "-", and puts a
// "-" at each camelCase boundary: apiKey and API_KEY are api-key, APIKey
// is api-key, botToken is bot-token.
func normaliseScriptName(name string) string {
	var b strings.Builder
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c == '_' {
			b.WriteByte('-')
			continue
		}
		if c >= 'A' && c <= 'Z' {
			if i > 0 {
				p := name[i-1]
				lowerBefore := p >= 'a' && p <= 'z' || p >= '0' && p <= '9'
				acronymEnd := p >= 'A' && p <= 'Z' && i+1 < len(name) && name[i+1] >= 'a' && name[i+1] <= 'z'
				if lowerBefore || acronymEnd {
					b.WriteByte('-')
				}
			}
			c += 'a' - 'A'
		}
		b.WriteByte(c)
	}
	return b.String()
}
