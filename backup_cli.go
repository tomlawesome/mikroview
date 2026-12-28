// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/backup"
	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/matchlog"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/store"
)

// backupReaderFor is the backend runBackup reads a store through --
// deliberately not storage.backendFor's own policy, which also decides
// whether the *live server* persists a store at all with no key
// configured (#853). A backup's job is fidelity with whatever is actually
// on this disk: with a key, every store is read through the encryption
// the server applies to it; with none, every store is read as plain JSON
// -- a file that predates the key, or one from a deployment that has
// since removed it. Reading only: runRestore writes a store sealed or not
// at all.
//
// name is the store's name in backedUpStores, which is the name the
// server opens it under, so a sealed file is opened bound to the same
// store name the server sealed it with (#1450).
//
// It never writes to the data directory (#1450 S2): a file still sealed
// under its pre-#1450 path binding is read as it is, not re-sealed -- the
// server does that at its next start.
func backupReaderFor(path, name string, key *retention.Key) persist.Backend {
	if key == nil {
		return persist.NewFileBackend(path)
	}
	return persist.NewEncryptedFileBackend(path, name, key).WithoutRebind()
}

// backedUpStores is every store the envelope carries, paired with where
// it lives on a JSON deployment.
//
// Everything except what excludedFromBackup documents, including the
// accounts file. Include-and-protect rather than exclude-by-default: a
// backup missing credentials cannot restore a working system, and the
// moment you find that out is a disaster recovery. The protection is on
// the output instead -- see writeBackup.
//
// This list drifted three fields behind config.Config once already
// (#372: Watchlist.StorePath, Watchlist.SuggestionsStorePath and
// Watchlist.MatchLogPath were all silently missing, so `-backup` dropped
// every operator's watchlist configuration with no error and no
// warning). TestBackupCoversAllConfigPathFields
// (backup_coverage_test.go) is the guard against that happening again:
// it fails the build if a new *Path field appears on config.Config
// without landing here or on excludedFromBackup.
func backedUpStores(cfg config.Config) []struct{ Name, Path string } {
	return []struct{ Name, Path string }{
		{"auth", cfg.Auth.StorePath},
		{"tokens", cfg.Auth.TokensStorePath},
		{"recovery_keys", cfg.Auth.RecoveryKeysPath},
		// The sign-in history (#1202): who signed in from where, kept
		// with the accounts it describes.
		{"signins", cfg.Auth.SignInsStorePath},
		{"flags", cfg.Flags.StorePath},
		{"rule_usage", cfg.Flags.RuleUsageStorePath},
		{"entities", cfg.Entities.StorePath},
		{"coverage", cfg.Coverage.StorePath},
		{"hosts", cfg.Hosts.StorePath},
		{"seen_values", cfg.Seen.StorePath},
		{"baseline", cfg.Baseline.StorePath},
		{"mac_registry", cfg.DeviceMAC.StorePath},
		// The device registry's own enrolments (issue #1281): an
		// acceptedIp/enrolledAt and the identity of any device this
		// registry itself created, neither of which config.yaml can
		// rebuild -- a restore missing this would silently unenrol
		// every device that was never given a config.yaml sourceIp.
		{"device_registry", cfg.DeviceRegistry.StorePath},
		{"engine_state", cfg.Engine.StorePath},
		{"definitions", cfg.Engine.DefinitionsStorePath},
		// Decommission watches (#460): operator-created state with a
		// clock in it, so a restore or move carries them on where they
		// were rather than making the operator re-create each one and
		// wait the clean window out again (owner, 2026-09-09).
		{"decommission", cfg.Engine.DecommissionStorePath},
		{"audit", cfg.Audit.StorePath},
		{"setup", cfg.Setup.StorePath},
		{"settings", cfg.Store.SettingsStorePath},
		{"suggestions", cfg.Watchlist.SuggestionsStorePath},
		{"match_log", cfg.Watchlist.MatchLogPath},
		{"droplist", cfg.Droplist.StorePath},
		// Per-user preferences (#1283): a versioned JSON record per
		// account -- presets and top-talker widgets carry account
		// content that used to live only in the browser, so a restore
		// missing this would silently reset every user back to the
		// defaults their own module ships with.
		{"prefs", cfg.Prefs.StorePath},
		// Not the account background images (#1684): one record per
		// account in a directory, carried as a bundle beside the router
		// backup vault (accountBackgroundBundle, account_backup.go).
		// The config editor's snapshots (#1347): whole config files an
		// admin kept, and the copy taken before each Carry forward --
		// the one a rollback needs. At a fixed place in the data
		// directory rather than a configured path; see
		// configSnapshotsPath.
		{configSnapshotsStore, configSnapshotsPath(cfg)},
	}
}

// retiredStore documents a backup store name a past release stopped
// writing to backedUpStores, so a restore carrying one can explain why
// it is being skipped instead of refusing the whole bundle as unknown.
// Version is the release it stopped being written in.
//
// Every entry here must trace to a real, dated CHANGELOG.md "### Removed"
// line, the same rule internal/config/unknown_keys.go's
// removedOrRenamedKeys follows for config keys -- a guessed mapping
// would tell an operator restoring old state the wrong thing about why
// their data is missing.
type retiredStore struct {
	Version string
	Why     string
}

// retiredStores is every backup store name backedUpStores has stopped
// listing, keyed by name. runRestore skips these via retiredStoresIn
// rather than refusing the backup outright the way an actually-unknown
// store name does -- see the "unknown store" branch below -- so a
// backup made before a store's retirement still restores everything
// else it carries instead of becoming permanently unrestorable.
var retiredStores = map[string]retiredStore{
	"config_drift": {
		Version: "v0.6.1",
		Why: "the per-version dismissal state for the config-upgrade " +
			"notice (#1218) was replaced by a plain close button, and its " +
			"backend removed (#1277); nothing reads or writes this store " +
			"any more.",
	},
}

