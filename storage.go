// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	gpersist "github.com/tomlawesome/gauntlet/persist"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// storage decides where each persisted store lives, and is the one place
// that knows whether this deployment is on JSON files or Postgres
// (issue #131).
//
// The stores themselves don't: they take a persist.Backend and behave
// identically either way, which is what makes the choice a deployment
// decision rather than a code path per store.
type storage struct {
	// pool is nil when Postgres isn't configured -- the default,
	// zero-infrastructure path.
	pool *persist.Pool
	log  *slog.Logger
	cfg  config.Config
	// adoptedBefore records whether this deployment had already run on
	// Postgres when this process started. Only a first move is allowed
	// to adopt the JSON files; see backendFor.
	adoptedBefore bool
	// key is the same master key internal/retention derives the event
	// history's per-file keys from, loaded once from history.keyFile
	// (#853: one key, not two -- see docs/decisions/event-retention.md's
	// amendment). nil means no key is configured: backendFor then
	// persists no JSON-file store at all rather than writing it in the
	// clear, and authBackendFor refuses (the server never gets that far
	// without one, #1202). It has nothing to do with history.enabled,
	// which only switches the *event log* on top of this same key.
	key *retention.Key
	// keyErr is set when history.keyFile names a path but the key
	// couldn't be loaded from it (unreadable, too short) -- nil in both
	// of the other two states, "no key configured" and "key loaded".
	// Existing only so a caller can tell those two apart (#1211): key
	// alone is nil in both, which is what let the warm-restart snapshot
	// startup line claim "no history.keyFile configured" for a key that
	// was configured but broken. See snapshotKeyState in snapshot.go.
	keyErr error
	// adoptFailed is set when moving a JSON file onto Postgres failed
	// on this start (#1202 review R22). The adoption marker is then not
	// written (recordPostgresAdoption), so the next start tries again
	// rather than coming up with that store empty for good.
	adoptFailed bool
	// sealedFiles is every sealed file this process opened with its
	// re-seal deferred (PROP-R1); appended on the boot goroutine only,
	// read by finishSchemaUpgrade.
	sealedFiles []*persist.EncryptedFileBackend
	// sealedRows is every auth store's Postgres row this process opened;
	// appended on the boot goroutine only, read by resealSignInRows.
	sealedRows []sealedRow
}

// sealedRow is one auth store's row and the backend that store reads and
// writes it through.
type sealedRow struct {
	name string
	b    *gpersist.Encrypted
}

