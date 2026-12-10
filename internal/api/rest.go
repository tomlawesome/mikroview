// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/tomlawesome/mikroview/internal/device"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/naming"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/routeros"
	"github.com/tomlawesome/mikroview/internal/setup"
	"github.com/tomlawesome/mikroview/internal/store"
	"github.com/tomlawesome/mikroview/internal/syslog"
)

var apiLog = logging.New("api")

// healthzCommon is what both /api/healthz answers carry: the normal
// one (healthzResponse) and setup-only mode's (setupOnlyHealthz).
// version is the build-time-stamped short commit SHA ("dev" for a plain
// local build) -- the same value `mikroview -version` prints.
type healthzCommon struct {
	Status string    `json:"status"`
	Time   time.Time `json:"time"`
	Uptime string    `json:"uptime"`
	// UptimeSeconds duplicates Uptime for the UI's toolbar counter: Go's
	// duration string ("73h4m2.1s") is for humans reading curl output,
	// not for a client that wants to keep counting locally.
	UptimeSeconds int64  `json:"uptimeSeconds"`
	Version       string `json:"version"`
}

func (s *Server) healthzCommon() healthzCommon {
	return healthzCommon{
		Status:        "ok",
		Time:          time.Now().UTC(),
		Uptime:        time.Since(s.StartTime).String(),
		UptimeSeconds: int64(time.Since(s.StartTime).Seconds()),
		Version:       s.Version,
	}
}

// healthzResponse is GET /api/healthz on a normal start.
//
//apitype:export HealthzResponse
type healthzResponse struct {
	healthzCommon
	// GeoIP (#1198): whether country flags are available at all, so the
	// country filter select and the Settings > ingest card can tell "no
	// country data" apart from "no public traffic yet" instead of both
	// just showing no flags.
	GeoIP bool `json:"geoip"`
	// GeoSource (#1352): which source is live -- "dbip", "ipinfo",
	// "maxmind" or null. Public like the rest of healthz because every
	// signed-in user's stream needs it: DB-IP's credit link shows only
	// while DB-IP is the source in use.
	GeoSource *string `json:"geoSource" ts:"GeoSourceName | null"`
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, healthzResponse{
		healthzCommon: s.healthzCommon(),
		GeoIP:         s.geoAvailable(),
		GeoSource:     s.geoSource(),
	})
}

// handleEvents serves a filtered, windowed slice of the retained buffer —
// used for the initial page load and "load older" pagination. The live
// WebSocket tail (handleWS) intentionally applies no server-side filtering;
// see ws.go.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	q, ok := parseQuery(w, r)
	if !ok {
		return
	}
	res := s.Store.Query(q)
	writeJSON(w, http.StatusOK, res)
}