// retiredStoresIn deletes every retiredStores entry it finds in stores,
// logging why each is being skipped rather than restored, and returns
// their names (sorted, for a deterministic log order). Called before
// the known-store loop in runRestore so a retired name is never also
// reported as unknown.
func retiredStoresIn(stores map[string]json.RawMessage, log *slog.Logger) []string {
	var names []string
	for name := range stores {
		if _, ok := retiredStores[name]; ok {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	for _, name := range names {
		rs := retiredStores[name]
		delete(stores, name)
		log.Info(fmt.Sprintf("skipping store %q from this backup: retired in %s -- %s", name, rs.Version, rs.Why))
	}
	return names
}

// excludedFromBackup is every *Path field on config.Config that
// backedUpStores deliberately does not carry, keyed by its dotted field
// path (Struct.Field, or Struct.Nested.Field), with the reason it stays
// out. TestBackupCoversAllConfigPathFields walks config.Config by
// reflection and requires every *Path field to appear either in
// backedUpStores or here -- so adding a new *Path field without deciding
// its backup coverage fails the build instead of silently drifting the
// way Watchlist's three fields did (#372).
//
// Two things #856 keeps out of a backup are absent from this map rather
// than listed in it, because the guard above walks *Path fields only and
// rejects an entry naming anything else. Recorded here so the omission
// reads as a decision:
//
//   - history.keyFile -- the key the retained event history is encrypted
//     with. Same reasoning as Auth.RecoveryPepperPath below, and the
//     reason the encryption is worth anything: a stolen backup should
//     carry nothing able to open what it holds.
//   - history.dir -- the retained files themselves.
//     docs/decisions/event-retention.md settled that they stay out of
//     any backup mikroview produces (#394) unless a later decision says
//     otherwise.
var excludedFromBackup = map[string]string{
	"Auth.RecoveryPepperPath": "the server-side secret mixed into every recovery-key digest (#97) " +
		"-- see that field's doc comment in internal/config/config.go. A stolen backup should carry " +
		"the digests and nothing able to verify them against.",
	"TLS.StorePath": "a directory of generated CA + certificate key material (#372), not a single " +
		"JSON document like every other entry in backedUpStores -- restoring it blind onto a new " +
		"host is more likely to be wrong than right (different hostname/IP SANs, a CA nothing has " +
		"trusted yet), and regenerating it is one restart away, so there is nothing here a restore " +
		"is actually saving.",
	"GeoIP.CachePath": "a cache of the country databases MikroView downloads from DB-IP, IPinfo and " +
		"MaxMind (#1352), not MikroView's own state -- the next refresh fetches them again. They are " +
		"also somebody else's data under their own licence terms (CC BY 4.0, CC BY-SA 4.0, the GeoLite " +
		"EULA), and a backup is a copy that travels. The API keys that fetch them are not excluded: " +
		"they ride in the settings store, still sealed under the retention key the way router backups are.",
	"OUI.CachePath": "a cache of IEEE's public MA-L registry (#410), not MikroView's own state -- the " +
		"next refresh re-fetches it in seconds, so a restore saves nothing. It is also somebody " +
		"else's data, published with no permission to redistribute it (see internal/oui.SourceURL), " +
		"and a backup is a copy that travels: keeping it out means an operator's backup carries " +
		"their network's evidence and not four megabytes of IEEE's registry.",
}

// jsonLinesStore is the one backedUpStores entry whose on-disk shape is
// not a single JSON document: internal/matchlog's append-only log, a
// sealed framed file since #1470. It is not read through
// persist.LoadDocument: -backup opens it with the key
// (matchlog.ReadLines) and carries its lines as plain JSON lines, per
// #853's "the backup envelope stays plain, readable JSON", and -restore
// seals them again under the restoring deployment's key
// (matchlog.WriteSealed), so the envelope's shape for it is the one v0.6
// wrote and a v0.6 backup still restores; a torn line in a v0.6 file is
// left out and said so in the log. Both need the key: the file
// cannot be read without it, and is never written in the clear (rule 2
// of the #853 amendment). internal/backup.Envelope holds
// each store as json.RawMessage, which requires exactly one JSON value --
// fine for every other store here, which is a single JSON object, but a
// match log with more than one line is many JSON values concatenated,
// and embedding that directly makes backup.Write fail outright the
// moment a second match is ever recorded (confirmed: "invalid character
// '{' after top-level value"). Wrapped as a base64 JSON string instead
// (see wrapForEnvelope/unwrapFromEnvelope below), which keeps the
// envelope's per-store value a single valid JSON value either way and
// needs no format-version bump -- the envelope's own doc comment already
// promises it never has to understand a store's shape.
const jsonLinesStore = "match_log"

// retainedEventsStore is a store name `-restore` recognizes that
// backedUpStores never produces and excludedFromBackup never has to
// document, because ordinary `-backup` never collects it: the retained
// corpus stays out of every backup mikroview itself writes, per
// docs/decisions/event-retention.md rule 6 (#394) -- that decision is
// about what `-backup` gathers off a live deployment, and is untouched
// here.
//
// What #959 adds is a controlled way for `-restore` to accept a
// purpose-built envelope carrying history that never went through
// ingest -- the demo's seven nights, generated by cmd/demo-history and
// loaded through `-restore` rather than by faking a live feed (see that
// issue's decision: "restore it, do not ingest it"). `-restore` is
// already an explicit, operator-invoked, -force-gated overwrite of this
// deployment's own state, so accepting one more named store there is a
// narrower door than reopening what `-backup` collects.
//
// The value is plain JSON (a []struct{ Event store.Event; ReceivedAt
// time.Time }, field tags "e"/"r" -- see cmd/demo-history's
// retainedRecord, which produces this store and is kept in step with
// runRestore's decoding by comment on both sides, not by a shared type),
// not the encrypted on-disk framing internal/retention/file.go writes:
// sealing it is this deployment's own job, done with this deployment's
// own key on the way in -- see runRestore's handling below -- the same
// division #853's amendment draws for every other store here ("the
// backup envelope stays plain, readable JSON -- the tools run with the
// key available").
const retainedEventsStore = "retained_events"

// retainedEventRecord is retainedEventsStore's per-event shape. See that
// constant's doc comment for why this is a small, independently-defined
// type rather than an import of internal/retention's own unexported
// record -- the two are wire-compatible by convention, not by sharing
// Go code.
type retainedEventRecord struct {
	Event      store.Event `json:"e"`
	ReceivedAt time.Time   `json:"r"`
}

// wrapForEnvelope prepares one store's raw bytes for backup.Write. Every
// store except jsonLinesStore is already a single JSON document and is
// carried as-is; jsonLinesStore is base64-wrapped into a JSON string
// (encoding/json's built-in []byte handling) since it is not.
func wrapForEnvelope(name string, data []byte) ([]byte, error) {
	if name != jsonLinesStore {
		return data, nil
	}
	wrapped, err := json.Marshal(data)
	if err != nil {
		return nil, fmt.Errorf("encoding %s for the backup: %w", name, err)
	}
	return wrapped, nil
}

// readMatchLogForBackup is runBackup's read of jsonLinesStore: the
// sealed log's lines as plain JSON lines, nil when there is nothing to
// carry. With no key, a match log on disk is refused rather than skipped
// -- a backup that silently left it out would read as complete -- and
// an absent or empty file is nothing to carry.
func readMatchLogForBackup(path string, key *retention.Key) ([]byte, error) {
	if key == nil {
		// #nosec G703 -- this deployment's own store path, from config.
		if fi, err := os.Stat(path); err == nil && fi.Size() > 0 {
			return nil, errors.New("the match log is sealed and cannot be read without history.keyFile -- " +
				"configure the key the server runs with and re-run -backup")
		}
		return nil, nil
	}
	return matchlog.ReadLines(path, key)
}

// unwrapFromEnvelope reverses wrapForEnvelope on restore.
func unwrapFromEnvelope(name string, raw []byte) ([]byte, error) {
	if name != jsonLinesStore {
		return raw, nil
	}
	var decoded []byte
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil, fmt.Errorf("decoding %s from the backup: %w", name, err)
	}
	return decoded, nil
}

// vaultStoreName is the router-backup vault's (#394) envelope key.
//
// It is deliberately not one of backedUpStores' entries above: that
// list assumes one name maps to one document persist.LoadDocument can
// read, and the vault is a directory of many per-router, per-generation
// files. It is also deliberately absent from excludedFromBackup's
// *Path-field guard (backup_coverage_test.go) for the same reason
// History.Dir is -- Backup.VaultDir is named Dir-style, not *Path, so
// the reflection walk never asks a question about it that would need
// answering there. Handled by its own bundling/restoring code instead
// (readVaultBundle, writeVaultBundle), called directly from runBackup
// and runRestore.
const vaultStoreName = "router_backup_vault"

// schemaStoreName is the data directory's schema document (#1238,
// internal/persist/schema.go) in the envelope, added by #1244.
//
// Like vaultStoreName just above, it is deliberately not a
// backedUpStores entry: its path is derived from dataDir(cfg), not a
// config.Config *Path field on its own, so it never trips
// backup_coverage_test.go's reflection walk either. Without it, a
// restore into an empty data directory read as schema 0 -- indistinguishable
// from an install that predates #1238 -- and the next start ran every
// migration again over data that was already in the new shape. Carrying
// schema.json with the rest of the bundle means a restore comes back
// stamped at the schema it was actually taken at.
//
// A backup taken by a build before #1238 never had a schema.json to
// carry, so its envelope simply lacks this entry -- runRestore treats
// that the same way a missing document always has: schema 0, correct
// for data that old.
const schemaStoreName = "schema"

// vaultBundle is the router-backup vault's envelope shape: every file
// under the vault directory, keyed by its path relative to it (a
// forward-slash path regardless of host OS, so a backup taken on one
// platform restores correctly on another). Every file is already
// encrypted -- internal/backupvault seals each one under the retention
// key before it ever reaches disk -- so a backup carries them exactly
// as they sit, and neither -backup nor -restore ever needs the
// retention key to move them, only to read them back afterwards.
type vaultBundle struct {
	Files map[string][]byte `json:"files"`
}

// vaultPath resolves rel (a forward-slash entry name, either one
// readVaultBundle just walked or one a restore envelope claims to carry)
// against dir and refuses anything that would not stay under it: an
// absolute rel, a ".." component, an empty name, or a join that
// filepath.Rel says lands outside dir once cleaned. gosec's G703 flags
// os.Stat/os.ReadFile/os.WriteFile on a path built from untrusted input
// regardless of which side builds it, and on the restore side that input
// really is untrusted -- a hostile envelope entry of "../../etc/cron.d/x"
// would otherwise write outside the vault directory entirely. The read
// side's path is already confined by WalkDir; routing it through the
// same check costs nothing and makes that explicit for the analyser
// instead of asking it to trust WalkDir's contract.
func vaultPath(dir, rel string) (string, error) {
	if rel == "" {
		return "", fmt.Errorf("empty file name in the router backup vault")
	}
	if filepath.IsAbs(rel) {
		return "", fmt.Errorf("%q is an absolute path, refusing", rel)
	}
	native := filepath.FromSlash(rel)
	for _, part := range strings.Split(native, string(filepath.Separator)) {
		if part == ".." {
			return "", fmt.Errorf("%q escapes the vault directory, refusing", rel)
		}
	}
	cleanDir := filepath.Clean(dir)
	joined := filepath.Join(cleanDir, native)
	if outside, err := filepath.Rel(cleanDir, joined); err != nil ||
		outside == ".." || strings.HasPrefix(outside, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%q escapes the vault directory, refusing", rel)
	}
	return joined, nil
}

// readVaultBundle walks dir and reads every file it holds into a
// vaultBundle. A vault directory that has never existed (no key ever
// configured, or nothing pushed yet) is not an error -- it is folded
// into the backup only when it holds something, same as every other
// store in runBackup's own loop.
func readVaultBundle(dir string) (vaultBundle, error) {
	bundle := vaultBundle{Files: map[string][]byte{}}
	// #nosec G703 -- the vault directory from this deployment's own config, not from a request.
	info, err := os.Stat(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return bundle, nil
		}
		return bundle, fmt.Errorf("router backup vault: %w", err)
	}
	if !info.IsDir() {
		return bundle, fmt.Errorf("router backup vault: %s is not a directory", dir)
	}
	// #nosec G703 -- same config-owned directory; every entry it yields is re-checked by vaultPath below.
	err = filepath.WalkDir(dir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		slashRel := filepath.ToSlash(rel)
		safePath, err := vaultPath(dir, slashRel)
		if err != nil {
			return fmt.Errorf("router backup vault: %w", err)
		}
		data, err := os.ReadFile(safePath)
		if err != nil {
			return err
		}
		bundle.Files[slashRel] = data
		return nil
	})
	if err != nil {
		return vaultBundle{}, fmt.Errorf("router backup vault: reading %s: %w", dir, err)
	}
	return bundle, nil
}

