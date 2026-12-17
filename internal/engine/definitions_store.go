// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
)

var definitionsLog = logging.New("definitions")

// definitionsDocumentVersion is definitionsDocument's current shape
// version -- the "document version bump" docs/decisions/evaluation-
// engine.md's Migration section calls for: this is a brand new document
// (nothing before it shared this shape), versioned from its first byte
// so a future *structural* change has somewhere to record itself.
const definitionsDocumentVersion = 1

// definitionsDocument is DefinitionsStore's on-disk shape: every
// definition keyed by its ID, carried as raw JSON rather than decoded
// into Definition at this layer.
//
// That choice backs the unavailable-definition guarantee (see
// StoredDefinition.Available's doc comment, and the decision recorded on
// issue #404, 2026-08-16) for a definition whose envelope this binary
// can parse but cannot otherwise make full sense of: still round-trips
// through Load/Save exactly, because this layer never asks
// json.RawMessage to understand it. Only an entry a caller actually
// rewrites (DefinitionsStore.Upsert) ever has its bytes replaced; every
// other entry is carried forward unexamined.
//
// An unrecognized Kind or Intent is not part of that guarantee: downgrade
// is not a supported operation pre-1.0 (#873), so
// OpenDefinitionsStoreWithBackend refuses to load a document containing
// one at all, naming the offending definition and its unrecognized kind
// rather than preserving it unevaluated.
type definitionsDocument struct {
	Version     int                        `json:"version"`
	Definitions map[string]json.RawMessage `json:"definitions"`
}

// definitionsPersistMinInterval rate-limits the write-behind writer's
// actual backend attempts -- same reasoning and same value as
// detect.settingsPersistMinInterval/watchlist.watchlistPersistMinInterval:
// this store's mutations are admin-interactive (a settings toggle, a
// builder-UI save), not a hot path, so a short interval coalesces a
// burst of edits without meaningfully delaying anything a human is
// watching. A var so a test that needs every call to persist immediately
// can shrink it, same convention as every other persist interval in this
// codebase.
var definitionsPersistMinInterval = 200 * time.Millisecond

// DefinitionsStore holds every definition mikroview knows about -- the
// one document docs/decisions/evaluation-engine.md's Migration section
// describes: shipped detectors, an operator's watchlist expectations,
// and (once #407's API exists) anything a builder UI authors from
// scratch. Per-definition settings (enabled, scope, params, provenance,
// suppressions) all ride inside the envelope (see Definition) -- there
// is deliberately no second keyed document alongside this one, unlike
// internal/detect.SettingsStore/internal/watchlist.Store today.
//
// Opens fail-closed via persist.WriteBehind/persist.Open (#378), like
// every other store in this codebase: an unreadable document refuses to
// start rather than silently beginning cold. The zero value is not
// usable; construct with OpenDefinitionsStore or
// OpenDefinitionsStoreWithBackend.
type DefinitionsStore struct {
	mu sync.RWMutex
	// wb is nil when persistence isn't configured -- see
	// persist.WriteBehind. Every method on it is a safe no-op on a nil
	// receiver.
	wb *persist.WriteBehind
	// raw is the canonical, last-known-good bytes for every definition,
	// keyed by ID -- see definitionsDocument's own doc comment for why
	// this layer stores bytes rather than decoded Definition values.
	raw map[string]json.RawMessage

	// watchingSince is when this process opened the store, and so the
	// earliest watch window it could have observed end to end. Read by
	// the nightly fill (definitions_nights.go) to keep a night nobody was
	// running for out of the "empty" bucket -- see
	// watchlist.Observation.
	watchingSince time.Time

	// onChange is notified after any change to what this store's
	// definitions evaluate -- see SetOnChange
	// (definitions_expectations.go). Guarded by mu for writes, read under
	// mu and then called outside it.
	onChange func()
}

// OpenDefinitionsStore loads path if it exists (a missing file is the
// expected first-run case, not an error) and returns a store that
// persists to it from then on. An empty path is the expected
// "persistence not configured" case: a fully usable, in-memory-only
// store is returned. A document that exists but cannot be read or
// parsed is a hard error (issue #378): the caller gets (nil, err) rather
// than a store whose live backend would overwrite that document on the
// first write. See persist.Open.
func OpenDefinitionsStore(path string) (*DefinitionsStore, error) {
	if path == "" {
		return OpenDefinitionsStoreWithBackend(nil)
	}
	return OpenDefinitionsStoreWithBackend(persist.NewFileBackend(path))
}

