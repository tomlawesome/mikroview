// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/persist"
)

// handleFlagsList serves every known flag, active and cleared -- the
// frontend decides how much cleared history to keep showing (see
// docs/configuration.md) -- plus the last hour of newly-raised-episode
// counts by Type at 1-minute resolution (flags.Store.TimeSeries), for
// FlagsChart. Same shape convention as GET /api/stats's timeSeries
// field (internal/store/ring.go's Stats.TimeSeries) -- added alongside
// the existing flags array rather than as a new endpoint.
//
// Since #768 it also carries "baselinesWarming": whether any enabled
// detection is still warming, for the learning shelf's "why is
// mikroview silent" line. Additive and omitted when it cannot be
// answered -- see baselinesWarming below.
func (s *Server) handleFlagsList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, flagsResponse{
		Flags:            s.Flags.List(),
		TimeSeries:       s.Flags.TimeSeries(),
		BaselinesWarming: s.baselinesWarming(s.now()),
	})
}

// flagsResponse is GET /api/flags; see handleFlagsList.
//
//apitype:export FlagsResponse
type flagsResponse struct {
	Flags      []flags.Flag           `json:"flags"`
	TimeSeries []flags.FlagTimeBucket `json:"timeSeries"`
	// BaselinesWarming is absent when the server cannot say -- see
	// baselinesWarming.
	BaselinesWarming *bool `json:"baselinesWarming,omitempty"`
}

// baselinesWarming answers the learning shelf's one question (#768): is
// any enabled detection still holding an observed key below its history
// floor -- the state engine.Snapshot.ProvisionalFire fires in, and so
// the state in which the shelf's "a spike seen now appears here as a
// provisional flag" claim is true.
//
// It rides on GET /api/flags rather than being inferred from
// /api/definitions (the owner's decision on #768, 2026-09-02): the shelf
// is a flags surface, re-rendering on the flags poll, and two polls on
// different cadences feeding one component let it disagree with the
// flags beside it. Viewer-readable, because this route is (#653) --
// the same fact, on the surface that shows it.
//
// nil means "cannot say", and the field is then omitted from the
// response entirely rather than sent as false: with no live engine
// wired there is no warm-up state to report, and false would be a claim
// this server cannot make. Same silence-over-guess rule the definitions
// surface's own learning field follows (learningView's doc comment).
//
// The three exclusions are #642's ruling, amendment 2, unchanged --
// they were the frontend's anyBaselineWarming and are now this:
//   - a definition with no warm-up concept (Learning's own ok=false);
//   - a disabled detection, however warm its baseline;
//   - "no traffic seen yet" (Keys 0) -- nothing observed can be
//     provisional, so the shelf's claim would be false.
func (s *Server) baselinesWarming(now time.Time) *bool {
	if s.Learning == nil || s.Definitions == nil {
		return nil
	}
	warming := false
	for _, sd := range s.Definitions.List() {
		d := sd.Definition
		// An unavailable definition is preserved but never evaluated
		// (engine.StoredDefinition.Available), so it can warm nothing.
		if !sd.Available || !d.Enabled || d.Intent != engine.IntentDetection {
			continue
		}
		state, ok := s.Learning.Learning(d.ID, now)
		if !ok {
			continue
		}
		if state.Keys > state.Ready {
			warming = true
			break
		}
	}
	return &warming
}

// verdictRequest is POST /api/flags/{id}/verdict's body: one of the
// four bare verdict labels the owner ratified on #640 (2026-09-02) --
// "expected", "checked", "investigate" or "resolved" -- and, since
// #1232, the operator's optional note explaining it.
//
// The note is not #640's retired "clear with a note": that was a prompt
// after the decision, this is what was already written in the drawer
// before the verdict was clicked, and it is always optional.
type verdictRequest struct {
	Verdict flags.Verdict `json:"verdict"`
	Note    string        `json:"note"`
}

// noteRequest is PUT /api/flags/{id}/note's body: a replacement note
// for a flag that already carries a verdict (#1232's "we should be able
// to edit"). Empty is allowed and means "take what I wrote back" --
// the same state as never having written one.
type noteRequest struct {
	Note string `json:"note"`
}

