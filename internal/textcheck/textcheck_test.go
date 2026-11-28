// SPDX-License-Identifier: AGPL-3.0-only

package textcheck

import (
	"strings"
	"testing"
)

func TestSafe(t *testing.T) {
	const limit = 5
	cases := []struct {
		name       string
		in         string
		allowEmpty bool
		want       bool
	}{
		{"empty refused when allowEmpty is false", "", false, false},
		{"empty accepted when allowEmpty is true", "", true, true},
		{"plain text", "alex", false, true},
		{"exactly at the limit", strings.Repeat("x", limit), false, true},
		{"over the limit by one rune", strings.Repeat("x", limit+1), false, false},
		{"multi-byte runes count as one each at the limit", strings.Repeat("é", limit), false, true},
		{"multi-byte runes over the limit by one", strings.Repeat("é", limit+1), false, false},
		{"astral rune counts as one", strings.Repeat("\U0001F600", limit), false, true},
		{"astral rune over the limit by one", strings.Repeat("\U0001F600", limit+1), false, false},
		{"invalid UTF-8", "ab\xffcd", false, false},
		{"invalid UTF-8 with allowEmpty", "\xc3", true, false},
		{"newline", "a\nb", false, false},
		{"NUL", "a\x00b", false, false},
		{"escape", "a\x1bb", false, false},
		{"DEL", "a\x7fb", false, false},
		{"C1 control", "a\u0085b", false, false},
		{"right-to-left override U+202E", "a‮b", false, false},
		{"zero-width joiner U+200D (format)", "a‍b", false, false},
		{"line separator U+2028", "a b", false, false},
		{"paragraph separator U+2029", "a b", false, false},
		{"non-ASCII name", "Zoë", false, true},
		{"non-Latin name", "田中", false, true},
		{"ordinary space", "a b", false, true},
	}
	for _, c := range cases {
		if got := Safe(c.in, limit, c.allowEmpty); got != c.want {
			t.Errorf("%s: Safe(%q, %d, %v) = %v, want %v", c.name, c.in, limit, c.allowEmpty, got, c.want)
		}
	}
}

// A separator or format character is refused even when empty text is
// allowed: allowEmpty relaxes only the empty string.
func TestSafeAllowEmptyDoesNotRelaxTheRest(t *testing.T) {
	for _, in := range []string{"‮", " ", " ", "\x00"} {
		if Safe(in, 10, true) {
			t.Errorf("Safe(%q, 10, true) = true, want false", in)
		}
	}
}
