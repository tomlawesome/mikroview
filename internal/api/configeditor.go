// SPDX-License-Identifier: AGPL-3.0-only

package api

// The config editor's HTTP surface (#1347). internal/config holds the
// text work -- masking, validating, Carry forward, the header -- and
// internal/configsnap the snapshots; this file is the "who and when":
// admins only, the password again to open, and a fifteen-minute unlock,
// held per session, that Show-secrets, Download and reading a snapshot
// back all need.
//
// MikroView never writes the config file. Everything here reads it or
// hands the admin a download; the operator puts the file on their host.

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/configsnap"
)

// editorUnlockWindow is how long the password typed to open the editor
// covers Show-secrets, Download and reading a snapshot back (owner,
// #1347). Fixed from the moment of unlocking, not renewed by use: the
// owner's rule is "downloading needs the password again if the sign-in
// was more than 15 minutes ago".
const editorUnlockWindow = 15 * time.Minute

// editorStateIdle is how long an editor session's remembered secret
// values outlive their last use, so a signed-out session's entry does
// not sit in memory until the process restarts.
const editorStateIdle = 12 * time.Hour

// editorTextsKept is how many masked texts' values a session keeps, the
// most recently used ones.
const editorTextsKept = 64

// editorMaxBodyBytes bounds a request carrying a config text: the
// largest text a snapshot may hold, plus room for JSON escaping. Larger
// than maxJSONBodyBytes on purpose -- the example config alone is half
// that -- and only reachable by an admin session.
const editorMaxBodyBytes = 2*configsnap.MaxTextBytes + 64*1024

// ConfigEditor is what the editor needs from main.go.
type ConfigEditor struct {
	// Path is the config file MikroView read at start-up, empty when it
	// started on defaults with no file.
	Path string
	// StartupText is that file's bytes as they were at start-up, to tell
	// the admin when the file on disk has changed since.
	StartupText []byte
	// RunningVersion is this build's release for the header and the
	// download's name: "0.6.1" for a release, "0.6.1-dev.abc1234" for
	// anything else. No leading "v".
	RunningVersion string
	// Snapshots is the snapshot store, nil when there is none --
	// SnapshotsUnavailable then says why, in words for the admin.
	Snapshots            *configsnap.Store
	SnapshotsUnavailable string
}

// editorSession is one browser session's editor state.
type editorSession struct {
	// unlockedAt is when this session last typed the password to open
	// the editor; zero when it never has.
	unlockedAt time.Time
	// texts is the secrets of each text masked for this session -- an
	// open, a snapshot read back, one typed in the clear and carried
	// forward -- least recently used first. Each maps a placeholder's REF
	// to the value it stands for, exactly as written in the file it came
	// from. Entries are added and dropped, never changed, so a placeholder
	// means the same value for as long as it means one.
	//
	// Kept past the unlock window, because validate and Carry forward need
	// them and do not need the unlock, and the process holds the running
	// config's secrets anyway; the window guards reading the values out
	// (Show, Download, a snapshot), not holding them, and neither validate
	// nor Carry forward ever returns one.
	texts    []map[string]string
	lastUsed time.Time
}

// editorState is every session's editor state, by session id.
type editorState struct {
	mu       sync.Mutex
	sessions map[string]*editorSession
}

// session returns sessionID's state, created when missing, pruning
// entries idle past editorStateIdle on the way.
func (e *editorState) session(sessionID string, now time.Time) *editorSession {
	if e.sessions == nil {
		e.sessions = map[string]*editorSession{}
	}
	for id, st := range e.sessions {
		if now.Sub(st.lastUsed) > editorStateIdle {
			delete(e.sessions, id)
		}
	}
	st, ok := e.sessions[sessionID]
	if !ok {
		st = &editorSession{}
		e.sessions[sessionID] = st
	}
	st.lastUsed = now
	return st
}

// keep adds the values of a newly masked text, dropping the least
// recently used beyond editorTextsKept.
func (st *editorSession) keep(values map[string]string) {
	if len(values) == 0 {
		return
	}
	st.texts = append(st.texts, values)
	if over := len(st.texts) - editorTextsKept; over > 0 {
		st.texts = slices.Delete(st.texts, 0, over)
	}
}