// openStorage connects to Postgres if configured, and applies the schema.
//
// Failure to reach a *configured* database is fatal, deliberately. The
// alternative is falling back to the JSON files, which would mean an
// operator who moved their accounts to Postgres for host-compromise
// separation silently gets a deployment reading a stale local file
// instead -- with different accounts, possibly a different admin, and no
// indication anything is wrong. Refusing to start is the honest failure.
func openStorage(ctx context.Context, cfg config.Config) (*storage, error) {
	log := logging.New("storage")
	s := &storage{log: log}

	// #853: the same key event history is encrypted under also covers the
	// file-backed state store and (see main.go) the warm-restart
	// snapshots. Loaded here, once, rather than by each caller, since
	// openStorage is the one chokepoint every persisted store and every
	// storage-touching CLI command goes through (run(), -backup/-restore,
	// -recover-admin-account and friends).
	//
	// The server, setup-only mode and the four commands that open the
	// account stores refuse to go on without a key before they get here
	// (requireKey, #1202 ruling 2), so the no-key branch below is reached
	// only by the commands that never touch those stores through it:
	// -backup, -restore (which has its own refusal to write a store
	// without a key), -migrate-data.
	key, keyErr := retention.LoadKey(cfg.History.KeyFile)
	switch {
	case keyErr == retention.ErrNoKey:
		log.Info("no history.keyFile configured -- every JSON-file-backed store and the warm-restart snapshots are memory-only; there is no unencrypted mode (#853)")
	case keyErr != nil:
		s.keyErr = keyErr
		log.Warn(fmt.Sprintf("history.keyFile is set but could not be used (%v) -- the state store and warm-restart snapshots run exactly as if no key were configured (memory-only)", keyErr), "keyFile", cfg.History.KeyFile, "err", keyErr)
	default:
		s.key = key
		if key.GroupOrWorldReadable {
			log.Warn("the retention key file is readable by more than its owner -- tighten it to 0600 if you can", "keyFile", cfg.History.KeyFile)
		}
		log.Info("history.keyFile is configured -- the file-backed state store and warm-restart snapshots are encrypted under it (#853)")
	}

	if cfg.Postgres.DSNFile == "" {
		if err := refuseIfPostgresAdopted(cfg); err != nil {
			return nil, err
		}
		log.Info("persisting to JSON files under the configured store paths")
		return s, nil
	}

	dsn, err := readDSNFile(cfg.Postgres.DSNFile)
	if err != nil {
		return nil, err
	}

	pool, err := persist.OpenPool(ctx, dsn)
	if err != nil {
		// persist.OpenPool already strips the DSN out of its errors --
		// the string carries a password.
		return nil, fmt.Errorf("postgres: %w", err)
	}
	// Up to the schema below SchemaAuthSealed only: that one is stamped
	// once the stores have opened sealed (finishSchemaUpgrade), so a
	// start refused before then leaves the database where it was.
	if _, err := pool.MigrateTo(ctx, persist.SchemaAuthSealed-1); err != nil {
		pool.Close()
		return nil, fmt.Errorf("postgres: applying schema: %w", err)
	}

	s.pool = pool
	s.cfg = cfg
	// Whether this deployment had already run on Postgres *before* this
	// boot. It is what stops the one-time JSON adoption running a second
	// time -- see backendFor, and #294 item 1 for the failure that
	// allowed. The marker itself is written only once every store has
	// been adopted (recordPostgresAdoption, #1202 review R22).
	s.adoptedBefore = postgresAlreadyAdopted(cfg)
	log.Info(fmt.Sprintf("persisting to %s", pool.Describe()))
	log.Warn("this only separates your data from this host if Postgres is on a DIFFERENT machine, " +
		"reachable over a restricted network path -- a database on this same host exposes its credential " +
		"to exactly the compromise it is meant to survive")
	return s, nil
}

// readDSNFile reads and validates the connection string.
//
// From a file rather than config.yaml or a flag: a DSN carries a
// password, and a password in config.yaml ends up in whatever backs that
// file up, while a password in argv is visible to every process on the
// host and in `docker inspect`.
func readDSNFile(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("postgres: reading DSN file %s: %w", path, err)
	}
	dsn := strings.TrimSpace(string(raw))
	if dsn == "" {
		return "", fmt.Errorf("postgres: DSN file %s is empty", path)
	}
	return dsn, nil
}

// backendFor returns where the named store should persist, and adopts
// any existing JSON file into an empty Postgres store on the way.
//
// filePath is still passed when Postgres is configured, because it is
// the migration source -- and because turning Postgres off again has to
// come back on that file (see persist.AdoptFile, which never deletes it).
//
// #853: on the JSON-file path, whether name gets a working backend at all
// also depends on s.key -- "every file the file backend writes" is the
// rule the issue settled on. With no key every store returns (nil, nil),
// the same "persistence not configured" signal already used for
// memory-only stores (an empty filePath does the same). The exceptions
// #853 rule 6 once made for the hashed stores and the drop list are gone
// (#1202, rulings 2 and 13): no install runs without a key now, so with
// one every store here is sealed.
//
// The auth stores do not come through here directly: see authBackendFor.
func (s *storage) backendFor(ctx context.Context, name, filePath string) (persist.Backend, error) {
	if s.pool == nil {
		if filePath == "" {
			return nil, nil // this store's persistence is switched off
		}
		if s.key == nil {
			return nil, nil // #853: no key, no storage -- this store is memory-only
		}
		// Sealed, like every store: a plaintext file -- the drop list a
		// keyless install kept in the clear (#853's 2026-09-18 addendum,
		// now ended), say -- is refused, never sealed in place (#1202,
		// ruling 19).
		b := persist.NewEncryptedFileBackend(filePath, name, s.key).DeferRebind()
		s.sealedFiles = append(s.sealedFiles, b)
		return b, nil
	}

	b := persist.NewPostgresBackend(s.pool, name)
	if err := s.adopt(ctx, name, b, filePath); err != nil {
		return nil, err
	}
	return b, nil
}

