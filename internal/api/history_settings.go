// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// HistorySettings is the disk group's whole state on the wire: what is
// set, what is actually held, and which of the two caps is deciding.
//
// The setting and the window held are separate fields rather than one
// number because they are routinely different and the difference is the
// thing an operator must not be misled about -- history.days says 30,
// the disk holds whatever survived the byte cap, and reporting the
// setting as if it were the window would state a month of history this
// deployment does not have. See docs/decisions/event-retention.md and
// #910.
//
//apitype:export
type HistorySettings struct {
	// Keyed reports that a usable key file is mounted. False means the
	// feature cannot run at all on this instance -- there is no
	// unencrypted mode -- so Enabled is reported false whatever is
	// stored, and the PUT refuses.
	Keyed bool `json:"keyed"`
	// Enabled is whether retention is actually running right now, not
	// merely what was asked for: a stored "on" with no key mounted
	// reads false here, because nothing is being written.
	Enabled bool `json:"enabled"`
	// Days and MaxBytes are the two caps in effect -- what is allowed,
	// not what is held.
	Days     int   `json:"days"`
	MaxBytes int64 `json:"maxBytes"`
	// Held is the window actually on disk, or null when nothing is.
	Held *HistoryHeld `json:"held"`
	// Capped says the byte cap, rather than the day count, is what last
	// dropped a day -- the difference between "this is as far back as
	// you asked for" and "this is as far back as the cap allows". False
	// when it cannot be known: an unsure claim here would be worse than
	// none.
	Capped bool `json:"capped"`
	// BytesPerDay is today's rate, taken as the newest *complete* day's
	// file size. Zero when no complete day exists yet -- the day still
	// being written is a partial figure, and multiplying it out would
	// tell an operator their month fits when it does not.
	BytesPerDay int64 `json:"bytesPerDay"`
	// MinDays, MaxDays and MinBytes are the bounds a new figure must sit
	// within, as StoreMemory carries min and max, so the slider reads
	// them rather than keeping its own copy (#1512). Set by the handler
	// from internal/retention whatever the control reports. Days above
	// MaxDays can still be in force -- a figure written or stored before
	// the cap is honoured, never clamped -- and the card says so.
	MinDays  int   `json:"minDays"`
	MaxDays  int   `json:"maxDays"`
	MinBytes int64 `json:"minBytes"`
}

// withBounds puts the bounds on a state about to be answered with, so
// every response of this group -- GET, PUT and the files DELETE, which
// all answer with the same shape -- carries them.
func withBounds(h HistorySettings) HistorySettings {
	h.MinDays = retention.MinDays
	h.MaxDays = retention.MaxDays
	h.MinBytes = retention.MinBytes
	return h
}

// HistoryHeld is the window of days actually on disk.
//
//apitype:export
type HistoryHeld struct {
	Days   int    `json:"days"`
	Oldest string `json:"oldest"` // YYYY-MM-DD, UTC
	Newest string `json:"newest"` // YYYY-MM-DD, UTC
	Bytes  int64  `json:"bytes"`
}

// HistoryControl is the running on-disk history, as these two
// endpoints see it: something that can report its state and be turned
// on, off or re-capped.
//
// An interface for the same reason engine.RetainedDays is one -- this
// package deliberately knows nothing about keys, day files or the
// in-memory ring's contents. main owns the lifecycle (see
// history_runtime.go); a test wires a stand-in.
type HistoryControl interface {
	// HistorySettings reports the current state, reading the directory
	// for what is actually held.
	HistorySettings() HistorySettings
	// ApplyHistory stores the three settings and makes them true of the
	// running instance: opening the store and handing it what memory
	// holds, or closing it and keeping what is on disk (#1354). It
	// returns only when that has happened, so the caller's response
	// describes a finished act rather than an intention.
	ApplyHistory(enabled bool, days int, maxBytes int64) error
	// DeleteHistoryFiles deletes every retained day file. It refuses
	// with ErrHistoryOn while the history is on: the one way to delete
	// it is to turn it off first and then ask, behind a password
	// (#1354).
	DeleteHistoryFiles() error
}

// ErrHistoryOn is DeleteHistoryFiles' refusal while the history is
// running. A sentinel rather than a check in the handler alone, because
// the switch can move between the handler reading the state and the
// control acting on it.
var ErrHistoryOn = errors.New("the on-disk event history is on")

// historySettingsRequest is PUT /api/settings/history's body.
type historySettingsRequest struct {
	Enabled  bool  `json:"enabled"`
	Days     int   `json:"days"`
	MaxBytes int64 `json:"maxBytes"`
}

