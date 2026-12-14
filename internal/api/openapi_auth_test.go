// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"
)

// #1616: the OpenAPI document must also describe the routes gauntlet mounts
// by pattern (/api/auth/*, /api/tokens, /api/tokens/{id}) and /ca.crt, which
// main.go registers on the root mux. Nothing here is a hand-typed route list:
// gauntlet's routes are read from the module's own gate/routes.go (gauntlet
// offers no way to enumerate a ServeMux's patterns, so the source is parsed,
// as api_reference_test.go does for gauntlet.go), and /ca.crt from main.go.

const gauntletModule = "github.com/tomlawesome/gauntlet"

var (
	// mux.Handle("GET /x", ...), mux.HandleFunc("GET "+somePath, ...) or
	// mux.HandleFunc("DELETE "+somePath+"/{id}", ...).
	gauntletRouteRE = regexp.MustCompile(`\.Handle(?:Func)?\(\s*"([A-Z]+) ([^"]*)"(?:\s*\+\s*(\w+)(?:\s*\+\s*"([^"]*)")?)?`)
	// somePath = "/api/auth/x" in the gate package.
	gauntletConstRE = regexp.MustCompile(`(?m)^\s*(?:const\s+)?(\w+)\s*=\s*"(/[^"]*)"`)
)

// gauntletOwned reports whether an OpenAPI path belongs to the group this
// file checks: the sign-in and token routes and the CA download.
func gauntletOwned(path string) bool {
	return strings.HasPrefix(path, "/api/auth/") || path == "/api/auth" ||
		path == "/api/tokens" || strings.HasPrefix(path, "/api/tokens/") ||
		path == "/ca.crt"
}

// gauntletOperations is every (method, path) gauntlet registers under
// /api/auth/ and /api/tokens, plus the same patterns MikroView mounts itself
// in gauntlet.go, plus GET /ca.crt from main.go. Keys are openAPIKey forms.
func gauntletOperations(t *testing.T) map[string]string {
	t.Helper()
	cmd := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", gauntletModule)
	cmd.Env = append(os.Environ(), "GOPROXY=off") // never look a module up on the public proxy
	dirOut, err := cmd.Output()
	if err != nil {
		t.Fatalf("locating %s in the module cache: %v", gauntletModule, err)
	}
	gate := filepath.Join(strings.TrimSpace(string(dirOut)), "gate")

	consts := map[string]string{}
	files, _ := filepath.Glob(filepath.Join(gate, "*.go"))
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range gauntletConstRE.FindAllStringSubmatch(string(src), -1) {
			consts[m[1]] = m[2]
		}
	}
	routes, err := os.ReadFile(filepath.Join(gate, "routes.go"))
	if err != nil {
		t.Fatalf("reading gauntlet's route table: %v", err)
	}

	out := map[string]string{}
	add := func(method, path string) {
		if gauntletOwned(path) {
			out[openAPIKey(method, path)] = method + " " + path
		}
	}
	for _, m := range gauntletRouteRE.FindAllStringSubmatch(string(routes), -1) {
		path := m[2]
		if m[3] != "" {
			p, ok := consts[m[3]]
			if !ok {
				t.Fatalf("gauntlet routes.go uses path constant %q this test cannot resolve", m[3])
			}
			path = p + m[4]
		}
		add(m[1], path)
	}
	if len(out) < 40 {
		t.Fatalf("found only %d gauntlet routes -- this test is not looking where it thinks it is", len(out))
	}
	for _, want := range []string{"GET /api/tokens", "POST /api/tokens", "DELETE /api/tokens/{}", "POST /api/auth/login"} {
		if _, ok := out[want]; !ok {
			t.Fatalf("gauntlet route parse missed %s -- this test is not looking where it thinks it is", want)
		}
	}

	// MikroView's own method-qualified mounts of the same prefixes.
	own, err := os.ReadFile("gauntlet.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range muxRouteRE.FindAllStringSubmatch(string(own), -1) {
		if m[1] != "" {
			add(m[1], m[2])
		}
	}

	mainSrc, err := os.ReadFile("../../main.go")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, m := range muxRouteRE.FindAllStringSubmatch(string(mainSrc), -1) {
		if m[2] == "/ca.crt" {
			method := m[1]
			if method == "" {
				method = "GET"
			}
			add(method, m[2])
			found = true
		}
	}
	if !found {
		t.Fatal("main.go no longer registers /ca.crt on the root mux -- this test is not looking where it thinks it is")
	}
	return out
}

