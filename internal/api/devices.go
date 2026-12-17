// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/device"
)

// deviceCreateRequest is POST /api/devices' body: a name and nothing
// else, since this route exists for a router that only ever sends logs
// -- it has no address to declare (that is exactly what enrolment is
// for) and no ingest token to auto-discover it through.
type deviceCreateRequest struct {
	Name string `json:"name"`
}

// handleDeviceCreate declares a device by name alone (issue #1281): the
// admin path for a syslog-only router, ready to be enrolled next via
// POST /api/devices/{id}/enrolment. Admin-only, like every other
// device-identity write in this file.
func (s *Server) handleDeviceCreate(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var req deviceCreateRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}
	name := strings.TrimSpace(req.Name)
	// Validated the same way the setup wizard's own device-name field
	// already is (validSetupDevice, setupcommands.go): this id ends up
	// bare inside routeros.BackupScript's user=/dst-path= placements and
	// the enrolment line's device-scoped bookkeeping the same way that
	// field's values do, so it gets the same charset gate rather than a
	// second one that could drift from it.
	if name == "" || !validSetupDevice(name) {
		writeProblem(w, http.StatusBadRequest, "name must be 1 to 64 characters from letters, digits, '.', '_' and '-'")
		return
	}
	if s.Devices == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the device registry is not available")
		return
	}
	info, err := s.Devices.Create(name, name, time.Now())
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, device.ErrDeviceExists) {
			status = http.StatusConflict
		}
		writeProblem(w, status, deviceErrorText(err))
		return
	}
	s.Audit.Record(auditActor(r), "device.created", info.ID, "")
	writeJSON(w, http.StatusCreated, info)
}

// deviceErrorText is what a device registry error says to the caller.
// A failed save (device.ErrPersistFailed, #1303) wraps the backend's
// own error, which names the store's path; the browser gets only the
// outer "nothing was changed" sentence, and the path stays in the log.
// Every other registry error names a rule about the requested id and
// is echoed as-is.
func deviceErrorText(err error) string {
	if errors.Is(err, device.ErrPersistFailed) {
		return device.ErrPersistFailed.Error()
	}
	return err.Error()
}

// handleDeviceDelete removes a device this registry itself created --
// Create or a pushing ingest token, never a config.yaml declaration,
// which device.Registry.Delete refuses with ErrDeviceConfigured since
// it would simply reappear on the next boot. Clears the device's
// enrolled address and any pending enrolment token along with it
// (issue #1281's "deleting a device clears its address").
//
// This is also the setup wizard ledger's "forget <name> on MikroView"
// act (#1385, DESIGN.md's "✓ · Where setup stands"): the same endpoint,
// not a second one, because forgetting a router is exactly this delete
// with nothing left half-done. Registry.Delete above already accounts
// for two of the three things the ledger promises to forget -- the
// record itself and the pending enrolment token -- but it does not
// reach into the token store, where a persistent ingest
// bearer token (POST /api/tokens, gauntlet.TokenKindIngest, minted for the
// push and backup scripts to authenticate with) lives in a separate
// store keyed by its own id, not the device's. Left alone, that token
// would keep authenticating pushes for a router this registry no
// longer has any record of -- Authenticate checks only the token's own
// kind, hash and revoked flag, never whether its device still exists.
// So this revokes every ingest token scoped to id as part of the same
// delete, and the one device.removed audit line below names whichever
// of the three this call sets out to forget (a device.remove_incomplete
// line follows only when a token's revoke fails).
// deviceRemovedTokenKeptLead opens handleDeviceDelete's 500 for a router
// forgotten whose token could not be revoked. The front end tells that
// half-success from a refusal by these words (frontend/src/lib/fleet.ts,
// deleteHalfSucceeded), and a test holds the two copies together.
const deviceRemovedTokenKeptLead = "The router is forgotten, but its token could not be revoked"

