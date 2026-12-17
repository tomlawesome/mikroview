// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"
)

// openAPIPath is the OpenAPI 3.1 description of the API (#1501). It sits
// under docs/ beside the configuration reference's API table, which this
// repository already keeps in step with the route table (api_reference_test.go),
// and YAML because go.mod already carries a YAML library.
const openAPIPath = "../../docs/api/openapi.yaml"

var openAPIWildcardRE = regexp.MustCompile(`\{[^}]*\}`)

// openAPIKey reduces a method and path to a comparable form: a trailing
// "{$}" is dropped, and every wildcard -- Go's {id} and {cidr...}, OpenAPI's
// {id} -- becomes "{}", so only the shape has to agree, not the parameter name.
func openAPIKey(method, path string) string {
	path = strings.TrimSuffix(path, "{$}")
	path = openAPIWildcardRE.ReplaceAllString(path, "{}")
	return strings.ToUpper(method) + " " + path
}

// registeredOperations is every (method, path) the server registers, as
// openAPIKey -> as written. The session mux comes from the real route table
// (Server.routes, with test hooks off, the set a shipped image serves). The
// three bearer-token muxes are separate ServeMuxes that cannot be enumerated
// at runtime; their contents are bearerMuxRoutes, which
// TestBearerMuxesServeOnlyTheirDeclaredRoutes holds equal to the source.
// Pattern-only mounts (/api/auth/*, /api/tokens) are gauntlet's and are
// outside the route table this description is checked against.
func registeredOperations(t *testing.T) map[string]string {
	t.Helper()
	s, _ := newTestServer(t)
	s.TestHooks = false
	out := map[string]string{}
	for _, r := range s.routes() {
		out[openAPIKey(r.method, r.path)] = r.method + " " + r.path
	}
	for _, patterns := range bearerMuxRoutes {
		for _, p := range patterns {
			method, path, _ := strings.Cut(p, " ")
			out[openAPIKey(method, path)] = p
		}
	}
	if len(out) < 50 {
		t.Fatalf("found only %d registered routes -- this test is not looking where it thinks it is", len(out))
	}
	return out
}

type openAPIDoc struct {
	OpenAPI string                                 `yaml:"openapi"`
	Paths   map[string]map[string]openAPIOperation `yaml:"paths"`
}

type openAPIOperation struct {
	Responses   map[string]any `yaml:"responses"`
	RequestBody map[string]any `yaml:"requestBody"`
}

// httpMethods are the keys of a path item that are operations; the rest
// (parameters, summary, servers, ...) are not.
var httpMethods = map[string]bool{
	"get": true, "put": true, "post": true, "delete": true,
	"patch": true, "head": true, "options": true, "trace": true,
}

func loadOpenAPI(t *testing.T) (openAPIDoc, map[string]openAPIOperation) {
	t.Helper()
	raw, err := os.ReadFile(openAPIPath)
	if err != nil {
		t.Fatalf("reading the OpenAPI description: %v", err)
	}
	var doc openAPIDoc
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("%s is not valid YAML: %v", openAPIPath, err)
	}
	ops := map[string]openAPIOperation{}
	for path, item := range doc.Paths {
		for method, op := range item {
			if httpMethods[strings.ToLower(method)] {
				ops[openAPIKey(method, path)] = op
			}
		}
	}
	return doc, ops
}

// TestOpenAPIDescriptionIsOpenAPI31 checks the document declares 3.1.
func TestOpenAPIDescriptionIsOpenAPI31(t *testing.T) {
	t.Parallel()
	doc, _ := loadOpenAPI(t)
	if !strings.HasPrefix(doc.OpenAPI, "3.1") {
		t.Errorf("%s declares openapi %q, want a 3.1.x version", openAPIPath, doc.OpenAPI)
	}
}

// TestOpenAPIDescriptionMatchesTheRouteTable covers #1501: every registered
// route is in the description with its method and path, and the description
// names no route the server does not register.
func TestOpenAPIDescriptionMatchesTheRouteTable(t *testing.T) {
	t.Parallel()
	registered := registeredOperations(t)
	_, documented := loadOpenAPI(t)
	if len(documented) == 0 {
		t.Fatalf("%s has no operations under paths", openAPIPath)
	}

	var missing, stale []string
	for key, written := range registered {
		if _, ok := documented[key]; !ok {
			missing = append(missing, written)
		}
	}
	for key := range documented {
		// The sign-in, token and CA routes are checked against gauntlet's
		// registrations in openapi_auth_test.go (#1616).
		if _, path, _ := strings.Cut(key, " "); gauntletOwned(path) {
			continue
		}
		if _, ok := registered[key]; !ok {
			stale = append(stale, key)
		}
	}
	sort.Strings(missing)
	sort.Strings(stale)
	if len(missing) > 0 {
		t.Errorf("%d registered route(s) are missing from %s:\n  %s",
			len(missing), openAPIPath, strings.Join(missing, "\n  "))
	}
	if len(stale) > 0 {
		t.Errorf("%d operation(s) in %s match no registered route (stale):\n  %s",
			len(stale), openAPIPath, strings.Join(stale, "\n  "))
	}
}

// TestOpenAPIExternalOperationsAreComplete holds the routes outside callers
// use to more than presence: each has a non-empty responses section, and a
// requestBody where the handler reads one. Routes are named from server.go
// (coreRoutes, droplist block) and gauntlet.go (the three bearer muxes).
func TestOpenAPIExternalOperationsAreComplete(t *testing.T) {
	t.Parallel()
	_, documented := loadOpenAPI(t)

	type external struct {
		route    string
		wantBody bool
	}
	groups := map[string][]external{
		// readOnlyRoutes: the only routes a bearer API token reaches.
		"bearer-token": {
			{"GET /api/events", false},
			{"GET /api/flags", false},
			{"GET /api/stats", false},
			{"GET /api/devices", false},
			{"GET /api/matches", false},
		},
		// ingestRoutes: what an ingest token pushes to.
		"ingest": {
			{"POST /api/ingest/routeros", true},
			{"POST /api/ingest/router-backup", true},
		},
		// droplistPullRoutes (bearer pull key) plus the admin list API in
		// coreRoutes. Create reads a JSON entry; key mint reads the
		// admin's re-entered password; key delete and list read no body.
		"drop-list": {
			{"GET /api/droplist.rsc", false},
			{"GET /api/droplist", false},
			{"POST /api/droplist", true},
			{"POST /api/droplist/key", true},
			{"DELETE /api/droplist/key", false},
			{"DELETE /api/droplist/{cidr}", false},
		},
	}
	for group, ops := range groups {
		for _, e := range ops {
			method, path, _ := strings.Cut(e.route, " ")
			op, ok := documented[openAPIKey(method, path)]
			if !ok {
				t.Errorf("%s: %s is not in %s", group, e.route, openAPIPath)
				continue
			}
			if len(op.Responses) == 0 {
				t.Errorf("%s: %s has no responses", group, e.route)
			}
			if e.wantBody && len(op.RequestBody) == 0 {
				t.Errorf("%s: %s takes a body but has no requestBody", group, e.route)
			}
		}
	}
}