// OpenDefinitionsStoreWithBackend is OpenDefinitionsStore against any
// persist.Backend -- a JSON file by default, or Postgres when
// configured. Deliberately seeds nothing: filling an empty store with
// this binary's shipped catalogue is SeedShippedDefinitions' job
// (definitions_convert.go), run on every boot once this store is open.
func OpenDefinitionsStoreWithBackend(b persist.Backend) (*DefinitionsStore, error) {
	s := &DefinitionsStore{raw: make(map[string]json.RawMessage), watchingSince: time.Now()}

	wb, _, err := persist.OpenWriteBehind(context.Background(), b, "the definitions store", persist.WriteBehindOptions{
		MinInterval: definitionsPersistMinInterval,
		OnSaveError: func(msg string) { definitionsLog.Error(msg) },
		OnConflict:  func(msg string) { definitionsLog.Warn(msg) },
	}, func(data []byte) error {
		var doc definitionsDocument
		if err := json.Unmarshal(data, &doc); err != nil {
			return err
		}
		for id, entry := range doc.Definitions {
			// A JSON object containing `null` for one key is
			// syntactically valid and unmarshals to a nil RawMessage --
			// skipped here so a malformed entry can't produce an empty
			// definition later (same guard every sibling store applies
			// to a nil slice element).
			if id == "" || len(entry) == 0 {
				continue
			}
			// An entry that decodes into a Definition is checked for a
			// Kind/Intent this binary recognizes -- see
			// definitionsDocument's own doc comment for why this is a
			// hard load failure rather than the preserved-unavailable
			// treatment the rest of this package gives a definition it
			// can parse but not otherwise service. An entry that doesn't
			// even decode this far is left to decodeStored's own
			// defensive handling at read time, unchanged from before.
			var d Definition
			if err := json.Unmarshal(entry, &d); err == nil {
				if err := refuseUnrecognizedKindIntent(id, d); err != nil {
					return err
				}
			}
			s.raw[id] = entry
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.wb = wb
	return s, nil
}

// Flush forces this store's write-behind writer to persist whatever is
// currently dirty now, without waiting out its usual debounce interval,
// and blocks until that attempt finishes or ctx expires -- see
// flags.Store.Flush's own doc comment for when this is the right call (a
// test, or a `-backup` CLI invocation racing a still-running process). A
// store with no backend configured (wb == nil) is a safe no-op.
func (s *DefinitionsStore) Flush(ctx context.Context) error {
	return s.wb.Flush(ctx)
}

// HoldSaves pauses this store's saves without dropping changes, until a
// matching ReleaseSaves. For a caller that
// must get another store to disk before this one (#1705); see
// persist.WriteBehind.Hold. A store with no backend configured is a safe
// no-op.
func (s *DefinitionsStore) HoldSaves() { s.wb.Hold() }

// ReleaseSaves undoes one HoldSaves; see persist.WriteBehind.Release.
func (s *DefinitionsStore) ReleaseSaves() { s.wb.Release() }

// SavesHeld reports whether a HoldSaves is outstanding.
func (s *DefinitionsStore) SavesHeld() bool { return s.wb.Held() }

// AfterNextSave calls fn once everything changed so far has been saved
// successfully; see persist.WriteBehind.AfterNextSave.
func (s *DefinitionsStore) AfterNextSave(fn func()) { s.wb.AfterNextSave(fn) }

// Close stops this store's write-behind writer goroutine, flushing
// whatever is still dirty within persist.SaveTimeout before returning --
// main's shutdown joins on this so a change made right before exit is
// not silently dropped. A store with no backend configured (wb == nil)
// is a safe no-op. Not safe to call a mutating method after Close.
func (s *DefinitionsStore) Close(ctx context.Context) error {
	return s.wb.Close(ctx)
}

// StoredDefinition is one definition as handed out by this store's read
// API: the decoded envelope, plus whether this binary can make sense of
// it.
//
// Available is false when this binary recognizes what kind of thing the
// definition is (Kind and Intent both check out -- an unrecognized
// combination is refused outright at load, see
// OpenDefinitionsStoreWithBackend and refuseUnrecognizedKindIntent) but
// still cannot service it: today that means a custom detection whose
// Detection block names a condition field, an operator or a key mode
// from a newer build (issue #404, 2026-08-16). Deliberately a *weaker*
// check than Definition.Validate (which also enforces ParamSchema/Params
// agreement and the custom-implies-declarative invariant): those are
// API-boundary concerns for whoever accepts a live edit (#407), not this
// store's own "can I identify what kind of thing this is" question -- a
// definition can be fully Available here and still fail Validate if,
// say, its ParamSchema has drifted from a value it no longer describes,
// which is a different problem from not knowing what it is at all.
//
// An unavailable definition is never evaluated (nothing in this package
// dispatches on a Detection block it could not validate), but it is
// never dropped either: Get and List still return it, and
// DefinitionsStore never rewrites or removes its stored bytes except in
// response to an explicit, targeted mutation of that same ID -- which
// Upsert/Delete both refuse for an unavailable entry, conservatively,
// since this binary cannot confirm what replacing or discarding it would
// actually do.
type StoredDefinition struct {
	Definition Definition
	Available  bool
}

// refuseUnrecognizedKindIntent reports an error naming id and its
// unrecognized Kind or Intent when d is not one this binary's engine
// package can identify at all.
//
// Called only from OpenDefinitionsStoreWithBackend's load path (#873):
// downgrade -- running an older binary against a document a newer one
// wrote, or one a since-retired build produced -- is not a supported
// operation pre-1.0, so a definition this binary cannot identify is a
// hard error at load naming the offending definition and its
// unrecognized kind, not something preserved unevaluated. That puts the
// fix in the operator's hands with the data still on disk: delete the
// one named definition, or restore the binary that understands it.
func refuseUnrecognizedKindIntent(id string, d Definition) error {
	switch d.Kind {
	case KindDeclarative, KindProgrammatic:
	default:
		return fmt.Errorf("engine: definition %q: unrecognized kind %q -- downgrade is not supported; delete this definition (its data stays on disk until you do) or restore the binary that wrote it", id, d.Kind)
	}
	switch d.Intent {
	case IntentDetection, IntentExpectation:
	default:
		return fmt.Errorf("engine: definition %q: unrecognized intent %q -- downgrade is not supported; delete this definition (its data stays on disk until you do) or restore the binary that wrote it", id, d.Intent)
	}
	return nil
}

// decodeStored decodes one entry's raw bytes and classifies it -- shared
// by Get, List and the availability checks Upsert/Delete perform.
//
// Kind and Intent are not re-checked here: OpenDefinitionsStoreWithBackend
// already refuses to load a document containing an entry with either
// unrecognized (see refuseUnrecognizedKindIntent), and Upsert only ever
// writes a value that has passed Definition.Validate, which enforces the
// same two fields -- so every entry decodeStored is ever handed already
// carries a recognized Kind and Intent.
//
// A decode failure here should not happen in practice: the only paths
// that ever populate s.raw are that same load closure (which already
// round-tripped this exact JSON once) and Upsert (which marshals a value
// this package produced) -- but a defensive fallback still classifies as
// unavailable rather than panicking, should disk-level corruption ever
// slip past those layers.
func decodeStored(id string, entry json.RawMessage) StoredDefinition {
	var d Definition
	if err := json.Unmarshal(entry, &d); err != nil {
		definitionsLog.Error(fmt.Sprintf("definition %q: stored document did not decode as a definition envelope: %v -- surfacing as unavailable rather than dropping it", id, err))
		return StoredDefinition{Definition: Definition{ID: id}, Available: false}
	}
	available := true
	// A custom detection carries its own logic in its Detection block
	// (issue #502), so "can this binary make sense of it" extends to
	// that block: a condition field, an operator or a key mode from a
	// newer build is exactly the kind of thing this binary cannot
	// service even though it recognizes the envelope around it. Marking
	// it unavailable shelves the one definition -- preserved byte-for-
	// byte, listed, never evaluated, and refused for edit or delete --
	// where leaving it available would instead have it fail to build on
	// every single sync. Not logged: this runs on every Get and List.
	if d.Provenance.Origin == ProvenanceCustom && d.Intent == IntentDetection {
		if err := d.Detection.Validate(); err != nil {
			available = false
		}
	}
	return StoredDefinition{Definition: d, Available: available}
}

// Get returns the definition stored at id, and whether one exists.
//
// The returned Definition is decoded fresh from this store's own copy of
// its bytes on every call -- the copy-on-read contract docs/decisions/
// evaluation-engine.md states once for this package: nothing in the
// result shares backing storage with s.raw, so a caller mutating its own
// copy (a slice append, a map write) can never reach back into this
// store's state.
func (s *DefinitionsStore) Get(id string) (StoredDefinition, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	entry, ok := s.raw[id]
	if !ok {
		return StoredDefinition{}, false
	}
	return decodeStored(id, entry), true
}

// List returns every definition currently stored, available and
// unavailable alike, sorted by ID for a stable, deterministic order --
// same "sort in List, skip it on the hot internal path" split
// watchlist.Store.List/entriesSnapshot uses, kept here even though
// nothing in this package has a hot path over these yet (#405/#406's
// job), for the same reason: a caller comparing two List results, or
// paging through them, should see a stable order.
func (s *DefinitionsStore) List() []StoredDefinition {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]StoredDefinition, 0, len(s.raw))
	for id, entry := range s.raw {
		out = append(out, decodeStored(id, entry))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Definition.ID < out[j].Definition.ID })
	return out
}