func (s *Server) handleDeviceDelete(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.Devices == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the device registry is not available")
		return
	}
	id := r.PathValue("id")
	if err := s.Devices.Delete(id); err != nil {
		status := http.StatusInternalServerError
		switch {
		case errors.Is(err, device.ErrDeviceNotFound):
			status = http.StatusNotFound
		case errors.Is(err, device.ErrDeviceConfigured):
			status = http.StatusBadRequest
		}
		// err.Error() is safe to echo in both cases above: it names only
		// a rule about the requested id (not found, declared in
		// config.yaml), never anything about other devices.
		writeProblem(w, status, deviceErrorText(err))
		return
	}
	// Revoked after the delete, not before: a refused delete (a
	// config.yaml device, an unknown id) must leave its tokens alone.
	//
	// The audit line goes in before the revoke loop (#1547 A1-R3): the
	// orphan-token sweep (orphantokens.go) revokes a dead router's
	// leftover token only once a device.removed line exists for it, so a
	// crash part-way through the loop must not leave the router gone
	// with no line. Its detail is therefore what this removal sets out
	// to forget, decided before any revoke runs, not an outcome.
	var ingest []*gauntlet.Token
	if s.Tokens != nil {
		for _, tok := range s.Tokens.ByKind(gauntlet.TokenKindIngest) {
			if tok.Device == id {
				ingest = append(ingest, tok)
			}
		}
	}
	detail := "its enrolment and its record"
	if len(ingest) > 0 {
		detail = "its token, its enrolment and its record"
	}
	s.Audit.Record(auditActor(r), "device.removed", id, detail)
	// A revoke that cannot be saved is said out loud rather than
	// swallowed -- the token would still open pushes and SFTP backups
	// for this name, and a 204 would tell the operator it had not. The
	// line above named the token as something this removal forgets, so
	// a device.remove_incomplete line corrects it rather than leave that
	// standing. orphantokens.go's restart sweep retries the revoke.
	failedTokens := 0
	for _, tok := range ingest {
		if err := s.Tokens.Revoke(tok.ID); err != nil {
			failedTokens++
		}
	}
	if failedTokens > 0 {
		s.Audit.Record(auditActor(r), "device.remove_incomplete", id, "its token was not revoked and still works")
		writeProblem(w, http.StatusInternalServerError, deviceRemovedTokenKeptLead+" and still works. Revoke it under Settings, keys.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deviceEnrolmentResponse is POST /api/devices/{id}/enrolment's 201
// body: the raw token, shown exactly once -- the registry keeps only
// its hash from this point on (device.Registry.MintEnrolment) -- and
// when it expires.
//
//apitype:export EnrolmentToken
type deviceEnrolmentResponse struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// deviceEnrolmentRequest is POST /api/devices/{id}/enrolment's body:
// the admin's own password, re-proving at the moment of minting that
// they are who the session says they are (issue #1291).
type deviceEnrolmentRequest struct {
	Password string `json:"password"`
	// ExpectedAddress is the one source address this token may be
	// redeemed from (issue #1291). The enrolment window binds to it, so
	// the syslog port opens to that address alone rather than to every
	// unknown address on the network for the life of the token.
	ExpectedAddress string `json:"expectedAddress"`
}

// handleDeviceEnrolmentCreate mints a fresh enrolment token for device,
// replacing any pending one -- this is also the wizard's "Reroll"
// affordance, since minting again is exactly a reroll. Admin-only: an
// enrolment token is a bearer credential for attributing syslog traffic
// to a device, the same tier every other token-issuing endpoint in this
// API holds to (gauntlet's POST /api/tokens).
func (s *Server) handleDeviceEnrolmentCreate(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.Devices == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the device registry is not available")
		return
	}
	now := time.Now()
	// Holding an admin session is not enough to open this door (issue
	// #1291). This is the endpoint that mints the credential which, once
	// it arrives from a machine the holder controls, has an address
	// accepted as a log source -- so a stolen session cookie, a
	// cross-site request riding the admin's browser, or script injected
	// into a page they are viewing must not be sufficient on its own.
	// The admin re-proves who they are at the moment of minting.
	//
	// Reroll goes through this same endpoint, so it asks every time.
	// That is the feature working, not a snag to smooth over.
	user, ok := s.sessionUser(r, now)
	if !ok {
		writeUnauthorized(w, "sign in first")
		return
	}
	var req deviceEnrolmentRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}
	// An SSO-only admin has no local password to re-prove with, and
	// inventing a weaker check for them would defeat the point of having
	// one at all. Minting through a round trip back to the identity
	// provider is its own piece of work; until it ships they are told
	// plainly rather than quietly let through, with the 409 gauntlet's
	// own password change gives the same situation.
	if !user.LocalPassword() {
		writeProblem(w, http.StatusConflict, "this account signs in through your identity provider, and minting an ingest token needs a password re-check that does not exist for it yet; declare this router in config.yaml instead")
		return
	}
	// Counted in gauntlet's per-account password re-check budget (see
	// recheckPassword): the password is a credential and this is a guess
	// at it, so verifying one without counting the attempt is a
	// brute-force oracle that happens to need a session -- and a session
	// is exactly what an attacker who has stolen a cookie already has.
	// gauntlet's own password change spends the same budget.
	if !s.recheckPassword(w, r, user, req.Password, "password is incorrect") {
		return
	}

	id := r.PathValue("id")
	token, expiresAt, err := s.Devices.MintEnrolment(id, strings.TrimSpace(req.ExpectedAddress), now)
	if err != nil {
		status := http.StatusInternalServerError
		switch {
		case errors.Is(err, device.ErrDeviceNotFound):
			status = http.StatusNotFound
		case errors.Is(err, device.ErrExpectedAddressRequired), errors.Is(err, device.ErrExpectedAddressInvalid):
			status = http.StatusBadRequest
		}
		// Safe to echo: each names only a rule about what the caller
		// just sent, never anything about another device.
		writeProblem(w, status, err.Error())
		return
	}
	s.Audit.Record(auditActor(r), "device.enrolment_minted", id, "")
	// The raw token is shown exactly once, in this response; the /api
	// wrapper (noStore) keeps every cache from holding a copy.
	writeJSON(w, http.StatusCreated, deviceEnrolmentResponse{Token: token, ExpiresAt: expiresAt})
}