// adopt performs the one-time JSON adoption into dst, a Postgres store
// that is empty unless this deployment has run on Postgres before. dst
// is what the store reads and writes through -- the bare row, or for an
// auth store gauntlet's sealed wrapper -- so the document arrives as the
// store reads it (#1202 review R2). name is the store's own name, which
// the sealed file is bound to (#1450).
func (s *storage) adopt(ctx context.Context, name string, dst persist.Backend, filePath string) error {
	if err := s.adoptOne(ctx, name, dst, filePath); err != nil {
		// Not recorded as adopted, so the next start tries again (R22).
		s.adoptFailed = true
		return err
	}
	return nil
}

// adoptOne is adopt without recording a failure in adoptFailed: a
// an account background image that does not move is logged and left (#1684
// ruling 1.4), and must not hold back the adoption marker or the schema
// stamp -- a damaged file stays damaged, so it would hold them back on
// every start, and every start would then re-adopt any store whose row
// is missing (#294).
func (s *storage) adoptOne(ctx context.Context, name string, dst persist.Backend, filePath string) error {

	// Adoption is a one-time migration, and only the boot that first
	// moves this deployment onto Postgres is allowed to perform it.
	//
	// Without this it ran on every boot, guarded only by "this store has
	// no document yet" -- so restoring the database to a snapshot from
	// before a store was populated, with the original JSON still on the
	// data volume, copied it straight back in. Deleted accounts and
	// their password hashes returned, with an Info log line as the only
	// signal (#294 item 1).
	//
	// The marker lives beside the JSON files rather than in the
	// database, and that placement is what makes it work here. #294
	// suggested recording the adoption *in* the database so a rollback
	// would take the marker with it -- but that is the wrong way round:
	// a rollback deep enough to lose the data is deep enough to lose a
	// marker stored alongside it, and mikroview would re-adopt exactly
	// as before. The guard has to survive the rollback it is guarding
	// against, so it has to sit on the other side of it.
	if s.adoptedBefore {
		s.reportUnadoptedFile(ctx, dst, filePath)
		return nil
	}

	// The files are sealed under the key, bound to the store's name, so each is opened
	// through its own file backend and its document handed to dst
	// (#1202 review R2) -- not copied verbatim, which would leave the
	// row holding an envelope nothing reads. A plaintext file is refused,
	// never carried over, as opening it in place is (ruling 19). With no
	// key the file stores were never written, so there is nothing sealed
	// to open.
	var res persist.MigrateResult
	var err error
	if s.key == nil {
		res, err = persist.AdoptFile(ctx, filePath, dst)
	} else {
		res, err = persist.AdoptSealedFile(ctx, filePath, name, s.key, dst)
	}
	if err != nil {
		return err
	}
	if res.Migrated {
		s.log.Info(fmt.Sprintf("migrated %s (%d bytes) into %s -- that file is no longer read, "+
			"and can be deleted once you are satisfied the move worked",
			res.FilePath, res.Bytes, dst.Describe()))
	}
	return nil
}

// The four auth stores, each sealed under the key on both backends
// (#1202, ruling 2). The name is the Postgres row and, there, the label
// the seal binds -- a row copied into another store's place fails to
// open rather than reading as that store (gauntlet ADR-0005).
const (
	authStoreAccounts     = "auth"
	authStoreTokens       = "tokens"
	authStoreRecoveryKeys = "recovery_keys"
	authStoreSignIns      = "signins"
)

// errAuthStoreNeedsKey is authBackendFor's refusal without a key. Not
// reached in practice: every caller has already been stopped by
// requireKey, which says how to mount one (CFG-0083).
var errAuthStoreNeedsKey = errors.New("the account stores are kept sealed under history.keyFile, and no key is loaded")