// use marks every text that one of refs came from as just used.
func (st *editorSession) use(refs []string) {
	var idle, used []map[string]string
	for _, values := range st.texts {
		if slices.ContainsFunc(refs, func(ref string) bool { _, ok := values[ref]; return ok }) {
			used = append(used, values)
		} else {
			idle = append(idle, values)
		}
	}
	st.texts = append(idle, used...)
}

// editorValues returns every secret value the caller's session holds, by
// REF, for a request about text.
func (s *Server) editorValues(r *http.Request, text string) map[string]string {
	id := s.requestSessionID(r)
	s.editor.mu.Lock()
	defer s.editor.mu.Unlock()
	out := map[string]string{}
	if id == "" {
		return out
	}
	st := s.editor.session(id, time.Now())
	st.use(config.SecretRefs(text))
	for _, values := range st.texts {
		for ref, v := range values {
			out[ref] = v
		}
	}
	return out
}

// rememberEditorValues keeps the values of a text just masked for the
// caller's session, beside the ones it already holds.
func (s *Server) rememberEditorValues(r *http.Request, values map[string]string) {
	id := s.requestSessionID(r)
	if id == "" {
		return
	}
	s.editor.mu.Lock()
	defer s.editor.mu.Unlock()
	s.editor.session(id, time.Now()).keep(values)
}

// editorUnlocked reports whether the caller's session opened the editor
// with its password within the last editorUnlockWindow.
func (s *Server) editorUnlocked(r *http.Request, now time.Time) bool {
	id := s.requestSessionID(r)
	if id == "" {
		return false
	}
	s.editor.mu.Lock()
	defer s.editor.mu.Unlock()
	st := s.editor.session(id, now)
	return !st.unlockedAt.IsZero() && now.Sub(st.unlockedAt) <= editorUnlockWindow
}

// reauthHeader names the response header that tells the frontend an
// unlock has lapsed, the way gauntlet's door uses X-Auth-Gate. The body
// is a problem document like every other error (#1502).
const reauthHeader = "X-Config-Reauth"

// writeReauth is the refusal every unlock-gated route gives once the
// window has lapsed: 401 with the X-Config-Reauth header, the frontend's
// cue to ask for the password again rather than to sign the admin out.
func writeReauth(w http.ResponseWriter) {
	w.Header().Set(reauthHeader, "required")
	writeProblem(w, http.StatusUnauthorized, "the config editor's unlock has lapsed -- enter your password again")
}

func writeEditorError(w http.ResponseWriter, status int, msg string) {
	writeProblem(w, status, msg)
}

// editorGate is the check every editor route starts with: an admin
// caller, and an editor this server was built with. It writes the
// refusal and reports false, so a caller's only job is to stop.
func (s *Server) editorGate(w http.ResponseWriter, r *http.Request) bool {
	if !requireAdmin(w, r) {
		return false
	}
	if s.ConfigEditor == nil {
		writeEditorError(w, http.StatusServiceUnavailable, "the config editor is not available on this server")
		return false
	}
	return true
}

type editorOpenRequest struct {
	Password string `json:"password"`
}

// editorOpenResponse is POST /api/config/editor/open's answer. Text is
// masked: each secret value is a <<secret:key@id>> placeholder, or the
// whole text is one <<secret:file@id>> when the secrets could not be
// told apart.
//
//apitype:export ConfigEditorOpen
type editorOpenResponse struct {
	Text              string `json:"text"`
	Path              string `json:"path"`
	ChangedSinceStart bool   `json:"changedSinceStart"`
	// Header is null for a file written before headers existed (before
	// v0.7).
	Header *config.Header `json:"header"`
	// SchemaGuess is the schema guessed from the keys a headerless file
	// uses.
	SchemaGuess    int    `json:"schemaGuess"`
	RunningVersion string `json:"runningVersion"`
	RunningSchema  int    `json:"runningSchema"`
}

