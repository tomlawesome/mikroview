// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"path/filepath"
	"sort"
	"strings"
)

const directivePrefix = "//apitype:"

// typeDirective is what the //apitype: lines on a type declaration say.
type typeDirective struct {
	export     bool
	exportName string
	as         string
	enumOpen   bool
}

type constDirective struct {
	name string
}

// generator holds one run's state.
type generator struct {
	root      string
	fset      *token.FileSet
	pkgs      map[*types.Package]*modPkg
	typeDirs  map[*types.TypeName]*typeDirective
	constDirs map[*types.Const]*constDirective
	docs      map[types.Object]string
	decls     map[*types.TypeName]*decl
	queue     []*types.TypeName
	consts    []*constDecl
	errs      map[string]bool

	jsonMarshaler, textMarshaler *types.Interface
}

// generate loads the packages matching patterns in the module at dir and
// returns the TypeScript declarations of their API surface.
func generate(dir string, patterns ...string) ([]byte, error) {
	root, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if len(patterns) == 0 {
		patterns = []string{"./..."}
	}
	fset, mods, err := load(root, patterns)
	if err != nil {
		return nil, err
	}
	g := &generator{
		root:      root,
		fset:      fset,
		pkgs:      map[*types.Package]*modPkg{},
		typeDirs:  map[*types.TypeName]*typeDirective{},
		constDirs: map[*types.Const]*constDirective{},
		docs:      map[types.Object]string{},
		decls:     map[*types.TypeName]*decl{},
		errs:      map[string]bool{},
	}
	g.jsonMarshaler = marshalerInterface("MarshalJSON")
	g.textMarshaler = marshalerInterface("MarshalText")
	for _, m := range mods {
		g.pkgs[m.types] = m
	}
	for _, m := range mods {
		g.readPackage(m)
	}
	if err := g.err(); err != nil {
		return nil, err
	}

	// Roots: marked types and constants in the packages the patterns match.
	var roots []*types.TypeName
	for obj, d := range g.typeDirs {
		if d.export && g.pkgs[obj.Pkg()].isRoot {
			roots = append(roots, obj)
		}
	}
	sort.Slice(roots, func(i, j int) bool { return g.less(roots[i], roots[j]) })
	for _, obj := range roots {
		if d := g.typeDirs[obj]; d.as != "" {
			g.declareAs(obj, d)
			continue
		}
		g.tsNamed(obj.Type().(*types.Named), g.where(obj.Pos(), obj.Name()), true)
	}
	for len(g.queue) > 0 {
		obj := g.queue[0]
		g.queue = g.queue[1:]
		g.build(g.decls[obj])
	}
	var cobjs []*types.Const
	for c := range g.constDirs {
		if g.pkgs[c.Pkg()].isRoot {
			cobjs = append(cobjs, c)
		}
	}
	sort.Slice(cobjs, func(i, j int) bool { return g.less(cobjs[i], cobjs[j]) })
	for _, c := range cobjs {
		g.addConst(c, g.constDirs[c])
	}
	g.checkCollisions()
	if err := g.err(); err != nil {
		return nil, err
	}
	return g.emit(), nil
}

func marshalerInterface(method string) *types.Interface {
	byteSlice := types.NewSlice(types.Typ[types.Byte])
	errType := types.Universe.Lookup("error").Type()
	sig := types.NewSignatureType(nil, nil, nil, nil,
		types.NewTuple(types.NewVar(token.NoPos, nil, "", byteSlice), types.NewVar(token.NoPos, nil, "", errType)), false)
	return types.NewInterfaceType([]*types.Func{types.NewFunc(token.NoPos, nil, method, sig)}, nil).Complete()
}

func (g *generator) less(a, b types.Object) bool {
	pa, pb := g.fset.Position(a.Pos()), g.fset.Position(b.Pos())
	if pa.Filename != pb.Filename {
		return pa.Filename < pb.Filename
	}
	return pa.Offset < pb.Offset
}

// where renders "file.go:12: Name" for error messages, the file relative to
// the module directory.
func (g *generator) where(pos token.Pos, name string) string {
	p := g.fset.Position(pos)
	file := p.Filename
	if rel, err := filepath.Rel(g.root, file); err == nil {
		file = rel
	}
	return fmt.Sprintf("%s:%d: %s", filepath.ToSlash(file), p.Line, name)
}

func (g *generator) errorf(where, format string, args ...any) {
	g.errs[where+": "+fmt.Sprintf(format, args...)] = true
}

func (g *generator) err() error {
	if len(g.errs) == 0 {
		return nil
	}
	var list []string
	for e := range g.errs {
		list = append(list, e)
	}
	sort.Strings(list)
	return errors.New(strings.Join(list, "\n"))
}

