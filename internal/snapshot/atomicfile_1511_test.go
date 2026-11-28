// SPDX-License-Identifier: AGPL-3.0-only

package snapshot

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// #1511: the temp-file, chmod, write, fsync, rename sequence lives once in
// internal/atomicfile. This package may not carry a copy of it.
func TestNoOwnCreateTemp1511(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "CreateTemp" {
				if id, ok := sel.X.(*ast.Ident); ok && id.Name == "os" {
					t.Errorf("%s: os.CreateTemp call; write through internal/atomicfile instead", fset.Position(call.Pos()))
				}
			}
			return true
		})
	}
}