// writeVaultBundle restores bundle's files under dir. The caller
// (runRestore) has already run the same not-force-and-already-exists
// check every other store gets, before any file anywhere was touched --
// this only ever writes, it never decides whether it is allowed to.
//
// bundle.Files' keys come straight from the restore envelope, which is
// as untrusted as the rest of that file's contents: nothing upstream of
// here has ever checked that an entry name stays under dir. Every entry
// is routed through vaultPath before it touches disk, so a hostile
// envelope entry such as "../../etc/cron.d/x" is refused instead of
// writing outside the vault directory.
func writeVaultBundle(dir string, bundle vaultBundle) error {
	for rel, data := range bundle.Files {
		path, err := vaultPath(dir, rel)
		if err != nil {
			return fmt.Errorf("router backup vault: %w", err)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return fmt.Errorf("router backup vault: %w", err)
		}
		// Atomic like every other publish here: a router backup found
		// short at the moment it is needed is worse than one missing.
		if err := persist.WriteFileAtomic(path, data, 0o600); err != nil {
			return fmt.Errorf("router backup vault: %w", err)
		}
	}
	return nil
}

// refuseBackupOnPostgres is the deployment split the owner settled when
// the one-way migration was built: choosing Postgres is choosing its
// backup tooling.
//
// A second, partial mechanism is worse than none. It invites someone to
// restore an envelope over a live database and find the gap during a
// recovery, and a restore that could write JSON into Postgres is exactly
// the rollback path the one-way decision deliberately withholds.
func refuseBackupOnPostgres(cfg config.Config, cmd string) error {
	if cfg.Postgres.DSNFile == "" {
		return nil
	}
	return fmt.Errorf("%s is for JSON deployments. This one keeps its state in Postgres "+
		"(postgres.dsnFile is set), so back it up with your database's own tooling -- pg_dump or "+
		"your provider's snapshots. That is the expectation that came with choosing Postgres, and a "+
		"second half-mechanism covering only some of the state is worse than none", cmd)
}

