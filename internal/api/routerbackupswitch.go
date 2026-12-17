// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"fmt"
	"net/http"
	"time"

	"github.com/tomlawesome/mikroview/internal/settings"
)

// RouterBackupSwitch is the router-backup SFTP drop box's on/off control
// (#1361): whether it is listening right now and on which port, and the
// two actions that move it. Implemented by main.backupRuntime; nil on a
// Server built without one (older tests, and any build that omits the
// feature), in which case the endpoint refuses rather than pretends --
// same nil-means-unavailable convention as HistoryControl.
type RouterBackupSwitch interface {
	// State reports whether the drop box is listening right now, and on
	// which port. Port is "" while closed.
	State() (open bool, port string)
	// Start opens it, binding the port synchronously so "already in use"
	// comes back as this call's own error rather than a log line.
	Start() error
	// Stop closes it. Always succeeds.
	Stop()
}

// RouterBackupNotifier sends the switch's one-off change email (#1361:
// "an email to notify.smtp.to when configured"). A narrow interface of
// its own rather than notify.Notifier itself: that one is typed on a
// batch of behavioural flags, and this package has no business importing
// internal/flags just to describe an email a settings change sends.
// Nil means notify.smtp is not configured -- the same "empty means off"
// convention every other notify channel already uses.
type RouterBackupNotifier interface {
	SendNotice(subject, body string) error
}

// routerBackupSwitchBannerWindow is how long the admin banner
// (routerBackupSwitchChanged, below) keeps announcing a change after it
// happens -- the owner's ruling on question 4a: the banner clears seven
// days after each change.
const routerBackupSwitchBannerWindow = 7 * 24 * time.Hour

// routerBackupSwitchRequest is PUT /api/settings/router-backups' body.
// Password is only read, and only required, when Open is true --
// opening a second listening port from a browser is exactly the action a
// stolen session should not be able to take unattended; closing is the
// safe direction and needs no password, the same reasoning
// handleRouterBackupLock's vault lock uses for itself.
type routerBackupSwitchRequest struct {
	Open     bool   `json:"open"`
	Password string `json:"password,omitempty"`
}

// routerBackupSwitchResponse is what every call below returns, so the
// frontend never has to infer the new state from which call it made --
// read back from RouterBackupSwitch.State() itself, never from what was
// merely asked for.
//
//apitype:export RouterBackupSwitchState
type routerBackupSwitchResponse struct {
	Open bool   `json:"open"`
	Port string `json:"port,omitempty"`
}

// handleRouterBackupSwitchUpdate opens or closes the router-backup SFTP
// drop box (#1361).
//
// The password comes first, then the move itself under its lock
// (moveRouterBackupSwitch), then the email with no lock held: a slow mail
// server must not hold up another admin closing the box.
//
// Admin-only, like every other control in this settings group.
func (s *Server) handleRouterBackupSwitchUpdate(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.RouterBackupSwitch == nil || s.Settings == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the router-backup drop box is not adjustable on this instance")
		return
	}

	var req routerBackupSwitchRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}

	actor := auditActor(r)

	if req.Open {
		user := userFromContext(r)
		if user == nil {
			writeUnauthorized(w, "sign in first")
			return
		}
		if !s.recheckPassword(w, r, user, req.Password, "incorrect password") {
			return
		}
	}

	state, moved, refused := s.moveRouterBackupSwitch(req.Open, actor)
	if refused != nil {
		writeProblem(w, refused.status, refused.detail)
		return
	}

	if moved && s.RouterBackupNotifier != nil {
		word := routerBackupSwitchWord(req.Open)
		subject := fmt.Sprintf("MikroView: router-backup drop box %s", word)
		body := fmt.Sprintf("The router-backup drop box was %s by %s.", word, actor)
		if req.Open {
			body += fmt.Sprintf(" It is listening on port %s.", state.Port)
		}
		if err := s.RouterBackupNotifier.SendNotice(subject, body); err != nil {
			settingsLog.Warn(fmt.Sprintf("router backups: could not email the switch change: %v", err))
		}
	}

	writeJSON(w, http.StatusOK, state)
}

