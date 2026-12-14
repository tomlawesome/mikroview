// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/audit"
	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/device"
	"github.com/tomlawesome/mikroview/internal/hub"
)

// ingestTestServerClientIP is the address every request this file's
// http.DefaultClient sends arrives from, as s.ClientIP(r) reads it --
// httptest.NewServer binds 127.0.0.1 explicitly. Issue #1281's ingest
// enrolment check compares this against the pushing device's own
// sourceIp/acceptedIp, so ingestTestServer enrols device here to keep
// every existing "a valid push succeeds" test meaning what it always
// did; TestIngestRouteRefusesAPushFromAnUnenrolledAddress below covers
// the refusal this check exists to make.
const ingestTestServerClientIP = "127.0.0.1"

// ingestTestServer registers an admin, issues one ingest token scoped to
// device, and enrols device at ingestTestServerClientIP (#1281 -- a push
// must come from the token's own device's enrolled address), returning
// the raw token and the running server.
func ingestTestServer(t *testing.T, device string) (*httptest.Server, *Server, string) {
	t.Helper()
	s := newAuthTestServer(t)
	enrolIngestTestDevice(t, s, device)
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)

	// registerAdmin also gives the account a confirmed factor and
	// records it, so a later loggedInClient(t, ts.URL, "admin",
	// fixtureAdminPassword) (e.g. TestIngestPushIsReadableFromTheTableEndpoints)
	// can reach the non-enrolment routes it needs and complete #1249's
	// second step, not just this setup's own store lookups below.
	registerAdmin(t, s, ts)
	admin, ok := s.Auth.ByUsername("admin")
	if !ok {
		t.Fatal("the admin account was not created")
	}

	raw, _, err := s.Tokens.Create("router-1", gauntlet.TokenKindIngest, device, admin, time.Now())
	if err != nil {
		t.Fatalf("Tokens.Create: %v", err)
	}
	return ts, s, raw
}

// enrolIngestTestDevice declares device (if it does not already exist,
// e.g. as newTestServer's own "core") and redeems a fresh enrolment
// token for it at ingestTestServerClientIP, the same mint/hash/redeem
// path a real "mikroview-enrol <token>" syslog line takes.
func enrolIngestTestDevice(t *testing.T, s *Server, device string) {
	t.Helper()
	enrolIngestTestDeviceAt(t, s, device, ingestTestServerClientIP)
}

// enrolIngestTestDeviceAt is the same at a chosen address, for the one
// test that needs two routers at once: an address belongs to one router,
// so a second device cannot be enrolled at the first's (registry's own
// TestEnrolRefusesAnAddressAnotherDeviceAlreadyHolds). Pair it with
// postIngestFrom, which makes the push appear to come from there.
func enrolIngestTestDeviceAt(t *testing.T, s *Server, device, addr string) {
	t.Helper()
	now := time.Now()
	if _, err := s.Devices.Create(device, device, now); err != nil {
		// Already exists (e.g. newTestServer's config-declared "core") --
		// enrolling it again at the same address is harmless.
		_ = err
	}
	token, _, err := s.Devices.MintEnrolment(device, addr, now)
	if err != nil {
		t.Fatalf("MintEnrolment(%q): %v", device, err)
	}
	line := []byte("mikroview-enrol " + token)
	if !s.Devices.TryEnrol(addr, line) {
		t.Fatalf("TryEnrol: failed to enrol %q at %q", device, addr)
	}
}

func postIngest(t *testing.T, ts *httptest.Server, token, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, ts.URL+"/api/ingest/routeros", bytes.NewReader([]byte(body)))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

