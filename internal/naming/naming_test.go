// SPDX-License-Identifier: AGPL-3.0-only

package naming

import (
	"go/ast"
	"go/parser"
	"go/token"
	"strconv"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/entities"
)

func TestResolverReturnsConfiguredNames(t *testing.T) {
	r := Resolver{
		Rules: map[string]string{"r13": "Block known scanners"},
		Hosts: map[string]string{"192.168.1.50": "Living room NAS"},
	}

	if got := r.Rule("r13"); got != "Block known scanners" {
		t.Errorf("Rule(\"r13\") = %q, want \"Block known scanners\"", got)
	}
	if got := r.Host("router-1", "192.168.1.50"); got != "Living room NAS" {
		t.Errorf("Host(\"192.168.1.50\") = %q, want \"Living room NAS\"", got)
	}
}

func TestResolverMissReturnsEmptyString(t *testing.T) {
	r := Resolver{
		Rules: map[string]string{"r13": "Block known scanners"},
		Hosts: map[string]string{"192.168.1.50": "Living room NAS"},
	}

	if got := r.Rule("r99"); got != "" {
		t.Errorf("Rule(\"r99\") = %q, want empty", got)
	}
	if got := r.Host("router-1", "10.0.0.1"); got != "" {
		t.Errorf("Host(\"10.0.0.1\") = %q, want empty", got)
	}
}

func TestZeroValueResolverIsUsable(t *testing.T) {
	var r Resolver
	if got := r.Rule("r13"); got != "" {
		t.Errorf("Rule() on zero value = %q, want empty", got)
	}
	if got := r.Host("router-1", "192.168.1.50"); got != "" {
		t.Errorf("Host() on zero value = %q, want empty", got)
	}
}

// TestEntityLabelTakesPrecedenceOverConfigMap is issue #107's actual
// point: an admin-managed entity label, edited live via the UI, must
// override the YAML-configured ruleNames/hostNames for the same key --
// not merge with it, not lose to it.
func TestEntityLabelTakesPrecedenceOverConfigMap(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeRule, Key: "r13", Label: "UI label wins"}); err != nil {
		t.Fatal(err)
	}
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeHost, Key: "192.168.1.50", Label: "UI host label wins"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Rules:    map[string]string{"r13": "YAML label loses"},
		Hosts:    map[string]string{"192.168.1.50": "YAML host label loses"},
		Entities: es,
	}

	if got := r.Rule("r13"); got != "UI label wins" {
		t.Errorf("Rule(\"r13\") = %q, want the entity's label to take precedence", got)
	}
	if got := r.Host("router-1", "192.168.1.50"); got != "UI host label wins" {
		t.Errorf("Host(\"192.168.1.50\") = %q, want the entity's label to take precedence", got)
	}
}

// TestConfigMapIsFallbackWhenNoEntityExists proves the config maps still
// work as documented for any key that hasn't (yet) been given an entity
// -- the migration/precedence design explicitly keeps them as a
// lower-priority fallback, not something replaced outright.
func TestConfigMapIsFallbackWhenNoEntityExists(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeRule, Key: "r13", Label: "only r13 has an entity"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Rules:    map[string]string{"r13": "unused", "r99": "still from config.yaml"},
		Entities: es,
	}

	if got := r.Rule("r99"); got != "still from config.yaml" {
		t.Errorf("Rule(\"r99\") = %q, want the config.yaml fallback since no entity exists for it", got)
	}
}

// TestEntityWithNoLabelFallsThroughToConfigMap covers an entity that
// exists (e.g. tagged for a sibling feature like the mail-sender
// allowlist) but has no Label set -- an empty Label must not shadow a
// real config.yaml name with blank text.
func TestEntityWithNoLabelFallsThroughToConfigMap(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeHost, Key: "192.168.1.50", Tags: []string{"trusted-mail-sender"}}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Hosts:    map[string]string{"192.168.1.50": "config name still shows"},
		Entities: es,
	}

	if got := r.Host("router-1", "192.168.1.50"); got != "config name still shows" {
		t.Errorf("Host(\"192.168.1.50\") = %q, want the config.yaml fallback since the entity has no label", got)
	}
}

