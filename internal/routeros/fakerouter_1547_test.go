// SPDX-License-Identifier: AGPL-3.0-only

package routeros_test

import (
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

// fakeRouter runs the RouterOS script MikroView generates, for the one
// thing reading its text cannot show: what a router holds when the script
// is cut short part-way, or a row goes while it runs (#1547).
//
// It is a model, not a router. It knows only the script forms the push
// script and the blocklist loaders use, and it stops the test on any other.
// Three behaviours carry the tests, each with its source:
//
//   - a list refuses an address it already holds, "already have such entry"
//     (7.24.4-blocklist.log, section 5: the repeated 198.51.100.0/24 is
//     counted as skipped);
//   - `get` of a property on an id that has gone answers nothing and raises
//     no error (seen on RouterOS 7.23.3 and 7.25.3, #1833). The "no such
//     item" error is kept for a `get` whose id is empty, as a `get [find
//     ...]` that found nothing is (docs/routeros-verification-logs/
//     7.23.3-find.log, lines 309-321), and for remove and set on a gone id;
//   - remove and set over a [find ...] change one entry at a time.
//
// TestFakeRouterMatchesTheRecordedHostileRun holds it to a recorded run.
type fakeRouter struct {
	menus  map[string][]*fakeItem
	held   map[string]bool // address-list "menu|list|address"
	nextID int
	now    string            // what a new entry's creation-time reads
	web    map[string]string // url -> body
	posts  []string          // bodies sent with http-method=post
	log    []string          // "<level> <message>"
	reads  int               // /file read calls
	finds  map[string]int    // find calls, by menu

	// afterWrite, when set, runs after every single-entry change.
	afterWrite func()
	// beforeGet, when set, runs before every `get`, and may change the
	// router or return an error for the get to fail with.
	beforeGet func(menu, id, prop string) error
	// beforeSet is the same for a change to one entry.
	beforeSet func(menu, id string) error
}

type fakeItem struct {
	id    string
	props map[string]any
}

type (
	rosErr   struct{ msg string } // a runtime error, which :onerror catches
	powerCut struct{}             // ends everything; nothing catches it
	rosID    string
	entry    struct {
		key string
		val any
	}
	// rosArr is a RouterOS array; an entry's key is "" in a plain list.
	rosArr []entry
)

func newFakeRouter() *fakeRouter {
	return &fakeRouter{menus: map[string][]*fakeItem{}, held: map[string]bool{}, web: map[string]string{}, now: "2026-10-01 04:31:07"}
}

const (
	menuV4   = "ip/firewall/address-list"
	menuV6   = "ipv6/firewall/address-list"
	fileMenu = "file"
)

// run executes src as one script. A runtime error nothing in it caught
// comes back as err; cut says the power went.
func (r *fakeRouter) run(src string) (cut bool, err error) {
	defer func() {
		switch p := recover().(type) {
		case nil:
		case powerCut:
			cut = true
		case rosErr:
			err = fmt.Errorf("%s", p.msg)
		default:
			panic(p)
		}
	}()
	p := &rosParser{src: src}
	r.exec(p.block(false), &scope{vars: map[string]any{}})
	return false, nil
}

func (r *fakeRouter) wrote() {
	if r.afterWrite != nil {
		r.afterWrite()
	}
}

func fail(format string, a ...any) { panic(rosErr{fmt.Sprintf(format, a...)}) }

func heldKey(menu string, it *fakeItem) string {
	return menu + "|" + text(it.props["list"]) + "|" + text(it.props["address"])
}

func isAddressList(menu string) bool { return menu == menuV4 || menu == menuV6 }

func (r *fakeRouter) add(menu string, props map[string]any) string {
	r.nextID++
	it := &fakeItem{id: fmt.Sprintf("*%X", r.nextID), props: props}
	if isAddressList(menu) {
		it.props["address"] = normalAddress(text(props["address"]))
		if r.held[heldKey(menu, it)] {
			fail("failure: already have such entry")
		}
		r.held[heldKey(menu, it)] = true
		it.props["creation-time"] = r.now
	}
	r.menus[menu] = append(r.menus[menu], it)
	r.wrote()
	return it.id
}

func (r *fakeRouter) remove(menu, id string) {
	i := slices.IndexFunc(r.menus[menu], func(it *fakeItem) bool { return it.id == id })
	if i < 0 {
		fail("no such item")
	}
	if isAddressList(menu) {
		delete(r.held, heldKey(menu, r.menus[menu][i]))
	}
	r.menus[menu] = slices.Delete(r.menus[menu], i, i+1)
	r.wrote()
}

func (r *fakeRouter) set(menu, id string, props map[string]any) {
	it := r.item(menu, id)
	if it == nil {
		fail("no such item")
	}
	if r.beforeSet != nil {
		if err := r.beforeSet(menu, id); err != nil {
			fail("%v", err)
		}
	}
	if isAddressList(menu) {
		moved := &fakeItem{props: map[string]any{"list": it.props["list"], "address": it.props["address"]}}
		for k, v := range props {
			moved.props[k] = v
		}
		if key := heldKey(menu, moved); key != heldKey(menu, it) {
			if r.held[key] {
				fail("failure: already have such entry")
			}
			delete(r.held, heldKey(menu, it))
			r.held[key] = true
		}
	}
	for k, v := range props {
		it.props[k] = v
	}
	r.wrote()
}

func (r *fakeRouter) item(menu, id string) *fakeItem {
	for _, it := range r.menus[menu] {
		if it.id == id {
			return it
		}
	}
	return nil
}

// addresses is what list holds, sorted.
func (r *fakeRouter) addresses(menu, list string) []string {
	out := []string{}
	for _, it := range r.menus[menu] {
		if text(it.props["list"]) == list {
			out = append(out, text(it.props["address"]))
		}
	}
	slices.Sort(out)
	return out
}

func normalAddress(s string) string {
	if p, err := netip.ParsePrefix(s); err == nil {
		if p.IsSingleIP() {
			return p.Addr().String()
		}
		return p.Masked().String()
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		fail("invalid value for argument address: %s", s)
	}
	return a.String()
}

// --- the script: parsing ---

type (
	node interface{}
	lit  struct{ v any }
	varN struct{ name string }
	strN struct{ parts []node }
	arrN struct {
		keys []node // nil entry: no key
		vals []node
	}
	opN struct {
		op   string
		l, r node
	}
	blockN struct{ stmts []node }
	arg    struct {
		key string // "" for a positional argument
		val node
	}
	cmdN struct {
		menu  string // "" for a bare verb, which uses the menu around it
		verb  string // ":if" and the like for a language command
		args  []arg
		where node
	}
	propN struct{ name string } // a property inside find or print's where
)

type rosParser struct {
	src string
	pos int
}

func (p *rosParser) die(what string) {
	from, to := max(0, p.pos-60), min(len(p.src), p.pos+60)
	panic(fmt.Sprintf("the fake router does not know this script form (%s) at %d: %q >>> %q", what, p.pos, p.src[from:p.pos], p.src[p.pos:to]))
}

func (p *rosParser) peek() byte {
	if p.pos >= len(p.src) {
		return 0
	}
	return p.src[p.pos]
}

func (p *rosParser) has(s string) bool { return strings.HasPrefix(p.src[p.pos:], s) }

func (p *rosParser) eat(s string) bool {
	if p.has(s) {
		p.pos += len(s)
		return true
	}
	return false
}

func (p *rosParser) want(s string) {
	if !p.eat(s) {
		p.die("want " + s)
	}
}

func (p *rosParser) blanks() {
	for p.peek() == ' ' || p.peek() == '\t' {
		p.pos++
	}
}

func (p *rosParser) space() {
	for {
		switch p.peek() {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

func (p *rosParser) match(re *regexp.Regexp) string {
	m := re.FindString(p.src[p.pos:])
	p.pos += len(m)
	return m
}

var (
	reWord = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]*`)
	reKey  = regexp.MustCompile(`^[.A-Za-z][A-Za-z0-9.-]*`)
	reVar  = regexp.MustCompile(`^[A-Za-z0-9_]+`)
	reBare = regexp.MustCompile(`^[^\s;\[\](){}"$]+`)
	// reLit is a number, address or prefix inside ( ), where "." and "/"
	// after anything else are operators.
	reLit = regexp.MustCompile(`^(?:[0-9]+(?:\.[0-9]+){3}(?:/[0-9]+)?|[0-9a-f]*:[0-9a-f:]+(?:/[0-9]+)?|[0-9]+)`)
	reOp  = regexp.MustCompile(`^(?:\|\||&&|!=|<=|>=|<<|>>|->|or\b|and\b|in\b|[=<>~.+*&|,-])`)
	verbs = map[string]bool{"add": true, "set": true, "remove": true, "find": true, "get": true, "print": true, "fetch": true, "read": true, "run": true, "unset": true}
)

// block reads statements to the closing brace, or to the end.
func (p *rosParser) block(braced bool) *blockN {
	b := &blockN{}
	for {
		p.space()
		switch c := p.peek(); {
		case c == 0 && !braced:
			return b
		case c == '}' && braced:
			p.pos++
			return b
		case c == ';':
			p.pos++
		case c == '#':
			for p.peek() != '\n' && p.peek() != 0 {
				p.pos++
			}
		case c == '{':
			p.pos++
			b.stmts = append(b.stmts, p.block(true))
		default:
			b.stmts = append(b.stmts, p.command())
		}
	}
}

func (p *rosParser) command() *cmdN {
	c := &cmdN{}
	switch {
	case p.eat(":"):
		c.verb = ":" + p.match(reWord)
	case p.eat("/"):
		var path []string
		for {
			w := p.match(reWord)
			if w == "" {
				p.die("menu path")
			}
			if verbs[w] {
				c.menu, c.verb = strings.Join(path, "/"), w
				break
			}
			path = append(path, w)
			if !p.eat("/") {
				p.blanks()
			}
		}
	default:
		c.verb = p.match(reWord)
		if !verbs[c.verb] {
			p.die("command")
		}
	}
	for {
		p.blanks()
		switch p.peek() {
		case 0, '\n', ';', ']', '}':
			return c
		}
		if c.verb == "find" || c.verb == "print" {
			if c.verb == "print" && (p.eat("as-value") || p.eat("count-only")) {
				c.args = append(c.args, arg{"", lit{"count-only"}})
				if strings.HasSuffix(p.src[:p.pos], "as-value") {
					c.args[len(c.args)-1].val = lit{"as-value"}
				}
				continue
			}
			p.eat("where")
			c.where = p.predicate()
			continue
		}
		c.args = append(c.args, p.argument(c.verb))
	}
}

func (p *rosParser) argument(verb string) arg {
	start := p.pos
	if k := p.match(reKey); k != "" && p.eat("=") {
		if p.peek() == '{' && (verb != ":foreach" || k != "in") && k != "value" {
			p.pos++
			return arg{k, p.block(true)}
		}
		return arg{k, p.value()}
	}
	p.pos = start
	return arg{"", p.value()}
}

// value is one argument: no operators outside ( ).
func (p *rosParser) value() node {
	switch p.peek() {
	case '"', '$', '(', '[', '{':
		return p.primary()
	}
	w := p.match(reBare)
	if w == "" {
		p.die("value")
	}
	return lit{bareValue(w)}
}

func bareValue(w string) any {
	if n, err := strconv.ParseInt(w, 10, 64); err == nil {
		return n
	}
	switch w {
	case "yes", "true":
		return true
	case "no", "false":
		return false
	}
	if w[0] >= '0' && w[0] <= '9' || strings.Contains(w, ":") {
		if a, err := netip.ParseAddr(w); err == nil {
			return a
		}
		if x, err := netip.ParsePrefix(w); err == nil {
			return x
		}
	}
	return w
}

func (p *rosParser) primary() node {
	switch {
	case p.eat("!"):
		return opN{"!", p.primary(), nil}
	case p.peek() == '"':
		return p.str()
	case p.eat("$"):
		return varN{p.match(reVar)}
	case p.eat("("):
		e := p.expr(0)
		p.space()
		p.want(")")
		return e
	case p.eat("["):
		p.space()
		c := p.command()
		p.space()
		p.want("]")
		return c
	case p.eat("{"):
		a := arrN{}
		for {
			p.space()
			if p.eat("}") {
				return a
			}
			if p.eat(";") {
				continue
			}
			v := p.element()
			p.space()
			if p.eat("=") {
				a.keys, a.vals = append(a.keys, v), append(a.vals, p.element())
				continue
			}
			a.keys, a.vals = append(a.keys, nil), append(a.vals, v)
		}
	}
	if w := p.match(reLit); w != "" {
		return lit{bareValue(w)}
	}
	p.die("expression")
	return nil
}

// element is an array's member: a bare one ends at its own ";".
func (p *rosParser) element() node { p.space(); return p.value() }

var precedence = map[string]int{",": 1, "or": 2, "||": 2, "and": 3, "&&": 3, "=": 4, "!=": 4, "<": 4, ">": 4, "<=": 4, ">=": 4, "~": 4, "in": 4, ".": 5, "+": 6, "-": 6, "*": 7, "<<": 8, ">>": 8, "&": 9, "|": 9, "->": 10}

func (p *rosParser) expr(floor int) node {
	p.space()
	l := p.primary()
	for {
		p.space()
		at := p.pos
		op := p.match(reOp)
		if op == "" {
			return l
		}
		if precedence[op] <= floor {
			p.pos = at
			return l
		}
		l = opN{op, l, p.expr(precedence[op])}
	}
}

// predicate is the condition of a find or a print: properties compared
// with values, side by side or joined by and.
func (p *rosParser) predicate() node {
	p.blanks()
	var n node
	switch {
	case p.eat("!"):
		n = opN{"!", p.predicateTerm(), nil}
	default:
		n = p.predicateTerm()
	}
	p.blanks()
	if !p.eat("and ") {
		p.eat("&& ")
	}
	p.blanks()
	switch p.peek() {
	case 0, ']', ')', ';', '\n', '}':
		return n
	}
	return opN{"and", n, p.predicate()}
}

func (p *rosParser) predicateTerm() node {
	if p.eat("(") {
		n := p.predicate()
		p.blanks()
		p.want(")")
		return n
	}
	name := p.match(reKey)
	if name == "" {
		p.die("find condition")
	}
	for _, op := range []string{"!=", "=", "~"} {
		if p.eat(op) {
			return opN{op, propN{name}, p.value()}
		}
	}
	return opN{"=", propN{name}, lit{true}}
}

func (p *rosParser) str() node {
	p.want(`"`)
	var parts []node
	var b strings.Builder
	flush := func() {
		if b.Len() > 0 {
			parts = append(parts, lit{b.String()})
			b.Reset()
		}
	}
	for {
		switch c := p.peek(); c {
		case 0:
			p.die("unterminated string")
		case '"':
			p.pos++
			flush()
			if len(parts) == 0 {
				return lit{""}
			}
			return strN{parts}
		case '$':
			p.pos++
			flush()
			switch p.peek() {
			case '(', '[':
				parts = append(parts, p.primary())
			default:
				parts = append(parts, varN{p.match(reVar)})
			}
		case '\\':
			p.pos++
			e := p.peek()
			p.pos++
			switch e {
			case 'n':
				b.WriteByte('\n')
			case 'r':
				b.WriteByte('\r')
			case 't':
				b.WriteByte('\t')
			case '"', '\\', '$', '?':
				b.WriteByte(e)
			default:
				n, err := strconv.ParseUint(p.src[p.pos-1:p.pos+1], 16, 8)
				if err != nil {
					p.die("escape")
				}
				b.WriteByte(byte(n))
				p.pos++
			}
		default:
			b.WriteByte(c)
			p.pos++
		}
	}
}

// --- the script: running ---

type scope struct {
	vars map[string]any
	up   *scope
	menu string // the menu a bare verb inside [ ] belongs to
	item *fakeItem
}

func (s *scope) child() *scope {
	return &scope{vars: map[string]any{}, up: s, menu: s.menu, item: s.item}
}

func (s *scope) find(name string) *scope {
	for ; s != nil; s = s.up {
		if _, ok := s.vars[name]; ok {
			return s
		}
	}
	return nil
}

// exec runs a block's statements in s; true means :continue.
func (r *fakeRouter) exec(b *blockN, s *scope) bool {
	for _, st := range b.stmts {
		switch st := st.(type) {
		case *blockN:
			if r.exec(st, s.child()) {
				return true
			}
		case *cmdN:
			if _, again := r.command(st, s); again {
				return true
			}
		}
	}
	return false
}

func (c *cmdN) named(key string) node {
	for _, a := range c.args {
		if a.key == key {
			return a.val
		}
	}
	return nil
}

func (r *fakeRouter) command(c *cmdN, s *scope) (out any, again bool) {
	if !strings.HasPrefix(c.verb, ":") {
		return r.menuCommand(c, s), false
	}
	do := func(key string, in *scope) bool {
		b, ok := c.named(key).(*blockN)
		return ok && r.exec(b, in.child())
	}
	val := func(i int) any {
		if i >= len(c.args) {
			return nil
		}
		return r.eval(c.args[i].val, s)
	}
	name := func(i int) string { return text(c.args[i].val.(lit).v) }
	switch c.verb {
	case ":local":
		s.vars[name(0)] = val(1)
	case ":set":
		in := s.find(name(0))
		if in == nil {
			fail("set of undeclared variable %s", name(0))
		}
		in.vars[name(0)] = val(1)
	case ":if":
		cond, ok := val(0).(bool)
		if !ok {
			fail("conditional not boolean")
		}
		if cond {
			return nil, do("do", s)
		}
		return nil, do("else", s)
	case ":while":
		for {
			cond, ok := val(0).(bool)
			if !ok {
				fail("conditional not boolean")
			}
			if !cond {
				return nil, false
			}
			do("do", s)
		}
	case ":foreach":
		vars := []string{name(0)}
		if k, v, ok := strings.Cut(vars[0], ","); ok {
			vars = []string{k, v}
		}
		list, _ := r.eval(c.named("in"), s).(rosArr)
		for i, e := range list {
			in := s.child()
			if len(vars) == 2 {
				in.vars[vars[0]] = int64(i)
				if e.key != "" {
					in.vars[vars[0]] = e.key
				}
			}
			in.vars[vars[len(vars)-1]] = e.val
			do("do", in)
		}
	case ":onerror":
		msg, failed := "", false
		again = func() bool {
			defer func() {
				if p := recover(); p != nil {
					e, ok := p.(rosErr)
					if !ok {
						panic(p)
					}
					msg, failed = e.msg, true
				}
			}()
			return do("in", s)
		}()
		if failed {
			in := s.child()
			in.vars[name(0)] = msg
			again = do("do", in)
		}
		return failed, again
	case ":do":
		failed := false
		again = func() bool {
			defer func() {
				if p := recover(); p != nil {
					if _, ok := p.(rosErr); !ok || c.named("on-error") == nil {
						panic(p)
					}
					failed = true
				}
			}()
			b, ok := c.args[0].val.(*blockN)
			if !ok {
				panic("the fake router reads :do only through its block")
			}
			return r.exec(b, s.child())
		}()
		if failed {
			again = do("on-error", s)
		}
		return nil, again
	case ":continue":
		return nil, true
	case ":error":
		fail("%s", text(val(0)))
	case ":log":
		r.log = append(r.log, name(0)+" "+text(val(1)))
	case ":execute", ":put", ":delay":
	case ":len":
		switch v := val(0).(type) {
		case rosArr:
			return int64(len(v)), false
		default:
			return int64(len(text(v))), false
		}
	case ":typeof":
		if t := typeOf(val(0)); t != "nothing" || nothingType == "" {
			return t, false
		}
		return nothingType, false
	case ":tostr":
		return text(val(0)), false
	case ":tonum":
		if n, err := strconv.ParseInt(text(val(0)), 10, 64); err == nil {
			return n, false
		}
		return nil, false
	case ":toarray":
		return rosArr{}, false
	case ":toip", ":toip6":
		a, err := netip.ParseAddr(text(val(0)))
		if err != nil || a.Is6() != (c.verb == ":toip6") {
			return nil, false
		}
		return a, false
	case ":pick":
		str := text(val(0))
		from := int(val(1).(int64))
		to := from + 1
		if len(c.args) > 2 {
			to = int(val(2).(int64))
		}
		to = min(to, len(str))
		if from >= to {
			return nil, false // nil, not "" (7.24.4)
		}
		return str[from:to], false
	case ":find":
		str, sub := text(val(0)), text(val(1))
		from := 0
		if n, ok := val(2).(int64); ok {
			from = int(n) + 1
		}
		if from <= len(str) {
			if i := strings.Index(str[from:], sub); i >= 0 {
				return int64(from + i), false
			}
		}
		return nil, false
	case ":serialize":
		b, err := json.Marshal(jsonValue(r.eval(c.named("value"), s)))
		if err != nil {
			fail("serialize: %v", err)
		}
		return string(b), false
	case ":deserialize":
		var m map[string]any
		if json.Unmarshal([]byte(text(r.eval(c.named("value"), s))), &m) != nil {
			fail("failure: invalid json")
		}
		var a rosArr
		for k, v := range m {
			if str, ok := v.(string); ok {
				a = append(a, entry{k, str})
			}
		}
		return a, false
	default:
		panic("the fake router does not know " + c.verb)
	}
	return nil, false
}

func (r *fakeRouter) menuCommand(c *cmdN, s *scope) any {
	menu := c.menu
	if menu == "" {
		menu = s.menu
	}
	in := s.child()
	in.menu = menu
	matching := func() []*fakeItem {
		var out []*fakeItem
		for _, it := range r.menus[menu] {
			in.item = it
			if c.where == nil || r.eval(c.where, in) == true {
				out = append(out, it)
			}
		}
		in.item = nil
		return out
	}
	props := map[string]any{}
	var pos []any
	for _, a := range c.args {
		v := r.eval(a.val, in)
		if a.key == "" {
			pos = append(pos, v)
			continue
		}
		props[a.key] = v
	}
	// ids is what the command acts on: an id, or everything find gave.
	ids := func() []string {
		if len(pos) == 0 {
			fail("no such item")
		}
		if a, ok := pos[0].(rosArr); ok {
			out := []string{}
			for _, e := range a {
				out = append(out, text(e.val))
			}
			return out
		}
		return []string{text(pos[0])}
	}
	switch {
	case menu == "tool" && c.verb == "fetch":
		if props["http-method"] == "post" {
			r.posts = append(r.posts, text(props["http-data"]))
			return nil
		}
		body, ok := r.web[text(props["url"])]
		if !ok {
			fail("failure: resolving error")
		}
		name := text(props["dst-path"])
		r.menus[fileMenu] = slices.DeleteFunc(r.menus[fileMenu], func(it *fakeItem) bool { return text(it.props["name"]) == name })
		r.nextID++
		r.menus[fileMenu] = append(r.menus[fileMenu], &fakeItem{id: fmt.Sprintf("*%X", r.nextID), props: map[string]any{"name": name, "size": int64(len(body)), "contents": body}})
		return nil
	case menu == fileMenu && c.verb == "read":
		r.reads++
		for _, it := range r.menus[fileMenu] {
			if text(it.props["name"]) == text(props["file"]) {
				body, off := text(it.props["contents"]), int(props["offset"].(int64))
				return rosArr{{"data", body[min(off, len(body)):min(off+int(props["chunk-size"].(int64)), len(body))]}}
			}
		}
		fail("no such item")
	case menu == "system/script" && c.verb == "run":
		for _, it := range r.menus[menu] {
			if text(it.props["name"]) == text(pos[0]) {
				p := &rosParser{src: text(it.props["source"])}
				r.exec(p.block(false), &scope{vars: map[string]any{}})
				return nil
			}
		}
		fail("no such item")
	case menu == "system/resource":
		return "7.24.4 (stable)"
	case c.verb == "add":
		return rosID(r.add(menu, props))
	case c.verb == "remove":
		for _, id := range ids() {
			r.remove(menu, id)
		}
	case c.verb == "set":
		for _, id := range ids() {
			r.set(menu, id, props)
		}
	case c.verb == "unset":
	case c.verb == "find":
		if r.finds == nil {
			r.finds = map[string]int{}
		}
		r.finds[menu]++
		out := rosArr{}
		for _, it := range matching() {
			out = append(out, entry{"", rosID(it.id)})
		}
		return out
	case c.verb == "print":
		rows := matching()
		if pos[0] == "count-only" {
			return int64(len(rows))
		}
		out := rosArr{}
		for _, it := range rows {
			row := rosArr{{".id", rosID(it.id)}}
			for k, v := range it.props {
				// What print as-value leaves out (#1409), and get answers.
				if k != "packets" && k != "bytes" && k != "disabled" && k != "dynamic" {
					row = append(row, entry{k, v})
				}
			}
			out = append(out, entry{"", row})
		}
		return out
	case c.verb == "get":
		of := ids()
		if len(of) == 0 || of[0] == "" {
			fail("no such item")
		}
		if r.beforeGet != nil {
			if err := r.beforeGet(menu, of[0], text(pos[1])); err != nil {
				fail("%v", err)
			}
		}
		it := r.item(menu, of[0])
		if it == nil {
			// A row that has gone: the router answers with nothing (#1833).
			return nil
		}
		return it.props[text(pos[1])]
	default:
		panic("the fake router does not know /" + menu + " " + c.verb)
	}
	return nil
}

func (r *fakeRouter) eval(n node, s *scope) any {
	switch n := n.(type) {
	case lit:
		return n.v
	case varN:
		if in := s.find(n.name); in != nil {
			return in.vars[n.name]
		}
		return nil
	case propN:
		if n.name == ".id" {
			return rosID(s.item.id)
		}
		return s.item.props[n.name]
	case strN:
		var b strings.Builder
		for _, x := range n.parts {
			b.WriteString(text(r.eval(x, s)))
		}
		return b.String()
	case arrN:
		out := rosArr{}
		for i, v := range n.vals {
			e := entry{"", r.eval(v, s)}
			if n.keys[i] != nil {
				e.key = text(r.eval(n.keys[i], s))
			}
			out = append(out, e)
		}
		return out
	case *cmdN:
		out, _ := r.command(n, s)
		return out
	case opN:
		return r.operator(n, s)
	}
	panic(fmt.Sprintf("the fake router cannot evaluate %T", n))
}

func (r *fakeRouter) operator(n opN, s *scope) any {
	l := r.eval(n.l, s)
	if n.op == "!" {
		b, ok := l.(bool)
		if !ok {
			fail("cannot negate %s", typeOf(l))
		}
		return !b
	}
	rv := r.eval(n.r, s)
	num := func() (int64, int64) {
		a, ok1 := l.(int64)
		b, ok2 := rv.(int64)
		if !ok1 || !ok2 {
			fail("cannot apply %s to %s and %s", n.op, typeOf(l), typeOf(rv))
		}
		return a, b
	}
	switch n.op {
	case "->":
		a, ok := l.(rosArr)
		if !ok {
			return nil
		}
		if i, ok := rv.(int64); ok {
			if i >= 0 && int(i) < len(a) {
				return a[i].val
			}
			return nil
		}
		for _, e := range a {
			if e.key == text(rv) {
				return e.val
			}
		}
		return nil
	case ",":
		a, ok1 := l.(rosArr)
		b, ok2 := rv.(rosArr)
		if !ok1 || !ok2 {
			panic("the fake router joins arrays only")
		}
		return append(slices.Clip(a), b...)
	case ".":
		return text(l) + text(rv)
	case "and", "&&", "or", "||":
		a, ok1 := l.(bool)
		b, ok2 := rv.(bool)
		if !ok1 || !ok2 {
			fail("cannot apply %s to %s and %s", n.op, typeOf(l), typeOf(rv))
		}
		if n.op == "and" || n.op == "&&" {
			return a && b
		}
		return a || b
	case "=":
		return text(l) == text(rv)
	case "!=":
		return text(l) != text(rv)
	case "~":
		return regexp.MustCompile(text(rv)).MatchString(text(l))
	case "in":
		a, ok1 := l.(netip.Addr)
		p, ok2 := rv.(netip.Prefix)
		return ok1 && ok2 && p.Contains(a)
	case "&":
		a, b := l.(netip.Addr).As4(), rv.(netip.Addr).As4()
		for i := range a {
			a[i] &= b[i]
		}
		return netip.AddrFrom4(a)
	case "<<":
		b := l.(netip.Addr).As4()
		v := (uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])) << rv.(int64)
		return netip.AddrFrom4([4]byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)})
	}
	a, b := num()
	switch n.op {
	case "<":
		return a < b
	case ">":
		return a > b
	case "<=":
		return a <= b
	case ">=":
		return a >= b
	case "+":
		return a + b
	case "-":
		return a - b
	case "*":
		return a * b
	}
	panic("the fake router does not know the operator " + n.op)
}

