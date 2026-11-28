// SPDX-License-Identifier: AGPL-3.0-only

package persist_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"testing"
)

// #1514: runPersistLoop and persistFlushInterval live once, in
// internal/persist. The four registries that used to carry a copy may not
// declare either again. (internal/decommission keeps its own constant and
// is deliberately not checked.)
func TestNoRegistryKeepsItsOwnPersistLoop1514(t *testing.T) {
	files := []string{
		"../hosts/register.go",
		"../seen/register.go",
		"../baseline/register.go",
		"../device/mac_registry.go",
	}
	fset := token.NewFileSet()
	for _, name := range files {
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, d := range f.Decls {
			if fn, ok := d.(*ast.FuncDecl); ok && fn.Name.Name == "runPersistLoop" {
				t.Errorf("%s: declares %s; use persist.DirtyLoop instead", fset.Position(fn.Pos()), fn.Name.Name)
			}
		}
	}

	// persistFlushInterval: no declaration in any file of the four packages,
	// tests included (a test shrinks the interval through DirtyLoopOptions).
	for _, dir := range []string{"../hosts", "../seen", "../baseline", "../device"} {
		matches, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil || len(matches) == 0 {
			t.Fatalf("no Go files in %s (err %v)", dir, err)
		}
		for _, name := range matches {
			f, err := parser.ParseFile(fset, name, nil, 0)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			ast.Inspect(f, func(n ast.Node) bool {
				vs, ok := n.(*ast.ValueSpec)
				if !ok {
					return true
				}
				for _, id := range vs.Names {
					if id.Name == "persistFlushInterval" {
						t.Errorf("%s: declares persistFlushInterval; use persist.DefaultFlushInterval or DirtyLoopOptions.FlushInterval", fset.Position(id.Pos()))
					}
				}
				return true
			})
		}
	}
}