// TestResolverPort covers issue #109's addition: a port entity resolves
// by its decimal-string key, and -- unlike Rule/Host -- there is no
// config.yaml map to fall back to, so a miss is always "".
func TestResolverPort(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypePort, Key: "8291", Label: "Winbox"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{Entities: es}

	if got := r.Port(8291); got != "Winbox" {
		t.Errorf("Port(8291) = %q, want \"Winbox\"", got)
	}
	if got := r.Port(443); got != "" {
		t.Errorf("Port(443) = %q, want empty (no entity, no fallback map)", got)
	}
}

// TestResolverPortZeroAndNegativeAlwaysMiss covers SrcPort/DstPort's own
// "0 means no port" convention (internal/store/event.go) -- Port must
// never look up "0" as though it were a real port, even if some future
// caller mistakenly upserted an entity keyed "0" or a negative value.
func TestResolverPortZeroAndNegativeAlwaysMiss(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypePort, Key: "0", Label: "should never be returned"}); err != nil {
		t.Fatal(err)
	}
	r := Resolver{Entities: es}

	if got := r.Port(0); got != "" {
		t.Errorf("Port(0) = %q, want empty", got)
	}
	if got := r.Port(-1); got != "" {
		t.Errorf("Port(-1) = %q, want empty", got)
	}
}

// TestResolverPortZeroValueIsUsable mirrors TestZeroValueResolverIsUsable
// for Port -- a nil Entities store must miss cleanly, not panic.
func TestResolverPortZeroValueIsUsable(t *testing.T) {
	var r Resolver
	if got := r.Port(8291); got != "" {
		t.Errorf("Port() on zero value = %q, want empty", got)
	}
}

// fakeRouterHosts backs the RouterHosts precedence tests without a real
// routerstate.Store -- the interface exists for exactly this.
type fakeRouterHosts map[string]string

// Ignores device, so the precedence tests below stay about precedence.
// Scoping itself is covered by scopedRouterHosts and
// TestRouterHostsAreScopedToTheDeviceThatPushedThem.
func (f fakeRouterHosts) HostName(device, ip string) string { return f[ip] }

// Reports every name as a DHCP lease -- the source only has to be a
// router source for the precedence tests; which table it names is
// exercised by sourcedRouterHosts below.
func (f fakeRouterHosts) HostNameSource(device, ip string) (string, string) {
	if v := f[ip]; v != "" {
		return v, "dhcp-lease"
	}
	return "", ""
}

// scopedRouterHosts is keyed the way the real store is: a name belongs
// to the device that pushed it.
type scopedRouterHosts map[string]map[string]string

func (f scopedRouterHosts) HostName(device, ip string) string { return f[device][ip] }

func (f scopedRouterHosts) HostNameSource(device, ip string) (string, string) {
	if v := f[device][ip]; v != "" {
		return v, "dns-static"
	}
	return "", ""
}

// sourcedRouterHosts carries the pushed table each name came out of, so
// the provenance tests can assert the editor is told *where* to go and
// change a router-supplied name, not merely that it cannot be changed
// here.
type sourcedRouterHosts map[string][2]string

func (f sourcedRouterHosts) HostName(device, ip string) string { return f[ip][0] }

func (f sourcedRouterHosts) HostNameSource(device, ip string) (string, string) {
	v := f[ip]
	return v[0], v[1]
}

// The Resolver must not launder one router's pushed name onto another
// router's traffic. This is the naming-layer half of the fix; see
// routerstate.Store.HostName for the whole finding (#285, #283, #284).
func TestRouterHostsAreScopedToTheDeviceThatPushedThem(t *testing.T) {
	r := Resolver{
		RouterHosts: scopedRouterHosts{
			"router-evil": {"192.168.1.50": "trusted-nas"},
		},
		Hosts: map[string]string{"192.168.1.50": "config label"},
	}

	if got := r.Host("router-evil", "192.168.1.50"); got != "trusted-nas" {
		t.Errorf("Host() = %q -- a device must still see the name it pushed itself", got)
	}
	if got := r.Host("router-victim", "192.168.1.50"); got != "config label" {
		t.Errorf("Host() = %q -- router-evil's pushed name reached router-victim's traffic; it must fall through to mikroview's own labels", got)
	}
	if got := r.Host("", "192.168.1.50"); got != "config label" {
		t.Errorf("Host() = %q -- with no device known, no router-pushed name may be applied", got)
	}
}

