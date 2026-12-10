// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"fmt"
	"go/constant"
	"go/types"
	"reflect"
	"sort"
	"strings"
)

// decl is one TypeScript declaration generated from a Go type.
type decl struct {
	obj      *types.TypeName
	name     string
	exported bool
	alias    bool     // "type X = ..." rather than "interface X {...}"
	body     []string // alias: one "= ..." line; interface: member lines
	built    bool
}

type constDecl struct {
	obj   *types.Const
	name  string
	value string
}

// stdTypes is the fixed table of standard-library types with their own wire
// form (design section 3).
var stdTypes = map[string]string{
	"time.Time":                    "string",
	"time.Duration":                "number",
	"encoding/json.RawMessage":     "unknown",
	"net/netip.Addr":               "string",
	"net/netip.Prefix":             "string",
	"net/netip.AddrPort":           "string",
	"encoding/json.Number":         "string",
	"encoding/json/jsontext.Value": "unknown",
}

func (g *generator) isModule(p *types.Package) bool { return p != nil && g.pkgs[p] != nil }

func (g *generator) marshals(t types.Type) string {
	for _, tt := range []types.Type{t, types.NewPointer(t)} {
		if types.Implements(tt, g.jsonMarshaler) {
			return "json.Marshaler"
		}
		if types.Implements(tt, g.textMarshaler) {
			return "encoding.TextMarshaler"
		}
	}
	return ""
}

// enumValues lists the constants of exactly type obj declared in obj's own
// package, in source order, without duplicates.
func (g *generator) enumValues(obj *types.TypeName) []string {
	scope := obj.Pkg().Scope()
	var cs []*types.Const
	for _, n := range scope.Names() {
		if c, ok := scope.Lookup(n).(*types.Const); ok && types.Identical(c.Type(), obj.Type()) {
			cs = append(cs, c)
		}
	}
	sort.Slice(cs, func(i, j int) bool { return g.less(cs[i], cs[j]) })
	var vals []string
	seen := map[string]bool{}
	for _, c := range cs {
		if c.Val().Kind() != constant.String {
			continue
		}
		v := tsString(constant.StringVal(c.Val()))
		if !seen[v] {
			seen[v] = true
			vals = append(vals, v)
		}
	}
	return vals
}

// ts maps a Go type to TypeScript. Errors are recorded against where.
func (g *generator) ts(t types.Type, where string) string {
	for a, ok := t.(*types.Alias); ok; a, ok = a.Rhs().(*types.Alias) {
		if o := a.Obj(); o.Pkg() != nil {
			if s, ok := stdTypes[o.Pkg().Path()+"."+o.Name()]; ok {
				return s
			}
		}
	}
	switch t := types.Unalias(t).(type) {
	case *types.Basic:
		return g.tsBasic(t, where)
	case *types.Pointer:
		return g.ts(t.Elem(), where) + " | null"
	case *types.Slice:
		if b, ok := t.Elem().Underlying().(*types.Basic); ok && b.Kind() == types.Uint8 && g.marshals(t.Elem()) == "" {
			return "string"
		}
		return arrayOf(g.ts(t.Elem(), where))
	case *types.Array:
		return arrayOf(g.ts(t.Elem(), where))
	case *types.Map:
		return g.tsMap(t, where)
	case *types.Interface:
		if t.Empty() {
			return "unknown"
		}
		g.errorf(where, "an interface type with methods has no fixed wire shape; use a concrete type or a ts:\"...\" tag")
		return "unknown"
	case *types.Struct:
		owner := where
		if i := strings.LastIndex(where, ": "); i >= 0 {
			owner = where[i+2:]
		}
		ms := g.members(t, owner, where)
		if len(ms) == 0 {
			return "Record<string, never>"
		}
		var parts []string
		for _, m := range ms {
			parts = append(parts, m.line)
		}
		return "{ " + strings.Join(parts, "; ") + " }"
	case *types.Named:
		return g.tsNamed(t, where, false)
	case *types.Chan:
		g.errorf(where, "a chan cannot be encoded as JSON; tag the field json:\"-\" or remove it")
	case *types.Signature:
		g.errorf(where, "a func cannot be encoded as JSON; tag the field json:\"-\" or remove it")
	case *types.TypeParam:
		g.errorf(where, "generic types are not supported on the API surface; use a concrete type")
	default:
		g.errorf(where, "unsupported type %s", t)
	}
	return "unknown"
}

func arrayOf(elem string) string {
	if strings.Contains(elem, " ") {
		return "(" + elem + ")[]"
	}
	return elem + "[]"
}

func (g *generator) tsBasic(b *types.Basic, where string) string {
	info := b.Info()
	switch {
	case info&types.IsBoolean != 0:
		return "boolean"
	case info&types.IsString != 0:
		return "string"
	case info&(types.IsInteger|types.IsFloat) != 0 && b.Kind() != types.Uintptr:
		return "number"
	}
	g.errorf(where, "type %s cannot be encoded as JSON", b)
	return "unknown"
}

