// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/audit"
	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/coverage"
	"github.com/tomlawesome/mikroview/internal/device"
	"github.com/tomlawesome/mikroview/internal/droplist"
	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/entities"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/hosts"
	"github.com/tomlawesome/mikroview/internal/hub"
	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/matchlog"
	"github.com/tomlawesome/mikroview/internal/naming"
	"github.com/tomlawesome/mikroview/internal/prefs"
	"github.com/tomlawesome/mikroview/internal/reputation"
	"github.com/tomlawesome/mikroview/internal/routerstate"
	"github.com/tomlawesome/mikroview/internal/rules"
	"github.com/tomlawesome/mikroview/internal/seen"
	"github.com/tomlawesome/mikroview/internal/store"
	"github.com/tomlawesome/mikroview/internal/suggest"
)

// newTestServer's Auth has zero users. That is the "undecided"
// bootstrap state, which requireAuth answers 503 to -- there is no
// opt-out state any more, and the gauntlet.Store.Disable this comment used
// to name has not existed for some time (#282).
//
// So these tests mount s.mux() rather than s.Routes(): the handlers
// under test are reached directly, with the gate deliberately out of the
// picture. auth_test.go and the authzMatrix guard mount Routes and cover
// the gate itself.
func newTestServer(t *testing.T) (*Server, *store.Store) {
	t.Helper()
	st := store.New(1000, time.Hour)
	fs, _ := flags.Open("")
	es, _ := entities.Open("")
	authStore, tokenStore := newTestAuthStores(t)
	loginLimiter, err := gauntlet.NewLoginLimiter(10, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	ingestLimiter, err := gauntlet.NewLoginLimiter(ingestLimiterThreshold, ingestLimiterWindow)
	if err != nil {
		t.Fatal(err)
	}
	ru, _ := rules.Open("")
	cs, _ := coverage.Open("")
	ds, _ := droplist.Open("")
	ps, _ := prefs.Open("")
	hr, _ := hosts.Open("")
	sv, _ := seen.Open("")
	as, _ := audit.Open("")
	ss, _ := suggest.Open("")
	// matchlog.Open has no in-memory-only mode (see internal/matchlog's
	// own doc comment), unlike every other store here -- a temp file is
	// the closest equivalent for a test fixture.
	ml, err := matchlog.Open(filepath.Join(t.TempDir(), "matchlog.jsonl"), 1000, testRetentionKey(t))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{
		Store:         st,
		Devices:       device.NewRegistry([]config.Device{{ID: "core", Name: "Core", SourceIP: "192.168.1.1"}}),
		Hub:           hub.New(),
		Reputation:    reputation.New(""),
		Flags:         fs,
		Definitions:   newTestDefinitionsStore(t),
		Entities:      es,
		Rules:         ru,
		Coverage:      cs,
		Droplist:      ds,
		Prefs:         ps,
		Hosts:         hr,
		SeenValues:    sv,
		Audit:         as,
		Suggest:       ss,
		MatchLog:      ml,
		Auth:          authStore,
		Sessions:      gauntlet.NewSessionStore(time.Hour, 24*time.Hour),
		LoginLimiter:  loginLimiter,
		Tokens:        tokenStore,
		IngestLimiter: ingestLimiter,
		RouterState:   routerstate.New(),
		StartTime:     time.Now(),
		Version:       "test-version",
	}
	// The wiring main does (issue #1281): the drop-list's own-range
	// refusal reads the registry's real evidence (config.yaml's sourceIp
	// and a redeemed enrolment token's acceptedIp), not the pushed
	// tables, so a test server answers the same way the app does.
	s.Droplist.SetOwnRanges(s.Devices)
	mustGate(t, s)
	return s, st
}

// pushingRouter is what a router looks like to the registry: an ingest
// token names it on a push (so its pushed /ip/address table exists for
// display, e.g. GET /api/routeros/{device}/addresses), and -- issue
// #1281's audit having removed that table as attribution evidence -- it
// is also enrolled directly at cidr's host address, the same redeemed-
// token evidence a real "mikroview-enrol <token>" syslog line would
// establish. cidr is written the way RouterOS writes one
// ("203.0.113.9/24"); callers that go on to Resolve() its host address
// see it attributed to id, exactly as #1170's original pushed-table
// behaviour used to give them before #1281 narrowed what counts as
// evidence.
func pushingRouter(t *testing.T, s *Server, id, cidr string) {
	t.Helper()
	now := time.Now()
	s.Devices.Ensure(id, now)
	pushIPAddresses(t, s, id, ingest.IPAddressEntry{Address: cidr})

	prefix, err := netip.ParsePrefix(cidr)
	if err != nil {
		t.Fatalf("pushingRouter: %q does not parse as a CIDR: %v", cidr, err)
	}
	token, _, err := s.Devices.MintEnrolment(id, prefix.Addr().String(), now)
	if err != nil {
		t.Fatalf("pushingRouter: MintEnrolment(%q): %v", id, err)
	}
	if !s.Devices.TryEnrol(prefix.Addr().String(), []byte("mikroview-enrol "+token)) {
		t.Fatalf("pushingRouter: TryEnrol failed to enrol %q at %q", id, prefix.Addr().String())
	}
}

func TestHandleHealthz(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["status"] != "ok" {
		t.Errorf("status field = %v, want ok", body["status"])
	}
	if body["version"] != "test-version" {
		t.Errorf("version field = %v, want test-version", body["version"])
	}
	if body["geoip"] != false {
		t.Errorf("geoip field = %v, want false (a Server with no Geo has no source)", body["geoip"])
	}
	if v, ok := body["geoSource"]; !ok || v != nil {
		t.Errorf("geoSource = %v (present %v), want null", v, ok)
	}
}

// #1198: whether country flags are available is the one place a caller
// (the country filter, the ingest settings card) can tell "no country
// data" apart from "no public traffic yet"; #1352 adds which source is
// live. TestHandleHealthz above covers the no-source state.
func TestHandleHealthzGeoIP(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.Geo = &fakeGeo{source: "dbip"}
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["geoip"] != true {
		t.Errorf("geoip field = %v, want true", body["geoip"])
	}
	if body["geoSource"] != "dbip" {
		t.Errorf("geoSource = %v, want dbip", body["geoSource"])
	}
}

func TestHandleEventsFiltering(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	now := time.Now()
	st.Insert(store.Event{Time: now, DeviceID: "core", Action: store.ActionAccept, Protocol: "TCP", SrcIP: "10.0.0.1", DstIP: "192.0.2.8", DstPort: 443})
	st.Insert(store.Event{Time: now, DeviceID: "core", Action: store.ActionDrop, Protocol: "UDP", SrcIP: "10.0.0.2", DstIP: "192.0.2.1", DstPort: 53})

	resp, err := http.Get(ts.URL + "/api/events?action=drop")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var res store.Result
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatal(err)
	}
	if len(res.Events) != 1 || res.Events[0].Action != store.ActionDrop {
		t.Errorf("unexpected result: %+v", res.Events)
	}
}