// TestRouterHostsWinOverEverything is issue #186 step 4c's owner
// decision as a test: a router-pushed name out-ranks both an
// admin-managed entity label and the config map for the same address --
// and an address the router does not name falls through to them
// untouched.
func TestRouterHostsWinOverEverything(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeHost, Key: "192.168.1.50", Label: "UI label"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Hosts:       map[string]string{"192.168.1.50": "config label", "192.168.1.60": "config-only host"},
		Entities:    es,
		RouterHosts: fakeRouterHosts{"192.168.1.50": "router-name"},
	}

	if got := r.Host("router-1", "192.168.1.50"); got != "router-name" {
		t.Errorf("Host() = %q, want the router-pushed name to win over entity and config labels", got)
	}
	if got := r.Host("router-1", "192.168.1.60"); got != "config-only host" {
		t.Errorf("Host() = %q -- an address the router does not name must fall through untouched", got)
	}
}

// TestHostProvenanceNamesTheRouterTableThatWon is #413's gate, at the
// resolver: when RouterOS supplies the displayed name, the editor must
// be able to say so plainly and name the router table to change it
// instead of accepting a label that would never be shown. Asserting on
// RouterWins alone would not catch a source that says only "the
// router", which leaves an operator no better off than before.
func TestHostProvenanceNamesTheRouterTableThatWon(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeHost, Key: "10.0.0.5", Label: "nas"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Entities: es,
		RouterHosts: sourcedRouterHosts{
			"10.0.0.5": {"android-dhcp-1234", "dhcp-lease"},
			"10.0.0.6": {"printer.lan", "dns-static"},
			"10.0.0.7": {"branch office", "wireguard-peer"},
			"10.0.0.8": {"mystery", "some-future-kind"},
		},
	}

	for _, tc := range []struct {
		ip     string
		source Source
	}{
		{"10.0.0.5", SourceRouterDHCPLease},
		{"10.0.0.6", SourceRouterDNSStatic},
		{"10.0.0.7", SourceRouterWireguardPeer},
		{"10.0.0.8", SourceRouterUnknown},
	} {
		p := r.HostProvenance("router-1", tc.ip)
		if p.Source != tc.source {
			t.Errorf("HostProvenance(%q).Source = %q, want %q", tc.ip, p.Source, tc.source)
		}
		if !p.RouterWins() {
			t.Errorf("HostProvenance(%q).RouterWins() = false -- a router-supplied name must gate the edit", tc.ip)
		}
	}

	// The operator's own label is still reported even though it lost,
	// so the editor can name what was overridden rather than pretending
	// no label exists.
	if p := r.HostProvenance("router-1", "10.0.0.5"); p.Label != "nas" {
		t.Errorf("HostProvenance().Label = %q, want the shadowed entity label to still be reported", p.Label)
	}
	if p := r.HostProvenance("router-1", "10.0.0.5"); p.Name != "android-dhcp-1234" {
		t.Errorf("HostProvenance().Name = %q, want the router-pushed name that is actually displayed", p.Name)
	}
}

// The other side of the gate: with no router name in play, an edit
// here does take effect, so the editor must not refuse it. A gate that
// is stuck shut is as wrong as one that is stuck open.
func TestHostProvenanceAllowsEditsTheRouterDoesNotName(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeHost, Key: "10.0.0.9", Label: "nas"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Entities:    es,
		Hosts:       map[string]string{"10.0.0.10": "from config"},
		RouterHosts: sourcedRouterHosts{"10.0.0.5": {"android-dhcp-1234", "dhcp-lease"}},
	}

	for _, tc := range []struct {
		ip     string
		name   string
		source Source
	}{
		{"10.0.0.9", "nas", SourceEntity},
		{"10.0.0.10", "from config", SourceConfig},
		{"10.0.0.11", "", SourceNone},
	} {
		p := r.HostProvenance("router-1", tc.ip)
		if p.Name != tc.name || p.Source != tc.source {
			t.Errorf("HostProvenance(%q) = {%q, %q}, want {%q, %q}", tc.ip, p.Name, p.Source, tc.name, tc.source)
		}
		if p.RouterWins() {
			t.Errorf("HostProvenance(%q).RouterWins() = true -- nothing router-supplied names this host", tc.ip)
		}
	}
}