// readPackage records the directives and doc comments of one module package,
// and refuses any //apitype: line that is unknown or not on a declaration it
// applies to.
func (g *generator) readPackage(m *modPkg) {
	for _, f := range m.files {
		used := map[*ast.Comment]bool{}
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok {
				continue
			}
			for _, spec := range gd.Specs {
				doc := specDoc(spec, gd)
				switch s := spec.(type) {
				case *ast.TypeSpec:
					obj, _ := m.info.Defs[s.Name].(*types.TypeName)
					if obj == nil {
						continue
					}
					g.docs[obj] = docText(doc)
					g.readTypeDirectives(obj, doc, used)
				case *ast.ValueSpec:
					for _, n := range s.Names {
						if obj, ok := m.info.Defs[n].(*types.Const); ok {
							g.docs[obj] = docText(doc)
						}
					}
					if gd.Tok == token.CONST {
						g.readConstDirectives(m, s, doc, used)
					}
				}
			}
		}
		for _, cg := range f.Comments {
			for _, c := range cg.List {
				if strings.HasPrefix(c.Text, directivePrefix) && !used[c] {
					g.errorf(g.where(c.Pos(), c.Text), "a directive must be in the doc comment of a type or constant declaration")
				}
			}
		}
	}
	// Struct fields at any depth (anonymous structs included) carry docs.
	for _, f := range m.files {
		ast.Inspect(f, func(n ast.Node) bool {
			if st, ok := n.(*ast.StructType); ok {
				g.readFieldDocs(m, st)
			}
			return true
		})
	}
}

func specDoc(spec ast.Spec, gd *ast.GenDecl) *ast.CommentGroup {
	var doc *ast.CommentGroup
	switch s := spec.(type) {
	case *ast.TypeSpec:
		doc = s.Doc
	case *ast.ValueSpec:
		doc = s.Doc
	}
	if doc == nil && !gd.Lparen.IsValid() {
		doc = gd.Doc
	}
	return doc
}

func (g *generator) readFieldDocs(m *modPkg, st *ast.StructType) {
	for _, fld := range st.Fields.List {
		text := docText(fld.Doc)
		if text == "" {
			continue
		}
		for _, n := range fld.Names {
			if obj := m.info.Defs[n]; obj != nil {
				g.docs[obj] = text
			}
		}
		if len(fld.Names) == 0 { // embedded
			ast.Inspect(fld.Type, func(n ast.Node) bool {
				if id, ok := n.(*ast.Ident); ok {
					if obj := m.info.Defs[id]; obj != nil {
						g.docs[obj] = text
					}
				}
				return true
			})
		}
	}
}

// directives returns the //apitype: lines of a doc comment as word, argument.
func directives(doc *ast.CommentGroup, used map[*ast.Comment]bool) (out []struct {
	c         *ast.Comment
	word, arg string
}) {
	if doc == nil {
		return nil
	}
	for _, c := range doc.List {
		if !strings.HasPrefix(c.Text, directivePrefix) {
			continue
		}
		used[c] = true
		rest := strings.TrimPrefix(c.Text, directivePrefix)
		word, arg, _ := strings.Cut(rest, " ")
		out = append(out, struct {
			c         *ast.Comment
			word, arg string
		}{c, strings.TrimSpace(word), strings.TrimSpace(arg)})
	}
	return out
}

func (g *generator) readTypeDirectives(obj *types.TypeName, doc *ast.CommentGroup, used map[*ast.Comment]bool) {
	ds := directives(doc, used)
	if len(ds) == 0 {
		return
	}
	td := &typeDirective{}
	seen := map[string]bool{}
	for _, d := range ds {
		w := g.where(d.c.Pos(), obj.Name())
		if seen[d.word] {
			g.errorf(w, "//apitype:%s appears twice", d.word)
			continue
		}
		seen[d.word] = true
		switch d.word {
		case "export":
			td.export = true
			if d.arg != "" {
				if !isIdent(d.arg) {
					g.errorf(w, "//apitype:export %q is not a TypeScript identifier", d.arg)
				}
				td.exportName = d.arg
			}
		case "as":
			if d.arg == "" {
				g.errorf(w, "//apitype:as needs the TypeScript type of the wire form, e.g. //apitype:as string")
			}
			td.as = d.arg
		case "enum":
			if d.arg != "open" {
				g.errorf(w, "//apitype:enum takes one argument, open; got %q", d.arg)
			}
			if b, ok := obj.Type().Underlying().(*types.Basic); !ok || b.Kind() != types.String {
				g.errorf(w, "//apitype:enum open applies to a named string type, and %s is not one", obj.Name())
			}
			td.enumOpen = true
		case "const":
			g.errorf(w, "//apitype:const applies to constants, not to the type %s; use //apitype:export", obj.Name())
		default:
			g.errorf(w, "unknown directive //apitype:%s; the known ones are export, as, enum open and const", d.word)
		}
	}
	g.typeDirs[obj] = td
}

