// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/store"
)

// GET /api/doors/internet answers issue #1319: what the WAN edge lets
// in, and where each door leads. Two honest marks, kept apart the same
// way #1018's port doors and traffic already are -- "allowed through"
// is a pushed rule naming the door, whatever traffic did; "seen
// arriving" is traffic MikroView's own event buffer actually logged.
// Neither is evaluated against the other: a door with no traffic is
// still a door, and this endpoint never judges rule order or
// precedence.
//
// wanDoorHost is who a door leads to. nil means the door ends at the
// router itself -- an input-chain accept, or one of the pushed /ip
// service rows. Set means a dst-nat rule forwards through to a host on
// the operator's own network.
//
//apitype:export WanDoorHost
type wanDoorHost struct {
	IP   string `json:"ip"`
	Name string `json:"name,omitempty"`
}

// wanDoor is one enabled rule that lets something through the WAN edge
// -- either group the note describes: an input-chain accept (To nil)
// or a dst-nat rule (To set). Never a policy judgement past "a rule
// names it": see doorsFor's own comment on the same reasoning.
//
//apitype:export WanDoor
type wanDoor struct {
	// Label is the rule's own ordinal, exactly as doorsFor's Label is:
	// "#12", what an operator would call it in RouterOS.
	Label   string       `json:"label"`
	Ordinal int          `json:"ordinal"`
	DstPort string       `json:"dstPort"`
	Proto   string       `json:"proto,omitempty"`
	To      *wanDoorHost `json:"to,omitempty"`
	Comment string       `json:"comment,omitempty"`
	// LastSeen is nil when nothing arrived at this door in the held
	// window -- absence, not a zero time, so a caller cannot mistake
	// "never" for the Unix epoch.
	LastSeen *time.Time `json:"lastSeen,omitempty"`
}

// wanUnjudged is one rule that passes every "known not a door" test but is
// scoped on something this endpoint cannot judge (an interface list's
// members, who an address is), so it may or may not be a door. Reported,
// never claimed: the panel must not print an all-clear past it.
//
//apitype:export WanUnjudged
type wanUnjudged struct {
	Label   string       `json:"label"`
	Ordinal int          `json:"ordinal"`
	DstPort string       `json:"dstPort"`
	Proto   string       `json:"proto,omitempty"`
	To      *wanDoorHost `json:"to,omitempty"` // set for dst-nat
	Comment string       `json:"comment,omitempty"`
	// Scope is the condition that stopped judgement, verbatim:
	// in-interface-list=X, src-address-list=X or src-address=X.
	Scope string `json:"scope"`
}

// wanUnjudgedScope names the first condition set, in the design's order,
// or "" when none is.
func wanUnjudgedScope(inList, srcList, src string) string {
	switch {
	case inList != "":
		return "in-interface-list=" + inList
	case srcList != "":
		return "src-address-list=" + srcList
	case src != "":
		return "src-address=" + src
	}
	return ""
}

// wanMatch is a three-valued judgement of one interface condition
// against the WAN (#1634): it matches, it does not, or this endpoint
// cannot tell. "Cannot tell" always goes to Unjudged, never to silence.
type wanMatch int

const (
	wanMatchYes wanMatch = iota
	wanMatchNo
	wanMatchUnknown
)

// wanNegation strips one leading "!" -- RouterOS's negation, kept in
// the string by ingest -- and reports whether it was there. ok is false
// when what is left is empty or itself negated ("!", "!!X"), which this
// endpoint does not judge. Nothing else is trimmed or case-folded.
func wanNegation(v string) (name string, negated, ok bool) {
	name, negated = strings.CutPrefix(v, "!")
	if name == "" || strings.HasPrefix(name, "!") {
		return "", negated, false
	}
	return name, negated, true
}

// wanInterfaceMatch judges an in-interface value against the WAN: unset
// matches, "X" matches when X is the WAN, "!X" when it is not.
func wanInterfaceMatch(inIface, wan string) wanMatch {
	if inIface == "" {
		return wanMatchYes
	}
	name, negated, ok := wanNegation(inIface)
	if !ok {
		return wanMatchUnknown
	}
	if (name == wan) != negated {
		return wanMatchYes
	}
	return wanMatchNo
}