// handleFlagsVerdict records an operator's judgement of one flag (#640).
// It is now the only way a single flag leaves the inbox: the plain clear
// and the admin-only "clear and never flag this again" are both gone, and
// an expected verdict records the sized expectation the second of those
// used to (see flags.Store.SetVerdict).
//
// User-tier for all four verdicts, per #640's ratified design, and not
// viewer (#653): a judgement changes what mikroview is showing, so a
// viewer may not make one. The suppression an expected verdict records
// is bounded by the firing the operator just looked at and reversible by
// undo, which is what makes it a user-tier action where the old
// unbounded exclude-forever was admin-only.
//
// Audit-logged, carrying the verdict as its detail. That is what keeps
// the record clear-permanent's admin gate used to guarantee: an
// expectation suppresses future detection for a (detector, target) pair,
// and "who decided this stopped being flagged" must stay answerable now
// that any user can decide it. A verdict that arrived with a note says
// so -- "checked, with note" -- and never carries the words themselves:
// the flag is the note's one home (#1232), so undoing the verdict can
// discard it without an audit entry being deleted or left quoting text
// that has gone.
//
// 400 for a body that doesn't parse or names anything other than the
// four recognised verdicts (flags.Verdict.Valid()), checked before the
// flag lookup so a malformed request never depends on the ID also being
// real. 404 for an id SetVerdict doesn't recognise. 200 with the
// updated flag otherwise -- verdict, verdictBy and verdictAt now set on
// it (verdictBy from auditActor(r), the same actor-resolution every
// other handler in this package uses).
func (s *Server) handleFlagsVerdict(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}
	// Through decodeJSONBody rather than json.NewDecoder(r.Body)
	// directly, since #1232 put free operator text in this body:
	// maxJSONBodyBytes is what bounds how much of it one request can
	// make this process hold.
	var req verdictRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}
	if !req.Verdict.Valid() {
		writeProblem(w, http.StatusBadRequest, fmt.Sprintf("unrecognised verdict %q", req.Verdict))
		return
	}

	id := r.PathValue("id")
	actor := auditActor(r)

	// One verdict at a time past this point: the watchlist half of an
	// expected verdict is a read-modify-write across two stores (this
	// flag's expectation, and the device's inverted entry), and two
	// verdicts on the same device interleaving would let one's promotion
	// land inside the other's withdrawal. Held for the whole in-memory
	// change, not per store call, because it is the compound operation
	// that has to be atomic -- the same reasoning definitionsEnabledScopeMu records for
	// its own pair of calls. Held through the durable save as well
	// (#1705, superseding #1637 A7-R1's release before it): each store
	// saves a whole snapshot, so a save that ran after the lock was
	// dropped could write another verdict's half-done change, out of that
	// verdict's order. A stalled disk now holds up every verdict for up
	// to the save deadline; that is the price of the order.
	//
	// hold is the holds on both stores (verdictHold); done, deferred,
	// lets them go on every path out of this handler, error or panic,
	// unless a failed first save has handed the second's on (#1705).
	var hold *verdictHold
	f, ok := func() (flags.Flag, bool) {
		s.verdictWatchlistMu.Lock()
		defer s.verdictWatchlistMu.Unlock()
		// Deferred after the Unlock, so it runs first: no other verdict
		// takes the lock while this one's hold is still on (#1705).
		defer func() { hold.done() }()

		prior, known := s.Flags.Get(id)
		if !known {
			writeProblem(w, http.StatusNotFound, "flag not found")
			return flags.Flag{}, false
		}
		touchedDefinitions := prior.Verdict == flags.VerdictExpected || req.Verdict == flags.VerdictExpected
		withdrawing := prior.Verdict == flags.VerdictExpected && req.Verdict != flags.VerdictExpected
		// The clear runs for every verdict, not just one touching both
		// stores: a flags-only verdict still flushes the flags store, and an
		// earlier verdict whose first save failed may still be holding it,
		// so without the clear this write would wait out the whole save
		// deadline (with verdictWatchlistMu held) and save nothing.
		// withdrawing is only ever true when the verdict touches both
		// stores, so it is already false for a flags-only verdict.
		if !s.verdictOrderClear(w, r, withdrawing) {
			return flags.Flag{}, false
		}
		if touchedDefinitions {
			hold = s.holdVerdictStores(withdrawing)
		}
		// Changing one's mind away from expected takes back the destinations
		// that verdict permitted, exactly as undoing it would -- the
		// watchlist counterpart of the expectation withdrawal SetVerdict
		// already does. Before the verdict changes, since the record lives on
		// the expectation the change may delete.
		if withdrawing {
			if !s.withdrawPermittedFor(w, id, actor) {
				return flags.Flag{}, false
			}
		}

		now := time.Now()
		f, ok := s.Flags.SetVerdict(id, req.Verdict, actor, req.Note, now)
		if !ok {
			writeProblem(w, http.StatusNotFound, "flag not found")
			return flags.Flag{}, false
		}
		if req.Verdict == flags.VerdictExpected {
			rec, wrote, err := s.permitFlagEvidence(f, actor, now)
			if err != nil {
				// The two land together or not at all, the same rule #640
				// applied to the clear and the expectation that justifies it:
				// a flag cleared as expected while the destinations it
				// declared normal never reached the watchlist would be a
				// judgement half-recorded, with nothing on screen saying
				// which half.
				s.Flags.UndoVerdict(id)
				writeProblem(w, http.StatusInternalServerError, "recording this flag's destinations on the watchlist failed, so the verdict was not kept: "+err.Error())
				return flags.Flag{}, false
			}
			if wrote {
				s.Flags.RecordPermitted(id, rec)
			}
		}
		flushAdminWrite(r, "flag.verdict", s.verdictStoresFlush(touchedDefinitions, withdrawing, hold))
		return f, true
	}()
	if !ok {
		return
	}
	detail := string(req.Verdict)
	if req.Note != "" {
		detail += ", with note"
	}
	s.Audit.Record(actor, "flag.verdict", id, detail)
	writeJSON(w, http.StatusOK, f)
}

