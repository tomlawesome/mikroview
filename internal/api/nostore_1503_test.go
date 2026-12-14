// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tomlawesome/gauntlet"
)

// TestEveryAPIJSONReplySaysNoStore (#1503) walks the real route table
// (authzMatrix, itself proven equal to Server.routes() by
// TestEveryRouteIsInTheAuthorizationMatrix) and drives every route as an
// anonymous caller, a viewer and an admin. Every reply that is JSON must
// carry Cache-Control: no-store, so no browser or proxy keeps a copy of
// account or log data. That covers success replies and the 401/403/404/400
// error replies alike, since the same wrapper has to cover them.
//
// Excluded: replies whose Content-Type is not application/json -- file
// downloads (.rsc, .backup, config download), the text/event-stream and
// WebSocket-style streams, and empty 204s. Those are not JSON data and
// some (downloads) have their own cache rules.
func TestEveryAPIJSONReplySaysNoStore(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	s.TestHooks = true
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	anon := &http.Client{}
	admin := registerAdmin(t, s, ts)
	viewer := createAccount(t, s, ts, "watcher", fixtureOtherPassword, gauntlet.RoleViewer)

	callers := []struct {
		name string
		c    *http.Client
	}{{"anonymous", anon}, {"viewer", viewer}, {"admin", admin}}

	// Routes served by the gate itself, not in authzMatrix, plus an
	// unknown /api path (a 404 reply).
	extra := []routeExpectation{
		{method: http.MethodGet, path: "/api/auth/me"},
		{method: http.MethodGet, path: "/api/tokens"},
		{method: http.MethodGet, path: "/api/auth/users"},
		{method: http.MethodGet, path: "/api/no-such-route-1503"},
	}
	rows := append(append([]routeExpectation{}, authzMatrix...), extra...)

	seen := map[string]bool{}
	for _, r := range rows {
		for _, who := range callers {
			resp := doRouteRequest(t, who.c, ts.URL, r)
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			ct := resp.Header.Get("Content-Type")
			if !strings.HasPrefix(ct, "application/json") {
				continue
			}
			if strings.Contains(resp.Header.Get("Cache-Control"), "no-store") {
				continue
			}
			key := r.method + " " + r.path
			if seen[key] {
				continue
			}
			seen[key] = true
			t.Errorf("%s as %s: status %d, JSON reply has Cache-Control %q, want it to contain no-store",
				key, who.name, resp.StatusCode, resp.Header.Get("Cache-Control"))
		}
	}
}