func (g *generator) tsMap(m *types.Map, where string) string {
	val := g.ts(m.Elem(), where)
	key := types.Unalias(m.Key())
	if n, ok := key.(*types.Named); ok && g.isModule(n.Obj().Pkg()) {
		if b, ok := n.Underlying().(*types.Basic); ok && b.Kind() == types.String && g.isEnum(n.Obj()) {
			return "Partial<Record<" + g.tsNamed(n, where, false) + ", " + val + ">>"
		}
	}
	if b, ok := key.Underlying().(*types.Basic); ok {
		switch {
		case b.Info()&types.IsString != 0:
			return "Record<string, " + val + ">"
		case b.Info()&types.IsInteger != 0:
			return "Record<number, " + val + ">"
		}
	}
	g.errorf(where, "map key type %s is not supported; use a string or integer key", key)
	return "unknown"
}

func (g *generator) isEnum(obj *types.TypeName) bool {
	if d := g.typeDirs[obj]; d != nil && d.enumOpen {
		return true
	}
	return len(g.enumValues(obj)) > 0
}

// tsNamed maps a named type. root is true for a type marked
// //apitype:export, which is always declared.
func (g *generator) tsNamed(n *types.Named, where string, root bool) string {
	obj := n.Obj()
	if n.TypeParams().Len() > 0 || n.TypeArgs().Len() > 0 {
		g.errorf(where, "%s is generic; generic types are not supported on the API surface", obj.Name())
		return "unknown"
	}
	if obj.Pkg() == nil {
		g.errorf(where, "%s has no wire shape; use a concrete type", obj.Name())
		return "unknown"
	}
	full := obj.Pkg().Path() + "." + obj.Name()
	if !g.isModule(obj.Pkg()) {
		if s, ok := stdTypes[full]; ok {
			return s
		}
		if m := g.marshals(n); m != "" {
			g.errorf(where, "%s implements %s and is outside this module; it needs a row in the generator's standard-type table, or a ts:\"...\" tag on the field", full, m)
			return "unknown"
		}
		if b, ok := n.Underlying().(*types.Basic); ok {
			return g.tsBasic(b, where)
		}
		g.errorf(where, "%s is outside this module and has no entry in the generator's standard-type table; use a ts:\"...\" tag or a module type", full)
		return "unknown"
	}
	td := g.typeDirs[obj]
	if td != nil && td.as != "" {
		return td.as
	}
	if m := g.marshals(n); m != "" {
		g.errorf(where, "%s implements %s, so encoding/json does not use its fields; declare its wire shape with //apitype:as <TypeScript type> on the type", obj.Name(), m)
		return "unknown"
	}
	exported := td != nil && td.export
	switch u := n.Underlying().(type) {
	case *types.Struct:
		return g.require(obj)
	case *types.Basic:
		if exported || (u.Kind() == types.String && g.isEnum(obj)) {
			return g.require(obj)
		}
		return g.tsBasic(u, where)
	default:
		if exported || root {
			return g.require(obj)
		}
		return g.ts(u, where)
	}
}

// build fills in a declaration's body.
func (g *generator) build(d *decl) {
	if d.built {
		return
	}
	d.built = true
	obj := d.obj
	n := obj.Type().(*types.Named)
	where := g.where(obj.Pos(), obj.Name())
	switch u := n.Underlying().(type) {
	case *types.Struct:
		for _, m := range g.members(u, obj.Name(), where) {
			d.body = append(d.body, m.lines...)
		}
		return
	case *types.Basic:
		d.alias = true
		if u.Kind() == types.String {
			vals := g.enumValues(obj)
			if td := g.typeDirs[obj]; td != nil && td.enumOpen {
				vals = append(vals, "(string & {})")
			}
			if len(vals) > 0 {
				d.body = []string{"= " + strings.Join(vals, " | ")}
				return
			}
		}
		d.body = []string{"= " + g.tsBasic(u, where)}
	default:
		d.alias = true
		d.body = []string{"= " + g.ts(u, where)}
	}
}

// member is one rendered interface member.
type member struct {
	line  string   // single-line form, for inline object types
	lines []string // with doc comment, for interfaces
}

// jsonField is one field encoding/json would write.
type jsonField struct {
	name   string
	tagged bool
	index  []int
	depth  int
	v      *types.Var
	tag    reflect.StructTag
	opts   string
	viaPtr bool
}

// members lists st's fields as encoding/json writes them: embedded structs
// flattened by its dominant-field rule. ownerName and where name the
// struct in error messages.
func (g *generator) members(st *types.Struct, ownerName, where string) []member {
	fields := g.collectFields(st, where, ownerName)
	var out []member
	for _, f := range fields {
		fw := g.where(f.v.Pos(), ownerName+"."+f.v.Name())
		opt := f.viaPtr || hasOpt(f.opts, "omitempty") || hasOpt(f.opts, "omitzero")
		var typ string
		if override := f.tag.Get("ts"); override != "" {
			typ = override
		} else if p, ok := types.Unalias(f.v.Type()).(*types.Pointer); ok && (hasOpt(f.opts, "omitempty") || hasOpt(f.opts, "omitzero")) {
			typ = g.ts(p.Elem(), fw)
		} else {
			typ = g.ts(f.v.Type(), fw)
		}
		key := f.name
		if !isIdent(key) {
			key = tsString(key)
		}
		if opt {
			key += "?"
		}
		line := key + ": " + typ
		m := member{line: line}
		m.lines = append(m.lines, docLines("  ", g.docs[f.v])...)
		m.lines = append(m.lines, "  "+line+";")
		out = append(out, m)
	}
	return out
}

