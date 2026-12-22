// SPDX-License-Identifier: AGPL-3.0-only

package main

import "testing"

// #1578 (O1-F1): routes outside /api/auth/ whose handler checks a
// password (Argon2id) also get the long write deadline: the admin's
// password re-check (recheckPassword) and the router-backup vault's
// passphrase checks. Every other route keeps the server default, and the
// match is exact to the route, never a loose prefix.
//
// The routes, with the handler that checks the password:
//
//	POST   /api/devices/{id}/enrolment      internal/api/devices.go:248 (handleDeviceEnrolmentCreate)
//	POST   /api/droplist/key                internal/api/droplist.go:373 (handleDroplistKeyCreate)
//	DELETE /api/settings/history/files      internal/api/history_settings.go:276 (handleHistoryFilesDelete)
//	PUT    /api/settings/router-backups     internal/api/routerbackupswitch.go:100 (handleRouterBackupSwitchUpdate, when opening)
//	POST   /api/config/editor/open          internal/api/configeditor.go:268 (handleConfigEditorOpen)
//	POST   /api/router-backups/unlock       internal/api/routerbackupslock.go:409 (Vault.Unlock)
//	POST/DELETE/PUT /api/router-backups/passphrase   routerbackupslock.go (set, remove, change)
//	POST   /api/tokens                      gauntlet's own handler (minting a token)
func TestWriteDeadlinePasswordCheckingRoutesOutsideAuth1578(t *testing.T) {
	t.Parallel()
	for _, p := range []string{
		"/api/devices/abc123/enrolment",
		"/api/droplist/key",
		"/api/settings/history/files",
		"/api/settings/router-backups",
		"/api/config/editor/open",
		"/api/router-backups/unlock",
		"/api/router-backups/passphrase",
		"/api/tokens",
	} {
		if !isSlowAuthPath(p) {
			t.Errorf("isSlowAuthPath(%q) = false, want true: its handler runs Argon2id", p)
		}
	}
}

func TestWriteDeadlineUnrelatedRoutesKeepServerDefault1578(t *testing.T) {
	t.Parallel()
	for _, p := range []string{
		// Neighbours of the listed routes that check no password.
		"/api/devices",
		"/api/devices/abc123",
		"/api/devices/abc123/enrolment/address",
		"/api/droplist",
		"/api/droplist.rsc",
		"/api/droplist/192.0.2.0/24",
		"/api/settings/history",
		"/api/settings/router-backups/extra",
		"/api/config/editor/summary",
		"/api/config/editor/reveal",
		"/api/router-backups/lock",
		"/api/router-backups",
		// Not a prefix match: longer or shorter lookalikes.
		"/api/droplist/keys",
		"/api/droplist/key/extra",
		"/api/settings/history/filesx",
		"/api/settings/history/files/extra",
		"/api/config/editor/openx",
		"/api/config/editor/open/extra",
		"/api/router-backups/unlockx",
		"/api/router-backups/unlock/extra",
		"/api/router-backups/passphrases",
		"/api/tokens/abc123",
		"/api/devices/abc123/enrolments",
		"/api/devices/enrolment",
		"/x/api/droplist/key",
		// Existing behaviour that stays.
		"/api/events",
		"/api/authx",
		"/",
	} {
		if isSlowAuthPath(p) {
			t.Errorf("isSlowAuthPath(%q) = true, want false: no Argon2id check, or only a lookalike of one", p)
		}
	}
}

// The /api/auth/ prefix keeps its long deadline.
func TestWriteDeadlineAuthPrefixUnchanged1578(t *testing.T) {
	t.Parallel()
	for _, p := range []string{"/api/auth/login", "/api/auth/users/abc/reset-password", "/api/auth/totp/confirm"} {
		if !isSlowAuthPath(p) {
			t.Errorf("isSlowAuthPath(%q) = false, want true", p)
		}
	}
}