// postIngestFrom pushes as though the request came from `from`, via the
// trusted-proxy path the server already has (clientip.go): httptest
// always dials from 127.0.0.1, so it is the only way to have two
// routers at two addresses in one test.
func postIngestFrom(t *testing.T, ts *httptest.Server, token, from, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, ts.URL+"/api/ingest/routeros", bytes.NewReader([]byte(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Forwarded-For", from)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

const validARPPayload = `{"kind":"arp","page":1,"pages":1,"records":[{"address":"192.168.1.50","mac":"aa:bb:cc:dd:ee:ff"}]}`

func TestIngestRouteAcceptsAValidPushFromAnIngestToken(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-1")

	resp := postIngest(t, ts, raw, validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	var ack ingestAckResponse
	if err := json.NewDecoder(resp.Body).Decode(&ack); err != nil {
		t.Fatal(err)
	}
	if ack.Kind != "arp" || ack.Page != 1 || ack.Pages != 1 || ack.Records != 1 {
		t.Errorf("ack = %+v, unexpected", ack)
	}
}

// TestIngestRouteRefusesAPushFromAnUnenrolledAddress is issue #1281's
// core ingest-side rule: an ingest token names a device, never an
// address, so a push must also arrive from that device's own enrolled
// address (sourceIp or acceptedIp) -- a valid token alone is not
// enough. Built directly rather than via ingestTestServer, which always
// enrols its device at the address this file's client actually connects
// from; this device is declared but deliberately never enrolled
// anywhere, so IsEnrolledAt is false for every address, including the
// one the request genuinely arrives from.
func TestIngestRouteRefusesAPushFromAnUnenrolledAddress(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	s.Devices = device.NewRegistry(nil)
	if _, err := s.Devices.Create("router-1", "router-1", time.Now()); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	adminClient := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, adminClient, ts.URL+"/api/auth/register", setupRequest(t, s, "admin", fixtureAdminPassword)).Body.Close()
	admin, _ := s.Auth.ByUsername("admin")
	raw, _, err := s.Tokens.Create("router-1", gauntlet.TokenKindIngest, "router-1", admin, time.Now())
	if err != nil {
		t.Fatalf("Tokens.Create: %v", err)
	}

	resp := postIngest(t, ts, raw, validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 -- a valid token from an unenrolled address must be refused", resp.StatusCode)
	}

	result := s.Audit.Query(audit.Query{})
	if len(result.Entries) == 0 {
		t.Fatal("no audit entry was recorded for the refused push")
	}
	last := result.Entries[len(result.Entries)-1]
	if last.Action != "ingest.routeros.refused" || !strings.Contains(last.Detail, "not") {
		t.Errorf("audit entry = %+v, want ingest.routeros.refused naming the address as not enrolled", last)
	}
}

// TestIngestRouteRejectsAReadOnlyToken is the other direction of the
// kind separation TestIngestTokenCannotReachReadOnlyRoutes checks: a
// read-only API token authenticates, but requireAuth dispatches it to
// readOnlyRoutes, which does not register POST /api/ingest/routeros --
// so this must 404, the same "valid token, wrong mux" shape.
func TestIngestRouteRejectsAReadOnlyToken(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	adminClient := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, adminClient, ts.URL+"/api/auth/register", setupRequest(t, s, "admin", fixtureAdminPassword)).Body.Close()
	admin, _ := s.Auth.ByUsername("admin")
	apiRaw, _, err := s.Tokens.Create("birdcage", gauntlet.TokenKindAPI, "", admin, time.Now())
	if err != nil {
		t.Fatalf("Tokens.Create: %v", err)
	}

	resp := postIngest(t, ts, apiRaw, validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("status = %d, want 404 (readOnlyRoutes does not register this path)", resp.StatusCode)
	}
}

// TestIngestRouteRejectsASession is the third direction: an
// authenticated admin session must not be able to reach this endpoint
// either. POST /api/ingest/routeros is deliberately absent from
// s.routes() -- see server.go -- so a session-authenticated request
// falls through to the real mux and 404s there, the same as any other
// route that was never registered for session access.
func TestIngestRouteRejectsASession(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	// #1253: without a factor the door's own 403 would mask the 404 this
	// test exists to pin; registerAdmin's account holds one.
	adminClient := registerAdmin(t, s, ts)

	req, err := http.NewRequest(http.MethodPost, ts.URL+"/api/ingest/routeros", strings.NewReader(validARPPayload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(csrfHeaderName, csrfHeaderValue)
	req.Header.Set("Content-Type", "application/json")
	resp, err := adminClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("status = %d, want 404 -- an admin session must not reach the ingest endpoint", resp.StatusCode)
	}
}

// TestIngestRouteRejectsNoToken sends no bearer token at all, which
// means requireAuth never identifies this as a service-to-service
// caller and falls through to the ordinary CSRF/session checks --
// refusing with 403 (missing CSRF header) before it would ever reach the
// 401 a missing session produces. Both are "refused", the same
// tolerance authzMatrix's own assertAccess applies; what matters here is
// that no token means no access, not which of the two refusal codes
// fires first.
func TestIngestRouteRejectsNoToken(t *testing.T) {
	t.Parallel()
	ts, _, _ := ingestTestServer(t, "router-1")

	resp := postIngest(t, ts, "", validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized && resp.StatusCode != http.StatusForbidden {
		t.Errorf("status = %d, want 401 or 403", resp.StatusCode)
	}
}

func TestIngestRouteRejectsARevokedToken(t *testing.T) {
	t.Parallel()
	ts, s, raw := ingestTestServer(t, "router-1")

	tokens := s.Tokens.List()
	if len(tokens) != 1 {
		t.Fatalf("expected exactly one token, got %d", len(tokens))
	}
	if err := s.Tokens.Revoke(tokens[0].ID); err != nil {
		t.Fatalf("Revoke: %v", err)
	}

	resp := postIngest(t, ts, raw, validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", resp.StatusCode)
	}
	// #1118: without WWW-Authenticate, RouterOS's /tool fetch -- the
	// actual caller of this route -- refuses to parse the 401 at all
	// ("ERROR parsing http: 401 should contain www-authenticate
	// header") instead of reporting the refusal, per RFC 9110 §15.5.2.
	// The refusal is gauntlet's gate's since #1202, under its realm.
	if got := resp.Header.Get("WWW-Authenticate"); got != `Bearer realm="gate"` {
		t.Errorf(`expected WWW-Authenticate: Bearer realm="gate", got %q`, got)
	}
}

func TestIngestRouteRejectsAnInvalidPayload(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-1")

	cases := []struct {
		name string
		body string
	}{
		{"unknown kind", `{"kind":"routing-table","page":1,"pages":1,"records":[]}`},
		{"unknown top-level field", `{"kind":"arp","page":1,"pages":1,"records":[],"extra":1}`},
		{"unknown record field", `{"kind":"arp","page":1,"pages":1,"records":[{"address":"192.0.2.1","mac":"","owner":"admin"}]}`},
		{"malformed JSON", `{not json`},
		{"empty body", ``},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := postIngest(t, ts, raw, tc.body)
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", resp.StatusCode)
			}
		})
	}
}

// TestIngestRouteRateLimitsPerToken proves the limiter is wired in and
// keyed per-token, not global -- a second token for a different device
// must be unaffected by the first one being exhausted.
func TestIngestRouteRateLimitsPerToken(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	// A tight limiter so the test doesn't need 120 requests to prove the
	// point -- IngestLimiter is swapped after server construction since
	// there's no other seam to inject a smaller threshold.
	s.IngestLimiter = mustLimiter(t, 2, time.Minute)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	adminClient := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, adminClient, ts.URL+"/api/auth/register", setupRequest(t, s, "admin", fixtureAdminPassword)).Body.Close()
	admin, _ := s.Auth.ByUsername("admin")

	// Two routers, two addresses -- an address belongs to one router.
	// The pushes below name their own via the trusted-proxy header.
	proxies, err := config.ParseTrustedProxies([]string{ingestTestServerClientIP + "/32"})
	if err != nil {
		t.Fatalf("ParseTrustedProxies: %v", err)
	}
	s.TrustedProxies = proxies
	enrolIngestTestDeviceAt(t, s, "router-a", "192.0.2.10")
	enrolIngestTestDeviceAt(t, s, "router-b", "192.0.2.11")
	rawA, _, err := s.Tokens.Create("router-a", gauntlet.TokenKindIngest, "router-a", admin, time.Now())
	if err != nil {
		t.Fatalf("Tokens.Create: %v", err)
	}
	rawB, _, err := s.Tokens.Create("router-b", gauntlet.TokenKindIngest, "router-b", admin, time.Now())
	if err != nil {
		t.Fatalf("Tokens.Create: %v", err)
	}

	for i := 0; i < 2; i++ {
		resp := postIngestFrom(t, ts, rawA, "192.0.2.10", validARPPayload)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("request %d for router-a: got %d, want 200", i, resp.StatusCode)
		}
	}
	resp := postIngestFrom(t, ts, rawA, "192.0.2.10", validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Errorf("router-a's 3rd request: got %d, want 429", resp.StatusCode)
	}

	// router-b's own budget must be untouched by router-a's exhaustion.
	respB := postIngestFrom(t, ts, rawB, "192.0.2.11", validARPPayload)
	defer respB.Body.Close()
	if respB.StatusCode != http.StatusOK {
		t.Errorf("router-b's request after router-a was rate-limited: got %d, want 200 -- the limiter must be keyed per-token", respB.StatusCode)
	}
}

