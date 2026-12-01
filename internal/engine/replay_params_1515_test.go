// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"go/ast"
	"go/parser"
	"go/token"
	"math"
	"os"
	"strings"
	"testing"
	"time"
)

// Tests (#1515) for the one replay-params helper in params.go:
//
//	applyReplayParams(defID, schema, candidate) (replayOverrides, error)
//	replayOverrides.Float / Int / Window
//
// They also check that toFloat, which gave NaN for float32 and int64, is gone.

const replayDef = "def_1515"

var replayHelperSchema = []ParamSchema{
	{Name: "f", Type: ParamTypeFloat, Min: floatBound(0)},
	{Name: "n", Type: ParamTypeInt, Min: floatBound(1)},
	{Name: "w", Type: ParamTypeDuration, Min: durationBound(time.Second)},
}

// replayHelperUnboundedSchema has a duration with no minimum, so a zero or
// negative value gets past validation and reaches Window's own check.
var replayHelperUnboundedSchema = []ParamSchema{
	{Name: "w", Type: ParamTypeDuration},
}

func mustApply(t *testing.T, schema []ParamSchema, candidate Params) replayOverrides {
	t.Helper()
	o, err := applyReplayParams(replayDef, schema, candidate)
	if err != nil {
		t.Fatalf("applyReplayParams(%v): unexpected error: %v", candidate, err)
	}
	return o
}

func TestApplyReplayParamsEmptyCandidateKeepsCurrent1515(t *testing.T) {
	for name, candidate := range map[string]Params{"nil": nil, "empty": {}} {
		t.Run(name, func(t *testing.T) {
			o := mustApply(t, replayHelperSchema, candidate)
			if got := o.Float("f", 2.5); got != 2.5 {
				t.Errorf("Float = %v, want the current 2.5", got)
			}
			if got := o.Int("n", 9); got != 9 {
				t.Errorf("Int = %d, want the current 9", got)
			}
			got, err := o.Window("w", 30*time.Second)
			if err != nil {
				t.Fatalf("Window: unexpected error: %v", err)
			}
			if got != 30*time.Second {
				t.Errorf("Window = %s, want the current 30s", got)
			}
		})
	}
}

func TestApplyReplayParamsEmptyCandidateAcceptsAnySchema1515(t *testing.T) {
	// No candidate means nothing to validate, even against no schema at all.
	o := mustApply(t, nil, nil)
	if got := o.Float("anything", 1.5); got != 1.5 {
		t.Errorf("Float = %v, want the current 1.5", got)
	}
}

func TestApplyReplayParamsUnknownParam1515(t *testing.T) {
	_, err := applyReplayParams(replayDef, replayHelperSchema, Params{"bogus": 1})
	if err == nil {
		t.Fatal("applyReplayParams succeeded with an unknown param, want an error")
	}
	want := `engine: definition "def_1515": replay candidate params: param "bogus" is not declared in this definition's schema`
	if err.Error() != want {
		t.Errorf("error = %q, want %q", err.Error(), want)
	}
}

func TestApplyReplayParamsWrongTypeIsAValidationError1515(t *testing.T) {
	_, err := applyReplayParams(replayDef, replayHelperSchema, Params{"f": "fast"})
	if err == nil {
		t.Fatal("applyReplayParams succeeded with a string for a float param, want an error")
	}
	want := `engine: definition "def_1515": replay candidate params: param "f": want a number, got string`
	if err.Error() != want {
		t.Errorf("error = %q, want %q", err.Error(), want)
	}
}

func TestReplayOverridesFloatNeverNaN1515(t *testing.T) {
	cases := []struct {
		name  string
		value any
		want  float64
	}{
		{"float64", float64(2.5), 2.5},
		{"float32", float32(1.5), 1.5},
		{"int", int(3), 3},
		{"int64", int64(4), 4},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			o := mustApply(t, replayHelperSchema, Params{"f": c.value})
			// A current value that differs from the candidate, so a
			// helper that ignored the candidate cannot pass by accident.
			got := o.Float("f", 99)
			if math.IsNaN(got) {
				t.Fatalf("Float for a %s value = NaN", c.name)
			}
			if got != c.want {
				t.Errorf("Float for a %s value = %v, want %v", c.name, got, c.want)
			}
		})
	}
}

func TestReplayOverridesFloatAbsentKeepsCurrent1515(t *testing.T) {
	o := mustApply(t, replayHelperSchema, Params{"n": 5})
	if got := o.Float("f", 2.5); got != 2.5 {
		t.Errorf("Float for an absent param = %v, want the current 2.5", got)
	}
}