// verdictStoresFlush is the flush a verdict or its undo hands
// flushAdminWrite: the flags store always, and the definitions store too
// when the verdict permitted destinations there or took them back
// (#1637 A7-F2). One flush, one deadline and at most one warning for
// the request, as flushAdminWrite expects.
//
// The order matters if power is lost between the two saves. Setting
// "expected" saves the flag first, so the record of what it permitted
// reaches disk before the permitted destinations do. Taking destinations
// back saves the definitions first, so the disk never holds permitted
// destinations whose flag no longer records them: nothing could then
// take them back (withdrawPermittedFor treats no record as done).
//
// Ordered writes (#1705). The handler runs this under
// verdictWatchlistMu, so no other verdict changes either store between
// the two saves, and it held both stores with holdVerdictStores before
// changing either, so neither background writer saves a change half
// made, nor the second store early. This lets the first store go and
// saves it, and only then lets the second go and saves it. If the first save fails, the second store
// stays held until the first store's writer has retried it successfully
// (verdictHold.afterSaveOf), and is not flushed here: the request
// answers as before, with the warning flushAdminWrite logs.
func (s *Server) verdictStoresFlush(definitions, withdrawing bool, hold *verdictHold) func(context.Context) error {
	return func(ctx context.Context) error {
		if !definitions {
			return s.Flags.Flush(ctx)
		}
		hold.releaseFirst()
		if withdrawing {
			if err := s.Definitions.Flush(ctx); err != nil {
				hold.afterSaveOf(s.Definitions.AfterNextSave)
				return err
			}
			hold.done()
			return s.Flags.Flush(ctx)
		}
		if err := s.Flags.Flush(ctx); err != nil {
			hold.afterSaveOf(s.Flags.AfterNextSave)
			return err
		}
		hold.done()
		return s.Definitions.Flush(ctx)
	}
}

// verdictHold is one verdict's holds on both stores. The store that
// must reach disk second stays held until the first has saved. The first
// is held only while the verdict changes it, so its writer cannot save a
// change made in more than one step half-done: an expected verdict sets
// the verdict and expectation, then records what it permitted once the
// watchlist entry exists (pipeline of !1421, job 89925). A nil
// *verdictHold (a verdict touching one store) is a no-op.
type verdictHold struct {
	first     func() // each releases once, however often called
	release   func()
	handedOff bool
}