// deviceView adds a read-time-computed status to device.Info for the
// fleet-health view (issue #98) -- Info itself stays raw data with no
// notion of "stale," the same separation store.Event/detect keep between
// stored fact and derived judgment. Info is embedded rather than copied
// field-by-field so its JSON tags are reused as-is and this struct only
// ever needs to know about the one field it adds.
//
//apitype:export Device
type deviceView struct {
	device.Info
	// Status is "live" (an event within DeviceStaleAfter), "stale" (an
	// event, but not within DeviceStaleAfter -- or DeviceStaleAfter isn't
	// configured at all and one just hasn't arrived in a while, see
	// deviceStatus), or "never_seen" (Configured: true in config.yaml,
	// but zero events ever received). Distinct from -- and a superset
	// of -- TypeDeviceSilence: that flag only ever fires for a
	// Configured device that *was* active and went quiet, so a
	// never-contacted device is never flagged even though it's also not
	// "live" here.
	Status deviceStatusValue `json:"status"`
	// RouterOSVersion is what this device last reported on a routerstate
	// push (issue #675's router cards -- "RouterOS 7.20.1 ... "), empty
	// until its first push arrives. Read from RouterState rather than
	// held on device.Info itself: routerstate is the one store that
	// already tracks it (main.go wires the same push into both), and
	// duplicating it into a second store risks the two disagreeing.
	RouterOSVersion string `json:"routerosVersion,omitempty"`
	// RouterOSStanding is where RouterOSVersion sits against
	// internal/routeros' dialect table (#436) -- "below-minimum",
	// "reviewed" or "ahead-of-review", the same enum
	// POST /api/setup/commands renders. Omitted rather than "unknown":
	// there is nothing to say about a standing when there is no version
	// to judge, or when what arrived does not parse as one, and the
	// client must not read a missing field as any of the three real
	// answers.
	RouterOSStanding routeros.StandingName `json:"routerosStanding,omitempty"`
	// MultihomedCandidates is set only on a configured device that has
	// received nothing while undeclared devices are streaming: the
	// source addresses of those undeclared devices, in id order, from
	// device.Registry.MultihomedCandidates (#442). It is the evidence
	// shape of a multi-homed router declared under one address and
	// logging from another -- candidates, never a diagnosis, because
	// the registry cannot know which discovered address (if any) is
	// the same box. The wizard's step 2 and the fleet cards read it;
	// neither re-derives it.
	MultihomedCandidates []string `json:"multihomedCandidates,omitempty"`
	// NameSource is where Name came from (internal/naming's Source*
	// values), so every reader of this list gets the name *and* the
	// reason for it -- the same question GET /api/naming/provenance
	// answers for a host token (#413), asked here for the device the
	// fleet cards and the live view's device column show (#600).
	// "config-device" is a name config.yaml decides and no label can
	// out-rank; "entity" is a stored rename; "none" means the raw id is
	// what shows.
	NameSource naming.Source `json:"nameSource"`
	// Setup is #1241's router-side drift answer: whether what this
	// router last reported of the wizard's logging setup is what the
	// current wizard would leave on it -- "current", "behind" (with the
	// script version it reported and the current one), or "never
	// reported" for a router still running a script pasted before the
	// page existed. Read from internal/setup, which holds the reported
	// half, against internal/routeros, which holds what the wizard would
	// write.
	//
	// Omitted only on a Server built without a setup store: "never
	// reported" is itself an answer, never an absence, so a client must
	// not read a missing field as one.
	Setup *setup.RouterSetup `json:"setup,omitempty"`
	// LoggingLeftovers is #1373's list of what else is still sending
	// logs to this instance from an earlier setup -- another action, or
	// a built-in RouterOS action repointed here -- each with the exact
	// commands to remove or reset it. Omitted when there is nothing to
	// report, the same reason Setup is a pointer: nil means "no setup
	// store", not "nothing found", so this is only ever non-nil beside a
	// non-nil Setup.
	LoggingLeftovers []setup.LoggingLeftover `json:"loggingLeftovers,omitempty"`
	// Enrolment is issue #1281's pending-token state for this device --
	// AcceptedIP/EnrolledAt above (on the embedded Info) are the
	// finished state; this is what is in flight. Always present, never
	// nil: {pending: false} is itself the answer when nothing is
	// pending, the same "absence is not an omission" convention Setup
	// above breaks from only because a nil Setup store is a real
	// possibility this field's source (device.Registry) never is.
	Enrolment device.Enrolment `json:"enrolment"`
}

// multihomedCandidatesByDevice indexes Registry.MultihomedCandidates by
// the silent declared device's id, as the arriving source addresses --
// what the operator can act on -- rather than whole Info records.
func multihomedCandidatesByDevice(reg *device.Registry) map[string][]string {
	out := map[string][]string{}
	for _, c := range reg.MultihomedCandidates() {
		arriving := make([]string, 0, len(c.Unattributed))
		for _, src := range c.Unattributed {
			arriving = append(arriving, src.Address)
		}
		out[c.DeclaredID] = arriving
	}
	return out
}

// unattributedView is one syslog source address no router has claimed
// (#1170): not declared under devices: in config.yaml, and not carried
// by exactly one router's pushed /ip/address table. It is deliberately
// not a device and is not in the devices array -- the whole point of
// the issue is that mikroview stopped inventing a router named after an
// address that merely sent it a line. Its lines are kept and are stored
// under that address, which is what Lines counts.
//
//apitype:export UnattributedSource
type unattributedView struct {
	Address   string    `json:"address"`
	Lines     uint64    `json:"lines"`
	FirstSeen time.Time `json:"firstSeen"`
	LastSeen  time.Time `json:"lastSeen"`
	// Explanation is set only when the registry can say why it could
	// not attribute rather than only that it could not: two or more
	// routers have pushed this same address, so their own tables
	// disagree. Named here, server-side, because the names are the
	// registry's to resolve -- the client would otherwise have to
	// re-derive a device display name it does not own.
	Explanation string `json:"explanation,omitempty"`
}