// ErrDefinitionImmutable is returned by Upsert/Delete when a caller asks
// to overwrite or remove a definition this store refuses to touch: a
// shipped definition (Definition's own doc comment: "Shipped definitions
// are never deleted, only ever disabled -- there is no Delete operation
// on this envelope -- #404's store is what enforces this"), or a
// definition this binary cannot identify at all (StoredDefinition.
// Available == false) -- conservatively refused for the same reason an
// unavailable entry is never dropped: this binary cannot confirm what a
// blind overwrite or delete of it would discard.
var ErrDefinitionImmutable = errors.New("engine: this definition cannot be modified or deleted through this store")

// ErrPersistFailed wraps the encoding failure tryPersistLocked returns
// (v0.6.0 audit finding R6): a mutator that reaches this must not report
// success, since the change is about to be rolled back rather than left
// only in memory for a restart to discard silently -- see each mutator's
// own restore-on-error comment. internal/api's writeDefinitionError maps
// this to a 5xx without echoing the wrapped detail to the client.
var ErrPersistFailed = errors.New("engine: saving this change failed")

// PoisonForTest plants an entry that cannot be encoded, so every later
// save through tryPersistLocked fails with ErrPersistFailed -- the only
// way that error can arise, since the write-behind itself never fails a
// caller synchronously. Exported for internal/api's handler-level tests
// of the 500 it maps to; nothing outside tests calls it. Needs a store
// opened with a backend: an in-memory one never encodes anything.
func (s *DefinitionsStore) PoisonForTest() {
	s.mu.Lock()
	s.raw["\x00poison"] = json.RawMessage("{not valid json")
	s.mu.Unlock()
}