// TestIngestRouteAudits proves a successful push is recorded to the
// admin audit log, attributed to the device rather than "unauthenticated"
// -- auditActor(r) falls back to that for any request with no session
// user, which an ingest-token request never has.
func TestIngestRouteAudits(t *testing.T) {
	t.Parallel()
	ts, s, raw := ingestTestServer(t, "router-7")

	resp := postIngest(t, ts, raw, validARPPayload)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	result := s.Audit.Query(audit.Query{})
	if len(result.Entries) == 0 {
		t.Fatal("no audit entry was recorded for a successful ingest")
	}
	last := result.Entries[len(result.Entries)-1] // Query returns oldest-first
	if last.Action != "ingest.routeros" {
		t.Errorf("Action = %q, want ingest.routeros", last.Action)
	}
	if last.Actor != "device:router-7" {
		t.Errorf("Actor = %q, want device:router-7 -- not falling back to the session-based auditActor", last.Actor)
	}
	if !strings.Contains(last.Detail, "kind=arp") || !strings.Contains(last.Detail, "records=1") {
		t.Errorf("Detail = %q, missing expected fields", last.Detail)
	}
	// #186 step 5: the raw payload/record content must never land in the
	// audit trail, only its shape.
	if strings.Contains(last.Detail, "192.168.1.50") || strings.Contains(last.Detail, "aa:bb:cc:dd:ee:ff") {
		t.Errorf("Detail = %q, contains raw record content -- audit must record shape only, never the pushed data itself", last.Detail)
	}
}