// handleConfigEditorOpen checks the caller's password again, unlocks the
// editor for this session for editorUnlockWindow, and returns the
// running config's text with its secrets masked, or hidden as a whole when
// they cannot be told apart from the rest (config.MaskSecrets).
//
// The text is re-read from the path MikroView started with, not served
// from memory, so what the admin edits is the file as it is now; if that
// differs from what was read at start-up, changedSinceStart says so --
// the running process is still on the old one until a restart.
//
// The password is re-checked (recheckPassword), in gauntlet's per-account
// re-check budget: a guess at a live credential by a caller who already
// holds a session, which is exactly where a stolen cookie puts an
// attacker.
func (s *Server) handleConfigEditorOpen(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	user := userFromContext(r)
	var req editorOpenRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}

	now := time.Now()
	if !s.recheckPassword(w, r, user, req.Password, "incorrect password") {
		return
	}

	ed := s.ConfigEditor
	var raw []byte
	if ed.Path != "" {
		// #nosec G304 -- this deployment's own config path, fixed at
		// start-up by main.go; never taken from the request.
		b, err := os.ReadFile(ed.Path)
		if err != nil {
			writeEditorError(w, http.StatusInternalServerError, fmt.Sprintf("reading %s: %v", ed.Path, err))
			return
		}
		raw = b
	}
	text := string(raw)
	masked, values := config.MaskSecrets(text)

	sessionID := s.requestSessionID(r)
	s.editor.mu.Lock()
	st := s.editor.session(sessionID, now)
	st.unlockedAt = now
	st.keep(values)
	s.editor.mu.Unlock()

	resp := editorOpenResponse{
		Text:              masked,
		Path:              ed.Path,
		ChangedSinceStart: !bytes.Equal(raw, ed.StartupText),
		SchemaGuess:       config.GuessSchema(text),
		RunningVersion:    ed.RunningVersion,
		RunningSchema:     config.CurrentSchema,
	}
	if h, ok := config.ParseHeader(text); ok {
		resp.Header = &h
	}
	s.Audit.Record(user.Username, "config.editor.open", ed.Path, "opened the config editor; unlocked for 15 minutes")
	writeJSON(w, http.StatusOK, resp)
}

// editorSummaryResponse is GET /api/config/editor/summary's answer: the
// same file facts as editorOpenResponse, minus the text, plus the
// snapshot count.
//
//apitype:export ConfigEditorSummary
type editorSummaryResponse struct {
	Path              string         `json:"path"`
	Header            *config.Header `json:"header"`
	SchemaGuess       int            `json:"schemaGuess"`
	RunningVersion    string         `json:"runningVersion"`
	RunningSchema     int            `json:"runningSchema"`
	SnapshotCount     int            `json:"snapshotCount"`
	ChangedSinceStart bool           `json:"changedSinceStart"`
}

// handleConfigEditorSummary is what the Engine Room's Config card shows
// before the editor is opened: which file, which schema and release it
// says it is for, how many snapshots are kept. No password and no
// unlock, because nothing in it is secret -- the file's text is not
// sent, only facts about it. It reads the file as it is on disk now; an
// unreadable file reports its header as null and changedSinceStart true.
func (s *Server) handleConfigEditorSummary(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	ed := s.ConfigEditor
	var raw []byte
	readable := true
	if ed.Path != "" {
		// #nosec G304 -- this deployment's own config path, fixed at
		// start-up by main.go; never taken from the request.
		b, err := os.ReadFile(ed.Path)
		if err != nil {
			readable = false
		}
		raw = b
	}
	text := string(raw)
	resp := editorSummaryResponse{
		Path:              ed.Path,
		SchemaGuess:       config.GuessSchema(text),
		RunningVersion:    ed.RunningVersion,
		RunningSchema:     config.CurrentSchema,
		ChangedSinceStart: !readable || !bytes.Equal(raw, ed.StartupText),
	}
	if h, ok := config.ParseHeader(text); ok {
		resp.Header = &h
	}
	if ed.Snapshots != nil {
		resp.SnapshotCount = ed.Snapshots.Count()
	}
	writeJSON(w, http.StatusOK, resp)
}

type editorTextRequest struct {
	Text string `json:"text"`
}