func runBackup(args []string) int {
	logger := logging.New("backup")
	dest, ok := firstNonFlag(args)
	if !ok {
		logger.Error("usage: mikroview -backup <file> [-force]")
		return 2
	}

	cfg, err := config.LoadWithoutSecretFiles(os.Getenv("MIKROVIEW_CONFIG"))
	if err != nil {
		logger.Error(fmt.Sprintf("config: %v", err))
		return 1
	}
	if err := refuseBackupOnPostgres(cfg, "-backup"); err != nil {
		logger.Error(err.Error())
		return 1
	}

	// #853: decrypt under history.keyFile when one is configured, so the
	// envelope this produces stays plain, readable JSON either way -- the
	// backup runs with the key available, same as the server. This is
	// deliberately its own key load rather than persistence.backendFor's
	// (storage.go's) policy: that policy also decides whether the *live
	// server* persists a store at all with no key configured, which is a
	// different question from "read whatever is actually on this disk",
	// the one -backup answers. A file predating #853, or written by a
	// deployment that has since removed its key, is still backed up as
	// the plain JSON it actually is.
	ctx := context.Background()
	ourKey, keyErr := retention.LoadKey(cfg.History.KeyFile)
	if keyErr != nil && keyErr != retention.ErrNoKey {
		logger.Error(fmt.Sprintf("history.keyFile is set but could not be used: %v -- refusing rather than guessing whether stores are encrypted", keyErr))
		return 1
	}

	stores := map[string][]byte{}
	for _, s := range backedUpStores(cfg) {
		if s.Path == "" {
			continue
		}
		var data []byte
		var err error
		if s.Name == jsonLinesStore {
			data, err = readMatchLogForBackup(s.Path, ourKey)
		} else {
			data, _, err = persist.LoadDocument(ctx, backupReaderFor(s.Path, s.Name, ourKey))
		}
		if err != nil {
			logger.Error(fmt.Sprintf("reading %s (%s): %v", s.Name, s.Path, err))
			return 1
		}
		if data == nil {
			continue // never written; nothing to carry
		}
		wrapped, err := wrapForEnvelope(s.Name, data)
		if err != nil {
			logger.Error(err.Error())
			return 1
		}
		stores[s.Name] = wrapped
	}

	// The router-backup vault (#394) is a directory of many per-router,
	// per-generation files, not a single JSON document backedUpStores'
	// loop above can read through persist.LoadDocument -- see
	// vaultStoreName's own doc comment for why it is bundled separately
	// rather than added to that list. Folded in only when it holds
	// something, same "nothing to carry" reasoning the loop above
	// applies to every other store.
	vaultDir := backupVaultDirectory(cfg)
	bundle, err := readVaultBundle(vaultDir)
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	if len(bundle.Files) > 0 {
		encoded, err := json.Marshal(bundle)
		if err != nil {
			logger.Error(fmt.Sprintf("encoding the router backup vault for the backup: %v", err))
			return 1
		}
		stores[vaultStoreName] = encoded
	}

	// Each account's account background image (#1684): content the account
	// chose and uploaded, which nothing else can rebuild. A bundle of one
	// record per account, like the vault just above; a damaged record is
	// skipped with a warning rather than failing the backup.
	backgroundsEntry, backgroundsSkipped, err := readAccountBackgroundBundle(ctx, accountBackgroundsDir(cfg), ourKey, logger)
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	if backgroundsEntry != nil {
		stores[accountBackgroundsStore] = backgroundsEntry
	}

	// schema.json (#1238) is not a document backedUpStores' loop above
	// reads through persist.LoadDocument -- see schemaStoreName's own
	// doc comment for why it is not one of that list's entries. Carried
	// as-is, like every other store already written in the clear: it
	// holds no operator data, so it needs no encryption pass even when
	// history.keyFile is configured. A build before #1238 never wrote
	// one, and that missing-document case is folded into the same
	// "nothing to carry" reasoning as every other store here -- os.Stat
	// via os.ReadFile's os.IsNotExist just skips it rather than erroring.
	schemaPath := filepath.Join(dataDir(cfg), persist.SchemaDocumentName)
	// #nosec G304 G703 -- this deployment's own data directory, from config, not from a request.
	schemaData, err := os.ReadFile(schemaPath)
	if err != nil && !os.IsNotExist(err) {
		logger.Error(fmt.Sprintf("reading %s: %v", schemaPath, err))
		return 1
	}
	if err == nil {
		stores[schemaStoreName] = schemaData
	}

	if len(stores) == 0 {
		logger.Error("no store files exist yet -- nothing to back up")
		return 1
	}

	if err := writeBackup(dest, forceFlag(args), stores); err != nil {
		logger.Error(err.Error())
		return 1
	}
	logger.Info(fmt.Sprintf("wrote %d store(s) to %s", len(stores), dest))
	if backgroundsSkipped > 0 {
		logger.Warn(fmt.Sprintf("Account background images: %d skipped as damaged or unreadable; "+
			"see the warnings above for which accounts", backgroundsSkipped))
	}
	fmt.Println("This file contains your accounts, API tokens, recovery-key digests and config snapshots.")
	fmt.Println("Treat it exactly as you would the data directory itself.")
	return 0
}

// writeBackup writes the backup with mode 0600.
//
// Without -force the file is created with O_EXCL. O_EXCL matters beyond
// refusing to clobber: opening an existing file ignores perm entirely, so
// a backup written over a world-readable placeholder would silently
// inherit it.
//
// With -force the backup is a crash-safe replace (#1488), the same
// pattern as persist.WriteFileAtomic: a temp file created with O_EXCL in
// dest's own directory is written, fsynced and closed, then renamed over
// dest, and the directory is fsynced. The earlier backup is untouched
// until the new one is complete, so a failure or a kill part-way leaves
// it byte-for-byte as it was. A dest that is a symlink keeps being one:
// all of that happens to the file it points at (#1578). WriteFileAtomic itself is not reused: it
// takes the whole payload as []byte and opens its own file, where this
// streams the gzip envelope through the openBackupFile seam.
func writeBackup(dest string, force bool, stores map[string][]byte) error {
	if dir := filepath.Dir(dest); dir != "" && !force {
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		if fi, err := os.Stat(dir); err == nil && fi.Mode().Perm()&0o007 != 0 {
			return fmt.Errorf("refusing to write a backup into %s, which is world-readable -- "+
				"this file carries your accounts, recovery-key digests and config snapshots. Choose a private "+
				"directory, or pass -force if you are certain", dir)
		}
	}

	// final is the file the backup ends up in, and shown is how messages
	// name it: what the operator typed, plus the real file behind a link.
	target, final, shown := dest, dest, dest
	var f backupFile
	var err error
	if force {
		final, err = resolveBackupLink(dest)
		if err != nil {
			return err
		}
		if final != dest {
			shown = fmt.Sprintf("%s (a link to %s)", dest, final)
		}
		target, f, err = createBackupTemp(final)
		if err != nil {
			if errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EROFS) {
				err = fmt.Errorf("a temporary file has to be created in the same folder first -- if this is a single file "+
					"mounted into a container, mount its folder instead, or choose another name: %w", err)
			}
			return fmt.Errorf("could not write the backup to %s; nothing has been changed: %w", shown, err)
		}
	} else {
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		f, err = openBackupFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	}
	if err != nil {
		if os.IsExist(err) {
			return fmt.Errorf("%s already exists -- refusing to overwrite it. "+
				"Choose another name, or pass -force", dest)
		}
		return err
	}
	// Durable write (#1483): write, fsync, close, each error checked, so
	// success is only reported for a backup known to be on disk. The
	// chmod pins 0600 against a umask that would narrow it further.
	// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
	err = os.Chmod(target, 0o600)
	if err == nil {
		err = backup.Write(f, version, stores)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil && force {
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		err = os.Rename(target, final)
		if errors.Is(err, syscall.EBUSY) {
			err = fmt.Errorf("a file mounted on its own cannot be replaced -- mount its folder instead, "+
				"or choose another name: %w", err)
		}
	}
	if err != nil {
		// target is always a file this run created: dest itself without
		// -force, the temp file with it.
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		if rmErr := os.Remove(target); rmErr != nil && !os.IsNotExist(rmErr) {
			return fmt.Errorf("the backup is incomplete and could not be removed (%v); delete %s and do not use it: %w", rmErr, target, err)
		}
		if force {
			return fmt.Errorf("the backup is incomplete and has been removed; any earlier %s is unchanged: %w", shown, err)
		}
		return fmt.Errorf("the backup is incomplete and has been removed: %w", err)
	}
	if force {
		syncDir(filepath.Dir(final))
	}
	return nil
}