// unattributedViews renders the registry's unclaimed sources for the
// API, naming any conflicting claimants with the same display names the
// devices array uses.
func unattributedViews(sources []device.Source, infos []device.Info) []unattributedView {
	names := make(map[string]string, len(infos))
	for _, info := range infos {
		names[info.ID] = info.Name
	}
	out := make([]unattributedView, 0, len(sources))
	for _, src := range sources {
		v := unattributedView{
			Address:   src.Address,
			Lines:     src.Lines,
			FirstSeen: src.FirstSeen,
			LastSeen:  src.LastSeen,
		}
		if len(src.Claimants) > 1 {
			claimed := make([]string, 0, len(src.Claimants))
			for _, id := range src.Claimants {
				if name, ok := names[id]; ok && name != "" {
					claimed = append(claimed, name)
					continue
				}
				claimed = append(claimed, id)
			}
			// Plain register, owner's own wording (v0.6.0 pre-release
			// audit): the previous sentence said "have both pushed",
			// which reads fine for two claimants but is wrong the
			// moment a third router shares the same management or VRRP
			// address -- joinAnd already lists any count correctly, the
			// grammar around it just assumed there would only ever be
			// two.
			v.Explanation = joinAnd(claimed) + " are all using the same address, so MikroView can't tell what data came from where."
		}
		out = append(out, v)
	}
	return out
}

// joinAnd writes a list the way a sentence does: "a and b", "a, b and
// c". Same shape as the frontend's own prose() helper, kept here
// because this sentence is written server-side.
func joinAnd(items []string) string {
	switch len(items) {
	case 0:
		return ""
	case 1:
		return items[0]
	default:
		return strings.Join(items[:len(items)-1], ", ") + " and " + items[len(items)-1]
	}
}

func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	infos := s.Devices.List()
	multihomed := multihomedCandidatesByDevice(s.Devices)
	// What the current wizard would leave on a router for this instance
	// -- derived once for the whole list, since it depends on the
	// instance's own address and syslog port, not on any device.
	var wantLogging routeros.LoggingSetup
	if s.Setup != nil {
		wantLogging = routeros.WizardLogging(s.Setup.Address(), s.SetupInstance.SyslogPort, defaultDialect())
	}
	views := make([]deviceView, 0, len(infos))
	for _, info := range infos {
		v := deviceView{
			Info:                 info,
			Status:               deviceStatus(info, s.DeviceStaleAfter, now),
			MultihomedCandidates: multihomed[info.ID],
			// Registry.List already resolved Name through the same
			// resolver; this asks it the second half of the question
			// rather than re-deriving the name here, so the two can
			// never disagree.
			NameSource: s.Naming.DeviceProvenance(info.ID).Source,
			Enrolment:  s.Devices.PendingEnrolment(info.ID),
		}
		if s.Setup != nil {
			reported := s.Setup.RouterSetup(info.ID, wantLogging)
			v.Setup = &reported
			v.LoggingLeftovers = s.Setup.LoggingLeftovers(info.ID, wantLogging)
		}
		if version, ok := s.effectiveRouterOSVersion(info); ok {
			v.RouterOSVersion = version
			if standing := routeros.VersionStanding(version); standing != routeros.StandingUnknown {
				v.RouterOSStanding = standing.Name()
			}
		}
		views = append(views, v)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"devices": views,
		// #1170: listed separately from the devices, because they are
		// not devices. An operator sees the address, how many lines it
		// has sent, and -- where two routers claim it -- which two.
		"unattributed": unattributedViews(s.Devices.Unattributed(), infos),
	})
}