func TestHandleEventsScopeFiltering(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	now := time.Now()
	st.Insert(store.Event{Time: now, DeviceID: "core", Action: store.ActionAccept, SrcIP: "10.0.0.1", DstIP: "192.0.2.8"})
	st.Insert(store.Event{Time: now, DeviceID: "core", Action: store.ActionDrop, SrcIP: "203.0.113.9", DstIP: "10.0.0.5"})

	resp, err := http.Get(ts.URL + "/api/events?srcScope=internal")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var res store.Result
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatal(err)
	}
	if len(res.Events) != 1 || res.Events[0].Action != store.ActionAccept {
		t.Errorf("expected only the event with a private SrcIP, got %+v", res.Events)
	}

	// a malformed scope value falls back to "any" rather than erroring or
	// matching nothing
	resp2, err := http.Get(ts.URL + "/api/events?srcScope=not-a-real-scope")
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	var res2 store.Result
	if err := json.NewDecoder(resp2.Body).Decode(&res2); err != nil {
		t.Fatal(err)
	}
	if len(res2.Events) != 2 {
		t.Errorf("expected a malformed scope value to be ignored (both events returned), got %+v", res2.Events)
	}
}

func TestHandleEventsUntilFiltering(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	now := time.Now()
	old := st.Insert(store.Event{Time: now.Add(-time.Minute), ReceivedAt: now.Add(-time.Minute), DeviceID: "core", Action: store.ActionAccept, SrcIP: "10.0.0.1", DstIP: "192.0.2.8"})
	st.Insert(store.Event{Time: now, ReceivedAt: now, DeviceID: "core", Action: store.ActionAccept, SrcIP: "10.0.0.1", DstIP: "192.0.2.8"})

	resp, err := http.Get(ts.URL + "/api/events?until=" + url.QueryEscape(old.ReceivedAt.Add(30*time.Second).Format(time.RFC3339)))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var res store.Result
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatal(err)
	}
	if len(res.Events) != 1 || res.Events[0].ID != old.ID {
		t.Errorf("expected only the event before Until, got %+v", res.Events)
	}
}