// maxBackupLinks bounds a chain of links, as the kernel's own limit does.
const maxBackupLinks = 40

// backupLinkOwner reports the uid that owns a link, from its Lstat. A variable so tests can stand in another owner.
var backupLinkOwner = func(fi os.FileInfo) (uid uint32, ok bool) {
	st, isStat := fi.Sys().(*syscall.Stat_t)
	if !isStat {
		return 0, false
	}
	return st.Uid, true
}

// resolveBackupLink returns the file dest leads to when dest is a symlink,
// through a chain of them if need be, and dest itself when it is not. The
// last link may point at a file that does not exist yet, which is why
// filepath.EvalSymlinks alone does not do.
func resolveBackupLink(dest string) (string, error) {
	// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
	fi, err := os.Lstat(dest)
	if err != nil || fi.Mode()&os.ModeSymlink == 0 {
		return dest, nil // no link here; creating the temp file reports any real problem
	}
	// Following the links by hand below skips the kernel's own refusals (a
	// loop, or fs.protected_symlinks on a link someone else planted in a
	// shared folder), so let the kernel follow them once first.
	// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
	fi, err = os.Stat(dest)
	if err != nil && !os.IsNotExist(err) {
		return "", fmt.Errorf("%s is a link that cannot be followed; nothing has been changed: %w", dest, err)
	}
	if err == nil && !fi.Mode().IsRegular() {
		return "", fmt.Errorf("%s is a link to something that is not a regular file; nothing has been changed", dest)
	}
	cur := dest
	for range maxBackupLinks {
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		fi, err := os.Lstat(cur)
		if err != nil && !os.IsNotExist(err) {
			return "", fmt.Errorf("%s is a link that cannot be followed; nothing has been changed: %w", dest, err)
		}
		// Split, not Dir: Dir tidies "a/../b" by its text, which names a
		// different folder when a is itself a link.
		dir, base := filepath.Split(cur)
		if err != nil || fi.Mode()&os.ModeSymlink == 0 {
			if dir == "" {
				dir = "."
			}
			realDir, err := filepath.EvalSymlinks(dir)
			if err != nil {
				return "", fmt.Errorf("%s is a link to %s, whose folder cannot be reached; nothing has been changed: %w", dest, cur, err)
			}
			return filepath.Join(realDir, base), nil
		}
		// Only a link the operator or root owns is followed, in any folder.
		// fs.protected_symlinks is similar but covers only sticky
		// world-writable folders, and a host can turn it off.
		uid, ok := backupLinkOwner(fi)
		if !ok {
			return "", fmt.Errorf("%s is a link whose owner cannot be read, so it may be owned by another user; "+
				"nothing has been changed", cur)
		}
		if uid != 0 && int64(uid) != int64(os.Geteuid()) {
			return "", fmt.Errorf("%s is a link owned by another user, so it is not followed; nothing has been changed. "+
				"Check where it points, then name that file instead", cur)
		}
		next, err := os.Readlink(cur)
		if err != nil {
			return "", fmt.Errorf("%s is a link that cannot be followed; nothing has been changed: %w", dest, err)
		}
		if !filepath.IsAbs(next) {
			next = dir + next
		}
		cur = next
	}
	return "", fmt.Errorf("%s leads through more than %d links; nothing has been changed", dest, maxBackupLinks)
}

// createBackupTemp creates, with O_EXCL and mode 0600, a temp file next
// to dest whose name marks it as temporary. It goes through
// openBackupFile so tests can inject write, sync and close failures.
func createBackupTemp(dest string) (string, backupFile, error) {
	var lastErr error
	for i := 0; i < 10; i++ {
		var rnd [8]byte
		if _, err := rand.Read(rnd[:]); err != nil {
			return "", nil, err
		}
		name := filepath.Join(filepath.Dir(dest), "."+filepath.Base(dest)+".tmp-"+hex.EncodeToString(rnd[:]))
		// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
		f, err := openBackupFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			return name, f, nil
		}
		if !os.IsExist(err) {
			return "", nil, err
		}
		lastErr = err
	}
	return "", nil, fmt.Errorf("could not create a temporary file beside %s: %w", dest, lastErr)
}