// effectiveRouterOSVersion is the version to show for a device: an
// actual push always wins, and the /ca.crt?ros= hint for its address
// (#436 step 3, internal/routerstate.Store.VersionHint) fills in only
// when nothing has pushed yet -- tried against SourceIP first and then
// AcceptedIP (issue #1281), since a token-enrolled device carries its
// only known address on the latter. Shared by handleDevices and
// handleSetupCommands so the two surfaces cannot disagree about which
// router is on which version.
func (s *Server) effectiveRouterOSVersion(info device.Info) (version string, ok bool) {
	if s.RouterState == nil {
		return "", false
	}
	if v, _, ok := s.RouterState.RouterOSVersion(info.ID); ok {
		return v, true
	}
	if info.SourceIP != "" {
		if v, _, ok := s.RouterState.VersionHint(info.SourceIP); ok {
			return v, true
		}
	}
	if info.AcceptedIP != "" {
		if v, _, ok := s.RouterState.VersionHint(info.AcceptedIP); ok {
			return v, true
		}
	}
	return "", false
}

// handleDeviceMACs serves the persisted MAC-registry history (issue
// #675): every MAC mikroview has ever seen, its first/last-seen times,
// and the IP it was last paired with (device.MACRegistry.NoteIP). Same
// tier and same "read-only usage data" reasoning as handleRules above --
// this is the registry that already exists to answer "is this MAC new,"
// exposed for the Entities page to join a named host entity (keyed on
// IP) against its MAC and how long mikroview has known it. A nil
// MACRegistry (a Server built without one) answers an empty list rather
// than panicking, same convention as Reputation/NetClass elsewhere on
// this struct.
func (s *Server) handleDeviceMACs(w http.ResponseWriter, r *http.Request) {
	var macs []device.MACEntry
	if s.MACRegistry != nil {
		macs = s.MACRegistry.List()
	}
	if macs == nil {
		macs = []device.MACEntry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"macs": macs})
}

// handleRules serves every rule label mikroview has ever seen fire
// (internal/rules.Store, issue #103's persisted, unbounded-time usage
// record), each with its first/last-seen time and count -- issue #109's
// "discovered but unnamed" source for the Entities admin panel, the same
// role GET /api/devices already plays for auto-discovered hosts. Not
// admin-gated, same as GET /api/devices: this is read-only usage data,
// not the entity records themselves (POST/DELETE /api/entities stay
// user-tier, #653 -- see entities.go's own doc comments -- not
// admin-only).
//
// recordingSince is issue #701's honesty bound for round 30's active
// rule count: a client can already count distinct entries in rules for
// "how many rules fired in the last 7 days," but the round 30 owner
// decision requires the card to report the window it actually covered
// rather than claim a fixed seven days it may not have seen (retention
// runs 15 minutes to 14 days, and a fresh instance has recorded less
// than that regardless). recordingSince is that window's start; the
// client bounds its claim by max(recordingSince, now-7d). Rendered the
// same zero-time-safe way as oldestHeldJSON below -- a zero
// RecordingSince cannot occur in practice (Store always stamps one on
// Open), but this keeps the wire contract identical to every other
// instant on this API that might be unset.
func (s *Server) handleRules(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"rules":          s.Rules.List(),
		"recordingSince": oldestHeldJSON(s.Rules.RecordingSince()),
	})
}

// handleNetworks serves networks.home (#1481). An unset list is [] not
// null: the frontend iterates it.
func (s *Server) handleNetworks(w http.ResponseWriter, _ *http.Request) {
	home := s.HomeNetworks
	if home == nil {
		home = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"home": home})
}

// deviceStatus computes info's fleet-health status as of now -- see
// deviceView.Status for what each value means. A device with no events
// yet is "never_seen" regardless of DeviceStaleAfter (there's no elapsed
// time to measure against a threshold); everything else is "stale" once
// DeviceStaleAfter has passed since LastSeen, "live" otherwise. An
// unconfigured DeviceStaleAfter (0, "not configured") means nothing ever
// reports "stale" here -- consistent with DeviceSilenceDetector.Check's
// own "0 disables the detector" contract, so the API and the actual
// alert never disagree about whether staleness detection is even on.
func deviceStatus(info device.Info, staleAfter time.Duration, now time.Time) deviceStatusValue {
	if info.LastSeen.IsZero() {
		return deviceNeverSeen
	}
	if staleAfter > 0 && now.Sub(info.LastSeen) >= staleAfter {
		return deviceStale
	}
	return deviceLive
}

// deviceStatusValue is deviceView.Status's vocabulary (issue #98).
//
//apitype:export DeviceStatus
type deviceStatusValue string

const (
	deviceLive      deviceStatusValue = "live"
	deviceStale     deviceStatusValue = "stale"
	deviceNeverSeen deviceStatusValue = "never_seen"
)