func TestIngestRouteRejectsOversizedBody(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-1")

	huge := `{"kind":"arp","page":1,"pages":1,"records":[{"address":"` + strings.Repeat("a", 70*1024) + `","mac":""}]}`
	resp := postIngest(t, ts, raw, huge)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("status = %d, want 400 or 413 for a body over the 64KiB cap", resp.StatusCode)
	}
}

// TestIngestPushIsReadableFromTheTableEndpoints is the step-4 round
// trip: a page pushed with the ingest token comes back, ordered and
// attributed, from GET /api/routeros/{device}/rules under an ordinary
// session -- and only for the device the token was scoped to.
func TestIngestPushIsReadableFromTheTableEndpoints(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")

	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":1,"comment":"drop scanners","chain":"input","action":"drop","srcAddressList":"scanners","logPrefix":"DROP"},` +
		`{"ordinal":0,"comment":"allow lan","chain":"forward","action":"accept","srcAddressList":"lan","logPrefix":""}]}`
	resp := postIngest(t, ts, raw, push)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}

	adminClient := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	get := func(t *testing.T, path string) routerTableResponse {
		t.Helper()
		res, err := adminClient.Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: status = %d, want 200", path, res.StatusCode)
		}
		var out routerTableResponse
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	got := get(t, "/api/routeros/router-7/rules")
	if !got.Available || got.UpdatedAt == nil {
		t.Fatalf("rules table = %+v, want available with an updatedAt", got)
	}
	rules, ok := got.Rules.([]any)
	if !ok || len(rules) != 2 {
		t.Fatalf("rules = %#v, want 2 entries", got.Rules)
	}
	first, _ := rules[0].(map[string]any)
	if first["comment"] != "allow lan" {
		t.Errorf("first rule = %+v, want the ordinal-0 rule first (RouterOS display order)", first)
	}

	// A device nothing pushed for reports unavailable -- not an error,
	// and not an empty table pretending to be a real one.
	other := get(t, "/api/routeros/other-router/rules")
	if other.Available || other.UpdatedAt != nil {
		t.Errorf("an unpushed device's table = %+v, want available=false with no updatedAt", other)
	}

	nat := get(t, "/api/routeros/router-7/nat")
	if nat.Available {
		t.Errorf("NAT table = %+v, want available=false when only filter rules were pushed", nat)
	}

	addresses := get(t, "/api/routeros/router-7/addresses")
	if addresses.Available {
		t.Errorf("addresses table = %+v, want available=false when only filter rules were pushed", addresses)
	}
}

