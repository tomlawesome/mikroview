// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"testing"

	"github.com/tomlawesome/mikroview/internal/ipscope"
	"github.com/tomlawesome/mikroview/internal/store"
)

const zonedAddr1531 = "2001:db8::1%eth0"

// #1531: classKeyFor and classificationMatches disagreed on a zoned
// address. classKeyFor gave it no bucket; classificationMatches parsed it
// with netip.ParseAddr and said external. The canonical rule is the store's:
// a zoned address has no class. Today the external rows fail.
func TestZonedAddressHasNoClassInTheIndexOrTheCondition(t *testing.T) {
	home, err := ipscope.New([]string{"198.51.100.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	if key, ok := classKeyFor(FieldSourceAddress, zonedAddr1531); ok {
		t.Errorf("classKeyFor(zoned) = %q, true; want no class", key)
	}
	for _, sc := range []*ipscope.Scope{nil, home} {
		if classificationMatches(sc, "internal", zonedAddr1531) {
			t.Errorf("classificationMatches(internal, zoned) = true, want false (scope %v)", sc)
		}
		if classificationMatches(sc, "external", zonedAddr1531) {
			t.Errorf("classificationMatches(external, zoned) = true, want false: a zoned address has no class (#1531) (scope %v)", sc)
		}
	}
}

// The dispatch-versus-match invariant of conditions.go, for a zoned
// address, through the public path (the existing invariant test is a table
// of classifiable sources and is left as it is): neither the index nor
// either compiled condition may pick the definition up.
func TestZonedAddressDispatchAndConditionsAgree(t *testing.T) {
	internalDef := mkDeclDef(t, "internal-src", Condition{Field: FieldSourceAddress, Operator: OpMatchesClassification, Values: []string{"internal"}})
	externalDef := mkDeclDef(t, "external-src", Condition{Field: FieldSourceAddress, Operator: OpMatchesClassification, Values: []string{"external"}})
	idx := BuildDispatchIndex([]*DeclarativeDefinition{internalDef, externalDef})

	ev := store.Event{SrcIP: zonedAddr1531}
	cand := map[string]bool{}
	for _, d := range idx.Candidates(ev) {
		cand[d.ID()] = true
	}
	if cand["internal-src"] || cand["external-src"] {
		t.Errorf("a zoned source got dispatch candidates %v, want none", cand)
	}
	if internalDef.compiled.match(ev, nil) {
		t.Error("internal condition matched a zoned source, want no match")
	}
	if externalDef.compiled.match(ev, nil) {
		t.Error("external condition matched a zoned source, want no match: the index has no bucket for it (#1531)")
	}
}

// Characterisation of classificationMatches for everything but zones.
func TestClassificationMatchesVerdicts(t *testing.T) {
	home, err := ipscope.New([]string{"198.51.100.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name     string
		scope    *ipscope.Scope
		addr     string
		internal bool
		external bool
	}{
		{"public v4", nil, "192.0.2.8", false, true},
		{"loopback v4", nil, "127.0.0.1", true, false},
		{"mapped public v4", nil, "::ffff:192.0.2.8", false, true},
		{"mapped loopback v4", nil, "::ffff:127.0.0.1", true, false},
		{"home range without the scope", nil, "198.51.100.66", false, true},
		{"home range with the scope", home, "198.51.100.66", true, false},
		{"padded address matches neither", nil, " 192.0.2.8 ", false, false},
		{"empty matches neither", nil, "", false, false},
		{"unparsable matches neither", nil, "not-an-ip", false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := classificationMatches(c.scope, "internal", c.addr); got != c.internal {
				t.Errorf("internal: classificationMatches(%q) = %v, want %v", c.addr, got, c.internal)
			}
			if got := classificationMatches(c.scope, "external", c.addr); got != c.external {
				t.Errorf("external: classificationMatches(%q) = %v, want %v", c.addr, got, c.external)
			}
			if !classificationMatches(c.scope, "any", c.addr) {
				t.Errorf("any: classificationMatches(%q) = false, want true", c.addr)
			}
		})
	}
	// "any" answers before it parses, so a zoned address still matches it.
	if !classificationMatches(nil, "any", zonedAddr1531) {
		t.Error("any: classificationMatches(zoned) = false, want true")
	}
}

// Characterisation of scopeClassificationMatches, which reads the package
// home scope. It becomes a caller of ipscope.ClassOf; none of these move.
func TestScopeClassificationMatchesVerdicts(t *testing.T) {
	home, err := ipscope.New([]string{"198.51.100.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name     string
		home     *ipscope.Scope
		addr     string
		internal bool
		external bool
	}{
		{"public v4", nil, "192.0.2.8", false, true},
		{"loopback v4", nil, "127.0.0.1", true, false},
		{"mapped public v4", nil, "::ffff:192.0.2.8", false, true},
		{"mapped loopback v4", nil, "::ffff:127.0.0.1", true, false},
		{"home range without the scope", nil, "198.51.100.66", false, true},
		{"home range with the scope", home, "198.51.100.66", true, false},
		{"zoned matches neither", nil, zonedAddr1531, false, false},
		{"padded address matches neither", nil, " 192.0.2.8 ", false, false},
		{"empty matches neither", nil, "", false, false},
		{"unparsable matches neither", nil, "not-an-ip", false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			SetHomeScope(c.home)
			t.Cleanup(func() { SetHomeScope(nil) })
			if got := scopeClassificationMatches(store.ScopeInternal, c.addr); got != c.internal {
				t.Errorf("internal: scopeClassificationMatches(%q) = %v, want %v", c.addr, got, c.internal)
			}
			if got := scopeClassificationMatches(store.ScopeExternal, c.addr); got != c.external {
				t.Errorf("external: scopeClassificationMatches(%q) = %v, want %v", c.addr, got, c.external)
			}
			if !scopeClassificationMatches(store.ScopeAny, c.addr) {
				t.Errorf("any: scopeClassificationMatches(%q) = false, want true", c.addr)
			}
		})
	}
}