// oldestHeldJSON renders the buffer's reach for the wire: an RFC3339
// instant, or null when the buffer holds nothing. Marshalling the zero
// time directly would put "0001-01-01T00:00:00Z" on the wire, which a
// client can only mistake for a real reach of two thousand years.
func oldestHeldJSON(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

// statsResponse is GET /api/stats; handleStats says why each field is
// there.
//
//apitype:export Stats
type statsResponse struct {
	Total            uint64                  `json:"total"`
	ByAction         map[store.Action]uint64 `json:"byAction"`
	TopRules         []store.RuleCount       `json:"topRules"`
	TimeSeries       []store.TimeBucket      `json:"timeSeries"`
	EventsPerSecond  float64                 `json:"eventsPerSecond"`
	Capacity         int                     `json:"capacity"`
	Count            int                     `json:"count"`
	WindowSeconds    int                     `json:"windowSeconds"`
	OldestHeld       *time.Time              `json:"oldestHeld"`
	Memory           StoreSettings           `json:"memory"`
	LiveSince        string                  `json:"liveSince"`
	ConnectedClients int                     `json:"connectedClients"`
	Syslog           syslog.ListenerStats    `json:"syslog"`
	// Engine is absent on a server built without an engine.
	Engine *statsEngine `json:"engine,omitempty"`
	// RestoredTo is absent on a cold start.
	RestoredTo string `json:"restoredTo,omitempty"`
}

// statsEngine is how checking is keeping up, and what it never saw
// (#1109); see handleStats.
type statsEngine struct {
	Behind        uint64  `json:"behind"`
	BehindSeconds float64 `json:"behindSeconds"`
	Outrun        uint64  `json:"outrun"`
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	stats := s.Store.Stats()
	body := statsResponse{
		Total:           stats.Total,
		ByAction:        stats.ByAction,
		TopRules:        stats.TopRules,
		TimeSeries:      stats.TimeSeries,
		EventsPerSecond: stats.EventsPerSecond,
		Capacity:        stats.Capacity,
		Count:           stats.Count,
		WindowSeconds:   int(stats.Window.Seconds()),
		// How far back the buffer actually reaches, as opposed to how far
		// back it was configured to. Null rather than a zero timestamp
		// when nothing is held, so the client reads "no reach yet" and
		// not "reaches back to the year 1" (#703).
		OldestHeld: oldestHeldJSON(stats.OldestHeld),
		// The event buffer's budget, the range it may be moved within,
		// and what the process is actually costing (#796). Here rather
		// than behind its own GET because every surface that needs it --
		// the settings memory group's bar, row and slider -- also needs
		// the capacity, count and oldestHeld above, and they have to be
		// one snapshot: a figure fetched on a separate tick can show a
		// budget that does not match the ring beside it, which is
		// precisely the disagreement this control exists to remove. It
		// is also the smaller change (one field, no second route, no
		// second poll), and it lands on the tier a viewer already has,
		// which is what lets a viewer see the bar and the figure without
		// a second access decision. See settings.go.
		Memory: s.storeSettings(),
		// When this process started observing (#795). Always present:
		// "counting since 13:18 -- nothing before" is the honest thing
		// to say about a cold start, not an absence.
		//
		// Taken from the store rather than from a boot time of this
		// package's own, because the store's liveSince is the same
		// instant HourTops uses to cut restored minutes from live ones
		// -- two clocks here would let the hourline and the statement
		// above it disagree about which minutes this process saw.
		//
		// Formatted rather than handed over as a time.Time: an explicit
		// RFC3339 in UTC is the contract the UI reads, and marshalling
		// the value directly would put a nanosecond fraction on the wire
		// whose precision means nothing here.
		LiveSince:        stats.LiveSince.UTC().Format(time.RFC3339),
		ConnectedClients: s.Hub.ClientCount(),
		// Syslog listener saturation. Included here rather than behind
		// its own endpoint because the condition it reports -- mikroview
		// turning away a router the operator declared -- was previously
		// visible only as a repeated line in the container log, which
		// means visible to nobody. See internal/syslog.ListenerStats.
		Syslog: syslog.Stats(),
	}
	// How checking is keeping up, and what it never saw (#1109). Same
	// reasoning as the syslog counters above: the condition was
	// previously visible only in a rate-limited log line, which means
	// visible to nobody. Three numbers rather than one because two of
	// them are different facts: behind/behindSeconds say checking is
	// running late on a backlog it will work through, and only outrun is
	// a coverage gap -- events the store evicted before the engine
	// reached them, so flags that will never be raised. Silence reads as
	// "nothing is wrong", so the UI has to be able to tell the two apart.
	if s.Evaluation != nil {
		behind, behindSeconds, outrun := s.Evaluation.Lag()
		body.Engine = &statsEngine{Behind: behind, BehindSeconds: behindSeconds, Outrun: outrun}
	}
	// When the snapshot these counters came from was taken (#795), and
	// only then. Absent on a cold start rather than null: the key's
	// presence is the whole question the UI asks -- "was this a warm
	// restart" -- and a null would make every client write the same
	// two-step check to answer it.
	if stats.RestoredTo != nil {
		body.RestoredTo = stats.RestoredTo.UTC().Format(time.RFC3339)
	}
	writeJSON(w, http.StatusOK, body)
}

// handleStatsTops serves #644 round 21's top-port/top-talker table
// columns: store.Store.HourTops, computed fresh from whatever the ring
// buffer currently holds. Deliberately its own endpoint rather than a
// field folded into GET /api/stats above -- that one is polled by every
// open browser tab every STATS_REFRESH_MS regardless of which page is
// showing (App.svelte), and HourTops' backward scan of the last hour's
// events is heavier than anything else Stats() returns, none of which
// touches the buffer past its own O(1) rolling counters. Fetched only
// by the Metrics page itself (Metrics.svelte), on the same cadence but
// scoped to while that page is actually open -- the same pattern
// Fall.svelte already uses for its own per-page poll. Same access tier
// as GET /api/stats (see authzMatrix): a read over data that endpoint
// already exposes in aggregate, just broken out per minute.
func (s *Server) handleStatsTops(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"tops": s.Store.HourTops()})
}