// routerBackupSwitchRefusal is why moveRouterBackupSwitch changed nothing,
// as the response puts it.
type routerBackupSwitchRefusal struct {
	status int
	detail string
}

// moveRouterBackupSwitch stores the position, makes it true of the
// listener and records it, as one step that either all happens or leaves
// nothing changed. moved is false for a request for the position that is
// already both live and stored, which does nothing at all.
//
// The position is stored before the box is closed, so a close that cannot
// be saved is refused with the box still open, rather than reported as
// done and undone by the next restart. Opening has to act first:
// RouterBackupSwitch.Start's net.Listen is what finds a port already taken
// by something else, and that comes back as this request's own 409 with
// nothing written anywhere. If the save then fails the box is closed
// again, but only if this request opened it.
func (s *Server) moveRouterBackupSwitch(open bool, actor string) (state routerBackupSwitchResponse, moved bool, refused *routerBackupSwitchRefusal) {
	s.routerBackupSwitchMu.Lock()
	defer s.routerBackupSwitchMu.Unlock()

	live, port := s.RouterBackupSwitch.State()
	stored, ok := s.Settings.Backup()
	if ok && stored.Enabled == open && live == open {
		return routerBackupSwitchResponse{Open: live, Port: port}, false, nil
	}

	if open {
		if err := s.RouterBackupSwitch.Start(); err != nil {
			return state, false, &routerBackupSwitchRefusal{http.StatusConflict, fmt.Sprintf("the drop box could not be opened: %v", err)}
		}
	}
	if err := s.Settings.SetBackup(settings.Backup{Enabled: open, ChangedAt: time.Now(), ChangedBy: actor}); err != nil {
		if open && !live {
			s.RouterBackupSwitch.Stop()
		}
		settingsLog.Error(fmt.Sprintf("storing the router-backup switch position failed: %v -- nothing was changed", err))
		return state, false, &routerBackupSwitchRefusal{http.StatusInternalServerError, "the router-backup switch could not be saved, so nothing was changed"}
	}
	if !open {
		s.RouterBackupSwitch.Stop()
	}

	state.Open, state.Port = s.RouterBackupSwitch.State()
	action, detail := "router_backup.closed", ""
	if open {
		action, detail = "router_backup.opened", fmt.Sprintf("port=%s", state.Port)
	}
	s.Audit.Record(actor, action, "switch", detail)
	settingsLog.Info(fmt.Sprintf("router backups: %s by %s", routerBackupSwitchWord(open), actor))
	return state, true, nil
}

// routerBackupSwitchWord is a change to a position as the log, the email
// and the banner name it.
func routerBackupSwitchWord(open bool) string {
	if open {
		return "opened"
	}
	return "closed"
}

// routerBackupSwitchChanged is the live admin banner (#1361, read by
// configProblems.svelte.ts): every open or close is announced this way
// for seven days after it happens, on top of the audit line and the
// email above -- an admin who was not the one who moved it, and does not
// go looking at the audit log, still sees it the next time they open the
// app.
func (s *Server) routerBackupSwitchChanged() (ConfigProblem, bool) {
	if s.Settings == nil {
		return ConfigProblem{}, false
	}
	pos, ok := s.Settings.Backup()
	if !ok || pos.ChangedAt.IsZero() || time.Since(pos.ChangedAt) >= routerBackupSwitchBannerWindow {
		return ConfigProblem{}, false
	}
	by := "an admin"
	if pos.ChangedBy != "" {
		by = pos.ChangedBy
	}
	return ConfigProblem{
		Code:     "router-backup-switch-changed",
		Key:      "router-backups",
		Severity: ConfigProblemWarning,
		Message: fmt.Sprintf("The router-backup drop box was %s by %s on %s.",
			routerBackupSwitchWord(pos.Enabled), by, pos.ChangedAt.Format("2 January 2006")),
	}, true
}