// TestIngestPushedIPAddressesAreReadableFromTheTableEndpoint is #627's
// own acceptance case: a pushed /ip/address table lands in RouterState
// and is readable back through the addresses endpoint, in RouterOS
// display order... except this table has no ordinal, so ARPEntries'
// address-sort contract is the one that applies (see
// TestDHCPLeasesARPAddressListsSortedAndAccessible).
func TestIngestPushedIPAddressesAreReadableFromTheTableEndpoint(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")

	push := `{"kind":"ip-address","page":1,"pages":1,"records":[` +
		`{"address":"192.168.1.9/24","network":"192.168.1.0","interface":"ether1","comment":""},` +
		`{"address":"192.168.1.1/24","network":"192.168.1.0","interface":"ether1","comment":"gateway"}]}`
	resp := postIngest(t, ts, raw, push)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}

	adminClient := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	res, err := adminClient.Get(ts.URL + "/api/routeros/router-7/addresses")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET addresses: status = %d, want 200", res.StatusCode)
	}
	var got routerTableResponse
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if !got.Available || got.UpdatedAt == nil {
		t.Fatalf("addresses table = %+v, want available with an updatedAt", got)
	}
	addrs, ok := got.Rules.([]any)
	if !ok || len(addrs) != 2 {
		t.Fatalf("addresses = %#v, want 2 entries", got.Rules)
	}
	first, _ := addrs[0].(map[string]any)
	if first["address"] != "192.168.1.1/24" {
		t.Errorf("first address = %+v, want the lower address first (sorted)", first)
	}
}

// TestIngestPushedIPServicesAreReadableFromTheTableEndpoint is issue
// #1329's own acceptance case: a pushed /ip/service table lands in
// RouterState and is readable back through the services endpoint,
// including a row with no address restriction -- the case that matters
// most downstream, since it means "reachable from anywhere" rather than
// an omitted field being confused with a real restriction. winbox
// carries an explicit "address":[] here, the shape a real static service
// actually sends (#1405); an address key entirely absent instead marks
// one of RouterOS's own dynamic rows, which the endpoint now leaves out.
func TestIngestPushedIPServicesAreReadableFromTheTableEndpoint(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")

	push := `{"kind":"ip-service","page":1,"pages":1,"records":[` +
		`{"name":"winbox","disabled":false,"port":8291,"address":[],"certificate":""},` +
		`{"name":"api","disabled":true,"port":8728,"address":"10.0.0.0/8","certificate":""}]}`
	resp := postIngest(t, ts, raw, push)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}

	adminClient := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	res, err := adminClient.Get(ts.URL + "/api/routeros/router-7/services")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET services: status = %d, want 200", res.StatusCode)
	}
	var got routerTableResponse
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if !got.Available || got.UpdatedAt == nil {
		t.Fatalf("services table = %+v, want available with an updatedAt", got)
	}
	services, ok := got.Rules.([]any)
	if !ok || len(services) != 2 {
		t.Fatalf("services = %#v, want 2 entries", got.Rules)
	}
	first, _ := services[0].(map[string]any)
	if first["name"] != "api" {
		t.Errorf("first service = %+v, want api first (sorted by name)", first)
	}
	second, _ := services[1].(map[string]any)
	if addr, ok := second["address"].([]any); !ok || len(addr) != 0 {
		t.Errorf("winbox address = %#v, want an empty list (no restriction)", second["address"])
	}
}

// TestIngestOversizedStateIsRefused drives internal/routerstate's
// per-kind record cap through the real endpoint: the page that would
// cross it comes back 400, and the state already held stays intact.
func TestIngestOversizedStateIsRefused(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")

	page := func(n, pages int) string {
		var b strings.Builder
		fmt.Fprintf(&b, `{"kind":"arp","page":%d,"pages":%d,"records":[`, n, pages)
		for i := 0; i < 1000; i++ {
			if i > 0 {
				b.WriteByte(',')
			}
			fmt.Fprintf(&b, `{"address":"10.%d.%d.%d","mac":"aa:bb:cc:dd:ee:ff"}`, n, i/250, i%250)
		}
		b.WriteString(`]}`)
		return b.String()
	}
	for n := 1; n <= 5; n++ {
		resp := postIngest(t, ts, raw, page(n, 6))
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("page %d: status = %d, want 200", n, resp.StatusCode)
		}
	}
	resp := postIngest(t, ts, raw, page(6, 6))
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("the cap-crossing page: status = %d, want 400", resp.StatusCode)
	}
}