// handleHistorySettings reports the on-disk history's state.
//
// Admin-only, and the read as well as the write -- unlike the memory
// group, whose figure rides GET /api/stats for every tier. Two reasons,
// either sufficient: the answer names how much custody data this
// deployment is keeping and for how long, which is exactly the
// infrastructure disclosure /api/config/problems and /api/persistence
// are already admin-gated for; and the whole group is drawn on an admin
// surface, so no other tier has anywhere to put it.
func (s *Server) handleHistorySettings(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.HistoryControl == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the on-disk event history is not adjustable on this instance")
		return
	}
	writeJSON(w, http.StatusOK, withBounds(s.HistoryControl.HistorySettings()))
}

// handleHistorySettingsUpdate turns the on-disk history on or off and
// sets its two caps.
//
// Order is store-then-apply, the same way handleStoreSettingsUpdate
// resizes the ring only after the figure is safely written: an operator
// whose change took visible effect but was never stored would be told
// nothing and find it undone at the next restart. ApplyHistory holds
// both halves so this handler cannot get the order wrong.
//
// Turning it off keeps what is on disk (#1354): it stops the writer and
// nothing more. Deleting the files is a separate act,
// handleHistoryFilesDelete, behind a password, so there is one way to
// destroy retained history and it always carries that check.
//
// Admin-only for the reason the memory slider is, only more so: a
// smaller day count or cap deletes the oldest retained days at once.
func (s *Server) handleHistorySettingsUpdate(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.HistoryControl == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the on-disk event history is not adjustable on this instance")
		return
	}

	var req historySettingsRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}

	before := s.HistoryControl.HistorySettings()
	if !before.Keyed {
		// 409 rather than 400: the request is well formed and the
		// setting is a real one, but this deployment cannot honour it
		// until somebody mounts a key. A plain sentence, because the
		// operator reading it has to know what to go and do.
		writeProblem(w, http.StatusConflict, "no history key file is mounted, and there is no unencrypted mode -- mount a key file and restart before turning the history on")
		return
	}
	if req.Days < retention.MinDays {
		writeProblem(w, http.StatusBadRequest, fmt.Sprintf("%d days is not a history to keep -- ask for at least one day", req.Days))
		return
	}
	// Above the cap only a figure already in force is accepted (#1512,
	// owner 2026-11-27): an install that kept more than the cap from
	// config.yaml or an earlier release must still be able to change
	// the byte cap or the switch without its days being cut, but a new
	// figure above the cap is not one Settings offers.
	if req.Days > retention.MaxDays && req.Days != before.Days {
		writeProblem(w, http.StatusBadRequest, fmt.Sprintf("%d days is more than the %d days that can be set here -- ask for %d or fewer", req.Days, retention.MaxDays, retention.MaxDays))
		return
	}
	if req.MaxBytes < retention.MinBytes {
		writeProblem(w, http.StatusBadRequest, fmt.Sprintf("%d bytes is smaller than a single day at any realistic rate -- set a cap of at least %d bytes, e.g. 1073741824 for 1 GiB",
			req.MaxBytes, int64(retention.MinBytes)))
		return
	}

	if err := s.HistoryControl.ApplyHistory(req.Enabled, req.Days, req.MaxBytes); err != nil {
		settingsLog.Error(fmt.Sprintf("changing the on-disk event history failed: %v", err))
		// The limits are stored and in force before the oldest days are
		// removed, so a failed clean-up leaves the new limits saved: say
		// that, not "nothing was changed" (#1636). The state read back is
		// the signal; the limits are not rolled back.
		if now := s.HistoryControl.HistorySettings(); now.Enabled == req.Enabled && now.Days == req.Days && now.MaxBytes == req.MaxBytes {
			detail := fmt.Sprintf("%s -> %s (removing old history failed)", describeHistory(before), describeHistory(now))
			s.Audit.Record(auditActor(r), "settings.history", "history", detail)
			writeProblem(w, http.StatusInternalServerError, fmt.Sprintf("the new history limits were saved, but old history could not be removed yet: %v", err))
			return
		}
		writeProblem(w, http.StatusInternalServerError, "the on-disk event history could not be changed, so nothing was changed")
		return
	}

	after := s.HistoryControl.HistorySettings()
	detail := fmt.Sprintf("%s -> %s", describeHistory(before), describeHistory(after))
	s.Audit.Record(auditActor(r), "settings.history", "history", detail)
	settingsLog.Info("on-disk event history: " + detail)

	writeJSON(w, http.StatusOK, withBounds(after))
}