// holdVerdictStores holds both stores for a verdict that touches
// both (see verdictStoresFlush); the second is flags when withdrawing,
// definitions when permitting. Called under
// verdictWatchlistMu before either store changes. Holds are counted, so
// one left by an earlier verdict whose first save failed composes with
// this one.
func (s *Server) holdVerdictStores(withdrawing bool) *verdictHold {
	s.Flags.HoldSaves()
	s.Definitions.HoldSaves()
	flagsGo := sync.OnceFunc(s.Flags.ReleaseSaves)
	definitionsGo := sync.OnceFunc(s.Definitions.ReleaseSaves)
	if withdrawing {
		return &verdictHold{first: definitionsGo, release: flagsGo}
	}
	return &verdictHold{first: flagsGo, release: definitionsGo}
}

// releaseFirst lets the first store save: its change is complete.
func (h *verdictHold) releaseFirst() {
	if h != nil {
		h.first()
	}
}

// done releases both holds now, the second unless afterSaveOf has
// handed it on.
func (h *verdictHold) done() {
	if h == nil {
		return
	}
	h.first()
	if !h.handedOff {
		h.release()
	}
}

// afterSaveOf hands the release to the first store's next successful
// save (its AfterNextSave), so the second store stays held until then.
func (h *verdictHold) afterSaveOf(afterNextSave func(func())) {
	if h == nil || h.handedOff {
		return
	}
	h.handedOff = true
	afterNextSave(h.release)
}

// verdictOrderClear checks, before any write that will flush a store an
// earlier verdict may still be holding, that the store is not still held
// by an earlier verdict whose own first save failed. withdrawing picks
// which store this write reaches first: pass false for a write that only
// flushes the flags store.
//
// That earlier verdict's first store is this one's second: holding it now
// and waiting on the other would leave each store held until the other
// saved, so neither ever would. So it tries to save that store first,
// which releases the earlier hold; if that fails too, it answers 503 and
// the write changes nothing. Without it a write that only flushes a held
// store would wait out the whole save deadline and then answer 200 with
// a warning, having saved nothing. Only reachable while saves are
// failing.
func (s *Server) verdictOrderClear(w http.ResponseWriter, r *http.Request, withdrawing bool) bool {
	firstHeld, flushOther := s.Flags.SavesHeld, s.Definitions.Flush
	if withdrawing {
		firstHeld, flushOther = s.Definitions.SavesHeld, s.Flags.Flush
	}
	if !firstHeld() {
		return true
	}
	ctx, cancel := context.WithTimeout(r.Context(), persist.SaveTimeout)
	defer cancel()
	_ = flushOther(ctx)
	if !firstHeld() {
		return true
	}
	writeProblem(w, http.StatusServiceUnavailable, "an earlier verdict is not yet saved to disk, so this one was not applied; try again shortly")
	return false
}

// handleFlagNote replaces the note on an already-judged flag (#1232's
// "we should be able to edit"). A note written *before* the verdict
// travels with the verdict itself, on the POST above; this is only the
// edit afterwards, which the drawer sends on blur.
//
// Same user tier as the verdict it explains, for the same #653 reason:
// a viewer may not change what mikroview is showing, and the note is
// part of the record a returning flag reads back.
//
// 404 for an id the store does not know. 409 where it does but the flag
// carries no verdict: the note belongs to the decision, so there is
// nothing for it to be the reason for and nothing for an undo to
// discard it with -- storing it anyway would leave text in a place
// nothing on screen ever reads back. 200 with the updated flag
// otherwise.
//
// Audit-logged as flag.note_edit, with no text (#1232's ratified §3 --
// the flag is the note's only home, so an edit never leaves an older
// wording standing in a second one). Empty is a legitimate edit: it is
// how the operator takes back what they wrote.
func (s *Server) handleFlagNote(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}
	var req noteRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		badBody(w)
		return
	}

	// This write flushes the flags store, which an earlier verdict whose
	// first save failed may still be holding; without the clear the flush
	// would wait out the whole save deadline and save nothing.
	if !s.verdictOrderClear(w, r, false) {
		return
	}

	id := r.PathValue("id")
	f, known, judged := s.Flags.SetNote(id, req.Note)
	if !known {
		writeProblem(w, http.StatusNotFound, "flag not found")
		return
	}
	if !judged {
		writeProblem(w, http.StatusConflict, "this flag has no verdict for a note to belong to")
		return
	}
	flushAdminWrite(r, "flag.note_edit", s.Flags.Flush)
	s.Audit.Record(auditActor(r), "flag.note_edit", id, "")
	writeJSON(w, http.StatusOK, f)
}