// Every ingest push used to write an audit row. A RouterOS push script
// runs every 15-30 minutes, the audit log is pruned FIFO at 10,000
// entries, and the shipped rate limit allows 120 per 15 minutes -- so
// one ingest token produced 11,520 rows a day and rolled the *entire*
// admin trail (token.create, user.create, admin transfers) in about 21
// hours. #186 already documents that any RouterOS user holding the
// built-in read policy can print an ingest token out of a script.
//
// A successful, scheduled push is not an accountability event; what it
// erases is. Owner decision on #285 finding 15.
func TestRoutineIngestPushesDoNotWriteAuditRows(t *testing.T) {
	t.Parallel()
	s := &Server{}
	now := time.Now()

	if !s.noteIngest("router-a", "dns-static", true, now) {
		t.Fatal("the first push of a kind must be recorded -- it is genuinely new information")
	}
	for i := 1; i <= 500; i++ {
		if s.noteIngest("router-a", "dns-static", true, now.Add(time.Duration(i)*time.Minute)) {
			t.Fatalf("push %d wrote an audit row; a routine repeat must not", i)
		}
	}
}

// The gate must not swallow the things worth knowing: a new kind, an
// outcome changing, or enough time passing that the trail would
// otherwise fall silent.
func TestNotableIngestEventsStillWriteAuditRows(t *testing.T) {
	t.Parallel()
	s := &Server{}
	now := time.Now()

	s.noteIngest("router-a", "dns-static", true, now)
	if !s.noteIngest("router-a", "dhcp-lease", true, now) {
		t.Error("a kind this device has not pushed before must be recorded")
	}
	if !s.noteIngest("router-b", "dns-static", true, now) {
		t.Error("a device that has not pushed before must be recorded")
	}
	if !s.noteIngest("router-a", "dns-static", false, now.Add(time.Minute)) {
		t.Error("a push starting to fail must be recorded")
	}
	if !s.noteIngest("router-a", "dns-static", true, now.Add(2*time.Minute)) {
		t.Error("a device recovering must be recorded")
	}
	if !s.noteIngest("router-a", "dns-static", true, now.Add(2*time.Minute+ingestAuditInterval)) {
		t.Error("a long-running device must still leave a periodic trace")
	}
}

// Refusals go through the same gate deliberately: auditing every one
// would move the flood a branch over, since a decode error is entirely
// caller-controlled and cheaper to produce than a valid push.
func TestRepeatedIngestRefusalsDoNotFloodTheAuditLog(t *testing.T) {
	t.Parallel()
	s := &Server{}
	now := time.Now()

	if !s.noteIngest("router-a", "", false, now) {
		t.Fatal("the first refusal must be recorded")
	}
	for i := 1; i <= 500; i++ {
		if s.noteIngest("router-a", "", false, now.Add(time.Duration(i)*time.Second)) {
			t.Fatalf("refusal %d wrote an audit row; a repeat of the same refusal must not", i)
		}
	}
}

// TestIngestNotifiesOpenScreensThatRouterStateMoved pins the wiring
// behind the operator-visible half of this: switch logging on for a rule,
// let the router push, and the watch that rule feeds stops claiming
// nothing can reach it -- now, rather than whenever the screen's own poll
// next comes round. The notice names only what changed; the client
// refetches through the ordinary API (see hub.Change).
func TestIngestNotifiesOpenScreensThatRouterStateMoved(t *testing.T) {
	t.Parallel()
	ts, s, raw := ingestTestServer(t, "router-1")

	sub, err := s.Hub.Register()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unregister()

	resp := postIngest(t, ts, raw, validARPPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	select {
	case got := <-sub.Notices:
		if got != hub.ChangeRouterState {
			t.Errorf("change = %q, want %q", got, hub.ChangeRouterState)
		}
	case <-time.After(time.Second):
		t.Error("an accepted push told nobody -- every answer derived from pushed tables stays stale until its own poll")
	}
}

// TestRefusedIngestNotifiesNobody: the notice means "the tables moved".
// A refused push moved nothing, so telling every open screen to refetch
// would spend a round trip per open tab on an answer that cannot have
// changed -- and, worse, would make a stream of rejected pushes look
// from the client side exactly like a stream of accepted ones.
func TestRefusedIngestNotifiesNobody(t *testing.T) {
	t.Parallel()
	ts, s, raw := ingestTestServer(t, "router-1")

	sub, err := s.Hub.Register()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unregister()

	resp := postIngest(t, ts, raw, `{"kind":"routing-table","page":1,"pages":1,"records":[]}`)
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		t.Fatalf("status = %d; this payload is meant to be refused", resp.StatusCode)
	}

	select {
	case got := <-sub.Notices:
		t.Errorf("a refused push sent change notice %q", got)
	case <-time.After(100 * time.Millisecond):
	}
}
