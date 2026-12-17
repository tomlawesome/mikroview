// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"
)

// carrySafely calls CarryForward and turns a panic into a test failure,
// so every case reports (#1629).
func carrySafely(t *testing.T, text string) (out string, problems []TextProblem, ok bool) {
	t.Helper()
	defer func() {
		if r := recover(); r != nil {
			t.Errorf("CarryForward panicked: %v", r)
			ok = false
		}
	}()
	out, _, problems = CarryForward(text, "v0")
	return out, problems, true
}

// checkCarryOutcome accepts the two allowed outcomes: a clean refusal
// (text unchanged, problems say why) or a rewrite that is valid YAML,
// keeps every setting value, and keeps the special character.
func checkCarryOutcome(t *testing.T, text string, ch string) {
	t.Helper()
	out, problems, ok := carrySafely(t, text)
	if !ok {
		return
	}
	if out == text {
		if len(problems) == 0 {
			t.Errorf("text returned unchanged with no problem saying why:\n%q", text)
		}
		return
	}
	var before, after map[string]any
	if err := yaml.Unmarshal([]byte(text), &before); err != nil {
		t.Fatalf("test input does not parse, fix the test: %v", err)
	}
	if err := yaml.Unmarshal([]byte(out), &after); err != nil {
		t.Fatalf("rewrite is not valid YAML: %v\n%q", err, out)
	}
	for k, v := range before {
		if !reflect.DeepEqual(after[k], v) {
			t.Errorf("setting %q changed: %#v -> %#v\n%q", k, v, after[k], out)
		}
	}
	if ch != "" && !strings.Contains(out, ch) {
		t.Errorf("rewrite lost the character %U:\n%q", []rune(ch)[0], out)
	}
}

func TestCarryForward1629Reproducer(t *testing.T) {
	text := "b: &a \u0085\u0085\noidc:\n  clientSecret: *a\n"
	out, problems, ok := carrySafely(t, text)
	if !ok {
		return
	}
	if out == text {
		if len(problems) == 0 {
			t.Error("unchanged with no problem saying why")
		}
		return
	}
	var after map[string]any
	if err := yaml.Unmarshal([]byte(out), &after); err != nil {
		t.Fatalf("rewrite is not valid YAML: %v\n%q", err, out)
	}
	if _, has := after["oidc"]; !has {
		t.Errorf("oidc setting lost:\n%q", out)
	}
}

func TestCarryForward1629SeparatorChars(t *testing.T) {
	chars := map[string]string{
		"U0085": "\u0085",
		"U2028": "\u2028",
		"U2029": "\u2029",
	}
	for name, ch := range chars {
		t.Run(name+"/comment", func(t *testing.T) {
			text := fmt.Sprintf("# home config %s trailing\nlisten:\n  http: \":8080\"\nstore:\n  retention: 24h\n", ch)
			checkCarryOutcome(t, text, "")
		})
		t.Run(name+"/comment-end-of-line", func(t *testing.T) {
			text := fmt.Sprintf("listen:\n  http: \":8080\"   # note %s\nstore:\n  retention: 24h\n", ch)
			checkCarryOutcome(t, text, "")
		})
		t.Run(name+"/value", func(t *testing.T) {
			text := fmt.Sprintf("listen:\n  http: \":8080\"\nreputation:\n  abuseIPDBKey: \"not-a-real-key%s0000\"\nstore:\n  retention: 24h\n", ch)
			checkCarryOutcome(t, text, ch)
		})
		t.Run(name+"/plain-value", func(t *testing.T) {
			text := fmt.Sprintf("listen:\n  http: \":8080\"\nreputation:\n  abuseIPDBKey: not-a-real-key%s0000\nstore:\n  retention: 24h\n", ch)
			checkCarryOutcome(t, text, ch)
		})
	}
}

// #1626: blank lines inside a block scalar stay as written.
func TestCarryForward1626BlankLinesInsideLiteralBlock(t *testing.T) {
	text := "listen:\n  http: \":8080\"\nreputation:\n  abuseIPDBKey: |\n    first\n\n\n    second\nstore:\n  retention: 24h\n"
	out, _, ok := carrySafely(t, text)
	if !ok {
		return
	}
	if !strings.Contains(out, "    first\n\n\n    second\n") {
		t.Errorf("two blank lines inside the | block were not kept:\n%q", out)
	}
}

func TestCarryForward1626BlankLinesInsideFoldedBlock(t *testing.T) {
	text := "listen:\n  http: \":8080\"\nreputation:\n  abuseIPDBKey: >\n    first\n\n\n    second\nstore:\n  retention: 24h\n"
	out, _, ok := carrySafely(t, text)
	if !ok {
		return
	}
	if !strings.Contains(out, "    first\n\n\n    second\n") {
		t.Errorf("two blank lines inside the > block were not kept:\n%q", out)
	}
}

// Guard of today's behaviour: runs of blank lines between settings
// are still reduced to one.
func TestCarryForward1626BlankRunsBetweenSettingsReduced(t *testing.T) {
	text := "listen:\n  http: \":8080\"\n\n\n\nstore:\n  retention: 24h\n"
	out, _, ok := carrySafely(t, text)
	if !ok {
		return
	}
	if strings.Contains(out, "\n\n\n") {
		t.Errorf("a run of blank lines between settings was not reduced to one:\n%q", out)
	}
	if !strings.Contains(out, "http: \":8080\"") || !strings.Contains(out, "retention: 24h") {
		t.Errorf("settings lost:\n%q", out)
	}
}

// A file with no settings is built from the template, as before the
// #1629 change: not returned unchanged, and no fatal problem.
func TestCarryForward1629NoSettingsFileUsesTemplate(t *testing.T) {
	for name, in := range map[string]string{
		"empty":        "",
		"only-comment": "# only a comment\n",
		"blank-lines":  "\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			out, problems, ok := carrySafely(t, in)
			if !ok {
				return
			}
			if out == in {
				t.Errorf("returned unchanged, want a file built from the template; problems: %+v", problems)
			}
			if !strings.Contains(out, "# schema:") || !strings.Contains(out, "# layout: 1") {
				t.Errorf("no template header in the result:\n%.200q", out)
			}
			if hasFatal(problems) {
				t.Errorf("fatal problem reported: %+v", problems)
			}
			if strings.TrimSpace(in) != "" && !strings.Contains(out, strings.TrimSpace(in)) {
				t.Errorf("the operator's comment was lost:\n%.200q", out)
			}
		})
	}
}

// TestCarryForwardChangesSayWhichTextTheirLineIsIn covers A6-F6 (#1637): a
// reported line is in the text Carry forward was given, and says so.
func TestCarryForwardChangesSayWhichTextTheirLineIsIn(t *testing.T) {
	_, changes, _ := CarryForward(v010Config, "v0.6.1")
	lined := 0
	for _, c := range changes {
		switch {
		case c.Line > 0 && c.LineIn != "before":
			t.Errorf("%s %s: line %d has lineIn %q, want \"before\"", c.Kind, c.Key, c.Line, c.LineIn)
		case c.Line == 0 && c.LineIn != "":
			t.Errorf("%s %s: no line but lineIn %q", c.Kind, c.Key, c.LineIn)
		}
		if c.Line > 0 {
			lined++
		}
	}
	if lined == 0 {
		t.Fatal("no change with a line to check")
	}
}