// TestHandleEventsAroundWindow covers issue #29's bounded before/after
// lookback: given a center timestamp and window, the endpoint should
// return only events within that window, matching the source IP.
func TestHandleEventsAroundWindow(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	now := time.Now()
	tooEarly := now.Add(-time.Hour)
	center := now
	tooLate := now.Add(time.Hour)
	st.Insert(store.Event{Time: tooEarly, ReceivedAt: tooEarly, DeviceID: "core", Action: store.ActionAccept, SrcIP: "203.0.113.9", DstIP: "192.0.2.8"})
	inWindow := st.Insert(store.Event{Time: center, ReceivedAt: center, DeviceID: "core", Action: store.ActionAccept, SrcIP: "203.0.113.9", DstIP: "192.0.2.8"})
	st.Insert(store.Event{Time: tooLate, ReceivedAt: tooLate, DeviceID: "core", Action: store.ActionAccept, SrcIP: "203.0.113.9", DstIP: "192.0.2.8"})

	reqURL := ts.URL + "/api/events?ip=203.0.113.9&around=" + url.QueryEscape(center.Format(time.RFC3339)) + "&window=5m"
	resp, err := http.Get(reqURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var res store.Result
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatal(err)
	}
	if len(res.Events) != 1 || res.Events[0].ID != inWindow.ID {
		t.Errorf("expected only the event within the 5m window around the center timestamp, got %+v", res.Events)
	}
}

func TestHandleDevices(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Devices []device.Info `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Devices) != 1 || body.Devices[0].ID != "core" {
		t.Errorf("unexpected devices: %+v", body.Devices)
	}
}

// TestHandleDevicesReportsStatus covers the issue #98 fleet-health status
// field end to end through the real HTTP handler: a device that's never
// sent anything is "never_seen", one that's sent something recently is
// "live", and one whose last event is older than DeviceStaleAfter is
// "stale".
func TestHandleDevicesReportsStatus(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.DeviceStaleAfter = 10 * time.Minute

	// newTestServer's "core" device is configured but has never had
	// Resolve called for it -- exactly the "never_seen" case.
	pushingRouter(t, s, "lab-crs", "203.0.113.9/24") // a router that pushed, currently live
	pushingRouter(t, s, "old-hex", "198.51.100.1/24")
	s.Devices.Resolve("203.0.113.9", time.Now())
	s.Devices.Resolve("198.51.100.1", time.Now().Add(-30*time.Minute))
	s.Devices.Resolve("198.51.100.1", time.Now().Add(-30*time.Minute)) // same source, stays stale either way

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Devices []struct {
			ID     string `json:"id"`
			Status string `json:"status"`
		} `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}

	byID := map[string]string{}
	for _, d := range body.Devices {
		byID[d.ID] = d.Status
	}
	if byID["core"] != "never_seen" {
		t.Errorf("expected core's status = never_seen (configured, zero events), got %q", byID["core"])
	}
	if byID["lab-crs"] != "live" {
		t.Errorf("expected lab-crs's status = live (just resolved), got %q", byID["lab-crs"])
	}
	if byID["old-hex"] != "stale" {
		t.Errorf("expected old-hex's status = stale (last seen 30m ago, threshold 10m), got %q", byID["old-hex"])
	}
}

