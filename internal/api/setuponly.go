// SPDX-License-Identifier: AGPL-3.0-only

package api

// Setup-only mode (#1347, owner's "13a"): what MikroView serves when its
// config is refused. Before this a refused config meant the container
// exited, and the only way to find out why was the log; now it starts
// just enough to sign in and fix the file -- the UI shell, /api/auth/*,
// /api/healthz and the config editor -- and nothing else. No ingest, no
// syslog, no stores beyond the accounts, and every other route answers
// 503 saying why.
//
// A separate route table rather than a flag threaded through the normal
// one: the normal table's handlers assume stores and an engine that do
// not exist here, and a route that is simply not registered cannot be
// reached by mistake.

import (
	"net/http"
)

// SetupOnlyMessage is what every route outside setup-only mode's small
// set answers, with a 503.
const SetupOnlyMessage = "MikroView is in setup-only mode: fix the config and restart"

// setupOnlyRoutes is setup-only mode's own route table: the health
// check and the config editor. Every /api/auth/* route -- sign-in,
// including SSO when its own settings validated -- is gauntlet's and is
// mounted beside it by SetupOnlyRoutes. Every one of these is a row of
// authzMatrix at the same pattern, and enforces the same access there --
// TestSetupOnlyRoutesAreInTheAuthorizationMatrix holds that.
func (s *Server) setupOnlyRoutes() []route {
	rs := []route{{http.MethodGet, "/api/healthz", s.handleSetupOnlyHealthz}}
	return append(rs, s.configEditorRoutes()...)
}

// SetupOnlyRoutes builds the /api/ handler for setup-only mode. The
// refusal sits in front of authentication, so every other route answers
// 503 to everyone, signed in or not: the question "why is nothing
// working" gets its answer before "who are you".
//
// No bearer-token mux is registered: nothing a token reaches runs here,
// so gate refuses every token as it would one of a kind it was never
// told about.
func (s *Server) SetupOnlyRoutes() http.Handler {
	inner := http.NewServeMux()
	for _, r := range s.setupOnlyRoutes() {
		inner.HandleFunc(r.method+" "+r.path, r.handler)
	}
	inner.Handle("/api/auth/", s.gateRoutes(s.Gate.Routes()))
	gated := noStore(s.Gate.Protect(withCaller(inner)))

	outer := http.NewServeMux()
	seen := map[string]bool{"/api/auth/": true}
	outer.Handle("/api/auth/", gated)
	for _, r := range s.setupOnlyRoutes() {
		if !seen[r.path] {
			seen[r.path] = true
			outer.Handle(r.path, gated)
		}
	}
	outer.Handle("/api/", noStore(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": SetupOnlyMessage})
	})))
	return outer
}

// handleSetupOnlyHealthz is /api/healthz in setup-only mode: the same
// liveness answer, plus "mode":"setup-only" so the UI knows to go
// straight to the editor with a banner saying why, and a container
// health check still sees a process that is up and serving.
func (s *Server) handleSetupOnlyHealthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, setupOnlyHealthz{healthzCommon: s.healthzCommon(), Mode: healthzSetupOnly})
}

// healthzMode is setupOnlyHealthz's mode: one value, the one that tells
// the UI it is talking to a server in setup-only mode.
type healthzMode string

const healthzSetupOnly healthzMode = "setup-only"

// setupOnlyHealthz is GET /api/healthz in setup-only mode: no country
// data is loaded, so geoip and geoSource are absent rather than false.
//
//apitype:export SetupOnlyHealthz
type setupOnlyHealthz struct {
	healthzCommon
	Mode healthzMode `json:"mode"`
}