// Upsert creates or replaces the definition at d.ID. d must validate
// (Definition.Validate) and must not collide with an existing shipped or
// unavailable definition at the same ID -- see ErrDefinitionImmutable.
// Encodes and persists on success; a store with no backend configured
// keeps the change in memory only, same optional-persistence contract as
// every other store here.
func (s *DefinitionsStore) Upsert(d Definition) error {
	if err := s.upsertLocking(d); err != nil {
		return err
	}
	s.notifyChange()
	return nil
}

// upsertLocking is Upsert's critical section, split out so notifyChange
// runs after the lock is released -- see SetOnChange.
func (s *DefinitionsStore) upsertLocking(d Definition) error {
	if d.ID == "" {
		return fmt.Errorf("engine: a definition must have an id")
	}
	if err := d.Validate(); err != nil {
		return err
	}
	// A stored definition is rebuilt from its bytes alone, so a custom
	// detection has to carry its own structure: without a Detection
	// block there is nowhere for its match conditions to live, and it
	// would store, list and evaluate nothing. Refused here rather than
	// on the envelope because an in-process definition is handed its
	// structure directly (see Definition.validateDetectionBlock), and
	// persistence is what makes the block load-bearing.
	if d.Provenance.Origin == ProvenanceCustom && d.Intent == IntentDetection && d.Detection == nil {
		return fmt.Errorf("engine: definition %q: a stored custom detection requires a detection block to carry its match conditions", d.ID)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	existing, hadExisting := s.raw[d.ID]
	if hadExisting {
		if err := refuseIfImmutable(d.ID, existing); err != nil {
			return err
		}
	}

	raw, err := json.Marshal(d)
	if err != nil {
		return fmt.Errorf("engine: encoding definition %q: %w", d.ID, err)
	}
	s.raw[d.ID] = raw
	if err := s.tryPersistLocked(); err != nil {
		// A definition an operator just created or edited must not read
		// back as saved when it isn't (R6): put the previous bytes back
		// (or drop the id entirely for a brand new one) rather than leave
		// this write only in memory for a restart to discard silently.
		if hadExisting {
			s.raw[d.ID] = existing
		} else {
			delete(s.raw, d.ID)
		}
		return err
	}
	return nil
}

// SetEnabledAndScope changes only the two fields an operator is allowed
// to change on any definition, shipped included -- what
// ErrDefinitionImmutable's own message means by "disable it instead
// (Enabled=false)". Until issue #405 there was no way to actually do
// that: Upsert refused a shipped definition wholesale, so the advice the
// error gave could not be followed. This is the narrow door that advice
// always implied.
//
// Narrow deliberately. Params, kind, intent, schema and provenance are
// untouchable on a shipped definition because they are properties of the
// binary, not of the deployment -- a shipped definition whose params
// were replaced wholesale would silently stop matching the Go logic
// built for it. Enabled and Scope are the two the ADR names as
// operator-owned on every definition ("enabled, scope, its typed
// params"), and they are the two internal/detect's settings store
// carried before it was deleted, which is what this replaces.
//
// Returns ErrNoSuchDefinition for an unknown id and ErrDefinitionImmutable
// for one this binary cannot identify (see StoredDefinition.Available):
// toggling something whose meaning is unknown is exactly as unsafe as
// overwriting it.
func (s *DefinitionsStore) SetEnabledAndScope(id string, enabled bool, scope Scope) error {
	if err := ValidateScope(scope); err != nil {
		return err
	}
	return s.mutate(id, func(d *Definition) error {
		d.Enabled = enabled
		d.Scope = scope
		return nil
	})
}

// SetParams replaces a definition's params wholesale, validated against
// that definition's own declared ParamSchema -- the param-override door
// docs/decisions/evaluation-engine.md section 4 describes ("every
// definition exposes, uniformly: enabled, scope, its typed params"), and
// the reason an out-of-bounds value from the API is a 400 rather than a
// stored zero (#407): ValidateParams runs here, on the way in, so a
// rejected value never reaches the document at all.
//
// Open to a shipped definition as well as a custom one, deliberately and
// narrowly: overriding a shipped definition's declared params is exactly
// what "editing a shipped definition keeps it shipped, with overrides"
// means (#401's ratified invariant), and Provenance.ShippedParams is
// untouched by this, so Distance -- and therefore Reset -- keeps
// answering from the values the binary actually shipped rather than from
// whatever was last written. What stays refused is replacing a shipped
// definition's kind, intent, schema or provenance (see Upsert): those are
// properties of the binary, not of the deployment.
func (s *DefinitionsStore) SetParams(id string, params Params) error {
	return s.mutate(id, func(d *Definition) error {
		normalized, err := ValidateParams(d.ParamSchema, params)
		if err != nil {
			return err
		}
		d.Params = normalized
		return nil
	})
}

// ErrNoShippedDefaults is returned by ResetParams for a definition with
// nothing to reset to -- a custom definition, which has no stock to diff
// against (see Definition.Distance's own doc comment).
var ErrNoShippedDefaults = errors.New("engine: this definition has no shipped defaults to reset to")

// SetName renames a custom definition.
//
// The narrow door for the one field an operator owns on a definition they
// authored themselves, in the same shape as SetEnabledAndScope: through
// mutate, so it inherits the unavailable-definition refusal, the
// identity-change refusal and the validate-before-write round trip rather
// than re-implementing any of them.
//
// Refused for a shipped definition. Its display name is a property of the
// binary that ships the logic, not of the deployment -- the same reasoning
// that keeps kind, intent, schema and provenance untouchable there.
//
// An expectation has its own rename path (UpdateExpectation), because its
// name lives on the watchlist entry it converts back to; this is for
// everything else custom, which since issue #502 means operator-authored
// detections.
//
// Note that renaming rebuilds the definition, so a detector's in-flight
// counting window starts again: Registry.Sync carries live state forward
// only for a definition whose stored bytes did not change. That is already
// true of every other edit, tuning a threshold included.
func (s *DefinitionsStore) SetName(id, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("engine: definition %q: a name may not be empty", id)
	}
	return s.mutate(id, func(d *Definition) error {
		if d.Provenance.Origin != ProvenanceCustom {
			return fmt.Errorf("%w: %q is shipped, and its name is a property of this binary rather than of the deployment", ErrDefinitionImmutable, id)
		}
		d.Name = name
		return nil
	})
}