// TestHandleDevicesReportsMultihomedCandidates covers #442's operator
// half through the real handler: a configured device that has received
// nothing while undeclared devices stream carries their source
// addresses, so the wizard's step 2 and the fleet cards can say "you
// declared X, but logs arrive from Y" without re-deriving the pairing.
// The field is candidates, not a diagnosis: every arriving address is
// listed, and it is absent from every other device.
func TestHandleDevicesReportsMultihomedCandidates(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	// newTestServer's "core" device (192.168.1.1) is configured and
	// silent; two undeclared sources are streaming.
	s.Devices.Resolve("10.0.30.1", time.Now())
	s.Devices.Resolve("10.0.20.1", time.Now())

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Devices []struct {
			ID         string   `json:"id"`
			Candidates []string `json:"multihomedCandidates"`
		} `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	byID := map[string][]string{}
	for _, d := range body.Devices {
		byID[d.ID] = d.Candidates
	}
	if got := byID["core"]; len(got) != 2 || got[0] != "10.0.20.1" || got[1] != "10.0.30.1" {
		t.Errorf("expected core to carry both arriving addresses in id order, got %v", got)
	}
	for _, id := range []string{"10.0.20.1", "10.0.30.1"} {
		if byID[id] != nil {
			t.Errorf("expected undeclared %s to carry no candidates, got %v", id, byID[id])
		}
	}
}

// TestUnattributedViewsExplainsConflictingClaimantsForAnyCount is the
// v0.6.0 pre-release audit's finding, owner-ruled: unattributedViews'
// Explanation sentence was hard-wired to exactly two claimants ("X and
// Y have both pushed..."), so three or more routers sharing a
// management or VRRP address produced ungrammatical prose ("core, edge
// and dmz have both pushed..."). Rewritten in the owner's own plain
// register and checked here for both the two- and three-claimant case,
// so it can never again silently stop generalising past two.
func TestUnattributedViewsExplainsConflictingClaimantsForAnyCount(t *testing.T) {
	t.Parallel()
	infos := []device.Info{
		{ID: "core", Name: "core"},
		{ID: "edge", Name: "edge"},
		{ID: "dmz", Name: "dmz"},
	}

	two := unattributedViews([]device.Source{
		{Address: "10.0.0.1", Claimants: []string{"core", "edge"}},
	}, infos)
	if len(two) != 1 {
		t.Fatalf("unattributedViews (two claimants) = %+v, want one view", two)
	}
	if got := two[0].Explanation; !strings.Contains(got, "core and edge") || strings.Contains(got, "both") {
		t.Errorf("two-claimant explanation = %q, want it to name both without the word %q", got, "both")
	}
	if got := two[0].Explanation; !strings.Contains(got, "MikroView") {
		t.Errorf("explanation = %q, want it to name the product as %q", got, "MikroView")
	}

	three := unattributedViews([]device.Source{
		{Address: "10.0.0.2", Claimants: []string{"core", "edge", "dmz"}},
	}, infos)
	if len(three) != 1 {
		t.Fatalf("unattributedViews (three claimants) = %+v, want one view", three)
	}
	if got := three[0].Explanation; !strings.Contains(got, "core, edge and dmz") {
		t.Errorf("three-claimant explanation = %q, want it to name all three in a grammatical list", got)
	}
	if got := three[0].Explanation; strings.Contains(got, "both") {
		t.Errorf("three-claimant explanation = %q, want no %q -- that only ever names two", got, "both")
	}
}

// TestHandleDevicesOmitsMultihomedCandidatesOnceDeclaredDeviceSpeaks
// guards the notice clearing itself: once the declared device receives
// its own traffic there is no silent declared side, so nothing is paired
// even though an undeclared device is still streaming.
func TestHandleDevicesOmitsMultihomedCandidatesOnceDeclaredDeviceSpeaks(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.Devices.Resolve("192.168.1.1", time.Now())
	s.Devices.Resolve("10.0.20.1", time.Now())

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "multihomedCandidates") {
		t.Errorf("expected no multihomedCandidates field once the declared device has traffic, got %s", raw)
	}
}

// TestHandleDevicesReportsRouterOSVersion covers issue #675's router
// cards, which need "RouterOS 7.23.3" alongside the device's status: the
// version comes from RouterState (a routerstate push), not from Devices
// itself, so a device that never pushed any router state must not report
// one, and a Server with no RouterState at all (an older test fixture)
// must not panic.
func TestHandleDevicesReportsRouterOSVersion(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.Devices.Resolve("203.0.113.9", time.Now())
	p, err := ingest.DecodePayload(strings.NewReader(
		`{"kind":"arp","page":1,"pages":1,"routerosVersion":"7.23.3 (stable)","records":[{"address":"192.0.2.50","mac":"aa:bb:cc:dd:ee:01"}]}`,
	))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RouterState.Apply("core", p, time.Now()); err != nil {
		t.Fatal(err)
	}

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Devices []struct {
			ID              string `json:"id"`
			RouterOSVersion string `json:"routerosVersion"`
		} `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	byID := map[string]string{}
	for _, d := range body.Devices {
		byID[d.ID] = d.RouterOSVersion
	}
	if byID["core"] != "7.23.3 (stable)" {
		t.Errorf("core's routerosVersion = %q, want the pushed version", byID["core"])
	}
	if byID["203.0.113.9"] != "" {
		t.Errorf("203.0.113.9's routerosVersion = %q, want empty -- it never pushed router state", byID["203.0.113.9"])
	}
}

// TestHandleDevicesRouterOSVersionNilRouterState covers the same field
// against a Server built without RouterState at all -- a nil dereference
// here would take down every other field in the response with it.
func TestHandleDevicesRouterOSVersionNilRouterState(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.RouterState = nil

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
}