// wanService is one enabled /ip/service row (issue #1329), shown beside
// the input-chain doors under "to the router itself". Disabled services
// are never rows -- the same reading doorsFor gives a disabled filter
// rule.
//
//apitype:export WanService
type wanService struct {
	Name string `json:"name"`
	Port int    `json:"port"`
	// Address is the service's own allow-list, verbatim; "" means no
	// restriction -- RouterOS's own reading of an empty address
	// property, not this endpoint's invention.
	Address string `json:"address"`
}

// wanDeviceDoors is one device's whole section of the panel.
//
//apitype:export WanDeviceDoors
type wanDeviceDoors struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	WAN  string `json:"wan"`
	// Doors is every input-chain accept and dst-nat door together, in
	// each source table's own rule order -- the frontend splits them
	// into the two groups the note draws by whether To is set.
	Doors []wanDoor `json:"doors"`
	// Unjudged is every candidate rule skipped on a ground this endpoint
	// cannot judge. Always an array, never null.
	Unjudged []wanUnjudged `json:"unjudged"`
	// Services is null when the router has never pushed /ip/service
	// (issue #1329) -- distinct from an empty, pushed table, which is a
	// real answer that the router runs none. Never invented from a
	// filter rule.
	Services      []wanService `json:"services" ts:"WanService[] | null"`
	PublicAddress string       `json:"publicAddress,omitempty"`
}

//apitype:export WanDoorsResponse
type wanDoorsResponse struct {
	Devices []wanDeviceDoors `json:"devices"`
}

// handleWANDoors serves GET /api/doors/internet (issue #1319).
//
// device and wan are both required query parameters. RouterState has no
// notion of which of a device's interfaces faces the internet --
// zones.svelte.ts's deviceWans derives that client-side, from which
// interface the estate's own events show carrying public-source
// traffic -- so the caller supplies it, the same shape the frontend
// already has in hand from deviceWans.
//
// Viewer tier, off readOnlyRoutes: same asymmetry as GET /api/ports
// beside it -- this is the operator's own address space with which
// hosts a WAN door leads to, which no bearer token has ever been able
// to read.
func (s *Server) handleWANDoors(w http.ResponseWriter, r *http.Request) {
	qs := r.URL.Query()
	device := strings.TrimSpace(qs.Get("device"))
	wan := strings.TrimSpace(qs.Get("wan"))
	if device == "" {
		badQueryParam(w, "device", "a device id")
		return
	}
	if wan == "" {
		badQueryParam(w, "wan", "the device's WAN interface name")
		return
	}
	writeJSON(w, http.StatusOK, wanDoorsResponse{Devices: []wanDeviceDoors{s.wanDoorsForDevice(device, wan)}})
}