// SetFamily files a custom detector under a flag family, or clears the
// filing when family is empty (#829). Refused for a shipped definition,
// the same way SetName is and for the same reason: a shipped detector's
// family belongs to the design record that classifies the built-ins, not
// to this deployment.
//
// Display only. Nothing the engine evaluates reads this -- see Family's
// own doc comment -- so a re-file changes what the docket, the fall and
// the map draw and changes nothing about what fires.
func (s *DefinitionsStore) SetFamily(id string, family Family) error {
	if err := ValidateFamily(family); err != nil {
		return err
	}
	return s.mutate(id, func(d *Definition) error {
		if d.Provenance.Origin != ProvenanceCustom {
			return fmt.Errorf("%w: %q is shipped, and its flag family is the design record's rather than this deployment's", ErrDefinitionImmutable, id)
		}
		d.Family = family
		return nil
	})
}

// SetDetection rewrites a custom detection's structure -- its conditions
// and the aggregation around them (#829's conditions editor).
//
// Until the editor existed there was nowhere in the UI to author a
// condition, so the structure was write-once at create time and this
// door was deliberately absent (see DetectionSpec's own doc comment on
// the structure/tunable split). The split has not moved: threshold and
// window are still ordinary Params behind SetParams, and this changes
// only what the detector *is*.
//
// Rebuilding is the intended consequence, not an accident of it. Registry
// .Sync byte-compares stored JSON, so a changed spec drops the detector's
// accumulated window state -- which is the honest outcome, because the
// counts held in that state were counted against conditions that no
// longer describe the detector.
func (s *DefinitionsStore) SetDetection(id string, spec DetectionSpec) error {
	if err := spec.Validate(); err != nil {
		return err
	}
	return s.mutate(id, func(d *Definition) error {
		if d.Provenance.Origin != ProvenanceCustom || d.Intent != IntentDetection {
			return fmt.Errorf("%w: %q is not an operator-authored detector, and its structure is this binary's rather than this deployment's", ErrDefinitionImmutable, id)
		}
		copied := spec
		copied.Conditions = append([]Condition(nil), spec.Conditions...)
		d.Detection = &copied
		return nil
	})
}

