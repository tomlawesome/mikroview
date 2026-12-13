// SPDX-License-Identifier: AGPL-3.0-only

package textcheck

import "testing"

func TestReplace(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
		hit  bool
	}{
		{"empty", "", "", false},
		{"plain ascii", "allow office", "allow office", false},
		{"non-ascii is safe", "café 日本", "café 日本", false},
		{"nul", "a\x00b", "a�b", true},
		{"bidi override", "ab‮cd", "ab�cd", true},
		{"line separator", "x y", "x�y", true},
		{"paragraph separator", "x y", "x�y", true},
		{"newline", "a\nb", "a�b", true},
		{"zero width space", "a​b", "a�b", true},
		{"each unsafe rune becomes exactly one", "\x00‮ ", "���", true},
		{"unsafe at the edges", "\x1bok‮", "�ok�", true},
	}
	for _, c := range cases {
		got, hit := Replace(c.in)
		if got != c.want || hit != c.hit {
			t.Errorf("%s: Replace(%q) = (%q, %v), want (%q, %v)", c.name, c.in, got, hit, c.want, c.hit)
		}
	}
}

func TestReplaceResultIsSafe(t *testing.T) {
	got, hit := Replace("a\x00b‮c")
	if !hit {
		t.Fatal("expected a replacement")
	}
	if r := Reason(got, 100, false); r != "" {
		t.Errorf("replaced string still refused: %s", r)
	}
}
