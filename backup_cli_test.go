// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// openAccountsAt opens an accounts file the way the server opens it
// (#1202): sealed under a key, and anything else -- a plaintext JSON
// document included (ruling 19, no sealing in place) -- refused. The key
// is a fixed test one, so a file sealed under it opens again under it.
func openAccountsAt(t *testing.T, path string) (*gauntlet.Store, error) {
	t.Helper()
	key, err := retention.NewKeyFromMaterial([]byte(strings.Repeat("k", retention.MinKeyBytes)))
	if err != nil {
		t.Fatal(err)
	}
	return gauntlet.OpenStore(persist.NewEncryptedFileBackend(path, authStoreAccounts, key), quietStoreOptions())
}

// TestRestoreOverwritesACorruptStoreDocument is issue #378's other
// Done-when: fail-closed on an unreadable-but-present document must not
// lock an operator out of the one recovery path it recommends.
// -restore is dispatched (main.go's os.Args[1] == "-restore" branch)
// before openStorage or any store's OpenWithBackend ever runs, and
// writes each store's file directly (os.WriteFile + os.Rename) rather
// than going through a store's open -- so a document
// that would make mustOpenStore refuse a normal boot must still be a
// document -restore can replace.
//
// This pins that behaviour end to end: an accounts file already
// corrupted on disk (opening it fails, exactly as mustOpenStore
// would refuse to boot on it) is successfully overwritten by
// `mikroview -restore <file> --force`, and the result is a store that
// opens cleanly afterwards.
func TestRestoreOverwritesACorruptStoreDocument(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")

	corrupt := []byte("{not valid json")
	if err := os.WriteFile(authPath, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	// Confirms the premise: this file really is the "refuses to boot"
	// case the rest of #378 is about.
	if _, err := openAccountsAt(t, authPath); err == nil {
		t.Fatal("test setup: expected the corrupt accounts file to fail to open")
	}

	// #1202 review R26 (ruling 19): the restore runs with the key mounted,
	// as every install does since v0.7.0, so the accounts file it writes
	// is sealed under it -- a plaintext accounts file would be refused on
	// the next open, there being no sealing in place.
	keyPath := filepath.Join(dir, "history.key")
	if err := os.WriteFile(keyPath, []byte(strings.Repeat("k", retention.MinKeyBytes)), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MIKROVIEW_HISTORY_KEY_FILE", keyPath)
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)

	restored := []byte(`{"users":[]}`)
	backupPath := filepath.Join(dir, "mikroview.backup")
	if err := writeBackup(backupPath, true, map[string][]byte{"auth": restored}); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code != 0 {
		t.Fatalf("runRestore(--force) = %d, want 0", code)
	}

	got, err := os.ReadFile(authPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(got), "not valid json") {
		t.Errorf("accounts file after restore still contains the corrupt content: %q", got)
	}
	if json.Valid(got) {
		t.Errorf("the restored accounts file is plaintext JSON although a key is mounted: %q", got)
	}

	// The whole point of the remedy: the store opens cleanly now, sealed,
	// as the server would open it.
	s, err := openAccountsAt(t, authPath)
	if err != nil {
		t.Fatalf("opening the accounts after restore: %v", err)
	}
	if s.Count() != 0 {
		t.Errorf("expected the restored (empty) accounts store, got %d accounts", s.Count())
	}
}

// TestRestoreWithoutForceRefusesToOverwriteAnExistingCorruptFile pins
// the companion case: without --force, -restore still refuses to
// overwrite an existing file, corrupt or not -- that guard is about
// "don't clobber live state by accident," unrelated to and unaffected by
// #378's fail-closed startup policy. The operator's way past it is the
// documented --force, exercised by
// TestRestoreOverwritesACorruptStoreDocument above.
func TestRestoreWithoutForceRefusesToOverwriteAnExistingCorruptFile(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")
	corrupt := []byte("{not valid json")
	if err := os.WriteFile(authPath, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	if err := writeBackup(backupPath, true, map[string][]byte{"auth": []byte(`{"users":[]}`)}); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath}); code == 0 {
		t.Fatal("runRestore() without --force succeeded against an existing file, want a refusal")
	}

	got, err := os.ReadFile(authPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(corrupt) {
		t.Error("the existing file was modified despite the refusal")
	}
}

// TestBackupRestoreCarriesSchemaSoNoMigrationReruns is #1244's Done-when:
// a deployment already migrated to this build's current schema must come
// back out of a restore stamped at that same schema, not as an
// unstamped (schema 0) fresh install -- schema.json was never on
// backedUpStores' list, so a restore into an empty data directory used
// to read as schema 0 and hand upgradeDataDirSchema a data directory
// that looks like it has never been migrated.
//
// This pins both halves: the restored schema document matches what was
// backed up, and the next start's upgrade check does not rewrite it --
// there is nothing pending, because there is nothing to redo.
func TestBackupRestoreCarriesSchemaSoNoMigrationReruns(t *testing.T) {
	ctx := context.Background()
	srcDir := t.TempDir()
	authPath := filepath.Join(srcDir, "users.json")
	if err := os.WriteFile(authPath, []byte(`{"users":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	// An ordinary, already-migrated deployment: stamped at this build's
	// current schema before any backup is taken.
	if _, err := persist.MigrateFileSchema(ctx, srcDir, version); err != nil {
		t.Fatalf("MigrateFileSchema (seeding the source data directory): %v", err)
	}
	wantSchema, wantVersion, err := persist.ReadFileSchema(srcDir)
	if err != nil {
		t.Fatal(err)
	}
	if wantSchema == 0 {
		t.Fatal("test setup: the source data directory did not actually get stamped")
	}

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)

	backupPath := filepath.Join(srcDir, "mikroview.backup")
	if code := runBackup([]string{backupPath, "--force"}); code != 0 {
		t.Fatalf("runBackup = %d, want 0", code)
	}

	// Restore into a fresh directory -- a disaster recovery onto a new
	// host, or the same host with its data directory gone.
	dstDir := t.TempDir()
	newAuthPath := filepath.Join(dstDir, "users.json")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", newAuthPath)
	mountRestoreKey(t) // after the backup: a keyed backup refuses the plaintext source

	if code := runRestore([]string{backupPath}); code != 0 {
		t.Fatalf("runRestore = %d, want 0", code)
	}

	gotSchema, gotVersion, err := persist.ReadFileSchema(dstDir)
	if err != nil {
		t.Fatalf("ReadFileSchema after restore: %v", err)
	}
	if gotSchema != wantSchema || gotVersion != wantVersion {
		t.Fatalf("restored schema = %d written by %q, want %d written by %q -- "+
			"a restore of already-migrated stores must not read as a fresh, unstamped install",
			gotSchema, gotVersion, wantSchema, wantVersion)
	}

	before, err := os.ReadFile(filepath.Join(dstDir, persist.SchemaDocumentName))
	if err != nil {
		t.Fatal(err)
	}

	cfg, err := config.Load(os.Getenv("MIKROVIEW_CONFIG"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := upgradeDataDirSchema(cfg); err != nil {
		t.Fatalf("upgradeDataDirSchema after restore: %v", err)
	}

	after, err := os.ReadFile(filepath.Join(dstDir, persist.SchemaDocumentName))
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != string(before) {
		t.Errorf("the next start's upgrade check rewrote schema.json after a restore that was already "+
			"at the current schema -- it should have found nothing pending:\nbefore: %s\nafter:  %s", before, after)
	}
}

// TestRestoreRefusesASchemaDocumentNewerThanThisBuildKnows is the
// downgrade guard applied to a restore rather than a boot (#1244):
// restoring a bundle stamped by a newer build must be the same refusal
// as opening one, with nothing written, not a silent adoption of a
// schema number this build does not know how to interpret.
func TestRestoreRefusesASchemaDocumentNewerThanThisBuildKnows(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	mountRestoreKey(t)

	tooNew, err := json.Marshal(struct {
		Schema  int64  `json:"schema"`
		Version string `json:"version"`
	}{Schema: persist.CurrentSchema() + 1, Version: "v42.0.0"})
	if err != nil {
		t.Fatal(err)
	}

	backupPath := filepath.Join(dir, "mikroview.backup")
	if err := writeBackup(backupPath, true, map[string][]byte{
		"auth":          []byte(`{"users":[]}`),
		schemaStoreName: tooNew,
	}); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code == 0 {
		t.Fatal("runRestore with a schema document newer than this build knows succeeded, want a refusal")
	}
	if _, err := os.Stat(authPath); !os.IsNotExist(err) {
		t.Error("runRestore wrote the auth store despite refusing on the schema document -- nothing should have changed")
	}
	if _, err := os.Stat(filepath.Join(dir, persist.SchemaDocumentName)); !os.IsNotExist(err) {
		t.Error("runRestore wrote schema.json despite refusing")
	}
}

// TestWriteVaultBundleRefusesPathTraversal pins gosec G703's finding on
// pipeline 458: writeVaultBundle used to filepath.Join(dir, rel) with rel
// taken straight from the restore envelope, so a hostile envelope entry
// named "../escape" would land one directory above the vault instead of
// inside it. vaultPath is the fix -- this confirms the entry is refused,
// by name, and that refusing it never touches disk outside dir.
func TestWriteVaultBundleRefusesPathTraversal(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "vault")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}

	bundle := vaultBundle{Files: map[string][]byte{
		"../escape": []byte("hostile"),
	}}
	err := writeVaultBundle(dir, bundle)
	if err == nil {
		t.Fatal("writeVaultBundle with a \"../escape\" entry succeeded, want a refusal")
	}
	if !strings.Contains(err.Error(), "../escape") {
		t.Errorf("error %q does not name the offending entry", err.Error())
	}

	if _, statErr := os.Stat(filepath.Join(parent, "escape")); !os.IsNotExist(statErr) {
		t.Error("the traversal entry was written outside the vault directory")
	}
}

// TestWriteVaultBundleRefusesAbsolutePath is
// TestWriteVaultBundleRefusesPathTraversal's companion: an envelope entry
// naming an absolute path is refused the same way, rather than being
// joined (filepath.Join treats a second absolute-looking argument as
// just another path component, but there is no reason to trust an
// envelope entry that claims to be one).
func TestWriteVaultBundleRefusesAbsolutePath(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "planted")

	bundle := vaultBundle{Files: map[string][]byte{
		target: []byte("hostile"),
	}}
	if err := writeVaultBundle(dir, bundle); err == nil {
		t.Fatal("writeVaultBundle with an absolute entry succeeded, want a refusal")
	}

	if _, statErr := os.Stat(target); !os.IsNotExist(statErr) {
		t.Error("the absolute-path entry was written to the path it named")
	}
}

// TestVaultBundleRoundTrip is the ordinary case
// TestWriteVaultBundleRefusesPathTraversal and
// TestWriteVaultBundleRefusesAbsolutePath must not have broken: a normal,
// nested entry name still writes under dir and reads back byte for byte.
func TestVaultBundleRoundTrip(t *testing.T) {
	dir := t.TempDir()
	const rel = "router/gen-1.backup"
	want := []byte("sealed router backup bytes")

	if err := writeVaultBundle(dir, vaultBundle{Files: map[string][]byte{rel: want}}); err != nil {
		t.Fatalf("writeVaultBundle: %v", err)
	}

	if got, err := os.ReadFile(filepath.Join(dir, "router", "gen-1.backup")); err != nil {
		t.Fatalf("reading written file: %v", err)
	} else if string(got) != string(want) {
		t.Errorf("written file = %q, want %q", got, want)
	}

	bundle, err := readVaultBundle(dir)
	if err != nil {
		t.Fatalf("readVaultBundle: %v", err)
	}
	if got := bundle.Files[rel]; string(got) != string(want) {
		t.Errorf("readVaultBundle()[%q] = %q, want %q", rel, got, want)
	}
}

// TestRestoreWritesEveryFileAtomically guards what a unit test cannot
// otherwise see: a torn file needs the process to die between the open
// and the last byte, which no test can stage. os.WriteFile truncates
// the destination first and writes in place, so a crash there leaves a
// short file where a router backup used to be -- discovered at the one
// moment it is needed. persist.WriteFileAtomic writes a temp file,
// fsyncs and renames, so the destination is either the old bytes or
// the new ones and never half of either. Every other publish in this
// file already goes that way; writeVaultBundle was the one that did
// not (found by the v0.6.0 audit's Safety stage, #1257).
func TestRestoreWritesEveryFileAtomically(t *testing.T) {
	src, err := os.ReadFile("backup_cli.go")
	if err != nil {
		t.Fatal(err)
	}
	for i, line := range strings.Split(string(src), "\n") {
		if strings.Contains(line, "os.WriteFile(") {
			t.Errorf("backup_cli.go:%d writes in place: %s\n\twant persist.WriteFileAtomic, so a crash mid-write cannot leave a short file",
				i+1, strings.TrimSpace(line))
		}
	}
}

// TestRestoreRollsBackEveryStoreWhenOneWriteFails is the v0.6.0 audit's
// Robustness stage, owner ruling 11a (#1257): runRestore writes each
// store one after another, and a failure partway through used to leave
// whatever had already been written in place with nothing put back --
// its own comment used to call this "not transactional across stores".
// The operator's data directory must instead come out of a failed
// restore either fully restored or exactly as it was found.
//
// Two stores (auth, entities) start out holding known bytes, one
// (coverage) starts out absent, and the fourth (hosts) is made
// unwritable by putting a directory where its file should be -- so its
// own read-back (recordPriorState, then the loop's version check) fails
// before any bytes for it are touched. Because runRestore ranges over a
// map, which store gets processed before the failing one is random, so
// the assertions below must hold no matter how many of the other three
// had already been written by the time the failure was hit -- run with
// -count=20 once to check that (note in the issue).
func TestRestoreRollsBackEveryStoreWhenOneWriteFails(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")
	entitiesPath := filepath.Join(dir, "entities.json")
	coveragePath := filepath.Join(dir, "coverage.json")
	hostsPath := filepath.Join(dir, "hosts.json")

	authOriginal := []byte(`{"users":[{"marker":"original-auth"}]}`)
	entitiesOriginal := []byte(`{"entities":[{"marker":"original-entities"}]}`)
	if err := os.WriteFile(authPath, authOriginal, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entitiesPath, entitiesOriginal, 0o600); err != nil {
		t.Fatal(err)
	}
	// coveragePath is deliberately never created: it must still not
	// exist after a rolled-back restore.

	// hostsPath is a directory where its file should be, so reading it
	// back (both recordPriorState's plain os.ReadFile and the loop's own
	// version check, which falls back to Load) fails -- making this
	// store's write fail without needing a read-only filesystem, which
	// root (as CI may run as) ignores.
	if err := os.Mkdir(hostsPath, 0o700); err != nil {
		t.Fatal(err)
	}

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	t.Setenv("MIKROVIEW_ENTITIES_STORE_PATH", entitiesPath)
	t.Setenv("MIKROVIEW_COVERAGE_STORE_PATH", coveragePath)
	t.Setenv("MIKROVIEW_HOSTS_STORE_PATH", hostsPath)
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	stores := map[string][]byte{
		"auth":     []byte(`{"users":[{"marker":"new-auth"}]}`),
		"entities": []byte(`{"entities":[{"marker":"new-entities"}]}`),
		"coverage": []byte(`{"marker":"new-coverage"}`),
		"hosts":    []byte(`{"marker":"new-hosts"}`),
	}
	if err := writeBackup(backupPath, true, stores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code != 1 {
		t.Fatalf("runRestore(--force) = %d, want 1 (the hosts store cannot be written)", code)
	}

	gotAuth, err := os.ReadFile(authPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotAuth) != string(authOriginal) {
		t.Errorf("auth store after the failed restore = %q, want its original %q (rolled back)", gotAuth, authOriginal)
	}

	gotEntities, err := os.ReadFile(entitiesPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotEntities) != string(entitiesOriginal) {
		t.Errorf("entities store after the failed restore = %q, want its original %q (rolled back)", gotEntities, entitiesOriginal)
	}

	if _, err := os.Stat(coveragePath); !os.IsNotExist(err) {
		t.Errorf("coverage store after the failed restore: stat = %v, want it to still not exist", err)
	}

	// Every store went back cleanly, so the data directory is exactly
	// what it was before the restore: rollback's own marker removal must
	// have run, or the next start would refuse a directory that is fine.
	markerPath := filepath.Join(dir, restoreMarkerName)
	if _, err := os.Stat(markerPath); !os.IsNotExist(err) {
		t.Errorf("restore marker at %s after a fully rolled-back restore: stat = %v, want it removed", markerPath, err)
	}
}

// TestRestoreRemovesTheMarkerOnSuccess is #1293's Done-when for the happy
// path: restoreMarkerName goes down before the first store is touched,
// and must come back off again once the restore has fully landed (the
// store loop and, if the backup carries one, schema.json), so a later
// start never finds #1293's marker for a restore that actually finished.
func TestRestoreRemovesTheMarkerOnSuccess(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	if err := writeBackup(backupPath, true, map[string][]byte{"auth": []byte(`{"users":[]}`)}); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code != 0 {
		t.Fatalf("runRestore(--force) = %d, want 0", code)
	}

	markerPath := filepath.Join(dir, restoreMarkerName)
	if _, err := os.Stat(markerPath); !os.IsNotExist(err) {
		t.Errorf("restore marker at %s after a successful restore: stat = %v, want it removed", markerPath, err)
	}
}

// TestRestoreLeavesTheMarkerWhenRollbackCannotFullyRecover is #1293's
// Done-when for the case checkNoRestoreInProgress exists to catch: a
// write failure that even rollback (#1257) cannot fully undo must leave
// restoreMarkerName in place, so the next start refuses instead of
// coming up quietly on a data directory that is part restored-backup,
// part whatever was there before.
//
// hostsPath's directory is made read-only after its original content is
// written, so recordPriorState can still read it back (rollback needs
// that), but both the restore's own write to hostsPath and rollback's
// attempt to put the original bytes back fail the same way -- neither
// persist.WriteFileAtomic call has anywhere to put its temp file.
func TestRestoreLeavesTheMarkerWhenRollbackCannotFullyRecover(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores the permission bits this test depends on")
	}
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")

	hostsDir := filepath.Join(dir, "hostsdir")
	if err := os.Mkdir(hostsDir, 0o700); err != nil {
		t.Fatal(err)
	}
	hostsPath := filepath.Join(hostsDir, "hosts.json")
	if err := os.WriteFile(hostsPath, []byte(`{"marker":"original-hosts"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(hostsDir, 0o500); err != nil { // read+execute, no write
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(hostsDir, 0o700) })

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	t.Setenv("MIKROVIEW_HOSTS_STORE_PATH", hostsPath)
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	if err := writeBackup(backupPath, true, map[string][]byte{"hosts": []byte(`{"marker":"new-hosts"}`)}); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code != 1 {
		t.Fatalf("runRestore(--force) = %d, want 1 (hosts cannot be written back)", code)
	}

	markerPath := filepath.Join(dir, restoreMarkerName)
	if _, err := os.Stat(markerPath); err != nil {
		t.Errorf("restore marker at %s after an unrecoverable failure: stat = %v, want it left in place", markerPath, err)
	}
}

// TestRestoreLeavesTheMarkerWhenTheVaultBundleFailsAfterStoresLand pins
// the ordering fix to #1293's marker: the vault bundle and retained
// corpus are written after every plain store, but outside rollback's
// coverage (see the comment above the marker-removal line in runRestore),
// so a failure writing either of them must still leave the marker in
// place. Before the fix, the marker was removed as soon as the store loop
// finished -- right before the vault write -- so a crash here booted
// clean on a data directory whose stores had landed but whose vault
// bundle had not.
//
// The vault store here carries a malicious entry name ("../escape") that
// vaultPath refuses, so runRestore fails on the vault step specifically,
// after the auth store has already been written.
func TestRestoreLeavesTheMarkerWhenTheVaultBundleFailsAfterStoresLand(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")
	vaultDir := filepath.Join(dir, "vault")

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	t.Setenv("MIKROVIEW_BACKUP_VAULT_DIR", vaultDir)
	mountRestoreKey(t)

	badBundle, err := json.Marshal(vaultBundle{Files: map[string][]byte{"../escape": []byte("x")}})
	if err != nil {
		t.Fatal(err)
	}

	backupPath := filepath.Join(dir, "mikroview.backup")
	stores := map[string][]byte{
		"auth":         []byte(`{"users":[]}`),
		vaultStoreName: badBundle,
	}
	if err := writeBackup(backupPath, true, stores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath, "--force"}); code != 1 {
		t.Fatalf("runRestore(--force) = %d, want 1 (the vault bundle entry escapes vaultDir)", code)
	}

	// The auth store landed -- the failure is specifically in the vault
	// step, after the stores.
	if _, err := os.Stat(authPath); err != nil {
		t.Errorf("auth store after the failed restore: stat = %v, want it written", err)
	}

	markerPath := filepath.Join(dir, restoreMarkerName)
	if _, err := os.Stat(markerPath); err != nil {
		t.Errorf("restore marker at %s after the vault bundle failed: stat = %v, want it left in place "+
			"-- stores and schema landed but the vault bundle did not, so the data directory is "+
			"silently incomplete", markerPath, err)
	}
}

// TestRestoreWithoutForceAdvisesCopyingTheDataDirectoryFirst pins #1293's
// third requirement: the refusal an operator sees without --force must
// say to copy the data directory first if they want a way back, since
// -restore itself does not make that copy for them.
func TestRestoreWithoutForceAdvisesCopyingTheDataDirectoryFirst(t *testing.T) {
	src, err := os.ReadFile("backup_cli.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "copy the data directory") {
		t.Error("the non-force refusal must tell the operator to copy the data directory first if they want a way back")
	}

	docs, err := os.ReadFile("docs/configuration.md")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(docs), "Copy the data directory") {
		t.Error("docs/configuration.md's restore section must also say to copy the data directory first")
	}
}

// TestRetiredStoreIsSkippedAndReported is #1277's Done-when for
// retiredStoresIn: a store name a past release stopped writing (see
// retiredStores) is pulled out of the envelope and never written to
// disk, and the reason -- which version retired it, and why -- lands in
// the restore's own log output rather than the generic "unknown store"
// refusal.
func TestRetiredStoreIsSkippedAndReported(t *testing.T) {
	stores := map[string]json.RawMessage{
		"config_drift": json.RawMessage(`{"dismissedVersion":"v0.5.0"}`),
	}
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))

	got := retiredStoresIn(stores, log)

	if len(got) != 1 || got[0] != "config_drift" {
		t.Fatalf("retiredStoresIn returned %v, want [config_drift]", got)
	}
	if _, ok := stores["config_drift"]; ok {
		t.Error("config_drift is still in the stores map -- it should have been removed rather than restored")
	}
	out := buf.String()
	for _, want := range []string{"config_drift", retiredStores["config_drift"].Version, "#1218", "#1277"} {
		if !strings.Contains(out, want) {
			t.Errorf("log output %q lacks %q", out, want)
		}
	}
}