// TestHandleDevicesReportsRouterOSStanding covers #436's
// routerosStanding: present and derived correctly for a version a row
// covers, and omitted -- not "unknown" -- for a device that never
// reported one at all.
func TestHandleDevicesReportsRouterOSStanding(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	p, err := ingest.DecodePayload(strings.NewReader(
		`{"kind":"arp","page":1,"pages":1,"routerosVersion":"7.23.3 (stable)","records":[{"address":"192.0.2.50","mac":"aa:bb:cc:dd:ee:01"}]}`,
	))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RouterState.Apply("core", p, time.Now()); err != nil {
		t.Fatal(err)
	}

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Devices []struct {
			ID               string `json:"id"`
			RouterOSStanding string `json:"routerosStanding"`
		} `json:"devices"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	byID := map[string]string{}
	for _, d := range decoded.Devices {
		byID[d.ID] = d.RouterOSStanding
	}
	if byID["core"] != "reviewed" {
		t.Errorf(`core's routerosStanding = %q, want "reviewed"`, byID["core"])
	}
	// A device that never pushed anything must not even carry the key --
	// omitempty means the field is entirely absent, never "unknown".
	if strings.Contains(string(body), `"unknown"`) {
		t.Error(`a devices response carried a literal "unknown" standing -- routerosStanding must be omitted, not spelled out, for a device with no known version`)
	}
}

// TestHandleDevicesFallsBackToVersionHint covers #436 step 3: a device
// with no push at all still reports a version if its source address
// received a /ca.crt?ros= hint, and a real push always wins once one
// arrives, even if the hint is newer.
func TestHandleDevicesFallsBackToVersionHint(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	// "core" is declared with sourceIp 192.168.1.1 in newTestServer.
	s.RouterState.NoteVersionHint("192.168.1.1", "7.23", time.Now())

	fetchDevices := func() map[string]struct {
		Version  string
		Standing string
	} {
		ts := httptest.NewServer(s.mux())
		defer ts.Close()
		resp, err := http.Get(ts.URL + "/api/devices")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var decoded struct {
			Devices []struct {
				ID               string `json:"id"`
				RouterOSVersion  string `json:"routerosVersion"`
				RouterOSStanding string `json:"routerosStanding"`
			} `json:"devices"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
			t.Fatal(err)
		}
		out := map[string]struct {
			Version  string
			Standing string
		}{}
		for _, d := range decoded.Devices {
			out[d.ID] = struct {
				Version  string
				Standing string
			}{d.RouterOSVersion, d.RouterOSStanding}
		}
		return out
	}

	got := fetchDevices()
	if got["core"].Version != "7.23" || got["core"].Standing != "reviewed" {
		t.Fatalf("core = %+v, want the hinted version and its standing", got["core"])
	}

	// A real push for the same device overrides the hint, even though
	// the hint's version parses as newer -- see effectiveRouterOSVersion.
	p, err := ingest.DecodePayload(strings.NewReader(
		`{"kind":"arp","page":1,"pages":1,"routerosVersion":"7.12.1","records":[{"address":"192.0.2.50","mac":"aa:bb:cc:dd:ee:01"}]}`,
	))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RouterState.Apply("core", p, time.Now()); err != nil {
		t.Fatal(err)
	}

	got = fetchDevices()
	if got["core"].Version != "7.12.1" || got["core"].Standing != "below-minimum" {
		t.Fatalf("core = %+v, want the pushed version to override the hint", got["core"])
	}
}

// TestHandleDeviceMACs covers issue #675's Entities table source: every
// persisted MAC entry, with its paired IP, comes back from GET
// /api/devices/macs -- and a Server with no MACRegistry configured
// answers an empty list rather than panicking, same as the nil-guarded
// fields above.
func TestHandleDeviceMACs(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	reg, err := device.OpenMACRegistry("")
	if err != nil {
		t.Fatal(err)
	}
	s.MACRegistry = reg
	reg.Seen("aa:bb:cc:dd:ee:ff", time.Now())
	reg.NoteIP("aa:bb:cc:dd:ee:ff", "10.0.10.2")

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices/macs")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Macs []device.MACEntry `json:"macs"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Macs) != 1 || body.Macs[0].MAC != "aa:bb:cc:dd:ee:ff" || body.Macs[0].LastIP != "10.0.10.2" {
		t.Fatalf("unexpected macs: %+v", body.Macs)
	}
}

func TestHandleDeviceMACsNilRegistry(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices/macs")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Macs []device.MACEntry `json:"macs"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Macs == nil || len(body.Macs) != 0 {
		t.Errorf("macs = %v, want an empty (not null) list", body.Macs)
	}
}

