// SPDX-License-Identifier: AGPL-3.0-only

package export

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

// rawRange is a byte range within a raw token value.
type rawRange struct{ start, end int }

// scriptSecrets searches raw, one token's value as written, for secret
// name=value pairs inside it. It returns the raw ranges of the values to
// replace, and how many inner secrets already hold the removed marker.
// A value that is not a well-formed quoted string yields nothing.
func scriptSecrets(raw string) (found []rawRange, kept int) {
	dec, at, ok := decodeQuoted(raw)
	if !ok {
		return nil, 0
	}
	for _, v := range scriptValues(dec) {
		val := string(dec[v.start:v.end])
		switch val {
		case "", `""`:
			// Nothing to blank: an empty value, as at the top level.
		case RemovedValue:
			kept++
		default:
			found = append(found, rawRange{at[v.start], at[v.end]})
		}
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

// valueSpan is a secret's value within a decoded script.
type valueSpan struct{ start, end int }

// scriptValues finds, in a decoded script, the value of every pair whose
// name is secret (isSecretKey): `name=value` after a delimiter, and the
// variable forms `:local name value`, `:global name value` and
// `:set name value`. Text inside the script's own strings is not
// searched.
func scriptValues(s []byte) []valueSpan {
	var out []valueSpan
	for j := 0; j < len(s); j++ {
		c := s[j]
		if c == '"' {
			j = stringEnd(s, j) - 1
			continue
		}
		if j > 0 && !isScriptDelim(s[j-1]) {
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
		if !isSecretKey(string(s[j:k])) {
			// Keep searching from the "=": a bracketed value holds
			// commands of its own.
			j = k
			continue
		}
		end := scriptValueEnd(s, k+1)
		out = append(out, valueSpan{k + 1, end})
		j = end - 1
	}
	return out
}

// variableValue reads `:local name value` (or :global, :set) starting at
// the ":" at j, and returns the value's span when name is secret. next
// is where the search resumes.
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
	if m == n || !isSecretKey(string(s[n:m])) {
		return valueSpan{}, m, false
	}
	vs := skipBlank(s, m)
	if vs == m || vs >= len(s) || isValueStop(s[vs]) {
		return valueSpan{}, m, false
	}
	end := scriptValueEnd(s, vs)
	return valueSpan{vs, end}, end, true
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
	for t := i + 1; t < len(s); t++ {
		switch s[t] {
		case '\\':
			t++
		case '"':
			return t + 1
		}
	}
	return len(s)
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