// handleConfigValidate runs the text through the same checks start-up
// would (config.ValidateMasked), each problem placed on its line. It
// remembers nothing: a secret being typed is not one to put back later.
func (s *Server) handleConfigValidate(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	var req editorTextRequest
	if !decodeJSONBodyMax(w, r, &req, editorMaxBodyBytes) {
		return
	}
	problems := config.ValidateMasked(req.Text, s.editorValues(r, req.Text))
	writeJSON(w, http.StatusOK, configValidateResponse{Problems: problems})
}

// configValidateResponse is POST /api/config/validate's answer.
//
//apitype:export ConfigValidateResult
type configValidateResponse struct {
	Problems []config.TextProblem `json:"problems"`
}

//apitype:export ConfigCarryForwardResult
type carryForwardResponse struct {
	Text     string               `json:"text"`
	Changes  []config.Change      `json:"changes"`
	Problems []config.TextProblem `json:"problems"`
}

// handleConfigCarryForward rewrites the text for this build
// (config.CarryForwardMasked) and, before handing the rewrite back, snapshots
// the text as it was -- labelled with the version it was for -- so the
// file before the rewrite can always be had again (#1347, answer 3).
//
// The snapshot is skipped when the rewrite changes nothing, and when the
// newest before-carry-forward snapshot already holds this exact text:
// pressing Carry forward twice must not push five manual snapshots out.
// A snapshot that cannot be taken (no retention key, or a secret with no
// value) does not stop the rewrite -- nothing is written to the host
// either way -- but is listed among the changes so the admin knows.
func (s *Server) handleConfigCarryForward(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	user := userFromContext(r)
	var req editorTextRequest
	if !decodeJSONBodyMax(w, r, &req, editorMaxBodyBytes) {
		return
	}
	values := s.editorValues(r, req.Text)
	carried := config.CarryForwardMasked(req.Text, s.ConfigEditor.RunningVersion, values)
	changes := carried.Changes
	if changes == nil {
		changes = []config.Change{}
	}
	if carried.Rewritten {
		if note := s.snapshotBeforeCarryForward(user.Username, config.UnmaskSecrets(req.Text, values)); note != "" {
			changes = append(changes, config.Change{Kind: "snapshot", Note: note})
		}
	}
	s.rememberEditorValues(r, carried.Typed)
	writeJSON(w, http.StatusOK, carryForwardResponse{Text: carried.Text, Changes: changes, Problems: carried.Problems})
}

// snapshotBeforeCarryForward keeps text as a before-carry-forward
// snapshot and returns a line for the changes list, "" when a snapshot
// was not needed.
func (s *Server) snapshotBeforeCarryForward(by, text string) string {
	store := s.ConfigEditor.Snapshots
	if store == nil {
		return "no snapshot of the text as it was: " + s.ConfigEditor.SnapshotsUnavailable
	}
	if keys := config.SecretPlaceholders(text); len(keys) > 0 {
		return "no snapshot of the text as it was: it still holds masked secrets with no value to put back (" + strings.Join(keys, ", ") + ") -- open the editor again first"
	}
	if newest, ok := store.Newest(); ok && newest.Reason == configsnap.ReasonBeforeCarryForward && newest.Text == text {
		return ""
	}
	meta, err := store.Add(snapshotOf(text, by, configsnap.ReasonBeforeCarryForward, ""))
	if err != nil {
		return "no snapshot of the text as it was: " + err.Error()
	}
	s.Audit.Record(by, "config.snapshot", meta.ID, "before carry forward")
	return fmt.Sprintf("saved the text as it was, before this rewrite, as a snapshot (%s)", meta.TakenAt.Format(time.RFC3339))
}

// snapshotOf labels text with the schema and release it was for.
func snapshotOf(text, by, reason, note string) configsnap.Snapshot {
	snap := configsnap.Snapshot{Text: text}
	snap.By, snap.Reason, snap.Note = by, reason, note
	if h, ok := config.ParseHeader(text); ok {
		snap.Schema, snap.Version = h.Schema, h.WrittenBy
	} else {
		snap.Schema = config.GuessSchema(text)
	}
	return snap
}