// authBackendFor is backendFor for the four auth stores: the same
// placement and the same one-time Postgres adoption, then sealed under
// the key. A plaintext document -- what an install that ran without a
// key left -- is refused, on files and on Postgres, whatever the schema:
// there is no sealing in place (#1202, ruling 19).
//
//   - File backend: mikroview's own encrypted file backend, bound to the
//     store's name as every other store's (#1450); a plaintext file is
//     ErrPlaintextDocument.
//   - Postgres: gauntlet's persist.Encrypt around the row, labelled with
//     the store's name, never with MigratePlaintext; under it
//     persist.RefusePlaintextRows, so a plaintext row is refused in the
//     same words as a plaintext file. The other stores stay plaintext on
//     Postgres, as docs/decisions/event-retention.md decided; these four
//     are the exception (ruling 11).
//
// On Postgres the tokens store's row is written, sealed and empty, if
// it does not exist once its file has been adopted (ruling 20): see
// writeTokensRow.
//
// nil, nil means the store's path is empty on the file backend -- its
// persistence is switched off, as for any other store.
func (s *storage) authBackendFor(ctx context.Context, name, filePath string) (gpersist.Backend, error) {
	if s.key == nil {
		return nil, errAuthStoreNeedsKey
	}
	if s.pool == nil {
		if filePath == "" {
			return nil, nil // this store's persistence is switched off
		}
		b := persist.NewEncryptedFileBackend(filePath, name, s.key).DeferRebind()
		s.sealedFiles = append(s.sealedFiles, b)
		return b, nil
	}
	b, err := gpersist.Encrypt(persist.RefusePlaintextRows(persist.NewPostgresBackend(s.pool, name)), s.key.Material(),
		gpersist.EncryptOptions{Label: name})
	if err != nil {
		return nil, err
	}
	// Adopted through the sealed wrapper, so the file's document is
	// sealed again under this store's label on the way in.
	if err := s.adopt(ctx, name, b, filePath); err != nil {
		return nil, err
	}
	if name == authStoreTokens {
		if err := writeTokensRow(ctx, b); err != nil {
			return nil, err
		}
	}
	s.sealedRows = append(s.sealedRows, sealedRow{name: name, b: b})
	return b, nil
}

// resealTimeout bounds resealSignInRows, which runs with the ports bound
// and nothing answering on them yet.
const resealTimeout = 30 * time.Second

// resealSignInRows moves the four sign-in rows to gauntlet's version 2
// seal, so that a later release can stop accepting version 1, which any old
// copy of a row is in (#1807). main calls it last, once nothing else can refuse the start, because an
// earlier release cannot open a row afterwards; setup-only mode and the
// command-line tools never call it. No rows, so nothing done, on the file
// backend.
//
// Every row is opened before any is written, so one that does not open
// leaves the others alone too. Each write is one UPDATE against the
// version read, so a second server starting at the same moment finds the
// row already moved, and a crash between two rows leaves both kinds
// readable for the next start to finish. The stores already open hold the
// version from before: their next save conflicts, and gauntlet reloads and
// applies it again, as it does after any other process's write.
func (s *storage) resealSignInRows(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, resealTimeout)
	defer cancel()
	for _, r := range s.sealedRows {
		if _, err := r.b.Load(ctx); err != nil {
			return fmt.Errorf("the %s store could not be opened, so no sign-in store was moved to the newer sealed format: %w", r.name, err)
		}
	}
	for _, r := range s.sealedRows {
		resealed, err := r.b.Reseal(ctx)
		if err != nil {
			return fmt.Errorf("moving the %s store to the newer sealed format failed; the next start tries again: %w", r.name, err)
		}
		if resealed {
			s.log.Info(fmt.Sprintf("re-sealed the %s store in the newer sealed format -- an earlier release can no longer open it", r.name))
		}
	}
	return nil
}