// badQueryParam is the one shape a malformed windowed-query parameter
// takes across every endpoint that accepts one.
//
// Malformed means *present and unparseable*, not absent. Absent is a
// clear "no filter"; present-and-unparseable is a caller who believes
// they filtered. Returning 200 with unfiltered results in that case is
// a silent lie, and in a tool whose whole job is showing an operator
// what happened in a window, being shown everything while believing you
// are looking at a window is the misreading that matters. It is the same
// class as #267's own Tier 1 finding about a non-numeric port filter
// blanking the live table, which was treated as High.
//
// This used to be "ignore rather than fail" here and on GET /api/audit,
// while GET /api/watchlist/matches -- taking the identical parameter
// names -- returned 400. The convention was circular ("the same
// treatment every other malformed param here gets") and the two
// behaviours could not both be right (#267 finding 8). They now all
// refuse.
//
// parseScope keeps its fallback, and is not an exception to this: scope
// is an enum where unset genuinely means ScopeAny, so there is no
// "unparseable" state to report.
func badQueryParam(w http.ResponseWriter, name, want string) {
	writeProblem(w, http.StatusBadRequest, name+" must be "+want)
}

// parseQuery returns ok=false once it has written the error response.
func parseQuery(w http.ResponseWriter, r *http.Request) (store.Query, bool) {
	qs := r.URL.Query()
	q := store.Query{
		Device:    qs.Get("device"),
		Action:    store.Action(qs.Get("action")),
		Protocol:  qs.Get("protocol"),
		Chain:     qs.Get("chain"),
		Interface: qs.Get("interface"),
		IP:        qs.Get("ip"),
		SrcScope:  parseScope(qs.Get("srcScope")),
		DstScope:  parseScope(qs.Get("dstScope")),
		Rule:      qs.Get("rule"),
		RuleRegex: qs.Get("ruleRegex") == "true",
	}
	var ok bool
	if q.Port, ok = queryInt(w, qs, "port"); !ok {
		return store.Query{}, false
	}
	if q.Since, ok = queryTime(w, qs, "since"); !ok {
		return store.Query{}, false
	}
	if q.Until, ok = queryTime(w, qs, "until"); !ok {
		return store.Query{}, false
	}
	// around+window (issue #29) is sugar for a bounded before/after
	// lookback centered on a timestamp -- overrides since/until if both
	// forms are present, since specifying a center point and specifying
	// explicit bounds are two ways of asking for the same thing.
	if v := qs.Get("around"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			badQueryParam(w, "around", "RFC 3339")
			return store.Query{}, false
		}
		window := 5 * time.Minute
		if wv := qs.Get("window"); wv != "" {
			d, err := time.ParseDuration(wv)
			if err != nil {
				badQueryParam(w, "window", "a duration such as 5m")
				return store.Query{}, false
			}
			window = d
		}
		q.Since = t.Add(-window)
		q.Until = t.Add(window)
	}
	if v := qs.Get("sinceId"); v != "" {
		n, err := strconv.ParseUint(v, 10, 64)
		if err != nil {
			badQueryParam(w, "sinceId", "a positive integer")
			return store.Query{}, false
		}
		q.SinceID = n
	}
	if q.Limit, ok = queryInt(w, qs, "limit"); !ok {
		return store.Query{}, false
	}
	return q, true
}