// historyFilesDeleteRequest is DELETE /api/settings/history/files' body.
type historyFilesDeleteRequest struct {
	Password string `json:"password"`
}

// handleHistoryFilesDelete deletes the retained history files an off
// history leaves on disk (#1354).
//
// The only way to delete them. Turning history off keeps them, and no
// config setting deletes them (#1353), so an operator who meant to keep
// last month never loses it to a toggle or a typo. Refused with 409
// while history is on: it would be deleting files the writer is still
// appending to, and the card only offers it once history is off.
//
// Password-gated (recheckPassword), in gauntlet's per-account re-check
// budget, for the same reason as every other re-check: a caller
// who already holds a session is exactly the position a stolen-cookie
// attacker is in, and this destroys up to a year of evidence in one
// call. Admin-only for the PUT's reasons.
//
// A delete that removed some files and then failed is a 500, and is in the
// audit log all the same, with what is still on disk: the days that went
// are gone whatever the response says.
func (s *Server) handleHistoryFilesDelete(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.HistoryControl == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the on-disk event history is not adjustable on this instance")
		return
	}
	user := userFromContext(r)
	if user == nil {
		writeUnauthorized(w, "sign in first")
		return
	}

	var req historyFilesDeleteRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}

	const turnOffFirst = "the on-disk event history is on -- turn history off first, then delete its files"
	if s.HistoryControl.HistorySettings().Enabled {
		// Before the password, so a request that could not succeed
		// anyway does not spend one of the caller's re-check attempts.
		writeProblem(w, http.StatusConflict, turnOffFirst)
		return
	}

	if !s.recheckPassword(w, r, user, req.Password, "incorrect password") {
		return
	}

	s.historyFilesMu.Lock()
	defer s.historyFilesMu.Unlock()

	// Read here rather than taken from the check above: another delete may
	// have finished while the password was being checked.
	before := s.HistoryControl.HistorySettings().Held
	if err := s.HistoryControl.DeleteHistoryFiles(); err != nil {
		if errors.Is(err, ErrHistoryOn) {
			writeProblem(w, http.StatusConflict, turnOffFirst)
			return
		}
		settingsLog.Error(fmt.Sprintf("deleting the on-disk event history failed: %v", err))
		if detail, changed := describePartialDelete(before, s.HistoryControl.HistorySettings().Held); changed {
			s.Audit.Record(auditActor(r), "history.delete", "history", detail)
		}
		writeProblem(w, http.StatusInternalServerError, "the on-disk event history files could not all be deleted -- see the server log")
		return
	}

	detail := describeHeld(before)
	s.Audit.Record(auditActor(r), "history.delete", "history", detail)
	settingsLog.Info("on-disk event history files deleted: " + detail)

	writeJSON(w, http.StatusOK, withBounds(s.HistoryControl.HistorySettings()))
}

// describeHeld is history.delete's audit detail: what was on disk when
// the delete was asked for, "3 days, 12345 bytes, 2026-09-01–2026-09-03".
func describeHeld(h *HistoryHeld) string {
	if h == nil {
		return "0 days, 0 bytes"
	}
	return fmt.Sprintf("%d days, %d bytes, %s–%s", h.Days, h.Bytes, h.Oldest, h.Newest)
}

// describePartialDelete is history.delete's audit detail for a delete that
// failed, and whether it changed anything worth recording. Held is null
// both for "nothing" and for "could not be read"; after a failed delete of
// days that were known, it is the second.
func describePartialDelete(before, after *HistoryHeld) (detail string, changed bool) {
	switch {
	case before == nil && after == nil:
		return "", false
	case before == nil:
		// History is off, so no file appeared meanwhile: the first read
		// failed, and whether anything went cannot be known.
		return "what was held could not be read; not all deleted, still on disk: " + describeHeld(after), true
	case after == nil:
		return describeHeld(before) + "; not all deleted, what is left could not be read", true
	case *before == *after:
		return "", false
	default:
		return describeHeld(before) + "; not all deleted, still on disk: " + describeHeld(after), true
	}
}

// describeHistory is one half of the audit trail's "from what to what".
// It names the setting, not the window held, because that is what the
// operator changed -- what is on disk afterwards is a consequence, and
// is reported separately on the screen they are looking at.
func describeHistory(h HistorySettings) string {
	if !h.Enabled {
		return "off"
	}
	return fmt.Sprintf("on, %d days, %s", h.Days, config.ByteSize(h.MaxBytes))
}