// emptyTokensDocument is the tokens document writeTokensRow seals: the
// bare, empty token list, the shape MikroView's tokens file had before
// v0.7.0 and which gauntlet reads as tokens version 1 with none in it.
// gauntlet writes its own shape at the first save.
const emptyTokensDocument = "[]"

// writeTokensRow writes the sealed tokens row if there is none yet
// (#1202, ruling 20), so that a v0.6.x build can never start on a v0.7
// database. Without the row, v0.6.x reads the sealed accounts row as an
// accounts document with no users and offers account creation, and an
// account made there overwrites the real ones; a sealed tokens row is
// one it cannot parse, so it refuses to start. Only a create
// (version 0): a row that exists, sealed or not, is left exactly as it
// is, so later starts change nothing. Called after the tokens file has
// been adopted, so the row never stands in the way of that move.
func writeTokensRow(ctx context.Context, b gpersist.Backend) error {
	if _, err := b.Save(ctx, []byte(emptyTokensDocument), 0); err != nil && !errors.Is(err, persist.ErrConflict) {
		return fmt.Errorf("writing the sealed tokens row: %w", err)
	}
	return nil
}

// sealTokensRow is the tokens row's guarantee for a process that does
// not open the tokens store itself -- the command-line tools, which may
// run before the first start of v0.7.0 (#1202, ruling 20): the tokens
// file is adopted, if this is the first move onto Postgres, and the
// row written if it is missing. Nothing on the file backend.
func (s *storage) sealTokensRow(ctx context.Context) error {
	if s.pool == nil || s.key == nil {
		return nil
	}
	_, err := s.authBackendFor(ctx, authStoreTokens, s.cfg.Auth.TokensStorePath)
	return err
}

// recordPostgresAdoption writes the adoption marker once every store
// has been moved onto Postgres (#1202 review R22): the server calls it
// after the last store has opened, and only when no adoption failed on
// this start. A start whose move failed part way leaves no marker, so
// the next start finishes the move, rather than coming up with the
// stores that did not move empty for good. Nothing on the file backend.
//
// Recorded on every Postgres boot, not only the migrating one: a
// deployment that started on Postgres has no JSON files, so removing
// the DSN later would silently present a first-run setup screen and
// hand admin to whoever loaded it. Same fail-open, different route.
func (s *storage) recordPostgresAdoption() error {
	if s.pool == nil {
		return nil
	}
	if s.adoptFailed {
		s.log.Warn("moving the JSON files onto Postgres did not finish on this start -- it is tried again at the next start")
		return nil
	}
	return markPostgresAdopted(s.cfg)
}

// requireKey is the no-key refusal (#1202, rulings 2 and 12), made
// before anything touches the data directory: the server, setup-only
// mode and the four commands that open the account stores all call it
// first, and all say the same thing (config.KeyRequired, CFG-0083). ok is
// false when it refused; it has logged why on log.
func requireKey(log *slog.Logger, cfg config.Config, what string) bool {
	_, err := retention.LoadKey(cfg.History.KeyFile)
	if err == nil {
		return true
	}
	p := config.KeyRequired(cfg.History.KeyFile, errors.Is(err, retention.ErrNoKey), err)
	log.Error(fmt.Sprintf("refusing to %s:\n%s", what, config.Report([]config.Problem{p})))
	return false
}