// ResetParams puts a shipped definition's params back to exactly the
// values it shipped with (Provenance.ShippedParams), which is what makes
// "reset to default" and "clear every override" the same state rather
// than two operations that could fall out of sync -- see
// Definition.Distance, which reports an empty map afterwards.
func (s *DefinitionsStore) ResetParams(id string) error {
	return s.mutate(id, func(d *Definition) error {
		if d.Provenance.Origin != ProvenanceShipped || len(d.Provenance.ShippedParams) == 0 {
			return fmt.Errorf("%w: %q", ErrNoShippedDefaults, id)
		}
		reset := make(Params, len(d.Provenance.ShippedParams))
		for k, v := range d.Provenance.ShippedParams {
			reset[k] = v
		}
		d.Params = reset
		return nil
	})
}

// mutate applies fn to the definition stored at id and writes the result
// back, under one lock -- the shared read-modify-write door every narrow
// mutator above goes through, so none of them re-implements the
// decode/validate/encode round trip or races another one halfway through
// it. Notifies the change hook after the lock is released.
//
// fn may not change the definition's ID, Kind, Intent, ParamSchema or
// Provenance: those are what an id *is*, and a mutator that could change
// them would be Upsert with the immutability check bypassed. Refused
// rather than silently ignored.
func (s *DefinitionsStore) mutate(id string, fn func(*Definition) error) error {
	if err := s.mutateLocking(id, fn); err != nil {
		return err
	}
	s.notifyChange()
	return nil
}

