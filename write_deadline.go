// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"log/slog"
	"net/http"
	"strings"
	"time"
)

// slowAuthPrefix covers every gauntlet route. Many of them run Argon2id
// (64 MiB, t=3, p=4, at most four at once): sign-in and password checks,
// the admin step-up recheck (password, then every unused recovery code),
// and minting or burning recovery codes. On a loaded host those outlast
// the server-wide 15 s WriteTimeout and the client gets EOF with no reply
// (#1552 listed the recovery-code routes; #1554 found password reset
// missing from that list, so the whole prefix is covered instead).
const slowAuthPrefix = "/api/auth/"

// slowAuthPaths are the routes outside slowAuthPrefix whose handler runs
// Argon2id too (#1578): an admin's password re-check, or the router-backup
// vault's passphrase. isDeviceEnrolmentPath covers the one with an {id}. A
// new route that checks a password belongs here.
var slowAuthPaths = map[string]bool{
	"/api/config/editor/open":        true,
	"/api/droplist/key":              true,
	"/api/router-backups/passphrase": true,
	"/api/router-backups/unlock":     true,
	"/api/settings/history/files":    true,
	"/api/settings/router-backups":   true,
	"/api/tokens":                    true, // gauntlet's own: minting a token
}

// slowAuthWriteDeadline gives requests isSlowAuthPath names d to write their
// reply, set before next runs; every other request keeps the server's
// WriteTimeout, except the account background upload, which sets its own
// longer limits once signed in (internal/api/accountbackground.go). Method-agnostic: any other method on such a path answers
// quickly, so the longer deadline costs nothing.
func slowAuthWriteDeadline(next http.Handler, d time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The escaped form as well: a device id may hold a "/", sent as
		// %2F, which ServeMux still matches as one {id} segment.
		if isSlowAuthPath(r.URL.Path) || isSlowAuthPath(r.URL.EscapedPath()) {
			if err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(d)); err != nil {
				// Only a ResponseWriter that does not support deadlines
				// fails here; the request then keeps the server default.
				slog.Debug("extending the write deadline", "path", r.URL.Path, "err", err)
			}
		}
		next.ServeHTTP(w, r)
	})
}

func isSlowAuthPath(path string) bool {
	return strings.HasPrefix(path, slowAuthPrefix) || slowAuthPaths[path] || isDeviceEnrolmentPath(path)
}

// isDeviceEnrolmentPath reports whether path is /api/devices/{id}/enrolment
// with {id} one non-empty segment.
func isDeviceEnrolmentPath(path string) bool {
	rest, ok := strings.CutPrefix(path, "/api/devices/")
	if !ok {
		return false
	}
	id, ok := strings.CutSuffix(rest, "/enrolment")
	return ok && id != "" && !strings.Contains(id, "/")
}