// TestDeviceStatus is a direct, table-driven unit test of deviceStatus's
// three-way classification -- the HTTP-level test above already covers
// it end to end, this pins the exact boundary/zero-threshold behavior
// deviceStatus's own doc comment promises.
func TestDeviceStatus(t *testing.T) {
	t.Parallel()
	now := time.Now()

	tests := []struct {
		name       string
		info       device.Info
		staleAfter time.Duration
		want       deviceStatusValue
	}{
		{
			name:       "never seen regardless of threshold",
			info:       device.Info{LastSeen: time.Time{}},
			staleAfter: 10 * time.Minute,
			want:       "never_seen",
		},
		{
			name:       "well within threshold",
			info:       device.Info{LastSeen: now.Add(-time.Minute)},
			staleAfter: 10 * time.Minute,
			want:       "live",
		},
		{
			name:       "exactly at threshold counts as stale",
			info:       device.Info{LastSeen: now.Add(-10 * time.Minute)},
			staleAfter: 10 * time.Minute,
			want:       "stale",
		},
		{
			name:       "one second under threshold is still live",
			info:       device.Info{LastSeen: now.Add(-10*time.Minute + time.Second)},
			staleAfter: 10 * time.Minute,
			want:       "live",
		},
		{
			name:       "well past threshold",
			info:       device.Info{LastSeen: now.Add(-time.Hour)},
			staleAfter: 10 * time.Minute,
			want:       "stale",
		},
		{
			name:       "zero threshold disables staleness entirely",
			info:       device.Info{LastSeen: now.Add(-30 * 24 * time.Hour)},
			staleAfter: 0,
			want:       "live",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := deviceStatus(tt.info, tt.staleAfter, now)
			if got != tt.want {
				t.Errorf("deviceStatus() = %q, want %q", got, tt.want)
			}
		})
	}
}