// parseScope accepts only the two recognized scope values -- anything
// else (including unset/empty) falls back to store.ScopeAny rather than
// erroring, the same "ignore rather than fail" treatment every other
// malformed query param here gets.
func parseScope(v string) store.Scope {
	switch store.Scope(v) {
	case store.ScopeInternal, store.ScopeExternal:
		return store.Scope(v)
	default:
		return store.ScopeAny
	}
}

// writeUnauthorized answers a 401 with the WWW-Authenticate header RFC 9110
// §15.5.2 requires on every 401. Without it, RouterOS's /tool fetch refuses
// to parse the response at all ("ERROR parsing http: 401 should contain
// www-authenticate header") instead of surfacing the refusal -- so this
// covers session-cookie paths too, not just bearer-token ingest, even
// though only the ingest paths are ever fetched by RouterOS itself.
// "Bearer" is the scheme regardless of which credential actually failed;
// unlike "Basic" it never triggers a browser login prompt, so it's safe on
// session-gated routes.
func writeUnauthorized(w http.ResponseWriter, msg string) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="mikroview"`)
	writeProblem(w, http.StatusUnauthorized, msg)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// The status line and headers are already on the wire by this point,
	// so a failure here cannot be turned into a 500 -- the client will
	// see a truncated body regardless. Log it rather than discard it:
	// silently serving a half-written response is the kind of fault that
	// otherwise only ever surfaces as an unreproducible frontend parse
	// error.
	//
	// Except when the *client* is what failed: a closed tab or a phone
	// locking mid-poll surfaces here as a broken pipe / connection
	// reset, and with the UI polling every few seconds that's routine
	// behaviour, not a fault (#322 item 2). Those go to DEBUG -- still
	// there when chasing something -- while real encode failures (a
	// value that can't marshal is a bug) stay WARN.
	if err := json.NewEncoder(w).Encode(v); err != nil {
		if errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET) || errors.Is(err, context.Canceled) {
			apiLog.Debug(fmt.Sprintf("client went away mid-response (status %d): %v", status, err))
		} else {
			apiLog.Warn(fmt.Sprintf("writing JSON response failed after %d was already sent: %v", status, err))
		}
	}
}

// maxJSONBodyBytes bounds every JSON request body this API accepts --
// every payload here is small, bounded structured data (credentials, a
// username/role, one detector's Scope config), so 64 KiB is already
// generous headroom, not a tight fit. Without this, json.NewDecoder
// would read an unbounded body into memory before ever validating it,
// including on endpoints reachable before authentication (login,
// register) -- a handful of concurrent large-bodied requests from an
// unauthenticated client would mean memory allocation proportional to
// body size with no credentials required, a straightforward DoS.
const maxJSONBodyBytes = 64 * 1024

// strictDecode decodes one JSON value into v and refuses any field v does
// not declare (#1500), as gauntlet's routes do: a misspelt field fails with
// the caller's usual 400 instead of being silently dropped. Fields inside
// a map or json.RawMessage stay free-form.
func strictDecode(body io.Reader, v any) error {
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// decodeJSONBody is strictDecode (unknown fields refused), wrapped with
// http.MaxBytesReader -- see maxJSONBodyBytes. Every handler that
// accepts a JSON body should read it through this, not r.Body
// directly.
func decodeJSONBody(w http.ResponseWriter, r *http.Request, v any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	return strictDecode(r.Body, v)
}

// decodeJSONBodyMax is decodeJSONBody under the caller's own cap, for
// the few routes whose body is a whole config text rather than small
// structured data. On failure it has already answered badBody and
// reports false, so a caller's only job is to stop.
func decodeJSONBodyMax(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if err := strictDecode(r.Body, v); err != nil {
		badBody(w)
		return false
	}
	return true
}

// The refusals below are the API's one wording for each (#1513): a
// handler calls these rather than spelling the text itself, so the same
// refusal never reaches a client in two forms.

// badBody answers 400 for a request body that does not decode or does
// not validate as the route's shape.
func badBody(w http.ResponseWriter) {
	writeProblem(w, http.StatusBadRequest, "invalid request body")
}

// tooManyAttempts answers 429 for a caller a limiter has refused.
func tooManyAttempts(w http.ResponseWriter) {
	writeProblem(w, http.StatusTooManyRequests, "too many attempts, try again later")
}

// requireAdmin is the admin gate: callerIsAdmin, answering 403 when it
// fails. It reports whether the caller may go on; on false the refusal
// is already written and the caller's only job is to stop. Call it
// first, before anything with a side effect.
func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if callerIsAdmin(r) {
		return true
	}
	writeProblem(w, http.StatusForbidden, "admin role required")
	return false
}

// queryInt reads an optional integer query parameter: absent or empty
// is 0 and ok; present and unparseable is refused through badQueryParam
// and reports false.
func queryInt(w http.ResponseWriter, qs url.Values, name string) (int, bool) {
	v := qs.Get(name)
	if v == "" {
		return 0, true
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		badQueryParam(w, name, "an integer")
		return 0, false
	}
	return n, true
}

// queryTime reads an optional RFC 3339 query parameter: absent or empty
// is the zero time and ok; present and unparseable is refused through
// badQueryParam and reports false.
func queryTime(w http.ResponseWriter, qs url.Values, name string) (time.Time, bool) {
	v := qs.Get(name)
	if v == "" {
		return time.Time{}, true
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		badQueryParam(w, name, "RFC 3339")
		return time.Time{}, false
	}
	return t, true
}

// handleThirdPartyNotices serves THIRD-PARTY-NOTICES.md verbatim, as
// plain text.
//
// This is a licence-compliance surface, not a feature. The binary
// statically links seventeen Go modules and embeds a frontend bundle
// containing third-party runtime code; MIT, BSD-3-Clause, ISC and
// Apache-2.0 each require their copyright notice and licence text to
// accompany a binary distribution, and Apache-2.0 s4(d) requires any
// NOTICE file to be passed along too. The runtime image is distroless --
// the binary is the entire artefact -- so "accompany" can only mean
// "inside the binary, reachable from the running app", which is what
// this route and the About dialog's link to it provide.
//
// Session-gated (accessUser) rather than public: the notices also live
// in the public repository and in the image, so gating them withholds
// nothing from anyone entitled to them, while not handing an
// unauthenticated caller a precise dependency-and-version inventory to
// match against CVEs.
func (s *Server) handleThirdPartyNotices(w http.ResponseWriter, r *http.Request) {
	if s.ThirdPartyNotices == "" {
		// Only reachable in a test fixture or a hand-built binary; a
		// real build always embeds it (notices.go), and CI fails if the
		// file is stale.
		writeProblem(w, http.StatusNotFound, "third-party notices were not embedded in this build")
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = io.WriteString(w, s.ThirdPartyNotices)
}

// flushAdminWrite makes an operator's change to a write-behind store
// durable before the handler answers (#1393): a synchronous commit at the
// acknowledgement boundary, so a 200 means saved. Called once per request,
// after the last store mutation, never inside a store method or under a
// store lock. If the save fails or times out the change is still live in
// memory and audited and the writer keeps retrying, so the handler answers
// as normal after one warning naming the action.
func flushAdminWrite(r *http.Request, action string, flush func(context.Context) error) {
	ctx, cancel := context.WithTimeout(r.Context(), persist.SaveTimeout)
	defer cancel()
	if err := flush(ctx); err != nil {
		apiLog.Warn("operator change is live but not yet saved to disk; the writer will keep retrying",
			"action", action, "err", err)
	}
}
