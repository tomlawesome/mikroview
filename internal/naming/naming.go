// SPDX-License-Identifier: AGPL-3.0-only

// Package naming resolves friendly display names for firewall rule
// labels, host IPs, (issue #109) ports and (issue #600) the routers
// events arrive from, from two layers: internal/
// config's static RuleNames/HostNames maps (config-driven only, no
// auto-discovery or liveness tracking the way internal/device's
// Registry has, since a rule label or a host IP doesn't have a
// "connection" to observe the way a syslog source does), and, taking
// precedence when set, internal/entities' live, admin-manageable Store
// (issue #107) -- so an alias edited in the UI overrides the
// YAML-configured one for the same key without a restart, while
// config.yaml stays a fully supported fallback for anything not (yet)
// given an entity. Ports have no config.yaml-level equivalent of
// RuleNames/HostNames (that predates port aliasing entirely, issue
// #109), so Port has no fallback map to consult -- an entity is the
// only source, same as every other lookup once no entity exists.
package naming

import (
	"strconv"

	"github.com/tomlawesome/mikroview/internal/entities"
)

// Resolver holds the configured name maps and resolves against them. The
// zero value is usable -- nil maps/Entities just miss every lookup -- so
// this works identically whether or not naming is configured at all.
type Resolver struct {
	Rules map[string]string
	Hosts map[string]string
	// Devices are the display names config.yaml declares for routers
	// (internal/config.Device.Name, keyed by the device's id -- see
	// device.ConfigNames). Unlike Rules/Hosts this map is consulted
	// *before* Entities, not after: issue #600's ratified plan makes a
	// declared name the one config.yaml decides, so a label saved under
	// it would be stored and never shown. Device/DeviceProvenance carry
	// that precedence, and the editor refuses the edit rather than
	// taking it.
	Devices map[string]string
	// Entities, if set, is consulted before Rules/Hosts -- see this
	// package's doc comment. nil (the zero value) means "no entity store
	// wired up," falling straight back to Rules/Hosts, exactly today's
	// pre-issue-#107 behavior.
	Entities *entities.Store
	// RouterHosts, if set, is consulted before everything else for host
	// names -- issue #186 step 4c's owner decision, verbatim: "RouterOS
	// always wins... names in mikroview always match RouterOS. No drift,
	// no reconciling, no second source of truth." A name pushed by the
	// router (a DNS static entry, a DHCP lease, a WireGuard peer
	// comment) shadows an entity or config alias for the same address
	// while the router keeps pushing it; anything RouterOS does not
	// cover falls straight through to Entities/Hosts untouched, so
	// hand-made labels for hosts outside the router's knowledge simply
	// persist. Shadowing rather than overwriting is deliberate: the
	// mikroview-side label is never destroyed, it is out-ranked -- and
	// if the router stops naming that host, it resurfaces, which is
	// exactly the "manage router-known hosts in RouterOS" contract the
	// decision describes.
	RouterHosts RouterHostLookup
}

// RouterHostLookup is the one method of internal/routerstate.Store this
// package needs -- an interface rather than the concrete type so naming
// (imported by main's per-event hot path) doesn't pull in the whole
// ingest schema, and so tests can fake it without pushing real payloads.
type RouterHostLookup interface {
	// HostName takes the device the traffic was observed on, not just
	// the address, so one router's pushed names can never be applied to
	// another router's traffic -- see routerstate.Store.HostName.
	HostName(device, ip string) string
	// HostNameSource is HostName plus which pushed table supplied the
	// name (routerstate's HostSource* constants), or ("", "") for a
	// miss. Only HostProvenance uses it -- the per-event hot path stays
	// on HostName -- but it is on the same interface rather than a
	// second optional one because a router-host lookup that cannot say
	// where a name came from cannot answer the question #413 asks of it.
	HostNameSource(device, ip string) (name, source string)
}

// Source is the vocabulary of Provenance.Source, served as the
// nameSource of GET /api/devices and the source of
// GET /api/naming/provenance.
//
//apitype:export NameSource
type Source string