// wanDoorsForDevice assembles one device's section: its own pushed
// filter and NAT tables read the same enabled-rule way doorsFor does,
// its pushed /ip/service table (or its absence), and the WAN
// interface's own pushed address for the printed nmap line.
func (s *Server) wanDoorsForDevice(device, wan string) wanDeviceDoors {
	out := wanDeviceDoors{ID: device, Name: s.Naming.Device(device), WAN: wan, Doors: []wanDoor{}, Unjudged: []wanUnjudged{}}
	if s.RouterState == nil {
		return out
	}

	// #1548: with /interface/list/member pushed, an in-interface-list rule
	// is judged from the membership. listScope returns the in-interface-list
	// value still to report as unjudged ("" once judged) and whether the
	// rule is certainly not a door (its list does not match the WAN).
	// Source-restricted rules are never claimed either way, so they fall
	// through to wanUnjudgedScope with the list cleared.
	//
	// #1634: a "!"-prefixed value is a negation, not a list name: the bare
	// name is judged and the answer inverted. all, none, dynamic and
	// static are RouterOS built-ins judged by name, never looked up in the
	// pushed members: all holds the WAN, none does not, and dynamic/static
	// cannot be told (nothing pushed says how the WAN was created). A
	// malformed negation ("!", "!!X") cannot be told either; anything that
	// cannot be told stays unjudged with its value verbatim.
	var wanLists map[string]bool
	members, _, membersPushed := s.RouterState.InterfaceListMembers(device)
	if membersPushed {
		wanLists = map[string]bool{}
		for _, m := range members {
			if m.Interface == wan {
				wanLists[m.List] = true
			}
		}
	}
	listScope := func(inList, srcList, src string) (stillUnjudged string, notADoor bool) {
		if inList == "" || !membersPushed {
			return inList, false
		}
		name, negated, ok := wanNegation(inList)
		if !ok {
			return inList, false
		}
		var holds bool
		switch name {
		case "all":
			holds = true
		case "none":
			holds = false
		case "dynamic", "static":
			return inList, false
		default:
			holds = wanLists[name]
		}
		if holds != negated {
			return "", false
		}
		return "", srcList == "" && src == ""
	}

	// Group 1a: input-chain accepts on the WAN interface. An unset
	// in-interface reads as "any" -- the same convention doorWho and
	// the forward-chain policy edges already give an unset interface
	// condition -- which includes the WAN -- but only once two other
	// conditions are ruled out, either of which would make "from the
	// internet" a claim this endpoint cannot back:
	//
	//   - a ConnectionState that cannot admit new connections:
	//     `accept connection-state=established,related` answers only
	//     already-open connections, never a fresh one arriving from the
	//     internet, and a real router's input chain is full of exactly
	//     this rule (see admitsNewConnections, #1638).
	//   - a non-empty SrcAddress/SrcAddressList: the rule restricts who
	//     may use it, and this endpoint has no way to tell whether that
	//     restriction names the internet or the operator's own LAN
	//     (`src-address-list=LAN` is the worked example).
	//   - a non-empty InInterfaceList on a router whose
	//     /interface/list/member was never pushed: the list's name arrives
	//     but not its members, so this endpoint cannot tell
	//     `in-interface-list=LAN` from `in-interface-list=WAN`. Once
	//     membership is pushed (#1548) the rule is a door when the list
	//     holds the WAN and nothing when it does not (a list absent from
	//     the pushed members is empty). A "!"-prefixed value is a negation
	//     (`!LAN` matches a WAN outside LAN), and the built-ins all, none,
	//     dynamic and static are judged by name (#1634).
	//
	// An in-interface of "!X" matches every interface but X; a malformed
	// negation goes to Unjudged as in-interface=<verbatim>.
	//
	// The last two are not silently dropped: a rule that passes every
	// known-not-a-door test but is skipped on a ground this endpoint
	// cannot judge goes to Unjudged, so the panel never prints an
	// all-clear past it. A rule failing a known test is still dropped.
	//
	// A rule with no dst-port at all is still a door -- DstPort stays ""
	// and the frontend renders "any port" rather than a blank.
	if rules, _, ok := s.RouterState.FilterRules(device); ok {
		for _, rule := range rules {
			if rule.Disabled {
				continue
			}
			if !strings.EqualFold(rule.Chain, "input") || !strings.EqualFold(rule.Action, "accept") {
				continue
			}
			if !admitsNewConnections(rule.ConnectionState) {
				continue
			}
			ifaceMatch := wanInterfaceMatch(rule.InInterface, wan)
			if ifaceMatch == wanMatchNo {
				continue
			}
			inList, notADoor := listScope(rule.InInterfaceList, rule.SrcAddressList, rule.SrcAddress)
			if notADoor {
				continue
			}
			scope := wanUnjudgedScope(inList, rule.SrcAddressList, rule.SrcAddress)
			if ifaceMatch == wanMatchUnknown {
				scope = "in-interface=" + rule.InInterface
			}
			if scope != "" {
				out.Unjudged = append(out.Unjudged, wanUnjudged{
					Label:   "#" + strconv.Itoa(int(rule.Ordinal)),
					Ordinal: int(rule.Ordinal),
					DstPort: string(rule.DstPort),
					Proto:   strings.ToLower(strings.TrimSpace(rule.Protocol)),
					Comment: rule.Comment,
					Scope:   scope,
				})
				continue
			}
			out.Doors = append(out.Doors, wanDoor{
				Label:   "#" + strconv.Itoa(int(rule.Ordinal)),
				Ordinal: int(rule.Ordinal),
				DstPort: string(rule.DstPort),
				Proto:   strings.ToLower(strings.TrimSpace(rule.Protocol)),
				Comment: rule.Comment,
			})
		}
	}

	// Group 2: enabled dst-nat rules forwarding through to a host. The
	// same sender-restriction and interface-list exclusions (reported as
	// Unjudged) as group 1a above; NATRule
	// carries no ConnectionState (dst-nat's own chain, prerouting, never
	// answers established/related the way an input accept can).
	if nat, _, ok := s.RouterState.NATRules(device); ok {
		for _, rule := range nat {
			if rule.Disabled {
				continue
			}
			if !strings.EqualFold(rule.Chain, "dstnat") || !strings.EqualFold(rule.Action, "dst-nat") {
				continue
			}
			ifaceMatch := wanInterfaceMatch(rule.InInterface, wan)
			if ifaceMatch == wanMatchNo {
				continue
			}
			inList, notADoor := listScope(rule.InInterfaceList, "", rule.SrcAddress)
			if notADoor {
				continue
			}
			scope := wanUnjudgedScope(inList, "", rule.SrcAddress)
			if ifaceMatch == wanMatchUnknown {
				scope = "in-interface=" + rule.InInterface
			}
			if scope != "" {
				out.Unjudged = append(out.Unjudged, wanUnjudged{
					Label:   "#" + strconv.Itoa(int(rule.Ordinal)),
					Ordinal: int(rule.Ordinal),
					DstPort: string(rule.DstPort),
					Proto:   strings.ToLower(strings.TrimSpace(rule.Protocol)),
					Comment: rule.Comment,
					To:      &wanDoorHost{IP: rule.ToAddresses, Name: s.Naming.Host(device, rule.ToAddresses)},
					Scope:   scope,
				})
				continue
			}
			out.Doors = append(out.Doors, wanDoor{
				Label:   "#" + strconv.Itoa(int(rule.Ordinal)),
				Ordinal: int(rule.Ordinal),
				DstPort: string(rule.DstPort),
				Proto:   strings.ToLower(strings.TrimSpace(rule.Protocol)),
				Comment: rule.Comment,
				To:      &wanDoorHost{IP: rule.ToAddresses, Name: s.Naming.Host(device, rule.ToAddresses)},
			})
		}
	}

	// Group 1b: the router's own pushed services (#1329), when it pushes
	// them at all -- services stays nil (JSON null) otherwise, which the
	// panel reads as "this router does not push /ip service yet" rather
	// than "runs none".
	if services, _, ok := s.RouterState.IPServices(device); ok {
		out.Services = []wanService{}
		for _, svc := range services {
			if svc.Disabled {
				continue
			}
			out.Services = append(out.Services, wanService{
				Name:    svc.Name,
				Port:    int(svc.Port),
				Address: svc.Address.String(),
			})
		}
	}

	if addrs, _, ok := s.RouterState.IPAddresses(device); ok {
		for _, a := range addrs {
			if a.Interface == wan {
				addr, _, _ := strings.Cut(a.Address, "/")
				out.PublicAddress = addr
				break
			}
		}
	}

	// One ask per door, keyed on the rule's own dst-port spec, so an
	// any-port accept or a range forward is asked about exactly what its
	// rule admits, and a list door carries the newest arrival on any of
	// its ports.
	if s.Store != nil && len(out.Doors) > 0 {
		want := make([]store.DoorPort, 0, len(out.Doors))
		for _, d := range out.Doors {
			want = append(want, store.DoorPort{Spec: d.DstPort, Proto: d.Proto})
		}
		seen := s.Store.DoorLastSeen(device, wan, want)
		for i := range out.Doors {
			if t, ok := seen[store.DoorPort{Spec: out.Doors[i].DstPort, Proto: out.Doors[i].Proto}]; ok {
				tt := t
				out.Doors[i].LastSeen = &tt
			}
		}
	}

	return out
}

// admitsNewConnections reports whether an accept rule's connection-state
// match can let a fresh connection in (#1638). An empty list matches any
// state, so it admits new. If any element starts with "!" the whole list
// is one negated set: strip the "!" from every element and the rule
// admits new iff "new" is not in the set. With no "!" anywhere it admits
// new iff "new" is in the list. Names compare case-insensitively after
// trimming spaces; empty elements are ignored.
func admitsNewConnections(states ingest.RouterOSList) bool {
	if len(states) == 0 {
		return true
	}
	negated, hasNew, named := false, false, false
	for _, st := range states {
		st = strings.TrimSpace(st)
		if strings.HasPrefix(st, "!") {
			negated = true
			st = strings.TrimSpace(st[1:])
		}
		if st != "" {
			named = true
		}
		if strings.EqualFold(st, "new") {
			hasNew = true
		}
	}
	if !named && !negated {
		// Only empty elements: no state is named, so any state matches.
		return true
	}
	return hasNew != negated
}