// syncDir fsyncs dir so a rename into it survives a crash. Best effort,
// as in persist.WriteFileAtomic: some filesystems refuse to sync a
// directory, which costs durability of the rename, not the bytes.
func syncDir(dir string) {
	// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}

// backupFile is what writeBackup writes through; an *os.File, or a test
// double whose Sync or Close fails.
type backupFile interface {
	io.Writer
	Sync() error
	Close() error
}

var openBackupFile = func(name string, flag int, perm os.FileMode) (backupFile, error) {
	return os.OpenFile(name, flag, perm)
}

func runRestore(args []string) int {
	logger := logging.New("restore")
	src, ok := firstNonFlag(args)
	if !ok {
		logger.Error("usage: mikroview -restore <file> [-force]")
		return 2
	}

	cfg, err := config.LoadWithoutSecretFiles(os.Getenv("MIKROVIEW_CONFIG"))
	if err != nil {
		logger.Error(fmt.Sprintf("config: %v", err))
		return 1
	}
	if err := refuseBackupOnPostgres(cfg, "-restore"); err != nil {
		logger.Error(err.Error())
		return 1
	}

	// #853: the key every store is sealed under as it is written back,
	// matching what the running server expects to find there. Having none
	// is settled in the validation pass below, once it is known what the
	// backup carries: only the router-backup vault (its files are already
	// sealed) and the schema document are written without one.
	ctx := context.Background()
	ourKey, keyErr := retention.LoadKey(cfg.History.KeyFile)
	if keyErr != nil && keyErr != retention.ErrNoKey {
		logger.Error(fmt.Sprintf("history.keyFile is set but could not be used: %v -- nothing has been changed", keyErr))
		return 1
	}

	// #nosec G703 -- operator-supplied CLI path; see the note on firstNonFlag.
	f, err := os.Open(src)
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer func() { _ = f.Close() }()

	// Parsed and fully validated before anything on disk is touched.
	env, err := backup.Read(f)
	if err != nil {
		logger.Error(fmt.Sprintf("%v -- nothing has been changed", err))
		return 1
	}

	// retainedEventsStore is pulled out and validated here, before the
	// known-store loop below, for two reasons: it must not trip that
	// loop's "unknown store" refusal (backedUpStores never lists it -- see
	// its own doc comment), and its own decode failure must be caught in
	// the same fully-validated-before-anything-is-touched pass everything
	// else here gets.
	var retainedEvents []retainedEventRecord
	haveRetainedEvents := false
	if raw, ok := env.Stores[retainedEventsStore]; ok {
		haveRetainedEvents = true
		delete(env.Stores, retainedEventsStore)
		if err := json.Unmarshal(raw, &retainedEvents); err != nil {
			logger.Error(fmt.Sprintf("backup: store %q did not decode: %v -- nothing has been changed", retainedEventsStore, err))
			return 1
		}
		if ourKey == nil {
			logger.Error(fmt.Sprintf("this backup carries retained corpus history (store %q) but no "+
				"history.keyFile is configured on this deployment -- refusing to write custody data to "+
				"disk with nothing to encrypt it under. Nothing has been changed", retainedEventsStore))
			return 1
		}
	}

	// schemaStoreName is pulled out and validated here for the same two
	// reasons as retainedEventsStore just above: it must not trip the
	// known-store loop below (backedUpStores never lists it -- see its
	// own doc comment), and the downgrade guard has to run in the same
	// fully-validated-before-anything-is-touched pass as everything
	// else -- a bundle stamped newer than this build knows gets the same
	// refusal opening it directly would (persist.CheckFileSchema), with
	// nothing yet written. A bundle with no schemaStoreName entry (taken
	// by a build before #1238) is not an error: schemaData stays nil and
	// nothing is written for it below, which restores as schema 0 --
	// correct for data that old.
	schemaPath := filepath.Join(dataDir(cfg), persist.SchemaDocumentName)
	var schemaData []byte
	haveSchema := false
	if raw, ok := env.Stores[schemaStoreName]; ok {
		haveSchema = true
		delete(env.Stores, schemaStoreName)
		if err := persist.CheckSchemaDocument(dataDir(cfg), raw); err != nil {
			logger.Error(fmt.Sprintf("%v -- nothing has been changed", err))
			return 1
		}
		schemaData = raw
	}

	known := map[string]string{}
	for _, s := range backedUpStores(cfg) {
		known[s.Name] = s.Path
	}
	// Stores a past release retired (see retiredStores) are pulled out
	// and logged here, before the known-store loop below could call them
	// unknown -- the same pull-out-and-handle-first shape
	// retainedEventsStore and schemaStoreName above already use, so a
	// bundle made before a store's retirement still restores everything
	// it still recognises instead of the whole backup being refused.
	retiredStoresIn(env.Stores, logger)
	// decoded holds the bytes each store will actually be written with --
	// unwrapped up front, in the same fully-validated-before-anything-is-
	// touched pass as the known-store checks below, so a corrupt
	// jsonLinesStore entry is refused before any file is touched rather
	// than after some other store has already been restored.
	//
	// vaultStoreName is checked and decoded here too, but never added to
	// decoded/known: it is a directory of many files, not one -- see its
	// own doc comment. vaultBundleToRestore carries it through this same
	// validate-everything-first pass instead.
	decoded := map[string][]byte{}
	var vaultBundleToRestore *vaultBundle
	// The account background images (#1684) are a bundle too, validated
	// record by record here; a bad record is dropped, not fatal.
	var backgroundsToRestore map[string][]byte
	haveBackgrounds := false
	backgroundsDir := accountBackgroundsDir(cfg)
	for name, raw := range env.Stores {
		if name == accountBackgroundsStore {
			haveBackgrounds = true
			if backgroundsDir == "" {
				logger.Error(fmt.Sprintf("backup carries store %q but this config has no preferences path "+
					"to keep it beside -- nothing has been changed", name))
				return 1
			}
			recs, err := validateAccountBackgroundBundle(raw, logger)
			if err != nil {
				logger.Error(fmt.Sprintf("%v -- nothing has been changed", err))
				return 1
			}
			backgroundsToRestore = recs
			continue
		}
		if name == vaultStoreName {
			var b vaultBundle
			if err := json.Unmarshal(raw, &b); err != nil {
				logger.Error(fmt.Sprintf("backup's router backup vault does not parse: %v -- nothing has been changed", err))
				return 1
			}
			vaultBundleToRestore = &b
			continue
		}
		if _, ok := known[name]; !ok {
			logger.Error(fmt.Sprintf("backup carries an unknown store %q -- refusing rather than "+
				"guessing where it belongs. Nothing has been changed", name))
			return 1
		}
		if known[name] == "" {
			logger.Error(fmt.Sprintf("backup carries store %q but this config has no path for it -- "+
				"nothing has been changed", name))
			return 1
		}
		data, err := unwrapFromEnvelope(name, raw)
		if err != nil {
			logger.Error(fmt.Sprintf("%v -- nothing has been changed", err))
			return 1
		}
		if name == jsonLinesStore && ourKey == nil {
			logger.Error(fmt.Sprintf("this backup carries a match log (store %q) but no history.keyFile is "+
				"configured on this deployment -- the match log is sealed under the key and is never written "+
				"in the clear. Nothing has been changed", jsonLinesStore))
			return 1
		}
		if name == jsonLinesStore {
			skipped, err := matchlog.ValidateLines(data)
			if err != nil {
				logger.Error(fmt.Sprintf("backup: store %q: %v -- nothing has been changed", jsonLinesStore, err))
				return 1
			}
			if skipped > 0 {
				logger.Warn(fmt.Sprintf("backup: store %q: %d line(s) do not decode and are left out of the restored match log -- "+
					"a torn write from an unclean shutdown, which the release that wrote the backup skipped on replay too", jsonLinesStore, skipped))
			}
		}
		decoded[name] = data
	}
	// One check for every store written as a document, -force or not: the
	// server only ever opens them sealed, so writing them in the clear
	// would expose them and still not give a working install.
	if ourKey == nil && (len(decoded) > 0 || len(backgroundsToRestore) > 0) {
		logger.Error("this backup carries stores that are only ever written sealed, but no history.keyFile is " +
			"configured on this deployment -- mount the key and run the restore again. Nothing has been changed")
		return 1
	}

	vaultDir := backupVaultDirectory(cfg)
	const forceAdvice = "Re-run with -force once you are sure -- copy the data directory " +
		"somewhere safe first if you want a way back to what is on it now"
	if !forceFlag(args) {
		for name := range env.Stores {
			if name == vaultStoreName || name == accountBackgroundsStore {
				continue
			}
			if _, err := os.Stat(known[name]); err == nil {
				logger.Error(fmt.Sprintf("%s already exists (store %q) -- refusing to overwrite live "+
					"state. %s", known[name], name, forceAdvice))
				return 1
			}
		}
		if haveBackgrounds && accountDirHasRecords(backgroundsDir) {
			logger.Error(fmt.Sprintf("%s already exists and is not empty (store %q) -- refusing to "+
				"overwrite live state. %s", backgroundsDir, accountBackgroundsStore, forceAdvice))
			return 1
		}
		if vaultBundleToRestore != nil {
			if entries, err := os.ReadDir(vaultDir); err == nil && len(entries) > 0 {
				logger.Error(fmt.Sprintf("%s already exists and is not empty (store %q) -- refusing to "+
					"overwrite live state. %s", vaultDir, vaultStoreName, forceAdvice))
				return 1
			}
		}
		if haveRetainedEvents {
			dir := historyDirectory(cfg)
			if held, err := retention.DaysHeld(dir); err == nil && len(held) > 0 {
				logger.Error(fmt.Sprintf("%s already holds retained events -- refusing to overwrite live "+
					"state. %s", dir, forceAdvice))
				return 1
			}
		}
		if haveSchema {
			// #nosec G703 -- this deployment's own data directory, from config, not from a request.
			if _, err := os.Stat(schemaPath); err == nil {
				logger.Error(fmt.Sprintf("%s already exists (store %q) -- refusing to overwrite live "+
					"state. %s", schemaPath, schemaStoreName, forceAdvice))
				return 1
			}
		}
	}

	// Before a store or the schema document is written, its current
	// bytes are recorded -- the raw bytes if it exists (plain
	// os.ReadFile, never decode/decrypt: putting it back never needs to
	// understand it, only to reproduce it), or that nothing is there
	// yet. rollback below uses this to put every target the loop or the
	// schema step already touched back exactly as it was found, so one
	// store's write failing partway through does not leave a mix of
	// restored and pre-restore stores with nothing done about it (the
	// v0.6.0 audit's Robustness stage, #1257, owner ruling 11a).
	type priorState struct {
		data    []byte
		existed bool
	}
	before := map[string]priorState{}
	recordPriorState := func(path string) error {
		if _, ok := before[path]; ok {
			return nil
		}
		// #nosec G703 -- a store path from this deployment's own config (known[name]) or schemaPath, never from the restore file.
		data, readErr := os.ReadFile(path)
		switch {
		case readErr == nil:
			before[path] = priorState{data: data, existed: true}
		case os.IsNotExist(readErr):
			before[path] = priorState{}
		default:
			return readErr
		}
		return nil
	}
	// restoreMarkerName (storage_preflight.go) goes down before the first
	// byte of any store or schema.json is touched, and startup refuses to
	// run while it exists -- see checkNoRestoreInProgress. rollback below
	// removes it again once every target it touched is confirmed back to
	// its pre-restore state, since at that point there is no mixture left
	// to warn a startup about; if rollback itself cannot fully put
	// everything back, the marker is left in place on purpose.
	restoreMarker := restoreMarkerPath(cfg)
	markerBody := "A restore (mikroview -restore " + src + " -force) began overwriting this data " +
		"directory and did not finish. If mikroview refused to start because of this file, re-run " +
		"that same -restore command again, or replace this data directory with your own copy of it.\n"
	if err := persist.WriteFileAtomic(restoreMarker, []byte(markerBody), 0o600); err != nil {
		logger.Error(fmt.Sprintf("writing the restore marker at %s: %v -- nothing has been changed", restoreMarker, err))
		return 1
	}

	// rollback puts every target already recorded in before back to what
	// it held before this restore touched it -- persist.WriteFileAtomic
	// for one that existed, os.Remove for one that did not -- then logs
	// the one failure that triggered it. A path that cannot itself be
	// put back is named inline, so the operator knows exactly which
	// files are left mixed rather than finding out later.
	rollback := func(cause string) {
		var mixed []string
		for path, prior := range before {
			var restoreErr error
			if prior.existed {
				restoreErr = persist.WriteFileAtomic(path, prior.data, 0o600)
			} else {
				restoreErr = os.Remove(path)
				if restoreErr != nil && os.IsNotExist(restoreErr) {
					restoreErr = nil
				}
			}
			if restoreErr != nil {
				mixed = append(mixed, fmt.Sprintf("%s: %v", path, restoreErr))
			}
		}
		msg := cause + " -- the data directory has been returned to its pre-restore state"
		if len(mixed) > 0 {
			msg += "; could not be returned: " + strings.Join(mixed, "; ")
		} else if err := os.Remove(restoreMarker); err != nil && !os.IsNotExist(err) {
			msg += fmt.Sprintf("; the restore marker at %s could not be removed: %v -- startup will "+
				"refuse to run until it is deleted by hand", restoreMarker, err)
		}
		logger.Error(msg)
	}

	// Write every store through its backend -- persist.Backend.Save
	// already does the atomic temp-file/fsync/rename dance, sealing on the
	// way: ourKey is non-nil whenever decoded holds anything, checked in
	// the validation pass above. This never goes through
	// OpenWithBackend/persist.Open (issue #378's read-and-decode path):
	// Save only ever writes the bytes it is given, so a document that
	// would make a normal boot refuse to start (an unreadable accounts
	// file, say) is still one --restore can overwrite.
	for name, data := range decoded {
		path := known[name]
		if err := recordPriorState(path); err != nil {
			rollback(fmt.Sprintf("reading the current contents of %s (store %q) to be able to roll back: %v", path, name, err))
			return 1
		}
		if name == jsonLinesStore {
			// Sealed again under this deployment's key, whatever key
			// (or, from v0.6, none) the backup was taken under.
			if err := matchlog.WriteSealed(path, ourKey, data); err != nil {
				rollback(fmt.Sprintf("writing %s (store %q): %v", path, name, err))
				return 1
			}
			continue
		}
		backend := persist.NewEncryptedFileBackend(path, name, ourKey)
		// The version to overwrite with, read without needing the
		// existing document to actually decrypt -- see
		// persist.EncryptedFileBackend.Version's doc comment.
		expect, _, err := backend.Version(ctx)
		if err != nil {
			rollback(fmt.Sprintf("reading the current version of %s (store %q): %v", path, name, err))
			return 1
		}
		if _, err := backend.Save(ctx, data, expect); err != nil {
			rollback(fmt.Sprintf("writing %s (store %q): %v", path, name, err))
			return 1
		}
	}
	if haveSchema {
		if err := recordPriorState(schemaPath); err != nil {
			rollback(fmt.Sprintf("reading the current contents of %s (store %q) to be able to roll back: %v", schemaPath, schemaStoreName, err))
			return 1
		}
		// Written raw, like it was read in runBackup: schema.json holds
		// no operator data (see its own doc comment in
		// internal/persist/schema.go), so there is no encryption pass to
		// reverse here, only the same atomic-publish-by-rename every
		// other document in the data directory gets.
		if err := persist.WriteFileAtomic(schemaPath, schemaData, 0o600); err != nil {
			rollback(fmt.Sprintf("writing %s (store %q): %v", schemaPath, schemaStoreName, err))
			return 1
		}
	}

	// Every store and, if the backup carried one, schema.json have now
	// landed together -- the mixture #1293 is about can no longer happen.
	// The marker itself stays down, though: the vault bundle and retained
	// corpus below are not stores in that sense (see their own comments)
	// and fall outside rollback's coverage, so a failure writing either
	// of them still leaves this data directory silently incomplete. The
	// marker is what catches that on the next boot, so it is only
	// removed once those writes have landed too, at the very end of this
	// function.

	if vaultBundleToRestore != nil {
		if err := writeVaultBundle(vaultDir, *vaultBundleToRestore); err != nil {
			logger.Error(err.Error())
			return 1
		}
	}

	// The account background images, sealed through their collection --
	// outside rollback like the vault bundle, for the same reason.
	if haveBackgrounds {
		if err := writeAccountBackgroundBundle(ctx, backgroundsDir, ourKey, backgroundsToRestore); err != nil {
			logger.Error(err.Error())
			return 1
		}
	}

	// The retained corpus, if the envelope carried one: sealed on the way
	// in through internal/retention.Store, the same encrypted per-day
	// framing a live process writes, under this deployment's own key --
	// never the encrypted bytes themselves, which is what
	// retainedEventsStore's own doc comment means by "the tools run with
	// the key available". Written after every other store and the schema
	// document: those now land together or roll back together on failure
	// (#1257, owner ruling 11a), but the vault bundle above and this
	// retained corpus still follow separately, outside that rollback --
	// neither is a single document the way a store or schema.json is, so
	// neither fits before/rollback's record-raw-bytes-and-put-them-back
	// shape: the vault bundle is a directory of many per-router,
	// per-generation files, and the retained corpus is its own
	// append-only store.
	if haveRetainedEvents {
		dir := historyDirectory(cfg)
		// #nosec G703 -- history.dir from this deployment's own config, not from a request.
		if err := os.MkdirAll(dir, 0o700); err != nil {
			logger.Error(fmt.Sprintf("creating %s for the retained corpus: %v", dir, err))
			return 1
		}
		rs, err := retention.Open(retention.Options{Dir: dir, Key: ourKey, Days: cfg.History.Days, MaxBytes: cfg.History.MaxBytes})
		if err != nil {
			logger.Error(fmt.Sprintf("opening %s for the retained corpus: %v", dir, err))
			return 1
		}
		for _, rec := range retainedEvents {
			ev := rec.Event
			ev.ReceivedAt = rec.ReceivedAt
			rs.Append(ev)
		}
		// Close flushes whatever Append buffered and stops the flusher --
		// see retention.Store.Close's own doc comment. No separate Flush
		// call is needed first.
		if err := rs.Close(); err != nil {
			logger.Error(fmt.Sprintf("writing the retained corpus to %s: %v", dir, err))
			return 1
		}
		logger.Info(fmt.Sprintf("restored %d retained event(s) into %s", len(retainedEvents), dir))
	}

	// Everything the backup carried -- stores, schema.json, the vault
	// bundle and the retained corpus -- is now on disk, so the marker's
	// job is done: a crash from here on has nothing left to finish.
	// Removed last on purpose, so a crash or error partway through the
	// vault bundle or retained-corpus writes above leaves the marker in
	// place and the next boot refuses to start on a silently incomplete
	// restore, the same way an in-loop failure does via rollback.
	markerErr := os.Remove(restoreMarker)

	// The restored accounts do not know the browser cookies issued since
	// the backup was made, so every admin could be held at once (#1832).
	// Done after the marker is gone and outside rollback: the data
	// directory is complete by now, and each account is saved atomically,
	// so a crash or failure here leaves a good restore in which some
	// accounts may still be held, which -forget-browsers puts right. Before
	// the marker's removal, a crash here would block start-up for nothing.
	// Done even if the marker could not be removed, because the operator is
	// then told to delete it by hand and start.
	if _, ok := decoded[authStoreAccounts]; ok {
		forgetRestoredBrowsers(logger, known[authStoreAccounts], ourKey)
	}

	if markerErr != nil && !os.IsNotExist(markerErr) {
		logger.Error(fmt.Sprintf("restore finished but the marker at %s could not be removed: %v -- "+
			"startup will refuse to run until it is deleted by hand", restoreMarker, markerErr))
		return 1
	}

	logger.Info(fmt.Sprintf("restored %d store(s) from %s (created %s by %s)",
		len(env.Stores), src, env.Created.Format("2006-01-02 15:04 MST"), env.AppVersion))
	return 0
}

// forgetRestoredBrowsers forgets the browsers and countries every account in
// the accounts file just restored to path remembers, and logs one line about
// it. A failure is a warning only: the restore stands.
func forgetRestoredBrowsers(logger *slog.Logger, path string, key *retention.Key) {
	const held = "the restore stands, but the first sign-in to an account may be held as coming from a new browser: "
	const advice = "Once that is put right, run `mikroview -forget-browsers`"
	store, err := gauntlet.OpenStore(persist.NewEncryptedFileBackend(path, authStoreAccounts, key), quietStoreOptions())
	if err != nil {
		logger.Warn(fmt.Sprintf("%sthe restored accounts could not be opened: %v. %s", held, err, advice))
		return
	}
	done, total, err := forgetAllKnownBrowsers(store)
	if err != nil {
		logger.Warn(fmt.Sprintf("%s%v (%d of %d account(s) done). %s", held, err, done, total, advice))
		return
	}
	logger.Info(fmt.Sprintf("remembered browsers and countries forgotten for %d restored account(s): the next sign-in to each is not held", done))
}

// firstNonFlag picks the path argument out of args, so `-backup x -force`
// and `-backup -force x` both work.
//
// This is the single point every path-taking CLI command reads its
// argument through -- -backup, -restore and -migrate-data -- and it is
// what the "operator-supplied path" note on the #nosec G703 annotations
// in this file and migrate_cli.go refers to. gosec's taint analysis
// follows the value from here to each os.* call and reports a path
// traversal at every one.
//
// It is not one. Path traversal is crossing a boundary you were meant to
// stay inside; there is no boundary here. The value is a path the
// operator typed into their own shell, and the process runs as them, so
// every path they can reach this way is one they could already reach
// with cp. Cleaning the path was tried and changes nothing -- gosec does
// not treat filepath.Clean as a sanitiser -- so it would have been
// obfuscation rather than a fix.
//
// The rule stays enabled because the shape it is looking for would be
// real if a path ever arrived from an HTTP request instead.
func firstNonFlag(args []string) (string, bool) {
	for _, a := range args {
		if a != "" && a[0] != '-' {
			return a, true
		}
	}
	return "", false
}
