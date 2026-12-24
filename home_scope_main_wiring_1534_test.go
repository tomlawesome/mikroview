// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// #1534: home_scope_wiring_1481_test.go proves installHomeScope reaches the
// engine, hosts and dossier. These four are handed the scope by main()
// itself; parsing main.go shows each call is still there.

func exprText(e ast.Expr) string {
	switch v := e.(type) {
	case *ast.Ident:
		return v.Name
	case *ast.SelectorExpr:
		return exprText(v.X) + "." + v.Sel.Name
	case *ast.UnaryExpr:
		return exprText(v.X)
	}
	return ""
}

// mainWiring lists which of the four hand-overs the body of main() in src
// contains.
func mainWiring(t *testing.T, src string) map[string]bool {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), "main.go", src, 0)
	if err != nil {
		t.Fatalf("parse main.go: %v", err)
	}
	found := map[string]bool{}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Name.Name != "main" || fn.Recv != nil {
			continue
		}
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			switch v := n.(type) {
			case *ast.CallExpr:
				sel, ok := v.Fun.(*ast.SelectorExpr)
				if ok && sel.Sel.Name == "SetHomeScope" && len(v.Args) == 1 && exprText(v.Args[0]) == "homeScope" {
					found[exprText(sel.X)+".SetHomeScope"] = true
				}
			case *ast.CompositeLit:
				typ := exprText(v.Type)
				for _, elt := range v.Elts {
					kv, ok := elt.(*ast.KeyValueExpr)
					if !ok {
						continue
					}
					key := exprText(kv.Key)
					if typ == "geoip.Options" && key == "Home" && exprText(kv.Value) == "homeScope" {
						found["geoip Home"] = true
					}
					if typ == "api.Server" && key == "HomeNetworks" && exprText(kv.Value) == "cfg.Networks.Home" {
						found["api HomeNetworks"] = true
					}
				}
			}
			return true
		})
	}
	return found
}

var mainWiringWant = []string{"rep.SetHomeScope", "geoip Home", "st.SetHomeScope", "api HomeNetworks"}

func TestMainHandsHomeScopeOn(t *testing.T) {
	raw, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	got := mainWiring(t, string(raw))
	for _, w := range mainWiringWant {
		if !got[w] {
			t.Errorf("main() no longer hands the home scope to %s", w)
		}
	}
}

// Each hand-over, removed from a scratch copy of main.go, must be reported
// missing -- and only that one.
func TestMainHomeScopeCheckCanFail(t *testing.T) {
	raw, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ missing, line string }{
		{"rep.SetHomeScope", "rep.SetHomeScope(homeScope)"},
		{"geoip Home", "Home:     homeScope,"},
		{"st.SetHomeScope", "st.SetHomeScope(homeScope)"},
		{"api HomeNetworks", "HomeNetworks:            cfg.Networks.Home,"},
	} {
		t.Run(tc.missing, func(t *testing.T) {
			src := string(raw)
			if strings.Count(src, tc.line) != 1 {
				t.Fatalf("expected %q exactly once in main.go; update this test with the code", tc.line)
			}
			got := mainWiring(t, strings.Replace(src, tc.line, "", 1))
			for _, w := range mainWiringWant {
				if want := w != tc.missing; got[w] != want {
					t.Errorf("without %q: %s found = %v, want %v", tc.line, w, got[w], want)
				}
			}
		})
	}
}