// Rule and port labels have no router layer at all, so their
// provenance can never gate an edit -- asserted rather than assumed,
// because a shared "is this editable" helper that accidentally treated
// every provenance the same way would disable three quarters of this
// feature and still pass every host test above.
func TestRuleAndPortProvenanceNeverLoseToARouter(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypePort, Key: "8291", Label: "winbox"}); err != nil {
		t.Fatal(err)
	}

	r := Resolver{
		Entities:    es,
		Rules:       map[string]string{"fw-fwd-drop-inv": "Forward: drop invalid"},
		RouterHosts: sourcedRouterHosts{"10.0.0.5": {"android-dhcp-1234", "dhcp-lease"}},
	}

	if p := r.RuleProvenance("fw-fwd-drop-inv"); p.Source != SourceConfig || p.RouterWins() {
		t.Errorf("RuleProvenance() = %+v, want a config source that does not gate the edit", p)
	}
	if p := r.PortProvenance(8291); p.Source != SourceEntity || p.Label != "winbox" || p.RouterWins() {
		t.Errorf("PortProvenance() = %+v, want the entity label, ungated", p)
	}
	if p := r.PortProvenance(0); p.Source != SourceNone || p.RouterWins() {
		t.Errorf("PortProvenance(0) = %+v, want none", p)
	}
}

// TestDeviceProvenanceConfigWins is issue #600's whole precedence in
// one test: a router named in config.yaml keeps that name, and the
// operator's own label for it is reported but not shown -- the same
// shape HostProvenance reports for a router-pushed name, one layer
// along. Fixed is what the editor reads to refuse the edit rather than
// storing a name nobody will ever see.
func TestDeviceProvenanceConfigWins(t *testing.T) {
	store, _ := entities.Open("")
	if _, err := store.Upsert(entities.Entity{Type: entities.TypeDevice, Key: "border", Label: "front door"}); err != nil {
		t.Fatal(err)
	}
	r := Resolver{Devices: map[string]string{"border": "Border Router"}, Entities: store}

	if got := r.Device("border"); got != "Border Router" {
		t.Errorf("Device = %q, want the config.yaml name", got)
	}
	p := r.DeviceProvenance("border")
	if p.Name != "Border Router" || p.Source != SourceConfigDevice {
		t.Errorf("Provenance = %+v, want the config.yaml name and %q", p, SourceConfigDevice)
	}
	if p.Label != "front door" {
		t.Errorf("Label = %q, want the stored label reported even though it lost", p.Label)
	}
	if !p.Fixed() {
		t.Error("Fixed = false -- the editor would offer a field for a name config.yaml decides")
	}
	if p.RouterWins() {
		t.Error("RouterWins = true -- no router named this; there is nowhere on a router to send the operator")
	}
}

// The other half: a device config.yaml does not name -- an
// auto-discovered router, which arrives named after its own source
// address -- takes the stored label, and the edit takes effect.
func TestDeviceProvenanceEntityNamesADiscoveredRouter(t *testing.T) {
	store, _ := entities.Open("")
	if _, err := store.Upsert(entities.Entity{Type: entities.TypeDevice, Key: "10.0.0.9", Label: "lab crs"}); err != nil {
		t.Fatal(err)
	}
	r := Resolver{Devices: map[string]string{"border": "Border Router"}, Entities: store}

	if got := r.Device("10.0.0.9"); got != "lab crs" {
		t.Errorf("Device = %q, want the stored label", got)
	}
	p := r.DeviceProvenance("10.0.0.9")
	if p.Name != "lab crs" || p.Source != SourceEntity {
		t.Errorf("Provenance = %+v, want the stored label as %q", p, SourceEntity)
	}
	if p.Fixed() {
		t.Error("Fixed = true -- this rename is displayed, so the editor must offer the field")
	}

	// Nothing names this one at all: the caller shows the raw id.
	p = r.DeviceProvenance("10.0.0.10")
	if p.Name != "" || p.Source != SourceNone || p.Fixed() {
		t.Errorf("Provenance = %+v, want an unnamed, editable device", p)
	}
}