// reportUnadoptedFile says something about a JSON file that will never
// be adopted, and how loudly depends on whether that is expected.
//
// Ordinarily it is: the file is what this deployment migrated from, kept
// because turning Postgres off again would need it, and saying so once
// per boot tells an operator it is safe to delete.
//
// The loud case is the one worth having this function for: a store
// empty in Postgres while its file still holds data, after the move was
// recorded as done. The marker is written only once every store has been
// adopted (recordPostgresAdoption, #1202 review R22), so an interrupted
// first move no longer leaves this behind; a database restored to a
// snapshot from before a store was populated still does. Nothing would
// ever move that file -- which without this would be silent, and would
// look exactly like a store that was always empty.
//
// Not fixed by adopting anyway: this cannot distinguish that case from a
// rolled-back database, which is the whole point of the guard. Telling
// the operator precisely what happened and what to do is the honest
// answer where guessing is not.
func (s *storage) reportUnadoptedFile(ctx context.Context, b persist.Backend, filePath string) {
	if filePath == "" {
		return
	}
	// #nosec G703 -- a store path from this deployment's own config (MIKROVIEW_CONFIG or its env overrides), not from a request.
	info, err := os.Stat(filePath)
	if err != nil || info.Size() == 0 {
		return
	}

	snap, err := b.Load(ctx)
	if err != nil || snap.Exists {
		// Either the store has data (the ordinary case -- this file is
		// the history it was migrated from) or the database could not be
		// read, which the caller reports on its own terms.
		s.log.Info(fmt.Sprintf("%s is left over from before this deployment moved to Postgres and is not read -- "+
			"delete it when you are ready; it will never be adopted again", filePath))
		return
	}

	s.log.Warn(fmt.Sprintf("%s holds data but %s is empty, and this deployment has already adopted Postgres so it will "+
		"not be migrated. This usually means a first migration was interrupted part-way. MikroView will not adopt it "+
		"automatically, because it cannot tell that apart from a database restored to an older snapshot -- adopting "+
		"the wrong one of those brings deleted accounts back. To migrate it deliberately: stop MikroView, remove %s, "+
		"start once to adopt, and the marker is rewritten",
		filePath, b.Describe(), markerPath(s.cfg)))
}

func (s *storage) Close() {
	if s != nil && s.pool != nil {
		s.pool.Close()
	}
}

// upgradeDataDirSchema runs the data directory's pending migrations and
// records the schema version they left it at, before anything opens a
// store (#1238).
//
// Two failures, treated differently because only one of them means the
// data is not what this build thinks it is:
//
//   - Data written by a newer build (*persist.SchemaTooNewError) stops
//     startup. Nothing was written on the way to that answer, and
//     continuing would rewrite every document in this build's older
//     shapes -- see docs/upgrades.md, "Going back".
//   - Failing to *record* a schema version that needed no migration is a
//     warning, not a refusal: nothing on disk changed, and the next
//     start tries again. It means an unwritable data directory in
//     practice, which checkStoresUsable names properly a moment later
//     with the ownership and the command to fix it.
//
// Anything else -- a migration that failed, or one that landed and could
// not be recorded -- stops startup too. A migration whose number was
// never stamped would run a second time against data it has already
// changed.
//
// It stops below persist.SchemaAuthSealed: that number is stamped by
// finishSchemaUpgrade, once every store has opened (the auth stores and
// the drop list sealed), so a start refused before then leaves the
// schema where it was.
func upgradeDataDirSchema(cfg config.Config) error {
	return migrateDataDirSchema(cfg, persist.SchemaAuthSealed-1)
}

func migrateDataDirSchema(cfg config.Config, to int64) error {
	dir := dataDir(cfg)
	_, err := persist.MigrateFileSchemaTo(context.Background(), dir, version, to)
	if err == nil {
		return nil
	}
	if errors.Is(err, persist.ErrSchemaNotStamped) {
		logging.New("schema").Warn(fmt.Sprintf("%v -- upgrades from this point will not be able to tell "+
			"which build wrote this data until %s is writable", err, dir))
		return nil
	}
	return err
}

