// SPDX-License-Identifier: AGPL-3.0-only

package export

import "testing"

const renderHeader1529 = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n"

func renderOne1529(t *testing.T, line string, prefix string) (text, annotated string) {
	t.Helper()
	text = renderHeader1529 + line + "\n"
	ex, err := Parse(text)
	if err != nil {
		t.Fatal(err)
	}
	if len(ex.FilterRules) != 1 {
		t.Fatalf("fixture parsed to %d rules, want 1", len(ex.FilterRules))
	}
	annotated, changed := ex.Render([]int{0}, func(Rule) string { return prefix })
	if changed != 1 {
		t.Fatalf("changed = %d, want 1", changed)
	}
	return text, annotated
}

// TestRenderRewritesADifferentPrefix1529: a rule wearing the class prefix
// gets the per-rule one the function returns.
func TestRenderRewritesADifferentPrefix1529(t *testing.T) {
	_, annotated := renderOne1529(t, `add action=drop chain=input comment=x log=yes log-prefix="D|drop|"`, "D|input-def|")
	ex, err := Parse(annotated)
	if err != nil {
		t.Fatal(err)
	}
	if got := ex.FilterRules[0].LogPrefix; got != "D|input-def|" {
		t.Errorf("log-prefix = %q, want D|input-def|", got)
	}
}

// TestRenderLeavesAPrefixAloneWhenTheFunctionGivesNone1529: an empty answer
// means keep what is there, byte for byte.
func TestRenderLeavesAPrefixAloneWhenTheFunctionGivesNone1529(t *testing.T) {
	text, annotated := renderOne1529(t, `add action=drop chain=input comment=x log=yes log-prefix="D|mine|"`, "")
	if annotated != text {
		t.Errorf("annotated text changed:\n got: %q\nwant: %q", annotated, text)
	}
}

// TestRenderDoesNotRequoteAnUnchangedPrefix1529: a prefix that already says
// what the function returns keeps its original token, quoted or not.
func TestRenderDoesNotRequoteAnUnchangedPrefix1529(t *testing.T) {
	for _, line := range []string{
		`add action=accept chain=input comment=x log=yes log-prefix="A|same|"`,
		`add action=accept chain=input comment=x log=yes log-prefix=A|same|`,
	} {
		text, annotated := renderOne1529(t, line, "A|same|")
		if annotated != text {
			t.Errorf("annotated text changed for %q:\n got: %q\nwant: %q", line, annotated, text)
		}
	}
}