// Source values reported by Provenance.Source: which layer supplied the
// name that is actually displayed.
//
// The router-* values all mean "RouterOS won" (see Resolver.Host), and
// they are the ones #413's inline editor refuses to write under: a
// mikroview-side label saved for such a host is stored faithfully and
// then never shown, which is precisely the edit-with-no-effect that
// issue exists to prevent. They name the specific pushed table rather
// than just saying "the router", because an operator sent to go and fix
// the name needs to know whether to look at dns-static, a DHCP lease or
// a WireGuard peer comment.
const (
	// SourceNone: nothing names this key; the raw value is what shows.
	SourceNone Source = "none"
	// SourceEntity: an admin's own label, set here or in the Entities
	// panel -- the only source #413's editor writes.
	SourceEntity Source = "entity"
	// SourceConfig: a config.yaml ruleNames/hostNames alias. Editable in
	// the sense that an entity out-ranks it (see Rule/Host), so saving a
	// label here does take effect.
	SourceConfig Source = "config"

	// SourceConfigDevice: a device display name declared in
	// config.yaml's devices block. Deliberately distinct from
	// SourceConfig, because for a device the answer to "would a label
	// here be shown?" is the opposite one: a config.yaml alias for a
	// host or a rule is a fallback an entity out-ranks, while a
	// declared device name wins (#600). One value, one editability
	// answer -- a caller that reads Source can decide without also
	// knowing which kind of key it asked about.
	SourceConfigDevice Source = "config-device"

	SourceRouterDNSStatic     Source = "router-dns-static"
	SourceRouterDHCPLease     Source = "router-dhcp-lease"
	SourceRouterWireguardPeer Source = "router-wireguard-peer"
	// SourceRouterUnknown covers a router-supplied name whose table the
	// lookup did not name. Nothing produces it today; it exists so a
	// future identity-carrying kind cannot silently arrive looking like
	// an editable name.
	SourceRouterUnknown Source = "router"
)

// SourceNote puts a Source* token into words an operator can read: a
// token is a fine thing for a UI to switch on and a poor thing to show.
// It returns "" for a token it does not know.
func SourceNote(source Source) string {
	switch source {
	case SourceRouterDNSStatic:
		return "a static DNS entry pushed by the router, which outranks anything named here"
	case SourceRouterDHCPLease:
		return "the hostname on the router's own DHCP lease"
	case SourceRouterWireguardPeer:
		return "the comment on the router's WireGuard peer"
	case SourceRouterUnknown:
		return "a name pushed by the router, which outranks anything named here"
	case SourceEntity:
		return "a label you saved in MikroView"
	case SourceConfig:
		return "an alias in MikroView's config file"
	case SourceConfigDevice:
		return "a device name in MikroView's config file, which outranks anything named here"
	case SourceNone:
		return "nothing has named this address"
	}
	return ""
}

// Provenance is where a displayed name came from, for one key.
//
// Name is what is displayed (empty when nothing names the key) and
// Source says which layer produced it. Label is separate and is always
// the operator's own entity label for the key, whether or not it is the
// one that won -- so a caller can show "you already labelled this
// 'nas', but the router's 'android-dhcp' is what everyone sees" rather
// than having to choose between the two facts.
type Provenance struct {
	Name   string
	Source Source
	Label  string
}

// RouterWins reports whether the displayed name came from RouterOS, and
// therefore whether saving a mikroview-side label for this key would
// have no visible effect. This is the gate #413's editor is built on:
// true means show the operator where the name really comes from instead
// of a writable field.
func (p Provenance) RouterWins() bool {
	switch p.Source {
	case SourceRouterDNSStatic, SourceRouterDHCPLease, SourceRouterWireguardPeer, SourceRouterUnknown:
		return true
	}
	return false
}

// Fixed reports whether the name shown comes from a layer no
// mikroview-side label can out-rank, and therefore whether saving one
// here would be stored and never displayed. This is the gate #413's
// editor is built on, widened by #600 from "the router won" to "the
// winning layer is not one this editor writes": RouterOS for host names
// (#186 step 4c), config.yaml for device names.
//
// RouterWins stays separate because the two are not the same fact: only
// a router-won name has a device to send the operator to.
func (p Provenance) Fixed() bool {
	return p.RouterWins() || p.Source == SourceConfigDevice
}

// routerSource maps routerstate's own source constant onto the
// Source* value for it. Kept as a translation rather than sharing one
// set of constants so internal/naming does not import
// internal/routerstate -- the RouterHostLookup interface exists
// precisely to keep that dependency out of the hot path.
func routerSource(s string) Source {
	switch s {
	case "dns-static":
		return SourceRouterDNSStatic
	case "dhcp-lease":
		return SourceRouterDHCPLease
	case "wireguard-peer":
		return SourceRouterWireguardPeer
	}
	return SourceRouterUnknown
}

// Rule returns the friendly name for a raw rule label -- an
// internal/entities record of type "rule" for label, if one has a
// non-empty Label set, otherwise the Rules map, otherwise "" if neither
// has one.
func (r Resolver) Rule(label string) string {
	if r.Entities != nil {
		if v := r.Entities.Label(entities.TypeRule, label); v != "" {
			return v
		}
	}
	return r.Rules[label]
}

// Host returns the friendly name for a host IP: the router-pushed name
// first (see RouterHosts -- RouterOS always wins), then an
// internal/entities record of type "host", then the config map.
//
// device is which router the traffic was observed on, and only the
// router-pushed lookup uses it: a name pushed by one router must not be
// applied to another router's traffic (see RouterHostLookup). Entity
// labels and config aliases are mikroview's own, set by an admin rather
// than by a router, so they stay deployment-wide as before. An empty
// device therefore still resolves those two, and only skips the
// router-pushed layer.
func (r Resolver) Host(device, ip string) string {
	if r.RouterHosts != nil {
		if v := r.RouterHosts.HostName(device, ip); v != "" {
			return v
		}
	}
	if r.Entities != nil {
		if v := r.Entities.Label(entities.TypeHost, ip); v != "" {
			return v
		}
	}
	return r.Hosts[ip]
}