// finishSchemaUpgrade stamps persist.SchemaAuthSealed, and anything this
// build knows above it, on the database and the data directory. The
// server calls it once every store has opened -- the auth stores and the
// drop list sealed -- and never before: a start refused part way -- a
// plaintext or damaged document -- leaves the schema below it, so the
// release the data came from can still open it.
//
// Nor on a start where moving a file onto Postgres failed (adoptFailed,
// #1202 review round 3): the start goes on, as R22 lets it, but stamps
// nothing, in the database or the data directory. The file that did not
// move is still the release-it-came-from's to read, and the next start,
// which tries the move again, stamps the schema once it succeeds.
//
// Unlike upgradeDataDirSchema, a stamp that cannot be written refuses
// start-up (#1202 review R20): schema 4 is the downgrade guard that
// stops an older build reading the sealed accounts wrongly, so carrying
// on without it would leave that build free to start on this data.
//
// Setup-only mode and the command-line tools never call it; only a
// normal start moves the schema.
func (s *storage) finishSchemaUpgrade(ctx context.Context, cfg config.Config) error {
	if s.adoptFailed {
		logging.New("schema").Warn(fmt.Sprintf("not recording schema %d on this start, because a file did not move onto "+
			"Postgres -- it is recorded at the first start that finishes the move", persist.CurrentSchema()))
		return nil
	}
	// The start is committed: every store opened. Only now are files
	// still sealed under their pre-#1450 path binding re-sealed under
	// their store name, for the reason the schema is stamped only here: a
	// start refused above leaves every file as the release it came from
	// wrote it, so that release can still open it. Best effort, as the
	// re-seal always was: a file that could not be re-sealed stays
	// readable and is re-sealed by a later start.
	for _, b := range s.sealedFiles {
		if err := b.Rebind(ctx); err != nil {
			logging.New("persist").Warn(fmt.Sprintf("%s could not be re-sealed under its store name after the start: %v "+
				"-- it stays readable under its old binding", b.Describe(), err))
		}
	}
	if s.pool != nil {
		if _, err := s.pool.MigrateTo(ctx, persist.CurrentSchema()); err != nil {
			return fmt.Errorf("postgres: applying schema: %w", err)
		}
	}
	if _, err := persist.MigrateFileSchemaTo(ctx, dataDir(cfg), version, persist.CurrentSchema()); err != nil {
		return fmt.Errorf("recording schema %d in %s: %w -- refusing to start without it, because it is what stops "+
			"an older release opening this data", persist.CurrentSchema(), dataDir(cfg), err)
	}
	return nil
}

// postgresAdoptedMarker records that this deployment has run on
// Postgres. Moving to Postgres is a one-way, deliberate choice; this is
// what makes that real rather than advisory.
const postgresAdoptedMarker = "postgres-adopted"

// markerPath puts the marker beside the JSON stores, because that is
// where it has to be readable from: the check runs when Postgres is NOT
// configured, so it cannot live in the database it is describing.
// dataDir is where mikroview's own files live: the account store, the
// Postgres adoption marker, and the recovery-key hand-over file. Derived
// from the account store rather than configured separately, so those
// files cannot drift onto different volumes with different protections.
func dataDir(cfg config.Config) string {
	if cfg.Auth.StorePath != "" {
		return filepath.Dir(cfg.Auth.StorePath)
	}
	return config.DefaultDataDir
}

// accountBackgroundsStore is the account background image collection's name
// (#1684): the prefix of its store_blob rows (account_backgrounds/<id>), its
// entry in a backup, and the name each sealed record is bound to, with
// the account id after it.
const accountBackgroundsStore = "account_backgrounds"

// accountBackgroundsDir is where the account background images live on the
// file backend, one sealed <account id>.json each: beside the preferences
// file, at a fixed name rather than a config key of its own, as the
// config snapshots are (#1347). It follows the preferences' own switch:
// no preferences file, no directory, and the images are memory-only
// exactly when the preferences are.
func accountBackgroundsDir(cfg config.Config) string {
	if cfg.Prefs.StorePath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(cfg.Prefs.StorePath), "account-backgrounds")
}

// accountBackgroundsCollection is where the account background images persist (#1684
// ruling 1.2): store_blob rows on Postgres, else sealed files in
// accountBackgroundsDir, else -- no preferences path or no key -- memory.
//
// Moving onto Postgres adopts each record by the same one-time path every
// store's file takes (adoptOne), one key at a time: the file of one key
// sealed under the name account_backgrounds/<id> becomes the row of that
// name. A key that fails is logged by account id and left on disk (ruling
// 1.4); the others are adopted. It does not set adoptFailed, so it holds
// back neither the adoption marker nor the schema stamp.
func (s *storage) accountBackgroundsCollection(ctx context.Context, cfg config.Config) persist.Collection {
	dir := accountBackgroundsDir(cfg)
	if s.pool == nil {
		if dir == "" || s.key == nil {
			return persist.MemoryCollection()
		}
		return persist.SealedDirCollection(dir, accountBackgroundsStore, s.key)
	}
	if dir != "" && s.key != nil && !s.adoptedBefore {
		s.adoptAccountBackgrounds(ctx, dir)
	}
	return persist.PostgresCollection(s.pool, accountBackgroundsStore)
}

