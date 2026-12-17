// SPDX-License-Identifier: AGPL-3.0-only

package netclass_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// #1531: netclass, oui and geoip each keep their own reserved-range
// tables, deliberately, so that a change to one cannot widen what another
// dials or accepts. One shared test fails if they differ. The tables are
// unexported in three packages, and a test in one package cannot reach the
// others' unexported names (and an export_test.go is visible only to its own
// package), so this reads the string literals of each package's
// `var reservedV4` / `var reservedV6 = mustPrefixes(...)` from source.
func TestReservedRangeTablesAreEqualSets(t *testing.T) {
	pkgs := []string{"../netclass", "../oui", "../geoip"}
	for _, name := range []string{"reservedV4", "reservedV6"} {
		var base []string
		for i, dir := range pkgs {
			got := reservedTable(t, dir, name)
			if len(got) == 0 {
				t.Fatalf("%s: no %s table found", dir, name)
			}
			if i == 0 {
				base = got
				continue
			}
			if !equalStrings(base, got) {
				t.Errorf("%s in %s differs from %s:\n  %s: %v\n  %s: %v",
					name, dir, pkgs[0], pkgs[0], base, dir, got)
			}
		}
	}
}

// reservedTable returns the sorted, de-duplicated CIDR literals passed to
// the call that initialises the package-level variable name, searching
// every non-test file in dir so a move between files does not break it.
func reservedTable(t *testing.T, dir, name string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	var out []string
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") || strings.HasSuffix(e.Name(), "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, filepath.Join(dir, e.Name()), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.VAR {
				continue
			}
			for _, spec := range gd.Specs {
				vs := spec.(*ast.ValueSpec)
				for i, id := range vs.Names {
					if id.Name != name || i >= len(vs.Values) {
						continue
					}
					ast.Inspect(vs.Values[i], func(n ast.Node) bool {
						if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
							s, err := strconv.Unquote(lit.Value)
							if err != nil {
								t.Fatal(err)
							}
							out = append(out, s)
						}
						return true
					})
				}
			}
		}
	}
	sort.Strings(out)
	uniq := out[:0]
	for i, s := range out {
		if i == 0 || s != out[i-1] {
			uniq = append(uniq, s)
		}
	}
	return uniq
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