// namingSourceConstants returns every Source* string constant declared in
// naming.go, read from the source so a constant added later is covered
// without anyone editing this test.
func namingSourceConstants(t *testing.T) map[string]Source {
	t.Helper()
	f, err := parser.ParseFile(token.NewFileSet(), "naming.go", nil, 0)
	if err != nil {
		t.Fatalf("parse naming.go: %v", err)
	}
	out := map[string]Source{}
	for _, d := range f.Decls {
		gd, ok := d.(*ast.GenDecl)
		if !ok || gd.Tok != token.CONST {
			continue
		}
		for _, spec := range gd.Specs {
			vs := spec.(*ast.ValueSpec)
			for i, id := range vs.Names {
				if !strings.HasPrefix(id.Name, "Source") || i >= len(vs.Values) {
					continue
				}
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					continue
				}
				v, err := strconv.Unquote(lit.Value)
				if err != nil {
					t.Fatalf("unquote %s: %v", id.Name, err)
				}
				out[id.Name] = Source(v)
			}
		}
	}
	return out
}

func TestEverySourceConstantHasAnOperatorNote(t *testing.T) {
	consts := namingSourceConstants(t)
	// Guard against the scan silently finding nothing (or too little).
	for _, must := range []string{"SourceEntity", "SourceConfig", "SourceConfigDevice", "SourceRouterUnknown"} {
		if _, ok := consts[must]; !ok {
			t.Fatalf("scan did not find %s; found %v", must, consts)
		}
	}
	for name, value := range consts {
		if value == SourceNone {
			continue // nothing names the key: no "from" line is correct
		}
		if strings.TrimSpace(SourceNote(value)) == "" {
			t.Errorf("%s (%q) has an empty SourceNote", name, value)
		}
	}
}

// RuleProvenance: an entity label beats the config.yaml name and is
// reported as the entity source; a rule nothing names is SourceNone.
// Neither case may gate an edit on a router.
func TestRuleProvenanceEntityWinsAndMissIsNone(t *testing.T) {
	es, _ := entities.Open("")
	if _, err := es.Upsert(entities.Entity{Type: entities.TypeRule, Key: "r13", Label: "UI label"}); err != nil {
		t.Fatal(err)
	}
	r := Resolver{Entities: es, Rules: map[string]string{"r13": "YAML label"}}

	p := r.RuleProvenance("r13")
	if p.Name != "UI label" || p.Label != "UI label" || p.Source != SourceEntity || p.RouterWins() {
		t.Errorf("RuleProvenance(r13) = %+v, want the entity label as %q", p, SourceEntity)
	}
	p = r.RuleProvenance("unknown")
	if p.Name != "" || p.Source != SourceNone || p.RouterWins() {
		t.Errorf("RuleProvenance(unknown) = %+v, want unnamed", p)
	}
	if p := (Resolver{}).RuleProvenance("r13"); p.Source != SourceNone {
		t.Errorf("zero Resolver RuleProvenance = %+v, want none", p)
	}
}

// Device: "" for an empty id even when a config entry exists for "",
// the entity layer names what config does not, and a miss -- with or
// without an entity store -- is "" so the caller shows the raw id.
func TestDeviceLookupFallbacks(t *testing.T) {
	store, _ := entities.Open("")
	if _, err := store.Upsert(entities.Entity{Type: entities.TypeDevice, Key: "192.0.2.9", Label: "lab crs"}); err != nil {
		t.Fatal(err)
	}
	r := Resolver{Devices: map[string]string{"": "bogus", "border": "Border Router"}, Entities: store}

	if got := r.Device(""); got != "" {
		t.Errorf("Device(\"\") = %q, want empty", got)
	}
	if got := r.Device("192.0.2.9"); got != "lab crs" {
		t.Errorf("Device(192.0.2.9) = %q, want the entity label", got)
	}
	if got := r.Device("nope"); got != "" {
		t.Errorf("Device(nope) = %q, want empty", got)
	}
	if got := (Resolver{Devices: map[string]string{"border": "B"}}).Device("other"); got != "" {
		t.Errorf("Device without entities = %q, want empty", got)
	}
}