func (g *generator) readConstDirectives(m *modPkg, s *ast.ValueSpec, doc *ast.CommentGroup, used map[*ast.Comment]bool) {
	ds := directives(doc, used)
	if len(ds) == 0 {
		return
	}
	name := s.Names[0].Name
	for _, d := range ds {
		w := g.where(d.c.Pos(), name)
		if d.word != "const" {
			if d.word == "export" || d.word == "as" || d.word == "enum" {
				g.errorf(w, "//apitype:%s applies to types, not to the constant %s; use //apitype:const", d.word, name)
			} else {
				g.errorf(w, "unknown directive //apitype:%s; the known ones are export, as, enum open and const", d.word)
			}
			continue
		}
		if d.arg != "" && len(s.Names) > 1 {
			g.errorf(w, "//apitype:const with a name applies to one constant; split the declaration")
			continue
		}
		if d.arg != "" && !isIdent(d.arg) {
			g.errorf(w, "//apitype:const %q is not a TypeScript identifier", d.arg)
			continue
		}
		for _, n := range s.Names {
			if obj, ok := m.info.Defs[n].(*types.Const); ok {
				g.constDirs[obj] = &constDirective{name: d.arg}
			}
		}
	}
}

func docText(cg *ast.CommentGroup) string {
	if cg == nil {
		return ""
	}
	var lines []string
	for _, l := range strings.Split(cg.Text(), "\n") {
		if strings.HasPrefix(l, "apitype:") || strings.HasPrefix(l, directivePrefix) {
			continue
		}
		lines = append(lines, strings.TrimRight(l, " \t"))
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	for len(lines) > 0 && lines[0] == "" {
		lines = lines[1:]
	}
	return strings.Join(lines, "\n")
}

func isIdent(s string) bool {
	if s == "" {
		return false
	}
	for i, r := range s {
		ok := r == '_' || r == '$' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 0 && r >= '0' && r <= '9')
		if !ok {
			return false
		}
	}
	return true
}

// tsName is the TypeScript name of a declared Go type.
func (g *generator) tsName(obj *types.TypeName) string {
	if d := g.typeDirs[obj]; d != nil && d.export {
		if d.exportName != "" {
			return d.exportName
		}
		return upperFirst(obj.Name())
	}
	return obj.Name()
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// upperSnake turns MaxGenerations or quietWindow into MAX_GENERATIONS or
// QUIET_WINDOW, keeping acronyms together (HTTPPort is HTTP_PORT).
func upperSnake(s string) string {
	rs := []rune(s)
	var b strings.Builder
	isUpper := func(r rune) bool { return r >= 'A' && r <= 'Z' }
	isLowerOrDigit := func(r rune) bool { return (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') }
	for i, r := range rs {
		if i > 0 && isUpper(r) && r != '_' {
			prev := rs[i-1]
			nextLower := i+1 < len(rs) && rs[i+1] >= 'a' && rs[i+1] <= 'z'
			if isLowerOrDigit(prev) || (isUpper(prev) && nextLower) {
				b.WriteByte('_')
			}
		}
		b.WriteString(strings.ToUpper(string(r)))
	}
	return b.String()
}

// require puts a module type into the output (once) and returns its name.
func (g *generator) require(obj *types.TypeName) string {
	if d, ok := g.decls[obj]; ok {
		return d.name
	}
	d := &decl{obj: obj, name: g.tsName(obj)}
	if td := g.typeDirs[obj]; td != nil {
		d.exported = td.export
	}
	g.decls[obj] = d
	g.queue = append(g.queue, obj)
	return d.name
}

// declareAs emits an exported alias for a marked type with //apitype:as.
func (g *generator) declareAs(obj *types.TypeName, td *typeDirective) {
	d := &decl{obj: obj, name: g.tsName(obj), exported: true, body: []string{"= " + td.as}, alias: true, built: true}
	g.decls[obj] = d
}

func (g *generator) checkCollisions() {
	byName := map[string][]*types.TypeName{}
	for obj, d := range g.decls {
		byName[d.name] = append(byName[d.name], obj)
	}
	for name, objs := range byName {
		if len(objs) < 2 {
			continue
		}
		sort.Slice(objs, func(i, j int) bool { return g.less(objs[i], objs[j]) })
		var full []string
		for _, o := range objs {
			full = append(full, o.Pkg().Path()+"."+o.Name())
		}
		g.errorf(g.where(objs[1].Pos(), name),
			"%s all become the TypeScript name %s; give one of them another name with //apitype:export <Name>",
			strings.Join(full, " and "), name)
	}
	cnames := map[string]*constDecl{}
	for _, c := range g.consts {
		if prev, ok := cnames[c.name]; ok {
			g.errorf(g.where(c.obj.Pos(), c.obj.Name()), "constants %s and %s both become %s; name one with //apitype:const <NAME>",
				prev.obj.Pkg().Path()+"."+prev.obj.Name(), c.obj.Pkg().Path()+"."+c.obj.Name(), c.name)
		}
		cnames[c.name] = c
	}
}
