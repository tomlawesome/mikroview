// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import "testing"

// TestQuoteScriptStringIsUnchanged1628: other commands use it, so printed
// rule values get a new quoting of their own and this one keeps escaping
// exactly the backslash, the quote and the dollar. Passes today.
func TestQuoteScriptStringIsUnchanged1628(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"café", "café"},
		{"a\nb", "a\nb"},
		{`a"b\c$d`, `a\"b\\c\$d`},
		{"plain", "plain"},
	} {
		if got := QuoteScriptString(tc.in); got != tc.want {
			t.Errorf("QuoteScriptString(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