// TestOpenAPIDescribesTheSignInTokenAndCARoutes covers #1616: every route
// gauntlet and main.go register for these prefixes is in the document with
// its method, and the document lists none under them that is not registered.
func TestOpenAPIDescribesTheSignInTokenAndCARoutes(t *testing.T) {
	t.Parallel()
	registered := gauntletOperations(t)
	_, documented := loadOpenAPI(t)

	var missing, stale []string
	for key, written := range registered {
		if _, ok := documented[key]; !ok {
			missing = append(missing, written)
		}
	}
	for key := range documented {
		_, path, _ := strings.Cut(key, " ")
		if gauntletOwned(path) {
			if _, ok := registered[key]; !ok {
				stale = append(stale, key)
			}
		}
	}
	sort.Strings(missing)
	sort.Strings(stale)
	if len(missing) > 0 {
		t.Errorf("%d sign-in/token/CA route(s) are missing from %s:\n  %s",
			len(missing), openAPIPath, strings.Join(missing, "\n  "))
	}
	if len(stale) > 0 {
		t.Errorf("%d operation(s) in %s under /api/auth/, /api/tokens or /ca.crt match no registered route (stale):\n  %s",
			len(stale), openAPIPath, strings.Join(stale, "\n  "))
	}
}

// TestOpenAPISignInAndTokenErrorsAreProblemJSON covers #1616: each gauntlet
// operation documents at least one error response, and every error response
// (4xx/5xx, after resolving a components/responses $ref) offers
// application/problem+json with the ProblemDetails schema.
func TestOpenAPISignInAndTokenErrorsAreProblemJSON(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(openAPIPath)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	asMap := func(v any) map[string]any { m, _ := v.(map[string]any); return m }
	components := asMap(asMap(doc["components"])["responses"])
	paths := asMap(doc["paths"])

	// problemSchema reports whether a response object offers
	// application/problem+json with the ProblemDetails schema.
	problemSchema := func(resp map[string]any) bool {
		if ref, ok := resp["$ref"].(string); ok {
			name := strings.TrimPrefix(ref, "#/components/responses/")
			resp = asMap(components[name])
		}
		pj := asMap(asMap(resp["content"])["application/problem+json"])
		return asMap(pj["schema"])["$ref"] == "#/components/schemas/ProblemDetails"
	}

	checked := 0
	for _, written := range gauntletOperations(t) {
		method, path, _ := strings.Cut(written, " ")
		if path == "/ca.crt" {
			continue // main.go's, not gauntlet's: it answers no problem documents
		}
		var op map[string]any
		for p, item := range paths {
			if openAPIKey(method, p) == openAPIKey(method, path) {
				op = asMap(asMap(item)[strings.ToLower(method)])
			}
		}
		if op == nil {
			continue // absence is reported by the route test
		}
		checked++
		errs := 0
		for code, resp := range asMap(op["responses"]) {
			n, convErr := strconv.Atoi(code)
			if convErr == nil && n < 400 {
				continue
			}
			errs++
			if !problemSchema(asMap(resp)) {
				t.Errorf("%s: response %s is not application/problem+json with the ProblemDetails schema", written, code)
			}
		}
		if errs == 0 {
			t.Errorf("%s documents no error response", written)
		}
	}
	if checked == 0 {
		t.Errorf("no gauntlet operation is in %s, so none could be checked for problem+json errors", openAPIPath)
	}
}