// deviceEnrolmentRebindRequest is POST
// /api/devices/{id}/enrolment/address's body: the address to point the
// pending enrolment window at instead.
type deviceEnrolmentRebindRequest struct {
	Address string `json:"address"`
}

// handleDeviceEnrolmentRebind points a pending enrolment window at a
// different address without touching the token (issue #1291, ruling
// 23a) -- the wizard's one-click recovery when the operator named the
// wrong address before minting and their router was turned away at
// accept.
//
// Admin-only and CSRF-gated like its neighbours, but deliberately no
// password re-proof, unlike minting. Two reasons, either sufficient.
// Rebinding grants no acceptance: the window opens, and the token still
// has to arrive from that address before anything is accepted. And
// device.Registry.RebindEnrolment only accepts an address already in
// the refused-senders list, so this can point the window at somewhere
// that already reached the listener on its own and nowhere else -- no
// reach a caller did not already have.
func (s *Server) handleDeviceEnrolmentRebind(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.Devices == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the device registry is not available")
		return
	}
	var req deviceEnrolmentRebindRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}
	id := r.PathValue("id")
	if err := s.Devices.RebindEnrolment(id, strings.TrimSpace(req.Address)); err != nil {
		status := http.StatusInternalServerError
		switch {
		case errors.Is(err, device.ErrDeviceNotFound),
			errors.Is(err, device.ErrNoPendingEnrolment),
			// A lapsed token is its own 404: there is no window left to
			// move, and the message says so rather than claiming there
			// never was one, because the way on is a fresh mint.
			errors.Is(err, device.ErrEnrolmentExpired):
			status = http.StatusNotFound
		case errors.Is(err, device.ErrNotRefused),
			errors.Is(err, device.ErrExpectedAddressRequired),
			errors.Is(err, device.ErrExpectedAddressInvalid):
			status = http.StatusBadRequest
		}
		// Safe to echo: each names only a rule about what the caller
		// asked for, never anything about another device.
		writeProblem(w, status, err.Error())
		return
	}
	s.Audit.Record(auditActor(r), "device.enrolment_rebound", id, "address="+strings.TrimSpace(req.Address))
	w.WriteHeader(http.StatusNoContent)
}

