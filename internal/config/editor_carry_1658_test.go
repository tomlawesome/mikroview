// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"reflect"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"
)

const removedKey1658 = "detectorSettingsStorePath"

// decode1658 parses text as a YAML mapping, failing the test if it cannot.
func decode1658(t *testing.T, what, text string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := yaml.Unmarshal([]byte(text), &m); err != nil {
		t.Fatalf("%s is not valid YAML: %v\n%q", what, err, text)
	}
	return m
}

// emptyish1658 reports whether v is nil or an empty map (what a section
// left with no keys may legitimately decode to).
func emptyish1658(v any) bool {
	if v == nil {
		return true
	}
	m, ok := v.(map[string]any)
	return ok && len(m) == 0
}

// checkRemoval1658 runs CarryForward on in, which holds flags.<removedKey>,
// and checks: the result parses, the removed key is gone, and every other
// value decodes exactly as before (layout is not asserted).
func checkRemoval1658(t *testing.T, in string) {
	t.Helper()
	out, _, ok := carrySafely(t, in)
	if !ok {
		return
	}
	before := decode1658(t, "input", in)
	after := decode1658(t, "result", out)

	want := map[string]any{}
	for k, v := range before {
		want[k] = v
	}
	var flagsWant map[string]any
	if f, ok := before["flags"].(map[string]any); ok {
		flagsWant = map[string]any{}
		for k, v := range f {
			if k != removedKey1658 {
				flagsWant[k] = v
			}
		}
	}
	delete(want, "flags")

	for k, v := range want {
		if !reflect.DeepEqual(after[k], v) {
			t.Errorf("setting %q changed: %#v -> %#v\nresult: %q", k, v, after[k], out)
		}
	}
	got := after["flags"]
	if len(flagsWant) == 0 {
		if !emptyish1658(got) {
			t.Errorf("flags should be empty after the removal, got %#v\nresult: %q", got, out)
		}
	} else if !reflect.DeepEqual(got, flagsWant) {
		t.Errorf("flags changed: want %#v, got %#v\nresult: %q", flagsWant, got, out)
	}
	if m, ok := got.(map[string]any); ok {
		if _, has := m[removedKey1658]; has {
			t.Errorf("removed key still present\nresult: %q", out)
		}
	}
}

// 1. Removed key with a multi-line value. Fails today: the block's lines
// become the value of flags ("cannot construct !!str into config.Flags").
func TestCarryForwardRemovedMultiLineValue1658(t *testing.T) {
	checkRemoval1658(t, "flags:\n  "+removedKey1658+": |\n    /a\n    /b\nstore:\n  retention: 24h\n")
}

// Same, with a kept key before and after, so lost or re-attached lines show.
func TestCarryForwardRemovedMultiLineKeepsNeighbours1658(t *testing.T) {
	checkRemoval1658(t, "flags:\n  note: |\n    keep1\n    keep2\n  "+removedKey1658+": |\n    /a\n    /b\n  other: \"q: x\"\nstore:\n  retention: 24h\n")
}

// Removed key holding a folded block and a multi-line plain scalar.
func TestCarryForwardRemovedFoldedAndPlainValue1658(t *testing.T) {
	checkRemoval1658(t, "flags:\n  "+removedKey1658+": >-\n    /a\n    /b\n  other: 1\nstore:\n  retention: 24h\n")
	checkRemoval1658(t, "flags:\n  "+removedKey1658+": /a\n    /b\n  other: 1\nstore:\n  retention: 24h\n")
}

// 2. Removed key right after a keep block: the blank line after it must
// not join the |+ value. Fails today: flags.note becomes "a\n\n".
func TestCarryForwardRemovedAfterKeepBlock1658(t *testing.T) {
	checkRemoval1658(t, "flags:\n  note: |+\n    a\n  "+removedKey1658+": /x\n\n  other: 1\n")
}

// 3. A keep block at the end of the file with no final newline must not
// gain one. Fails today: listen.http becomes "a\n".
func TestCarryForwardKeepBlockAtEOFNoNewline1658(t *testing.T) {
	in := "store:\n  retention: 24h\nlisten:\n  http: |+\n    a"
	out, _, ok := carrySafely(t, in)
	if !ok {
		return
	}
	after := decode1658(t, "result", out)
	listen, _ := after["listen"].(map[string]any)
	if listen["http"] != "a" {
		t.Errorf("listen.http = %#v, want %q\nresult: %q", listen["http"], "a", out)
	}
	if !reflect.DeepEqual(after["store"], decode1658(t, "input", in)["store"]) {
		t.Errorf("store changed: %#v", after["store"])
	}
}

// Guard (passes today): single-line value removed between single-line values.
func TestCarryForwardRemovedSingleLineGuard1658(t *testing.T) {
	checkRemoval1658(t, "flags:\n  a: 1\n  "+removedKey1658+": /x\n  b: two\nstore:\n  retention: 24h\n")
}

// Guard (passes today): a keep block that ends with a newline in the
// file stays as it is when nothing is removed next to it.
func TestCarryForwardKeepBlockWithNewlineGuard1658(t *testing.T) {
	in := "store:\n  retention: 24h\nlisten:\n  http: |+\n    a\n\n"
	out, _, ok := carrySafely(t, in)
	if !ok {
		return
	}
	listen, _ := decode1658(t, "result", out)["listen"].(map[string]any)
	if listen["http"] != "a\n\n" {
		t.Errorf("listen.http = %#v, want %q\nresult: %q", listen["http"], "a\n\n", out)
	}
}

// #1659: a leading byte-order mark is dropped and the file is rewritten as
// it would be without the mark.
func checkBOM1659(t *testing.T, body string) {
	t.Helper()
	const bom = "\ufeff"
	plain, _, ok := carrySafely(t, body)
	if !ok {
		return
	}
	out, problems, ok := carrySafely(t, bom+body)
	if !ok {
		return
	}
	if strings.Contains(out, bom) {
		t.Errorf("result still contains the byte-order mark:\n%q", out)
	}
	if _, err := parseOnly1659(out); err != nil {
		t.Errorf("result does not parse: %v\n%q", err, out)
	}
	if out != plain {
		t.Errorf("result differs from the one without the mark:\nwith:    %q\nwithout: %q", out, plain)
	}
	for _, p := range problems {
		if p.Severity == TextFatal {
			t.Errorf("fatal problem reported: %+v", p)
		}
	}
}

func parseOnly1659(text string) (map[string]any, error) {
	var m map[string]any
	err := yaml.Unmarshal([]byte(text), &m)
	return m, err
}

// Fails today: the mark lands after the banner and the result does not parse.
func TestCarryForwardLeadingBOMBeforeSetting1659(t *testing.T) {
	checkBOM1659(t, "listen:\n  http: \":8080\"\n")
}

// Fails today: same, for a mark before a comment.
func TestCarryForwardLeadingBOMBeforeComment1659(t *testing.T) {
	checkBOM1659(t, "# my config\nlisten:\n  http: \":8080\"\n")
}