func (s *DefinitionsStore) mutateLocking(id string, fn func(*Definition) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	existing, ok := s.raw[id]
	if !ok {
		return fmt.Errorf("%w: %q", ErrNoSuchDefinition, id)
	}
	sd := decodeStored(id, existing)
	if !sd.Available {
		return fmt.Errorf("%w: %q is a definition this binary cannot identify -- refusing to edit something whose meaning it cannot read (see StoredDefinition.Available)", ErrDefinitionImmutable, id)
	}

	updated := sd.Definition
	if err := fn(&updated); err != nil {
		return err
	}
	if err := refuseIdentityChange(sd.Definition, updated); err != nil {
		return err
	}
	if err := updated.Validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(updated)
	if err != nil {
		return fmt.Errorf("engine: encoding definition %q: %w", id, err)
	}
	s.raw[id] = raw
	if err := s.tryPersistLocked(); err != nil {
		// SetEnabledAndScope/SetParams/SetName/SetFamily/SetDetection/
		// ResetParams all route through here: an edit that cannot be
		// saved must not take effect in memory either, or a restart
		// before the next good write would silently revert it while the
		// operator was told it was already applied (R6).
		s.raw[id] = existing
		return err
	}
	return nil
}

// refuseIdentityChange reports an error when a mutator changed one of the
// fields that decide what a definition *is* -- see mutate.
func refuseIdentityChange(before, after Definition) error {
	switch {
	case before.ID != after.ID:
		return fmt.Errorf("engine: a definition's id may not change (%q -> %q)", before.ID, after.ID)
	case before.Kind != after.Kind:
		return fmt.Errorf("engine: definition %q: kind may not change (%q -> %q)", before.ID, before.Kind, after.Kind)
	case before.Intent != after.Intent:
		return fmt.Errorf("engine: definition %q: intent may not change (%q -> %q)", before.ID, before.Intent, after.Intent)
	case before.Provenance.Origin != after.Provenance.Origin:
		return fmt.Errorf("engine: definition %q: provenance may not change (%q -> %q)", before.ID, before.Provenance.Origin, after.Provenance.Origin)
	}
	return nil
}

// ErrNoSuchDefinition is returned by SetEnabledAndScope for an id this
// store does not hold -- distinct from ErrDefinitionImmutable so a
// caller (see internal/api) can answer 404 rather than 409.
var ErrNoSuchDefinition = errors.New("engine: no such definition")

// Delete removes the definition at id. Deleting an ID that doesn't exist
// is a no-op, not an error -- the caller's intent (this ID should not be
// in the store) is already satisfied, same convention as
// watchlist.Store.Delete. Refuses (ErrDefinitionImmutable) for a shipped
// or unavailable definition -- see that error's own doc comment.
func (s *DefinitionsStore) Delete(id string) error {
	deleted, err := s.deleteLocking(id)
	if err != nil || !deleted {
		return err
	}
	s.notifyChange()
	return nil
}

func (s *DefinitionsStore) deleteLocking(id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	existing, ok := s.raw[id]
	if !ok {
		return false, nil
	}
	if err := refuseIfImmutable(id, existing); err != nil {
		return false, err
	}
	delete(s.raw, id)
	if err := s.tryPersistLocked(); err != nil {
		// A delete that cannot be saved must not read as deleted (R6):
		// put the definition back rather than report success and have it
		// reappear, undeleted, after the next restart.
		s.raw[id] = existing
		return false, err
	}
	return true, nil
}

// Reset empties the store completely -- every operator expectation and
// every shipped definition's stored state alike -- and re-stamps
// watchingSince, so the nightly fill judges windows from now rather than
// from a boot the caller has just discarded the evidence of.
//
// Written for the test-only POST /api/test/reset (#1064), and the one
// place in this package that ignores refuseIfImmutable. That guard exists
// so an operator action cannot discard a shipped or undecodable
// definition by accident; a caller that has asked for the whole store to
// be emptied has made no accident, and leaving shipped rows behind would
// hand the next scenario exactly the tuned or disabled detector the reset
// was called to get rid of. The caller is expected to re-seed this
// binary's catalogue immediately afterwards (Server.Reseed in
// internal/api) -- an empty store evaluates nothing at all.
//
// Stays on the swallow-and-log persistLocked rather than tryPersistLocked
// (v0.6.0 audit finding R6 does not reach this one): resetLocking wipes
// s.raw to an empty map before ever encoding it, so the document
// persistLocked marshals here is always exactly
// {Version, Definitions: map[string]json.RawMessage{}} -- there is no
// content left that could ever fail to encode, unlike Upsert/mutate/
// Delete above, which marshal a document that still carries every other
// stored definition's bytes. A rollback branch here would be dead code
// with nothing to roll back to prove wrong: encoding an empty map cannot
// fail, and MarkDirty itself cannot fail (see tryPersistLocked's own doc
// comment).
func (s *DefinitionsStore) Reset() int {
	n := s.resetLocking()
	s.notifyChange()
	return n
}