// TestHandleRules covers issue #109's "discovered but unnamed rules"
// source: GET /api/rules must serve every rule label internal/rules.Store
// has ever seen fire (via Touch), not just what's currently loaded --
// mirroring TestHandleDevices' shape for the analogous device endpoint.
// It also covers issue #701's honesty bound: the response must carry
// recordingSince, matching what the underlying rules.Store reports, so
// a client can bound an "active rules" claim by the window mikroview
// actually recorded rather than a fixed seven days it may not have
// seen.
func TestHandleRules(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	now := time.Now()
	s.Rules.Touch("r13", now)
	s.Rules.Touch("r13", now)
	s.Rules.Touch("r99", now.Add(-time.Hour))

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Rules          []rules.Usage `json:"rules"`
		RecordingSince time.Time     `json:"recordingSince"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Rules) != 2 {
		t.Fatalf("expected 2 rules, got %d: %+v", len(body.Rules), body.Rules)
	}
	byRule := map[string]rules.Usage{}
	for _, u := range body.Rules {
		byRule[u.Rule] = u
	}
	if byRule["r13"].Count != 2 {
		t.Errorf("expected r13's count = 2, got %d", byRule["r13"].Count)
	}
	if byRule["r99"].Count != 1 {
		t.Errorf("expected r99's count = 1, got %d", byRule["r99"].Count)
	}
	if !body.RecordingSince.Equal(s.Rules.RecordingSince()) {
		t.Errorf("expected recordingSince = %v, got %v", s.Rules.RecordingSince(), body.RecordingSince)
	}
}

// TestHandleRulesRecordingSinceOmittedWhenZero covers oldestHeldJSON's
// zero-time convention (see its doc comment) applied to recordingSince:
// a zero time must render as JSON null, not "0001-01-01T00:00:00Z",
// which a client could otherwise mistake for a real two-thousand-year
// recording window. rules.Store always stamps a non-zero RecordingSince
// on Open in production, so this pins the wire contract directly
// against oldestHeldJSON rather than relying on that store invariant to
// exercise it.
func TestHandleRulesRecordingSinceOmittedWhenZero(t *testing.T) {
	t.Parallel()
	if got := oldestHeldJSON(time.Time{}); got != nil {
		t.Errorf("expected oldestHeldJSON(zero time) = nil, got %v", got)
	}
}

func TestHandleStats(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	st.Insert(store.Event{Time: time.Now(), Action: store.ActionAccept})

	resp, err := http.Get(ts.URL + "/api/stats")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["total"].(float64) != 1 {
		t.Errorf("total = %v, want 1", body["total"])
	}

	// #1015: "syslog.loss" is the one field ListenerStats gained.
	// Nothing above it changed shape (still asserted by "total" == 1
	// above, unaffected by loss), so this only pins the new part: one
	// entry per counter, each with recent/lastAt/active present, and
	// lastAt null on a counter that has never moved -- exactly what the
	// frontend drawer reads to decide whether a row is active. Values
	// aren't asserted (this package never drives real syslog traffic),
	// only shape; internal/syslog's own tests cover the freshness
	// arithmetic itself.
	syslogStats, ok := body["syslog"].(map[string]any)
	if !ok {
		t.Fatalf("body[\"syslog\"] = %v (%T), want an object", body["syslog"], body["syslog"])
	}
	loss, ok := syslogStats["loss"].(map[string]any)
	if !ok {
		t.Fatalf("syslog.loss = %v (%T), want an object", syslogStats["loss"], syslogStats["loss"])
	}
	for _, kind := range []string{"dropped", "rejectedConfigured", "rejected", "oversized"} {
		entry, ok := loss[kind].(map[string]any)
		if !ok {
			t.Fatalf("syslog.loss[%q] = %v (%T), want an object", kind, loss[kind], loss[kind])
		}
		if _, ok := entry["recent"].(float64); !ok {
			t.Errorf("syslog.loss[%q].recent = %v (%T), want a number", kind, entry["recent"], entry["recent"])
		}
		if _, ok := entry["active"].(bool); !ok {
			t.Errorf("syslog.loss[%q].active = %v (%T), want a bool", kind, entry["active"], entry["active"])
		}
		lastAt, present := entry["lastAt"]
		if !present {
			t.Errorf("syslog.loss[%q] is missing lastAt entirely -- it must be present and null, not absent", kind)
		} else if lastAt != nil {
			t.Errorf("syslog.loss[%q].lastAt = %v, want null (this test drives no real syslog traffic)", kind, lastAt)
		}
	}
}

// asAdmin wraps the ungated mux with a stand-in admin identity -- what a
// handler sees once requireAuth has already done its job.
//
// The admin-gated handler tests used to pass because callerIsAdminOrOpen
// treated an anonymous caller as an admin while zero accounts existed.
// That bypass is gone (#164), so the identity has to come from somewhere.
// Injecting it keeps these tests about the handler; the gate itself is
// covered by gauntlet's own suite and the authzMatrix guard, which
// mounts Routes and signs in for real. Repeating a full login here would test the
// middleware nine more times and the handler once.
func asAdmin(h http.Handler) http.Handler {
	admin := &gauntlet.User{ID: "test-admin", Username: "admin", Role: gauntlet.RoleAdmin}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userContextKey, admin)))
	})
}

// asUser and asViewer are asAdmin's #653 counterparts, injecting a
// stand-in identity at the user and viewer tiers respectively -- for
// tests of a handler's own behavior (not the gate, which is
// authzMatrix's job) that need a caller below admin to reach it, or to
// pin that a caller below a handler's floor is refused.
func asUser(h http.Handler) http.Handler {
	user := &gauntlet.User{ID: "test-user", Username: "user", Role: gauntlet.RoleUser}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userContextKey, user)))
	})
}

func asViewer(h http.Handler) http.Handler {
	viewer := &gauntlet.User{ID: "test-viewer", Username: "viewer", Role: gauntlet.RoleViewer}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userContextKey, viewer)))
	})
}

// newTestDefinitionsStore is an in-memory definitions store seeded with
// the whole shipped catalogue at its defaults -- what a real boot
// produces (see engine.SeedShippedDefinitions), and the replacement for
// the detect.AllEnabledSettingsStore() fixture this file used before
// internal/detect was deleted (issue #405).
func newTestDefinitionsStore(t *testing.T) *engine.DefinitionsStore {
	t.Helper()
	defs, err := engine.OpenDefinitionsStore("")
	if err != nil {
		t.Fatal(err)
	}
	if err := engine.SeedShippedDefinitions(defs, nil, engine.DefaultShippedDefaults()); err != nil {
		t.Fatal(err)
	}
	return defs
}

// GET /api/stats always says when this process started observing, and
// says when the counters were restored from only if they were (#795).
//
// The two shapes are what the hourline's last fact and the docket's
// clear-all chip read to choose between "restored to 13:14 · live since
// 13:18" and "counting since 13:18 -- nothing before". A cold start
// omits restoredTo entirely rather than sending null: the key's presence
// is the question being asked, and a null would make every client write
// the same two-step check.
func TestHandleStatsColdStartOmitsRestoredTo(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	body := getStats(t, ts.URL)
	if _, present := body["restoredTo"]; present {
		t.Errorf("restoredTo = %v on a cold start, want the key absent", body["restoredTo"])
	}
	live, ok := body["liveSince"].(string)
	if !ok {
		t.Fatalf("liveSince = %v (%T), want an RFC3339 string on every start, warm or cold", body["liveSince"], body["liveSince"])
	}
	if _, err := time.Parse(time.RFC3339, live); err != nil {
		t.Errorf("liveSince %q is not RFC3339: %v", live, err)
	}
	if !strings.HasSuffix(live, "Z") {
		t.Errorf("liveSince = %q, want UTC so the client is not left to guess the offset", live)
	}
}

func TestHandleStatsWarmRestartReportsRestoredTo(t *testing.T) {
	t.Parallel()
	s, st := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	taken := time.Now().Add(-3 * time.Minute).UTC().Truncate(time.Second)
	if err := st.SnapshotPart().Import(json.RawMessage(`{"total":7}`), taken, time.Now()); err != nil {
		t.Fatal(err)
	}

	body := getStats(t, ts.URL)
	restored, ok := body["restoredTo"].(string)
	if !ok {
		t.Fatalf("restoredTo = %v (%T), want the snapshot's taken time as an RFC3339 string", body["restoredTo"], body["restoredTo"])
	}
	if restored != taken.Format(time.RFC3339) {
		t.Errorf("restoredTo = %q, want the snapshot's own taken time %q", restored, taken.Format(time.RFC3339))
	}
	live, ok := body["liveSince"].(string)
	if !ok {
		t.Fatalf("liveSince = %v, want it present on a warm restart too -- the UI shows both", body["liveSince"])
	}
	// The pair only means anything in this order: the snapshot was taken
	// before the process that loaded it started.
	liveAt, err := time.Parse(time.RFC3339, live)
	if err != nil {
		t.Fatalf("liveSince %q is not RFC3339: %v", live, err)
	}
	if !taken.Before(liveAt) {
		t.Errorf("restoredTo %s is not before liveSince %s, so the UI would report the future as restored", restored, live)
	}
}

// lagStub reports fixed figures for the Evaluation interface, so the
// stats endpoint can be tested without standing up a real engine.
type lagStub struct {
	behind        uint64
	behindSeconds float64
	outrun        uint64
}

func (l lagStub) Lag() (uint64, float64, uint64) { return l.behind, l.behindSeconds, l.outrun }
func (l lagStub) Forget()                        {}

// #1109: checking reads forward from the event store by cursor, so it
// can run late (behind/behindSeconds) without anything being lost, and
// the only real gap left is a flood that outran the whole retention
// window (outrun). Both are invisible without this: events are stored
// and broadcast either way, and the only symptom is flags that were
// never raised. Absent rather than zero when no engine is wired: a
// Server without one cannot honestly say "caught up, nothing missed",
// and zeros are exactly that claim.
func TestHandleStatsReportsEngineLagAndOutrun(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.Evaluation = lagStub{behind: 4200, behindSeconds: 3.5, outrun: 12000}
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	eng, ok := getStats(t, ts.URL)["engine"].(map[string]any)
	if !ok {
		t.Fatal(`body["engine"] missing or not an object`)
	}
	if got := eng["behind"].(float64); got != 4200 {
		t.Errorf("behind = %v, want 4200", got)
	}
	if got := eng["behindSeconds"].(float64); got != 3.5 {
		t.Errorf("behindSeconds = %v, want 3.5", got)
	}
	if got := eng["outrun"].(float64); got != 12000 {
		t.Errorf("outrun = %v, want 12000", got)
	}
}

func TestHandleStatsOmitsEngineWhenNoneIsWired(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	if v, present := getStats(t, ts.URL)["engine"]; present {
		t.Errorf(`body["engine"] = %v, want the key absent when no engine is wired`, v)
	}
}

func getStats(t *testing.T, base string) map[string]any {
	t.Helper()
	resp, err := http.Get(base + "/api/stats")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	return body
}

// TestHandleDevicesServesTheStoredNameWithProvenance is issue #600 at
// the endpoint everyone reads: a device renamed by one operator comes
// back named for everybody, and every device says where its name came
// from. "config-device" is the refusal case -- a name config.yaml
// decides, which no label can out-rank -- and the editor reads exactly
// that distinction before offering a field.
func TestHandleDevicesServesTheStoredNameWithProvenance(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	pushingRouter(t, s, "lab-crs", "203.0.113.9/24")
	s.Devices.Resolve("203.0.113.9", time.Now())
	if _, err := s.Entities.Upsert(entities.Entity{Type: entities.TypeDevice, Key: "lab-crs", Label: "lab crs"}); err != nil {
		t.Fatal(err)
	}
	// The wiring main does: one resolver, held by the registry and by
	// the server, so the name and its provenance cannot disagree.
	s.Naming = naming.Resolver{Devices: map[string]string{"core": "Core"}, Entities: s.Entities}
	s.Devices.SetNames(s.Naming)

	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/devices")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Devices []struct {
			ID         string `json:"id"`
			Name       string `json:"name"`
			NameSource string `json:"nameSource"`
		} `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	got := map[string][2]string{}
	for _, d := range body.Devices {
		got[d.ID] = [2]string{d.Name, d.NameSource}
	}
	if got["lab-crs"] != [2]string{"lab crs", string(naming.SourceEntity)} {
		t.Errorf("pushing device = %v, want the stored rename reported as an entity name", got["lab-crs"])
	}
	if got["core"] != [2]string{"Core", string(naming.SourceConfigDevice)} {
		t.Errorf("declared device = %v, want config.yaml's name reported as config-owned", got["core"])
	}
}
