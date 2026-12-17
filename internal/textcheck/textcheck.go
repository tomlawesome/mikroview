// SPDX-License-Identifier: AGPL-3.0-only

// Package textcheck is the one rule for text that renders in the UI and
// the audit trail: valid UTF-8, bounded in runes, and free of every
// character that renders as something other than what is stored.
//
// Refused characters, and why (docs/decisions/injection-audit.md):
//
//   - control characters (Cc): an ANSI escape is an instruction to a
//     terminal, and a newline forges an extra line in the audit trail;
//   - format characters (Cf): the bidi overrides (U+202E and friends)
//     let a string render in an order other than the one it is stored
//     in, and the zero-width characters make two different strings
//     look the same;
//   - line and paragraph separators (Zl, Zp): they render as a line
//     break, not a space, which is a forged line by another name (added
//     to internal/droplist after a security review, and held everywhere
//     since #1510).
//
// Non-ASCII text is valid: refusing everyone whose name is not ASCII is
// not a security measure.
//
// A leaf package: it imports nothing from internal/, so every package
// that takes text can use it without an import cycle. Callers keep their
// own sentinel errors and their own limits; only the rule lives here.
package textcheck

import (
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// UnsafeRune reports whether r is a character the rule refuses: a
// control character, a Unicode format character, or a line or
// paragraph separator. Exported for internal/logging, whose terminal
// variant replaces such characters rather than refusing the string.
func UnsafeRune(r rune) bool {
	return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) ||
		unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r)
}

// Replace returns s with each character UnsafeRune refuses replaced by
// one U+FFFD, and whether any was. For free text a caller keeps rather
// than refuses (#1632: a pushed rule comment); the replacement keeps the
// change visible, where dropping the character would let two different
// strings look the same. Invalid UTF-8 beside an unsafe character also
// comes back as U+FFFD; alone it is left for Reason to refuse.
func Replace(s string) (string, bool) {
	if !strings.ContainsFunc(s, UnsafeRune) {
		return s, false
	}
	return strings.Map(func(r rune) rune {
		if UnsafeRune(r) {
			return utf8.RuneError
		}
		return r
	}, s), true
}

// Safe reports whether s is safe UI text: valid UTF-8, at most maxRunes
// runes, and no character UnsafeRune refuses. The empty string is safe
// only when allowEmpty is true; allowEmpty relaxes nothing else.
func Safe(s string, maxRunes int, allowEmpty bool) bool {
	return Reason(s, maxRunes, allowEmpty) == ""
}

// Reason is Safe for a caller that names the field in its error: it
// returns "" when s is safe, and otherwise a short phrase saying why
// not, written to follow a field name ("comment is not valid UTF-8").
func Reason(s string, maxRunes int, allowEmpty bool) string {
	if s == "" {
		if allowEmpty {
			return ""
		}
		return "is empty"
	}
	if !utf8.ValidString(s) {
		return "is not valid UTF-8"
	}
	if utf8.RuneCountInString(s) > maxRunes {
		return "exceeds " + strconv.Itoa(maxRunes) + " characters"
	}
	for _, r := range s {
		if UnsafeRune(r) {
			return "contains a control, formatting or line-separator character"
		}
	}
	return ""
}