func (s *DefinitionsStore) resetLocking() int {
	s.mu.Lock()
	defer s.mu.Unlock()

	n := len(s.raw)
	s.raw = make(map[string]json.RawMessage)
	s.watchingSince = time.Now()
	s.persistLocked()
	return n
}

// refuseIfImmutable reports ErrDefinitionImmutable when existing decodes
// to a shipped or unavailable definition -- shared by Upsert (refusing
// to overwrite one) and Delete (refusing to remove one). Must be called
// with s.mu already held.
func refuseIfImmutable(id string, existing json.RawMessage) error {
	sd := decodeStored(id, existing)
	if !sd.Available {
		return fmt.Errorf("%w: %q is a definition this binary cannot identify -- refusing to overwrite or discard it rather than risk losing operator-authored state it cannot decode (see StoredDefinition.Available)", ErrDefinitionImmutable, id)
	}
	if sd.Definition.Provenance.Origin == ProvenanceShipped {
		return fmt.Errorf("%w: %q is a shipped definition -- disable it instead (Enabled=false); shipped definitions are never deleted or replaced wholesale", ErrDefinitionImmutable, id)
	}
	return nil
}

// tryPersistLocked is persistLocked's error-returning half, for every
// mutator above that changes an operator-visible definition or
// expectation (Upsert, mutate, Delete, Reset; writeExpectationLocked,
// deleteExpectationLocking and resetExpectationsLocking in
// definitions_expectations.go) -- see each one's own restore-on-error
// comment for why a write that cannot be saved must not take effect in
// memory either (v0.6.0 audit finding R6).
//
// Encodes the current document and, on success, hands it to the
// write-behind writer (see persist.WriteBehind), which coalesces it with
// whatever else is pending and persists it off this goroutine, under its
// own deadline and rate limit -- MarkDirty itself cannot fail; the only
// failure this can report is the encode that has to happen before it.
// The backend write MarkDirty queues keeps its own separate,
// already-documented retry/back-off contract (persist.WriteBehind's own
// doc comment): a save that fails there is retried automatically rather
// than swallowed once, which is a different, already-ratified trade-off
// (#400) that this change does not revisit. Must be called with s.mu
// already held.
//
// json.MarshalIndent re-tokenizes (compacts, then re-indents) every
// embedded json.RawMessage's bytes as part of producing readable
// top-level formatting -- so an untouched entry's on-disk *whitespace*
// can change across a persist that touched a different entry, even
// though its JSON *value* (every key, every value, key order) never
// does, because MarshalIndent never reparses object key order, only
// re-inserts insignificant whitespace. That is what "round-trips
// byte-for-byte" means for an unavailable definition in this package's
// tests: the value survives untouched; incidental whitespace
// normalization across the whole document is not a mutation of it.
func (s *DefinitionsStore) tryPersistLocked() error {
	if s.wb == nil {
		return nil
	}
	doc := definitionsDocument{Version: definitionsDocumentVersion, Definitions: s.raw}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("%w: encoding the definitions store failed: %w", ErrPersistFailed, err)
	}
	s.wb.MarkDirty(data)
	return nil
}

// persistLocked is the swallow-and-log default for the mutators in this
// file that record engine-driven bookkeeping rather than an operator
// action -- RecordObservation and definitions_nights.go's
// updateNightsLocked (nightly window history, sticky liveness marks):
// none of those has an operator waiting on a success/failure answer, and
// re-deriving the bumped count/mark from the next matching event is
// already how a missed one is recovered. Must be called with s.mu
// already held.
func (s *DefinitionsStore) persistLocked() {
	if err := s.tryPersistLocked(); err != nil {
		definitionsLog.Error(fmt.Sprintf("%v -- this change exists only in memory and will be lost on restart", err))
	}
}