// TestRestoreSkipsARetiredStoreAndRestoresTheRest is the end-to-end
// pin: a backup made before config_drift was retired restores cleanly
// (the known stores it also carries land on disk) instead of the whole
// bundle being refused for carrying a name backedUpStores may no longer
// list.
func TestRestoreSkipsARetiredStoreAndRestoresTheRest(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "users.json")

	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", authPath)
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	stores := map[string][]byte{
		"auth":         []byte(`{"users":[]}`),
		"config_drift": []byte(`{"dismissedVersion":"v0.5.0"}`),
	}
	if err := writeBackup(backupPath, true, stores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath}); code != 0 {
		t.Fatalf("runRestore() = %d, want 0 (a retired store must not stop the rest of the backup restoring)", code)
	}

	if _, err := os.Stat(authPath); err != nil {
		t.Errorf("auth store was not restored: %v", err)
	}
}

// TestRestoreRefusesAnUnknownStoreNotOnTheRetiredList confirms
// retiredStoresIn does not widen the "unknown store" refusal into a
// blanket amnesty: a name that is neither a current store nor
// documented in retiredStores still stops the restore rather than being
// silently skipped or guessed at.
func TestRestoreRefusesAnUnknownStoreNotOnTheRetiredList(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	mountRestoreKey(t)

	backupPath := filepath.Join(dir, "mikroview.backup")
	stores := map[string][]byte{
		"totally_made_up_store": []byte(`{}`),
	}
	if err := writeBackup(backupPath, true, stores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}

	if code := runRestore([]string{backupPath}); code != 1 {
		t.Fatalf("runRestore() with an unrecognised, non-retired store = %d, want 1 (refused)", code)
	}
}
