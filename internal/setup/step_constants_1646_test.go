// SPDX-License-Identifier: AGPL-3.0-only

package setup

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// #1646: the front end's setup step numbers come from generated constants,
// not from numbers typed into frontend/src/lib/setupsteps.ts.
//
// This is a Go test, not a vitest one, because the second half needs the
// package's own constants evaluated (go/types, so an `iota` or a derived
// constant still counts) and the first half only needs the .ts file read as
// text, the way internal/config's detector_copy_1649_test.go reads
// detectorCopy.ts. A vitest test could not see which Go constants are marked.
// "No literal" is checked on the one table the issue names, RECORD_NUMBERS:
// after comments are stripped, each entry's value must be a bare identifier
// that setupsteps.ts imports from './api.gen', never a number.
//
// Robust to formatting and comment edits: comments are stripped, entries are
// matched by key, imports may be multi-line or aliased.

const (
	setupstepsTS = "../../frontend/src/lib/setupsteps.ts"
	apiGenTS     = "../../frontend/src/lib/api.gen.ts"
)

// recordNumbers is the frozen step numbering (setupsteps.ts RECORD_NUMBERS'
// own comment: "Walking order can change; this cannot, or every stored mark
// changes meaning"), keyed as the table is.
var recordNumbers = map[string]string{
	"ca": "1", "syslog": "2", "rules": "3", "push": "4",
	"name": "5", "backup": "6", "register": "7", "block": "8",
}

func readText(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(b)
}

// stripTSComments blanks // and /* */ comments, keeping newlines.
func stripTSComments(s string) string {
	blank := func(m string) string { return regexp.MustCompile(`[^\n]`).ReplaceAllString(m, " ") }
	s = regexp.MustCompile(`(?s)/\*.*?\*/`).ReplaceAllStringFunc(s, blank)
	return regexp.MustCompile(`//[^\n]*`).ReplaceAllStringFunc(s, blank)
}

// generatedConsts reads `export const NAME = value;` lines from api.gen.ts.
func generatedConsts(t *testing.T) map[string]string {
	t.Helper()
	out := map[string]string{}
	re := regexp.MustCompile(`(?m)^export const ([A-Z][A-Z0-9_]*) = ([^;\n]+);?\s*$`)
	for _, m := range re.FindAllStringSubmatch(readText(t, apiGenTS), -1) {
		out[m[1]] = strings.TrimSpace(m[2])
	}
	return out
}

// upperSnake mirrors scripts/apitypes' naming of an unnamed constant.
func upperSnake(s string) string {
	rs := []rune(s)
	var b strings.Builder
	up := func(r rune) bool { return r >= 'A' && r <= 'Z' }
	lowDigit := func(r rune) bool { return (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') }
	for i, r := range rs {
		if i > 0 && up(r) {
			prev := rs[i-1]
			nextLower := i+1 < len(rs) && rs[i+1] >= 'a' && rs[i+1] <= 'z'
			if lowDigit(prev) || (up(prev) && nextLower) {
				b.WriteByte('_')
			}
		}
		b.WriteString(strings.ToUpper(string(r)))
	}
	return b.String()
}

type refuseImporter struct{}

func (refuseImporter) Import(path string) (*types.Package, error) {
	return nil, fmt.Errorf("not needed: %s", path)
}

// markedIntConsts returns the integer constants in this package marked
// //apitype:const, as emitted name -> value.
func markedIntConsts(t *testing.T) map[string]string {
	t.Helper()
	fset := token.NewFileSet()
	var files []*ast.File
	paths, _ := filepath.Glob("*.go")
	sort.Strings(paths)
	for _, p := range paths {
		if strings.HasSuffix(p, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, p, nil, parser.ParseComments)
		if err != nil {
			t.Fatalf("parse %s: %v", p, err)
		}
		files = append(files, f)
	}
	info := &types.Info{Defs: map[*ast.Ident]types.Object{}}
	conf := types.Config{Importer: refuseImporter{}, Error: func(error) {}}
	_, _ = conf.Check("setup", fset, files, info)

	directive := func(groups ...*ast.CommentGroup) (string, bool) {
		for _, g := range groups {
			if g == nil {
				continue
			}
			for _, c := range g.List {
				if f := strings.Fields(c.Text); len(f) > 0 && f[0] == "//apitype:const" {
					if len(f) > 1 {
						return f[1], true
					}
					return "", true
				}
			}
		}
		return "", false
	}

	out := map[string]string{}
	for _, f := range files {
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.CONST {
				continue
			}
			for _, sp := range gd.Specs {
				vs := sp.(*ast.ValueSpec)
				arg, ok := directive(vs.Doc, gd.Doc)
				if !ok || (len(gd.Specs) > 1 && vs.Doc == nil) {
					continue
				}
				for _, id := range vs.Names {
					c, ok := info.Defs[id].(*types.Const)
					if !ok || c.Val().Kind() != constant.Int {
						continue
					}
					name := arg
					if name == "" {
						name = upperSnake(id.Name)
					}
					out[name] = c.Val().ExactString()
				}
			}
		}
	}
	return out
}

// recordTable returns RECORD_NUMBERS' entries, key -> value text.
func recordTable(t *testing.T, code string) map[string]string {
	t.Helper()
	m := regexp.MustCompile(`(?s)export const RECORD_NUMBERS[^=]*=\s*\{(.*?)\n\}`).FindStringSubmatch(code)
	if m == nil {
		t.Fatalf("%s: RECORD_NUMBERS table not found", setupstepsTS)
	}
	out := map[string]string{}
	for _, e := range regexp.MustCompile(`(\w+)\s*:\s*([^,\n}]+)`).FindAllStringSubmatch(m[1], -1) {
		out[e[1]] = strings.TrimSpace(e[2])
	}
	return out
}

// importsFromGen returns local name -> exported name for every name
// setupsteps.ts imports from './api.gen'.
func importsFromGen(code string) map[string]string {
	out := map[string]string{}
	re := regexp.MustCompile(`(?s)import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]\./api\.gen['"]`)
	for _, m := range re.FindAllStringSubmatch(code, -1) {
		for _, part := range strings.Split(m[1], ",") {
			f := strings.Fields(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(part), "type ")))
			switch {
			case len(f) == 1:
				out[f[0]] = f[0]
			case len(f) == 3 && f[1] == "as":
				out[f[2]] = f[0]
			}
		}
	}
	return out
}

