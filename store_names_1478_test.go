// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// storeNamesNotInTable are server stores the persist upgrade tests have no
// recorded file for, so internal/persist's productionStoreName table
// leaves them out. A store added to the server must either go in that
// table or be listed here on purpose (#1478).
var storeNamesNotInTable = map[string]bool{
	"settings": true, "device_registry": true, "mac_registry": true,
	"rule_usage": true, "seen_values": true, "baseline": true,
	"audit": true, "suggestions": true, "droplist": true, "prefs": true,
	"engine_state": true, "decommission": true, "setup": true,
}

// serverStoreNames reads this package's own non-test source: every
// backendFor / authBackendFor call whose path argument is cfg.Section.Field
// gives file base name (the config default) -> store name.
func serverStoreNames(t *testing.T) map[string]string {
	t.Helper()
	fset := token.NewFileSet()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	var files []*ast.File
	consts := map[string]string{}
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() || !strings.HasSuffix(n, ".go") || strings.HasSuffix(n, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, n, nil, 0)
		if err != nil {
			t.Fatalf("parsing %s: %v", n, err)
		}
		files = append(files, f)
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.CONST {
				continue
			}
			for _, s := range gd.Specs {
				vs := s.(*ast.ValueSpec)
				for i, id := range vs.Names {
					if i < len(vs.Values) {
						if bl, ok := vs.Values[i].(*ast.BasicLit); ok && bl.Kind == token.STRING {
							consts[id.Name], _ = strconv.Unquote(bl.Value)
						}
					}
				}
			}
		}
	}

	cfg, err := config.LoadWithoutSecretFiles("")
	if err != nil {
		t.Fatalf("default config: %v", err)
	}
	defaultPath := func(sel *ast.SelectorExpr) (string, bool) {
		inner, ok := sel.X.(*ast.SelectorExpr)
		if !ok {
			return "", false
		}
		sec := reflect.ValueOf(cfg).FieldByName(inner.Sel.Name)
		if !sec.IsValid() || sec.Kind() != reflect.Struct {
			return "", false
		}
		fv := sec.FieldByName(sel.Sel.Name)
		if !fv.IsValid() || fv.Kind() != reflect.String || fv.String() == "" {
			return "", false
		}
		return filepath.Base(fv.String()), true
	}

	got := map[string]string{}
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) < 3 {
				return true
			}
			fn, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || (fn.Sel.Name != "backendFor" && fn.Sel.Name != "authBackendFor") {
				return true
			}
			var name string
			switch a := call.Args[1].(type) {
			case *ast.BasicLit:
				name, _ = strconv.Unquote(a.Value)
			case *ast.Ident:
				name = consts[a.Name]
			}
			path, ok := call.Args[2].(*ast.SelectorExpr)
			if name == "" || !ok {
				return true
			}
			file, ok := defaultPath(path)
			if !ok {
				return true
			}
			if prev, dup := got[file]; dup && prev != name {
				t.Errorf("%s is opened under two store names, %q and %q", file, prev, name)
			}
			got[file] = name
			return true
		})
	}
	if len(got) < 15 {
		t.Fatalf("found only %d store files in the server source; the reader has stopped matching it", len(got))
	}
	return got
}

// productionTable reads the file-to-store-name table out of internal/persist's
// productionStoreName, which a root test cannot import.
func productionTable(t *testing.T) map[string]string {
	t.Helper()
	path := filepath.Join("internal", "persist", "upgrade_gauntlet_test.go")
	f, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	table := map[string]string{}
	for _, d := range f.Decls {
		fd, ok := d.(*ast.FuncDecl)
		if !ok || fd.Name.Name != "productionStoreName" {
			continue
		}
		ast.Inspect(fd, func(n ast.Node) bool {
			cl, ok := n.(*ast.CompositeLit)
			if !ok {
				return true
			}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				k, kok := kv.Key.(*ast.BasicLit)
				v, vok := kv.Value.(*ast.BasicLit)
				if kok && vok {
					ks, _ := strconv.Unquote(k.Value)
					vs, _ := strconv.Unquote(v.Value)
					table[ks] = vs
				}
			}
			return true
		})
	}
	if len(table) == 0 {
		t.Fatalf("no table found in productionStoreName (%s)", path)
	}
	return table
}

// The persist upgrade tests seal files under productionStoreName's copy of
// the names the server uses. Nothing else checks the copy: this does, so a
// renamed store here, or a store file the table lacks, fails (#1478).
func TestPersistUpgradeStoreNameTableMatchesServer(t *testing.T) {
	server := serverStoreNames(t)
	table := productionTable(t)

	for file, name := range table {
		if got, ok := server[file]; !ok {
			t.Errorf("table lists %s (%q) but the server opens no store at that default file", file, name)
		} else if got != name {
			t.Errorf("table says %s is store %q; the server opens it as %q", file, name, got)
		}
	}
	for file, name := range server {
		if _, ok := table[file]; !ok && !storeNamesNotInTable[name] {
			t.Errorf("the server opens %s as store %q, which productionStoreName lacks: add it there, or to storeNamesNotInTable", file, name)
		}
	}
}