// Port returns the friendly name for a port number, against
// internal/entities records of type "port" (issue #109), keyed by the
// port formatted as a decimal string -- there is no config.yaml-level
// fallback (see this package's doc comment), so a miss here always
// means "" rather than falling through to a second map. port <= 0 --
// SrcPort/DstPort's own "0 means no port" convention (internal/store/
// event.go, e.g. non-TCP/UDP protocols) -- always misses without
// consulting the store at all, the same way Rule/Host never look up an
// empty label/IP.
func (r Resolver) Port(port int) string {
	if port <= 0 || r.Entities == nil {
		return ""
	}
	return r.Entities.Label(entities.TypePort, strconv.Itoa(port))
}

// HostProvenance is Host with the reason attached: the same precedence,
// the same answer, plus which layer produced it and what the operator's
// own label for ip is.
//
// Deliberately a second method rather than a wider Host: Host is called
// once per address per event on the ingest path, and this one is called
// when a human opens an editor.
func (r Resolver) HostProvenance(device, ip string) Provenance {
	var p Provenance
	if r.Entities != nil {
		p.Label = r.Entities.Label(entities.TypeHost, ip)
	}

	if r.RouterHosts != nil {
		if name, src := r.RouterHosts.HostNameSource(device, ip); name != "" {
			p.Name, p.Source = name, routerSource(src)
			return p
		}
	}
	if p.Label != "" {
		p.Name, p.Source = p.Label, SourceEntity
		return p
	}
	if v := r.Hosts[ip]; v != "" {
		p.Name, p.Source = v, SourceConfig
		return p
	}
	p.Source = SourceNone
	return p
}

// RuleProvenance is Rule with the reason attached. No router layer
// exists for rule labels -- a pushed filter table carries comments and
// log-prefixes, never a display alias for one -- so an entity label
// always wins here and RouterWins is never true.
func (r Resolver) RuleProvenance(label string) Provenance {
	var p Provenance
	if r.Entities != nil {
		p.Label = r.Entities.Label(entities.TypeRule, label)
	}
	if p.Label != "" {
		p.Name, p.Source = p.Label, SourceEntity
		return p
	}
	if v := r.Rules[label]; v != "" {
		p.Name, p.Source = v, SourceConfig
		return p
	}
	p.Source = SourceNone
	return p
}

// PortProvenance is Port with the reason attached. Ports have no
// config.yaml fallback and no router layer (see Port), so the only two
// answers are an entity label or nothing -- the well-known service name
// a UI shows for an unlabelled port is the frontend's own table
// (frontend/src/lib/commonPorts.ts), not something this resolver has.
func (r Resolver) PortProvenance(port int) Provenance {
	var p Provenance
	if port > 0 && r.Entities != nil {
		p.Label = r.Entities.Label(entities.TypePort, strconv.Itoa(port))
	}
	if p.Label != "" {
		p.Name, p.Source = p.Label, SourceEntity
		return p
	}
	p.Source = SourceNone
	return p
}

// Device returns the display name for a router's device id: the name
// declared for it in config.yaml first, then an internal/entities
// record of type "device", then "" -- and "" means the caller shows the
// raw id, which is what internal/device.Registry.List does.
//
// Config first is the whole of issue #600's shape. A device id is the
// identity everything downstream is keyed by (tokens, pushed router
// state, every event's deviceId), and config.yaml is where an operator
// declares the router that identity stands for -- so a declared name is
// the answer, the same way a router-pushed host name is for Host. The
// entity layer names the routers config.yaml does not: the
// auto-discovered ones, which arrive named after their own source
// address.
func (r Resolver) Device(id string) string {
	if id == "" {
		return ""
	}
	if v := r.Devices[id]; v != "" {
		return v
	}
	if r.Entities != nil {
		return r.Entities.Label(entities.TypeDevice, id)
	}
	return ""
}

// DeviceProvenance is Device with the reason attached, for the editor
// that has to decide whether to offer a field at all (#600). Same
// precedence, same answer, plus which layer produced it and what the
// operator's own label for this device is.
func (r Resolver) DeviceProvenance(id string) Provenance {
	var p Provenance
	if id == "" {
		p.Source = SourceNone
		return p
	}
	if r.Entities != nil {
		p.Label = r.Entities.Label(entities.TypeDevice, id)
	}
	if v := r.Devices[id]; v != "" {
		p.Name, p.Source = v, SourceConfigDevice
		return p
	}
	if p.Label != "" {
		p.Name, p.Source = p.Label, SourceEntity
		return p
	}
	p.Source = SourceNone
	return p
}