// handleFlagsVerdictUndo is the verdict row's undo affordance, and a
// real server call rather than the deferred-timer trick undo used to
// be -- see the #638 comment this replaces: a PWA service worker
// re-issues every fetch through itself, which strips the keepalive
// guarantee a deferred POST relied on to survive a reload, and
// live-check proved it (0 of 6 judged-then-reloaded verdicts reached
// the server). The verdict now POSTs immediately, so undo has to
// reverse a real write instead of just cancelling a timer.
//
// Registered at DELETE /api/flags/verdict/{id} -- deliberately NOT
// /api/flags/{id}/verdict, which would mirror handleFlagsVerdict's own
// POST path but would be structurally ambiguous against a wildcard-
// then-literal sibling under Go's net/http.ServeMux; see the
// registration table in server.go for the full reasoning.
//
// Same access tier as handleFlagsVerdict -- undoing is no more dangerous
// than judging in the first place, and user-tier for the same #653
// reason: it changes what mikroview is showing, so a viewer may not do
// it. Audit-logged for the same reason the verdict itself is: undoing an
// expected verdict withdraws its expectation (flags.Store.UndoVerdict),
// which is as much a change to what mikroview will flag as making it
// was. 404 for an unknown id, same as the POST. 200 with the updated
// flag otherwise; see flags.Store.UndoVerdict's doc comment for the one
// subtlety -- undoing must not re-open a flag that was already cleared
// before it was judged.
func (s *Server) handleFlagsVerdictUndo(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}
	id := r.PathValue("id")
	actor := auditActor(r)

	// Same lock, same reason, as handleFlagsVerdict above, held through
	// the durable save for the same reason too. Likewise the hold on the
	// flags store and its deferred release (#1705).
	var hold *verdictHold
	f, ok := func() (flags.Flag, bool) {
		s.verdictWatchlistMu.Lock()
		defer s.verdictWatchlistMu.Unlock()
		// Deferred after the Unlock, so it runs first: no other verdict
		// takes the lock while this one's hold is still on (#1705).
		defer func() { hold.done() }()

		prior, known := s.Flags.Get(id)
		if !known {
			writeProblem(w, http.StatusNotFound, "flag not found")
			return flags.Flag{}, false
		}
		touchedDefinitions := prior.Verdict == flags.VerdictExpected
		// Runs for every undo, for the reason given on the verdict path:
		// an undo that only flushes the flags store can still meet that
		// store held by an earlier verdict's failed first save.
		if !s.verdictOrderClear(w, r, touchedDefinitions) {
			return flags.Flag{}, false
		}
		if touchedDefinitions {
			hold = s.holdVerdictStores(true)
		}
		// Undoing an expected verdict takes back the destinations it
		// permitted as well as the expectation it recorded (#641). An undo
		// that reopened the flag while leaving the device permitted would be
		// the watchlist version of the half-undo UndoVerdict's own doc
		// comment rules out.
		if prior.Verdict == flags.VerdictExpected {
			if !s.withdrawPermittedFor(w, id, actor) {
				return flags.Flag{}, false
			}
		}

		f, ok := s.Flags.UndoVerdict(id)
		if !ok {
			writeProblem(w, http.StatusNotFound, "flag not found")
			return flags.Flag{}, false
		}
		flushAdminWrite(r, "flag.verdict_undo", s.verdictStoresFlush(touchedDefinitions, true, hold))
		return f, true
	}()
	if !ok {
		return
	}
	s.Audit.Record(actor, "flag.verdict_undo", id, "")
	writeJSON(w, http.StatusOK, f)
}