func (s *storage) adoptAccountBackgrounds(ctx context.Context, dir string) {
	keys, err := persist.SealedDirCollection(dir, accountBackgroundsStore, s.key).Keys(ctx)
	if err != nil {
		s.log.Warn(fmt.Sprintf("the account background images in %s could not be listed to move onto Postgres (%v); "+
			"they stay on disk and are not moved", dir, err))
		return
	}
	for _, id := range keys {
		name := accountBackgroundsStore + "/" + id
		path := filepath.Join(dir, id+".json")
		if err := s.adoptOne(ctx, name, persist.NewPostgresBackend(s.pool, name), path); err != nil {
			s.log.Warn(fmt.Sprintf("the account background image of account %s could not be moved onto Postgres (%v); "+
				"its file is left where it is", id, err))
		}
	}
}

func markerPath(cfg config.Config) string {
	return filepath.Join(dataDir(cfg), postgresAdoptedMarker)
}

// postgresAlreadyAdopted reports whether this deployment has run on
// Postgres before now. Distinct from markPostgresAdopted's own
// idempotence check because the answer is needed *before* marking, and
// the two questions are different: "has this happened before" versus
// "make sure it is recorded".
func postgresAlreadyAdopted(cfg config.Config) bool {
	_, err := os.Stat(markerPath(cfg))
	return err == nil
}

// markPostgresAdopted records the choice, idempotently.
//
// A failure to write is fatal rather than a warning. The marker is the
// only thing standing between "someone removed the DSN" and "mikroview
// silently came up on stale or empty local state" -- a guard that
// quietly failed to arm is worse than no guard, because the operator
// believes it is there.
func markPostgresAdopted(cfg config.Config) error {
	path := markerPath(cfg)
	if _, err := os.Stat(path); err == nil {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("postgres: recording the storage choice at %s: %w", path, err)
	}
	body := "This deployment stores its state in Postgres.\n\n" +
		"Moving to Postgres is one-way. MikroView will refuse to start on the JSON\n" +
		"files while this file exists, because coming back up on months-old local\n" +
		"accounts -- with a different admin, or none -- is worse than not starting.\n\n" +
		"Back up the database, not these files. See docs/configuration.md, \"Postgres\".\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		return fmt.Errorf("postgres: recording the storage choice at %s: %w", path, err)
	}
	return nil
}

// refuseIfPostgresAdopted stops a deployment that has used Postgres from
// starting on the JSON files.
//
// The realistic trigger is not someone deciding to switch back. It is a
// mounted secret that failed to appear, a typo in an env var, or a
// compose file edited in a hurry -- and the failure it prevents is the
// worst kind: mikroview starts, looks healthy, and serves stale
// accounts, or an empty store that presents the first-run setup screen
// to whoever reaches it first.
//
// Consistent with a configured-but-unreachable database being fatal.
// Same failure, reached by a different route, so it gets the same
// answer.
func refuseIfPostgresAdopted(cfg config.Config) error {
	path := markerPath(cfg)
	if _, err := os.Stat(path); err != nil {
		return nil // never adopted; JSON is this deployment's real backend
	}
	return fmt.Errorf(
		"this deployment stores its state in Postgres, but no postgres.dsnFile is configured -- "+
			"refusing to start on the JSON files, which are stale or absent. "+
			"Moving to Postgres is one-way and this is not a supported way back. "+
			"Restore the database connection (check the DSN file is mounted and readable). "+
			"If you genuinely intend to abandon the database and its data, remove %s and restart, "+
			"understanding that accounts, flags and settings all come from whatever is left on local disk",
		path)
}