func TestReplayOverridesInt1515(t *testing.T) {
	o := mustApply(t, replayHelperSchema, Params{"n": 7})
	if got := o.Int("n", 9); got != 7 {
		t.Errorf("Int for a present param = %d, want 7", got)
	}
	// A whole-number float64, as a JSON body carries it.
	o = mustApply(t, replayHelperSchema, Params{"n": float64(8)})
	if got := o.Int("n", 9); got != 8 {
		t.Errorf("Int for a whole-number float64 = %d, want 8", got)
	}
	o = mustApply(t, replayHelperSchema, Params{"f": 1.5})
	if got := o.Int("n", 9); got != 9 {
		t.Errorf("Int for an absent param = %d, want the current 9", got)
	}
}

func TestReplayOverridesWindowPresent1515(t *testing.T) {
	o := mustApply(t, replayHelperSchema, Params{"w": "90s"})
	got, err := o.Window("w", 30*time.Second)
	if err != nil {
		t.Fatalf("Window: unexpected error: %v", err)
	}
	if got != 90*time.Second {
		t.Errorf("Window = %s, want 1m30s", got)
	}
}

func TestReplayOverridesWindowAbsentKeepsCurrent1515(t *testing.T) {
	o := mustApply(t, replayHelperSchema, Params{"f": 1.5})
	got, err := o.Window("w", 45*time.Second)
	if err != nil {
		t.Fatalf("Window: unexpected error: %v", err)
	}
	if got != 45*time.Second {
		t.Errorf("Window = %s, want the current 45s", got)
	}
}

// An unparseable or out-of-range duration is caught by applyReplayParams
// itself (ValidateParams parses it and checks the schema's bounds), so it
// carries the "replay candidate params" wording, not the "replay candidate
// window" one.
func TestApplyReplayParamsBadWindowIsAValidationError1515(t *testing.T) {
	cases := []struct {
		name string
		raw  any
		want string
	}{
		{"unparseable", "nonsense",
			`engine: definition "def_1515": replay candidate params: param "w": invalid duration "nonsense": time: invalid duration "nonsense"`},
		{"below the schema minimum", "500ms",
			`engine: definition "def_1515": replay candidate params: param "w": value 5e+08 is below the minimum 1e+09`},
		{"not a string", 60,
			`engine: definition "def_1515": replay candidate params: param "w": want a duration string (e.g. "60s"), got int`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := applyReplayParams(replayDef, replayHelperSchema, Params{"w": c.raw})
			if err == nil {
				t.Fatalf("applyReplayParams succeeded for window %v, want an error", c.raw)
			}
			if err.Error() != c.want {
				t.Errorf("error = %q, want %q", err.Error(), c.want)
			}
		})
	}
}

func TestReplayOverridesWindowMustBePositive1515(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		current time.Duration
		want    string
	}{
		{"zero candidate", "0s", time.Minute,
			`engine: definition "def_1515": replay window must be positive, got 0s`},
		{"negative candidate", "-5s", time.Minute,
			`engine: definition "def_1515": replay window must be positive, got -5s`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			o := mustApply(t, replayHelperUnboundedSchema, Params{"w": c.raw})
			_, err := o.Window("w", c.current)
			if err == nil {
				t.Fatalf("Window succeeded for %q, want an error", c.raw)
			}
			if err.Error() != c.want {
				t.Errorf("error = %q, want %q", err.Error(), c.want)
			}
		})
	}
}

// With no candidate the stored value is checked too, as the three window
// definitions do today (replay_declarative.go's own comment calls this
// "unreachable in practice" but still enforced).
func TestReplayOverridesWindowAbsentNonPositiveCurrent1515(t *testing.T) {
	o := mustApply(t, replayHelperUnboundedSchema, nil)
	_, err := o.Window("w", 0)
	if err == nil {
		t.Fatal("Window succeeded with a zero current window, want an error")
	}
	want := `engine: definition "def_1515": replay window must be positive, got 0s`
	if err.Error() != want {
		t.Errorf("error = %q, want %q", err.Error(), want)
	}
	_, err = o.Window("w", -2*time.Second)
	if err == nil {
		t.Fatal("Window succeeded with a negative current window, want an error")
	}
	want = `engine: definition "def_1515": replay window must be positive, got -2s`
	if err.Error() != want {
		t.Errorf("error = %q, want %q", err.Error(), want)
	}
}

// toFloat returned NaN for float32 and int64; asFloat is the one numeric
// coercion, so no function named toFloat may remain in the package.
func TestToFloatIsNoLongerDeclared1515(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	fset := token.NewFileSet()
	checked := 0
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		checked++
		for _, decl := range f.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if d.Recv == nil && d.Name.Name == "toFloat" {
					t.Errorf("%s declares func toFloat; the one numeric coercion is asFloat (params.go)", name)
				}
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					if vs, ok := spec.(*ast.ValueSpec); ok {
						for _, n := range vs.Names {
							if n.Name == "toFloat" {
								t.Errorf("%s declares toFloat; the one numeric coercion is asFloat (params.go)", name)
							}
						}
					}
				}
			}
		}
	}
	if checked == 0 {
		t.Fatal("found no non-test .go files to check")
	}
}