// handleConfigDownload hands back the text as the file to put on the
// host: secrets put back, the header written for this build, named
// config.v<running>.yaml so it sits beside the previous file rather
// than over it.
func (s *Server) handleConfigDownload(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	user := userFromContext(r)
	var req editorTextRequest
	if !decodeJSONBodyMax(w, r, &req, editorMaxBodyBytes) {
		return
	}
	if !s.editorUnlocked(r, time.Now()) {
		writeReauth(w)
		return
	}
	text := config.UnmaskSecrets(req.Text, s.editorValues(r, req.Text))
	if keys := config.SecretPlaceholders(text); len(keys) > 0 {
		writeEditorError(w, http.StatusBadRequest, "the text still holds masked secrets with no value to put back ("+strings.Join(keys, ", ")+") -- type them in, or open the editor again")
		return
	}
	file := config.StampHeader(text, s.ConfigEditor.RunningVersion)
	name := "config.v" + s.ConfigEditor.RunningVersion + ".yaml"

	s.Audit.Record(user.Username, "config.download", name, "downloaded a config file from the editor")
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(file))
}

// handleConfigEditorReveal returns the real value behind every
// placeholder the caller's session holds, by REF, within the unlock window.
// Each value is exactly as written in the file, quotes included, so
// putting it in place of its placeholder gives back the original text.
func (s *Server) handleConfigEditorReveal(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	if !s.editorUnlocked(r, time.Now()) {
		writeReauth(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"secrets": s.editorValues(r, "")})
}

// snapshotView is one snapshot's metadata as the API gives it -- the
// field names the web side was built against, which differ from the
// store's own: when rather than takenAt, why rather than reason, and a
// note that is null rather than "" when there is none.
//
//apitype:export ConfigSnapshotSummary
type snapshotView struct {
	ID     string    `json:"id"`
	When   time.Time `json:"when"`
	By     string    `json:"by"`
	Schema int       `json:"schema"`
	// Version is the release its header named it for, "" for a
	// headerless snapshot.
	Version string `json:"version"`
	// Why is configsnap.ReasonManual or ReasonBeforeCarryForward.
	Why  string  `json:"why"`
	Note *string `json:"note"`
}

func viewOf(m configsnap.Meta) snapshotView {
	v := snapshotView{ID: m.ID, When: m.TakenAt, By: m.By, Schema: m.Schema, Version: m.Version, Why: m.Reason}
	if m.Note != "" {
		note := m.Note
		v.Note = &note
	}
	return v
}

// snapshotsListResponse is GET /api/config/snapshots' envelope: the list
// plus how many of them MikroView keeps.
//
//apitype:export ConfigSnapshotsList
type snapshotsListResponse struct {
	// Available is false when this server keeps no snapshots, with
	// Reason saying why in words for the admin (null when available).
	Available bool           `json:"available"`
	Reason    *string        `json:"reason"`
	Keep      int            `json:"keep"`
	Snapshots []snapshotView `json:"snapshots"`
}

// handleConfigSnapshotsList lists the snapshots, newest first, without
// their text.
func (s *Server) handleConfigSnapshotsList(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	resp := snapshotsListResponse{Keep: configsnap.Keep, Snapshots: []snapshotView{}}
	if store := s.ConfigEditor.Snapshots; store != nil {
		resp.Available = true
		for _, m := range store.List() {
			resp.Snapshots = append(resp.Snapshots, viewOf(m))
		}
	} else {
		reason := s.ConfigEditor.SnapshotsUnavailable
		resp.Reason = &reason
	}
	writeJSON(w, http.StatusOK, resp)
}

type snapshotCreateRequest struct {
	Text string `json:"text"`
	Note string `json:"note"`
}

// snapshotStore is the store, or writes the refusal and returns nil.
func (s *Server) snapshotStore(w http.ResponseWriter) *configsnap.Store {
	if s.ConfigEditor.Snapshots == nil {
		writeEditorError(w, http.StatusServiceUnavailable, "config snapshots are unavailable: "+s.ConfigEditor.SnapshotsUnavailable)
		return nil
	}
	return s.ConfigEditor.Snapshots
}