// handleFlagsClearAll clears every currently-active flag in one request
// (issue #198's "Clear all", with the frontend's click-again confirm as
// the safeguard against an accidental single click). User-tier, not
// viewer (#653), same as the per-flag verdict above: this is a bulk
// change to what mikroview is showing. It records no judgement and no
// expectation, so nothing it does is irreversible -- a cleared flag
// raises again on the next matching event.
//
// One audit entry for the whole call, not one per flag: "cleared N
// flags" is the meaningful record here, and N individual entries would
// bury the one action that actually happened for anyone reading the log
// afterward. No expectations are recorded -- see flags.Store.ClearAll's
// own doc comment for why a bulk suppressing variant does not exist and
// is not planned.
func (s *Server) handleFlagsClearAll(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}
	// Same reason as the note edit above: the flags store this flushes may
	// still be held by an earlier verdict whose first save failed.
	if !s.verdictOrderClear(w, r, false) {
		return
	}
	n := s.Flags.ClearAll(time.Now())
	flushAdminWrite(r, "flag.clear_all", s.Flags.Flush)
	if n > 0 {
		s.Audit.Record(auditActor(r), "flag.clear_all", "", fmt.Sprintf("cleared %d flags", n))
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": n})
}

// handleExpectationsList serves the ledger (#640 part C): every
// expectation this deployment has recorded -- what the operator has
// told mikroview is normal here -- with each entry's recorded size,
// how many firings it has absorbed and when it was first made (see
// flags.Exclusion).
//
// Viewer tier, the same "core read" as GET /api/flags. An expectation
// is the reason a firing that would otherwise be on the flags card is
// not, so a caller who may read the flags but not the expectations
// behind them is reading half the story -- and reading the ledger
// changes nothing, which is the line #653 drew for the viewer tier.
//
// It reads the same entries handleExclusionsList above serves. The two
// differ in who they are for, not in what they read: that one is the
// admin's undo surface for the admin-only clear-permanent, this one is
// the operator's own record of what they have taught this instance.
// #640's part B retires exclude-forever and the admin pair with it,
// leaving this pair as the only view of them; splitting the delivery
// is why both exist at once here rather than either being a shim.
func (s *Server) handleExpectationsList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"expectations": s.Flags.ListExclusions()})
}

// handleExpectationForget removes one expectation, so its (Type,
// Target) raises again from its next firing -- the ledger's per-row
// Forget control.
//
// User tier, matching POST /api/flags/{id}/verdict rather than the
// admin gate on handleExclusionRemove above: the operator who can say
// "expected" can take it back, and an undo must not be harder to reach
// than the thing it undoes. The asymmetry on the admin pair is not
// duplicated here because it follows from *its* creating action being
// admin-only, and because forgetting only ever re-arms detection --
// the safe direction, unlike the exclusion that created it.
//
// 204 with no body on success, 404 when no expectation has that id.
// Deliberately not handleExclusionRemove's "no-op, not an error" 200:
// there the caller may be a stale affordance racing a page that moved
// on, while here the operator clicked a row they can see, so a silent
// success on an unknown id would leave the ledger looking pruned when
// nothing was.
func (s *Server) handleExpectationForget(w http.ResponseWriter, r *http.Request) {
	if !callerIsUser(r) {
		writeProblem(w, http.StatusForbidden, "user role required")
		return
	}
	// Same reason as the note edit above: the flags store this flushes may
	// still be held by an earlier verdict whose first save failed.
	if !s.verdictOrderClear(w, r, false) {
		return
	}
	id := r.PathValue("id")
	if !s.Flags.RemoveExclusionByID(id) {
		writeProblem(w, http.StatusNotFound, "expectation not found")
		return
	}
	flushAdminWrite(r, "flag.expectation_forget", s.Flags.Flush)
	s.Audit.Record(auditActor(r), "flag.expectation_forget", id, "")
	w.WriteHeader(http.StatusNoContent)
}
