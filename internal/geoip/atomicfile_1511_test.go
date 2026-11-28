// SPDX-License-Identifier: AGPL-3.0-only

package geoip

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

// #1511: saveState writes the state file through internal/atomicfile
// rather than its own temp-file sequence. Scoped to saveState: fetchInto
// streams a download into a temp file, which is not a []byte write and
// is not part of this issue.
func TestSaveStateHasNoOwnCreateTemp1511(t *testing.T) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "refresh.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, d := range f.Decls {
		fn, ok := d.(*ast.FuncDecl)
		if !ok || fn.Name.Name != "saveState" {
			continue
		}
		found = true
		ast.Inspect(fn, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "CreateTemp" {
				if id, ok := sel.X.(*ast.Ident); ok && id.Name == "os" {
					t.Errorf("%s: os.CreateTemp call in saveState; write through internal/atomicfile instead", fset.Position(call.Pos()))
				}
			}
			return true
		})
	}
	if !found {
		t.Fatal("saveState not found in refresh.go")
	}
}
