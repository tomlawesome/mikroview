// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// #1765 (ADR-0008 M4): no server file name, Go identifier, import path or
// string literal names the old theme pack. The word is assembled and this
// file is skipped, so it does not trip itself; the allowlist is empty.
func TestServerNamesNoThemePack(t *testing.T) {
	word := "gl" + "ass"
	var bad []string
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case "node_modules", ".git", ".worktrees", "frontend", "vendor":
				return filepath.SkipDir
			}
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || filepath.Base(path) == "server_names_no_theme_pack_1765_test.go" {
			return nil
		}
		if strings.Contains(strings.ToLower(path), word) {
			bad = append(bad, path+": name")
		}
		fset := token.NewFileSet()
		f, perr := parser.ParseFile(fset, path, nil, 0)
		if perr != nil {
			t.Errorf("%s: %v", path, perr)
			return nil
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.Ident:
				if strings.Contains(strings.ToLower(x.Name), word) {
					bad = append(bad, fset.Position(x.Pos()).String()+": identifier "+x.Name)
				}
			case *ast.BasicLit:
				if x.Kind == token.STRING {
					if s, uerr := strconv.Unquote(x.Value); uerr == nil && strings.Contains(strings.ToLower(s), word) {
						bad = append(bad, fset.Position(x.Pos()).String()+": string "+x.Value)
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range bad {
		t.Errorf("%s names the old theme pack", b)
	}
}