// handleConfigSnapshotCreate keeps the editor's text as a manual
// snapshot, secrets put back so the snapshot is a whole, usable file.
func (s *Server) handleConfigSnapshotCreate(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	user := userFromContext(r)
	var req snapshotCreateRequest
	if !decodeJSONBodyMax(w, r, &req, editorMaxBodyBytes) {
		return
	}
	store := s.snapshotStore(w)
	if store == nil {
		return
	}
	text := config.UnmaskSecrets(req.Text, s.editorValues(r, req.Text))
	if keys := config.SecretPlaceholders(text); len(keys) > 0 {
		writeEditorError(w, http.StatusBadRequest, "the text still holds masked secrets with no value to put back ("+strings.Join(keys, ", ")+") -- open the editor again first")
		return
	}
	meta, err := store.Add(snapshotOf(text, user.Username, configsnap.ReasonManual, strings.TrimSpace(req.Note)))
	if errors.Is(err, configsnap.ErrTooLarge) {
		writeEditorError(w, http.StatusRequestEntityTooLarge, err.Error())
		return
	}
	if err != nil {
		writeEditorError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.Audit.Record(user.Username, "config.snapshot", meta.ID, "manual")
	writeJSON(w, http.StatusCreated, viewOf(meta))
}

// snapshotGetResponse is GET /api/config/snapshots/{id}: the summary
// plus the text itself.
//
//apitype:export ConfigSnapshot
type snapshotGetResponse struct {
	snapshotView
	Text string `json:"text"`
}

// handleConfigSnapshotGet returns one snapshot, its secrets masked the
// way the editor's own text is. Within the unlock window only: a
// snapshot is a whole config file, secrets and all, and this is how it
// is downloaded or loaded into the editor. Its placeholders are its own:
// the ones in the editor's text keep the values they had (see
// editorSession.texts).
func (s *Server) handleConfigSnapshotGet(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	store := s.snapshotStore(w)
	if store == nil {
		return
	}
	snap, err := store.Get(r.PathValue("id"))
	if err != nil {
		writeEditorError(w, http.StatusNotFound, "no such snapshot")
		return
	}
	if !s.editorUnlocked(r, time.Now()) {
		writeReauth(w)
		return
	}
	masked, values := config.MaskSecrets(snap.Text)
	s.rememberEditorValues(r, values)
	writeJSON(w, http.StatusOK, snapshotGetResponse{snapshotView: viewOf(snap.Meta), Text: masked})
}

// handleConfigSnapshotDelete removes one snapshot.
func (s *Server) handleConfigSnapshotDelete(w http.ResponseWriter, r *http.Request) {
	if !s.editorGate(w, r) {
		return
	}
	user := userFromContext(r)
	store := s.snapshotStore(w)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if err := store.Delete(id); errors.Is(err, configsnap.ErrNotFound) {
		writeEditorError(w, http.StatusNotFound, "no such snapshot")
		return
	} else if err != nil {
		writeEditorError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.Audit.Record(user.Username, "config.snapshot.delete", id, "")
	w.WriteHeader(http.StatusNoContent)
}

// configEditorRoutes is the editor's route table, shared by the normal
// server and setup-only mode (setuponly.go) so the two can never serve
// different editors.
func (s *Server) configEditorRoutes() []route {
	return []route{
		{http.MethodPost, "/api/config/editor/open", s.handleConfigEditorOpen},
		{http.MethodGet, "/api/config/editor/summary", s.handleConfigEditorSummary},
		{http.MethodGet, "/api/config/editor/reveal", s.handleConfigEditorReveal},
		{http.MethodPost, "/api/config/validate", s.handleConfigValidate},
		{http.MethodPost, "/api/config/carry-forward", s.handleConfigCarryForward},
		{http.MethodPost, "/api/config/download", s.handleConfigDownload},
		{http.MethodGet, "/api/config/snapshots", s.handleConfigSnapshotsList},
		{http.MethodPost, "/api/config/snapshots", s.handleConfigSnapshotCreate},
		{http.MethodGet, "/api/config/snapshots/{id}", s.handleConfigSnapshotGet},
		{http.MethodDelete, "/api/config/snapshots/{id}", s.handleConfigSnapshotDelete},
	}
}