// handleDeviceEnrolmentDelete burns device's pending enrolment token,
// if it has one -- withdrawing an in-flight enrolment before it is
// redeemed. Admin-only, same tier as minting one.
func (s *Server) handleDeviceEnrolmentDelete(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if s.Devices == nil {
		writeProblem(w, http.StatusServiceUnavailable, "the device registry is not available")
		return
	}
	id := r.PathValue("id")
	if err := s.Devices.BurnEnrolment(id); err != nil {
		status := http.StatusInternalServerError
		switch {
		case errors.Is(err, device.ErrDeviceNotFound), errors.Is(err, device.ErrNoPendingEnrolment):
			status = http.StatusNotFound
		}
		writeProblem(w, status, err.Error())
		return
	}
	s.Audit.Record(auditActor(r), "device.enrolment_revoked", id, "")
	w.WriteHeader(http.StatusNoContent)
}

// handleDevicesRefused serves every syslog source address the listener
// gate has refused a line from (issue #1281): not yet a device's
// sourceIp/acceptedIp, and never carrying a valid enrolment marker
// either. In-memory, bounded to 256 addresses (device.Refused's own doc
// comment). Admin-only: unlike GET /api/devices, this names addresses
// that have never proven anything about themselves, which is closer to
// GET /api/audit's "who has been probing this instance" than to the
// fleet's own read.
// refusedView is device.Refused plus #1373's own-address note: when the
// address belongs to a router MikroView has already enrolled -- it
// appears in that router's own pushed /ip/address table -- the refused
// sender is not an unexplained stranger, it is that router's other
// address, still sending logs from a setup MikroView's own wizard has
// moved past (the owner's own case: a repointed built-in action kept
// sending from a src-address the wizard never uses).
//
//apitype:export RefusedSender
type refusedView struct {
	device.Refused
	Note string `json:"note,omitempty"`
}

func (s *Server) handleDevicesRefused(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var refused []device.Refused
	if s.Devices != nil {
		refused = s.Devices.Refused()
	}
	owners := s.refusedAddressOwners()
	views := make([]refusedView, 0, len(refused))
	for _, ref := range refused {
		v := refusedView{Refused: ref}
		if name, ok := owners[ref.Address]; ok {
			v.Note = fmt.Sprintf("this is %s's other address — a logging action is still sending from it", name)
		}
		views = append(views, v)
	}
	writeJSON(w, http.StatusOK, views)
}

// refusedAddressOwners maps every address in an enrolled router's own
// pushed /ip/address table to that router's display name (#1373): the
// evidence a refused sender's address is not a stranger's but an
// enrolled router's other interface.
func (s *Server) refusedAddressOwners() map[string]string {
	out := map[string]string{}
	if s.RouterState == nil || s.Devices == nil {
		return out
	}
	names := make(map[string]string)
	for _, info := range s.Devices.List() {
		names[info.ID] = info.Name
	}
	for _, id := range s.RouterState.Devices() {
		entries, _, ok := s.RouterState.IPAddresses(id)
		if !ok {
			continue
		}
		name := names[id]
		if name == "" {
			name = id
		}
		for _, e := range entries {
			host := e.Address
			if i := strings.IndexByte(host, '/'); i != -1 {
				host = host[:i]
			}
			if host != "" {
				out[host] = name
			}
		}
	}
	return out
}