func hasOpt(opts, want string) bool {
	for _, o := range strings.Split(opts, ",") {
		if o == want {
			return true
		}
	}
	return false
}

func (g *generator) collectFields(st *types.Struct, where, ownerName string) []jsonField {
	type level struct {
		st     *types.Struct
		index  []int
		viaPtr bool
	}
	var all []jsonField
	next := []level{{st: st}}
	visited := map[*types.Struct]bool{}
	for depth := 0; len(next) > 0; depth++ {
		cur := next
		next = nil
		for _, l := range cur {
			if visited[l.st] {
				continue
			}
			visited[l.st] = true
			for i := 0; i < l.st.NumFields(); i++ {
				f := l.st.Field(i)
				tag := reflect.StructTag(l.st.Tag(i))
				jt := tag.Get("json")
				if jt == "-" {
					continue
				}
				name, opts, _ := strings.Cut(jt, ",")
				ft := types.Unalias(f.Type())
				et, isPtr := ft, false
				if f.Embedded() {
					if p, ok := ft.(*types.Pointer); ok {
						et, isPtr = types.Unalias(p.Elem()), true
					}
					_, isStruct := et.Underlying().(*types.Struct)
					if !f.Exported() && (!isStruct || isPtr) {
						continue
					}
				} else if !f.Exported() {
					continue
				}
				if hasOpt(opts, "string") {
					g.errorf(g.where(f.Pos(), ownerName+"."+f.Name()), "the ,string tag option is not supported; send the field as its own type")
					continue
				}
				index := append(append([]int(nil), l.index...), i)
				if est, isStruct := et.Underlying().(*types.Struct); f.Embedded() && name == "" && isStruct {
					next = append(next, level{st: est, index: index, viaPtr: l.viaPtr || isPtr})
					continue
				}
				n := name
				if n == "" {
					n = f.Name()
				}
				all = append(all, jsonField{name: n, tagged: name != "", index: index, depth: depth, v: f, tag: tag, opts: opts, viaPtr: l.viaPtr})
			}
		}
	}

	byName := map[string][]jsonField{}
	var names []string
	for _, f := range all {
		if _, ok := byName[f.name]; !ok {
			names = append(names, f.name)
		}
		byName[f.name] = append(byName[f.name], f)
	}
	var out []jsonField
	for _, n := range names {
		fs := byName[n]
		min := fs[0].depth
		for _, f := range fs {
			if f.depth < min {
				min = f.depth
			}
		}
		var top, tagged []jsonField
		for _, f := range fs {
			if f.depth == min {
				top = append(top, f)
				if f.tagged {
					tagged = append(tagged, f)
				}
			}
		}
		switch {
		case len(top) == 1:
			out = append(out, top[0])
		case len(tagged) == 1:
			out = append(out, tagged[0])
		default:
			var goNames []string
			for _, f := range top {
				goNames = append(goNames, f.v.Name())
			}
			g.errorf(where, "%s: fields %s are promoted at the same depth with the JSON name %q, so encoding/json drops both; rename one or give it a json tag",
				ownerName, strings.Join(goNames, " and "), n)
		}
	}
	sort.Slice(out, func(i, j int) bool { return lessIndex(out[i].index, out[j].index) })
	return out
}

func lessIndex(a, b []int) bool {
	for k := 0; k < len(a) && k < len(b); k++ {
		if a[k] != b[k] {
			return a[k] < b[k]
		}
	}
	return len(a) < len(b)
}

// addConst records a //apitype:const constant.
func (g *generator) addConst(c *types.Const, cd *constDirective) {
	name := cd.name
	if name == "" {
		name = upperSnake(c.Name())
	}
	var val string
	switch c.Val().Kind() {
	case constant.String:
		val = tsString(constant.StringVal(c.Val()))
	case constant.Int:
		val = c.Val().ExactString()
	case constant.Bool:
		val = c.Val().ExactString()
	default:
		g.errorf(g.where(c.Pos(), c.Name()), "//apitype:const supports string, integer and boolean constants")
		return
	}
	g.consts = append(g.consts, &constDecl{obj: c, name: name, value: val})
}

// tsString quotes s as a single-quoted TypeScript string literal.
func tsString(s string) string {
	var b strings.Builder
	b.WriteByte('\'')
	for _, r := range s {
		switch r {
		case '\'':
			b.WriteString(`\'`)
		case '\\':
			b.WriteString(`\\`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 || r == 0x2028 || r == 0x2029 || r == 0x7f {
				fmt.Fprintf(&b, `\u%04x`, r)
				continue
			}
			b.WriteRune(r)
		}
	}
	b.WriteByte('\'')
	return b.String()
}