// nothingType is what :typeof answers for an unset value: "nothing" on
// RouterOS 7.23.3 and 7.25.3, "nil" on 7.18.2 and 7.24.4 (#1833). Tests
// that need the other set it through eachNothing; empty means "nothing".
var nothingType string

func typeOf(v any) string {
	switch v := v.(type) {
	case nil:
		return "nothing"
	case bool:
		return "bool"
	case int64:
		return "num"
	case string:
		return "str"
	case rosID:
		return "id"
	case rosArr:
		return "array"
	case netip.Prefix:
		return "ip-prefix"
	case netip.Addr:
		if v.Is6() {
			return "ip6"
		}
		return "ip"
	}
	return fmt.Sprintf("%T", v)
}

func text(v any) string {
	switch v := v.(type) {
	case nil:
		return ""
	case string:
		return v
	case rosArr:
		var parts []string
		for _, e := range v {
			parts = append(parts, text(e.val))
		}
		return strings.Join(parts, ";")
	}
	return fmt.Sprint(v)
}

// jsonValue is what :serialize makes of v: keyed arrays are objects.
func jsonValue(v any) any {
	switch v := v.(type) {
	case nil, bool, int64:
		return v
	case rosArr:
		if len(v) == 0 || v[0].key == "" {
			out := []any{}
			for _, e := range v {
				out = append(out, jsonValue(e.val))
			}
			return out
		}
		out := map[string]any{}
		for _, e := range v {
			out[e.key] = jsonValue(e.val)
		}
		return out
	}
	if t := text(v); utf8.ValidString(t) {
		return t
	}
	fail("serialize: not text")
	return nil
}