// Every number in the front end's step table is a generated constant.
func TestStepTableNumbersAreGeneratedConstants1646(t *testing.T) {
	code := stripTSComments(readText(t, setupstepsTS))
	table := recordTable(t, code)
	imports := importsFromGen(code)
	gen := generatedConsts(t)

	for _, key := range sortedKeys(recordNumbers) {
		want := recordNumbers[key]
		val, ok := table[key]
		if !ok {
			t.Errorf("RECORD_NUMBERS has no %q entry", key)
			continue
		}
		if regexp.MustCompile(`^[\d_]+$`).MatchString(val) {
			t.Errorf("setupsteps.ts RECORD_NUMBERS.%s is the literal %s; use the constant generated from internal/setup", key, val)
			continue
		}
		exported, imported := imports[val]
		if !imported {
			t.Errorf("setupsteps.ts RECORD_NUMBERS.%s = %s, which is not imported from './api.gen'", key, val)
			continue
		}
		if got, ok := gen[exported]; !ok {
			t.Errorf("RECORD_NUMBERS.%s uses %s, which api.gen.ts does not export", key, exported)
		} else if got != want {
			t.Errorf("RECORD_NUMBERS.%s uses %s = %s in api.gen.ts, want step number %s", key, exported, got, want)
		}
	}
	for key := range table {
		if _, ok := recordNumbers[key]; !ok {
			t.Errorf("RECORD_NUMBERS has an unexpected entry %q; add it to recordNumbers here if a step was added", key)
		}
	}
}

// The generated constants equal the step numbers in internal/setup: every
// number 1..8 is a //apitype:const here, and api.gen.ts holds each marked
// constant with the same value.
func TestGeneratedStepConstantsMatchSetup1646(t *testing.T) {
	marked := markedIntConsts(t)
	gen := generatedConsts(t)

	have := map[string]bool{}
	for _, v := range marked {
		have[v] = true
	}
	for _, key := range sortedKeys(recordNumbers) {
		n := recordNumbers[key]
		if !have[n] {
			t.Errorf("internal/setup marks no //apitype:const constant equal to %s (step %q)", n, key)
		}
	}
	for name, v := range marked {
		got, ok := gen[name]
		if !ok {
			t.Errorf("internal/setup marks %s = %s but api.gen.ts does not export it; run go run ./scripts/apitypes", name, v)
		} else if got != v {
			t.Errorf("api.gen.ts has %s = %s, internal/setup has %s", name, got, v)
		}
	}
}

func sortedKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
