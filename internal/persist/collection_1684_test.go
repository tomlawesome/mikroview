// SPDX-License-Identifier: AGPL-3.0-only

package persist

// #1684 ruling, section 1.1: persist.Collection, a set of small documents
// under one store name, one per key. Written from the ruling alone
// (/tmp/plan/step-9-ruling.md) before the code exists.
//
// The contract tests run over all three implementations: MemoryCollection,
// SealedDirCollection (files) and PostgresCollection (skips itself without
// MIKROVIEW_TEST_POSTGRES, as newTestPool does).
//
// Names taken from the ruling: Collection (Keys, Load, Put, Delete,
// Describe), ErrNotFound, ErrCorrupt, SealedDirCollection(dir, storeName,
// key), PostgresCollection(pool, storeName), MemoryCollection().
//
// Guesses where the ruling is silent:
//   - each constructor returns one value that satisfies Collection (no
//     error result);
//   - the key argument of SealedDirCollection is a *retention.Key, as for
//     NewEncryptedFileBackend;
//   - a refused key is any non-nil error that is neither ErrNotFound nor
//     ErrCorrupt.

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/retention"
)

func collectionKey(t *testing.T) *retention.Key {
	t.Helper()
	key, err := retention.NewKeyFromMaterial([]byte(strings.Repeat("c", retention.MinKeyBytes)))
	if err != nil {
		t.Fatalf("test key: %v", err)
	}
	return key
}

// collectionCase is one implementation under test. dir is the directory
// of the sealed one, "" for the others.
type collectionCase struct {
	name string
	c    Collection
	dir  string
}

func eachCollection(t *testing.T, run func(t *testing.T, cc collectionCase)) {
	t.Helper()
	t.Run("memory", func(t *testing.T) {
		run(t, collectionCase{name: "memory", c: MemoryCollection()})
	})
	t.Run("sealed-dir", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "records")
		run(t, collectionCase{name: "sealed-dir", c: SealedDirCollection(dir, "account_backgrounds", collectionKey(t)), dir: dir})
	})
	t.Run("postgres", func(t *testing.T) {
		p := newTestPool(t)
		run(t, collectionCase{name: "postgres", c: PostgresCollection(p, "account_backgrounds")})
	})
}

func sortedKeys(t *testing.T, c Collection) []string {
	t.Helper()
	keys, err := c.Keys(context.Background())
	if err != nil {
		t.Fatalf("Keys: %v", err)
	}
	out := append([]string(nil), keys...)
	sort.Strings(out)
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func treeNames(t *testing.T, root string) []string {
	t.Helper()
	var out []string
	_ = filepath.Walk(root, func(p string, _ os.FileInfo, err error) error {
		if err == nil {
			rel, _ := filepath.Rel(root, p)
			out = append(out, rel)
		}
		return nil
	})
	sort.Strings(out)
	return out
}

// 1. Put, Load, Keys, Delete round trip; Delete of an absent key is nil.
func TestCollectionRoundTrip(t *testing.T) {
	eachCollection(t, func(t *testing.T, cc collectionCase) {
		ctx := context.Background()
		c := cc.c
		if keys := sortedKeys(t, c); len(keys) != 0 {
			t.Fatalf("a new collection lists %v", keys)
		}
		if _, err := c.Load(ctx, "a", 1<<20); !errors.Is(err, ErrNotFound) {
			t.Fatalf("Load of an absent key = %v, want ErrNotFound", err)
		}
		if err := c.Put(ctx, "a", []byte(`{"v":1,"n":"first"}`)); err != nil {
			t.Fatalf("Put a: %v", err)
		}
		if err := c.Put(ctx, "b_-9", []byte(`{"v":1,"n":"second"}`)); err != nil {
			t.Fatalf("Put b: %v", err)
		}
		got, err := c.Load(ctx, "a", 1<<20)
		if err != nil || string(got) != `{"v":1,"n":"first"}` {
			t.Fatalf("Load a = %q, %v", got, err)
		}
		if keys := sortedKeys(t, c); !equalStrings(keys, []string{"a", "b_-9"}) {
			t.Fatalf("Keys = %v, want [a b_-9]", keys)
		}
		// Put is an unconditional replace.
		if err := c.Put(ctx, "a", []byte(`{"v":1,"n":"replaced"}`)); err != nil {
			t.Fatalf("replacing Put: %v", err)
		}
		if got, _ := c.Load(ctx, "a", 1<<20); string(got) != `{"v":1,"n":"replaced"}` {
			t.Errorf("after a replace Load a = %q", got)
		}
		if got, _ := c.Load(ctx, "b_-9", 1<<20); string(got) != `{"v":1,"n":"second"}` {
			t.Errorf("replacing a touched b: %q", got)
		}
		if err := c.Delete(ctx, "a"); err != nil {
			t.Fatalf("Delete a: %v", err)
		}
		if _, err := c.Load(ctx, "a", 1<<20); !errors.Is(err, ErrNotFound) {
			t.Errorf("Load after Delete = %v, want ErrNotFound", err)
		}
		if err := c.Delete(ctx, "a"); err != nil {
			t.Errorf("Delete of an absent key = %v, want nil", err)
		}
		if err := c.Delete(ctx, "never-there"); err != nil {
			t.Errorf("Delete of a key never written = %v, want nil", err)
		}
		if keys := sortedKeys(t, c); !equalStrings(keys, []string{"b_-9"}) {
			t.Errorf("Keys after Delete = %v, want [b_-9]", keys)
		}
		if d := c.Describe(); d == "" || strings.Contains(d, "devpass") {
			t.Errorf("Describe = %q, want a non-empty, credential-free text", d)
		}
	})
}

// A key of the full 64 characters, and one of 1, are fine.
func TestCollectionAcceptsTheEdgesOfTheKeyPattern(t *testing.T) {
	eachCollection(t, func(t *testing.T, cc collectionCase) {
		ctx := context.Background()
		for _, k := range []string{"x", strings.Repeat("A", 64), "0123456789abcdef0123456789abcdef", "A-b_C"} {
			if err := cc.c.Put(ctx, k, []byte(`{"v":1}`)); err != nil {
				t.Errorf("Put %q: %v", k, err)
			}
			if _, err := cc.c.Load(ctx, k, 1<<20); err != nil {
				t.Errorf("Load %q: %v", k, err)
			}
		}
	})
}

// 2. Keys outside ^[A-Za-z0-9_-]{1,64}$ are refused by every method and
// nothing is created.
func TestCollectionRefusesKeysOutsideThePatternBeforeTouchingStorage(t *testing.T) {
	bad := []string{"../x", "", strings.Repeat("a", 65), "a/b", "a.json", "a b", "a\x00b", "..", ".", "a\\b", "é", "a\n"}
	eachCollection(t, func(t *testing.T, cc collectionCase) {
		ctx := context.Background()
		var before []string
		parent := ""
		if cc.dir != "" {
			// the directory exists with one record, and its parent holds
			// nothing else: a "../x" that escaped would show there
			if err := cc.c.Put(ctx, "keep", []byte(`{"v":1}`)); err != nil {
				t.Fatal(err)
			}
			parent = filepath.Dir(cc.dir)
			before = treeNames(t, parent)
		}
		seeded := sortedKeys(t, cc.c)
		for _, k := range bad {
			if _, err := cc.c.Load(ctx, k, 1<<20); err == nil || errors.Is(err, ErrNotFound) || errors.Is(err, ErrCorrupt) {
				t.Errorf("Load(%q) = %v, want a refusal", k, err)
			}
			if err := cc.c.Put(ctx, k, []byte(`{"v":1}`)); err == nil {
				t.Errorf("Put(%q) succeeded, want a refusal", k)
			}
			if err := cc.c.Delete(ctx, k); err == nil {
				t.Errorf("Delete(%q) succeeded, want a refusal", k)
			}
		}
		if now := sortedKeys(t, cc.c); !equalStrings(now, seeded) {
			t.Errorf("a refused key changed the key list: %v -> %v", seeded, now)
		}
		if cc.dir != "" {
			if after := treeNames(t, parent); !equalStrings(after, before) {
				t.Errorf("a refused key created something: %v -> %v", before, after)
			}
		}
	})
}

// 3. Load over maxBytes is ErrCorrupt and reads nothing.
func TestCollectionLoadOverMaxBytesIsCorrupt(t *testing.T) {
	eachCollection(t, func(t *testing.T, cc collectionCase) {
		ctx := context.Background()
		payload := bytes.Repeat([]byte("x"), 4096)
		if err := cc.c.Put(ctx, "big", payload); err != nil {
			t.Fatal(err)
		}
		if _, err := cc.c.Load(ctx, "big", 1024); !errors.Is(err, ErrCorrupt) {
			t.Errorf("Load of 4096 bytes with maxBytes 1024 = %v, want ErrCorrupt", err)
		}
		if got, err := cc.c.Load(ctx, "big", 1<<20); err != nil || !bytes.Equal(got, payload) {
			t.Errorf("Load within the limit = %d bytes, %v", len(got), err)
		}
	})
}

// A sparse 1 GB file under a key's name: the size check must come from the
// file's size, before any read.
func TestSealedDirLoadOfASparseGigabyteFileReturnsAtOnce(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	if err := c.Put(context.Background(), "seed", []byte(`{"v":1}`)); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(dir, "huge.json"), os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(1 << 30); err != nil {
		t.Skipf("no sparse files here: %v", err)
	}
	_ = f.Close()
	start := time.Now()
	_, err = c.Load(context.Background(), "huge", 9<<20)
	if !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Load of a 1 GB file = %v, want ErrCorrupt", err)
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Errorf("Load of a 1 GB file took %v; it must check the size and not read", d)
	}
}

// 4. Sealed: the file does not hold the payload; a file copied to another
// key's name does not open; one flipped byte does not open.
func TestSealedDirRecordsAreSealedAndBoundToTheirKey(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	const mark = "PAYLOAD-MARK-7c1e9a"
	if err := c.Put(ctx, "aaaa", []byte(`{"v":1,"m":"`+mark+`"}`)); err != nil {
		t.Fatal(err)
	}
	if err := c.Put(ctx, "bbbb", []byte(`{"v":1,"m":"other"}`)); err != nil {
		t.Fatal(err)
	}
	fileA := filepath.Join(dir, "aaaa.json")
	raw, err := os.ReadFile(fileA)
	if err != nil {
		t.Fatalf("a record is not at <dir>/<key>.json: %v", err)
	}
	if bytes.Contains(raw, []byte(mark)) || bytes.Contains(raw, []byte(`"v":1`)) {
		t.Error("the file on disk holds the payload in the clear")
	}
	if fi, _ := os.Stat(fileA); fi != nil && fi.Mode().Perm()&0o077 != 0 {
		t.Errorf("record file mode %v, want owner-only", fi.Mode().Perm())
	}

	// A's file under B's name.
	if err := os.WriteFile(filepath.Join(dir, "bbbb.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "bbbb", 1<<20); !errors.Is(err, ErrCorrupt) {
		t.Errorf("A's file copied onto B's name: Load = %v, want ErrCorrupt", err)
	}
	if got, err := c.Load(ctx, "aaaa", 1<<20); err != nil || !strings.Contains(string(got), mark) {
		t.Errorf("A itself no longer loads: %q, %v", got, err)
	}

	// One flipped byte, at three places.
	for _, at := range []int{0, len(raw) / 2, len(raw) - 1} {
		flipped := append([]byte(nil), raw...)
		flipped[at] ^= 0x01
		if err := os.WriteFile(fileA, flipped, 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := c.Load(ctx, "aaaa", 1<<20); !errors.Is(err, ErrCorrupt) {
			t.Errorf("byte %d flipped: Load = %v, want ErrCorrupt", at, err)
		}
	}
	// Plain text under a key's name is corrupt as well, not an I/O error.
	if err := os.WriteFile(fileA, []byte("not a sealed file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Load(ctx, "aaaa", 1<<20); !errors.Is(err, ErrCorrupt) {
		t.Errorf("an unsealed file: Load = %v, want ErrCorrupt", err)
	}
	// A different store name does not open it either.
	if err := os.WriteFile(fileA, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	other := SealedDirCollection(dir, "some_other_store", collectionKey(t))
	if _, err := other.Load(ctx, "aaaa", 1<<20); !errors.Is(err, ErrCorrupt) {
		t.Errorf("the same file under another store name: Load = %v, want ErrCorrupt", err)
	}
}

// 5. Sealed: Keys ignores .lock, *.tmp-* and stray names.
func TestSealedDirKeysIgnoresEverythingThatIsNotARecord(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	for _, k := range []string{"one", "two"} {
		if err := c.Put(ctx, k, []byte(`{"v":1}`)); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{
		".lock", "one.json.tmp-123", "one.tmp-456", "x.tmp-1", "README", "notes.txt", "three.json.bak",
		"has space.json", strings.Repeat("a", 65) + ".json", ".json", "..json", "UPPER.JSON",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("stray"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "subdir"), 0o700); err != nil {
		t.Fatal(err)
	}
	// a directory with a record's name is not a record either
	if err := os.Mkdir(filepath.Join(dir, "adir.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	keys, err := c.Keys(ctx)
	if err != nil {
		t.Fatalf("Keys: %v", err)
	}
	sort.Strings(keys)
	if !equalStrings(keys, []string{"one", "two"}) {
		t.Errorf("Keys = %v, want [one two]", keys)
	}
}

// 6. Postgres: a store named accountXbackgrounds is not listed by
// account_backgrounds (the "_" wildcard case); rows of other stores are
// untouched by Keys and Delete.
func TestPostgresCollectionDoesNotTreatUnderscoreAsAWildcard(t *testing.T) {
	p := newTestPool(t)
	ctx := context.Background()
	mine := PostgresCollection(p, "account_backgrounds")
	lookalike := PostgresCollection(p, "accountXbackgrounds")
	if err := mine.Put(ctx, "k1", []byte(`{"v":1,"who":"mine"}`)); err != nil {
		t.Fatal(err)
	}
	if err := lookalike.Put(ctx, "k2", []byte(`{"v":1,"who":"lookalike"}`)); err != nil {
		t.Fatal(err)
	}
	if err := lookalike.Put(ctx, "k1", []byte(`{"v":1,"who":"lookalike-k1"}`)); err != nil {
		t.Fatal(err)
	}
	// An ordinary document store's row sits in the same table.
	if _, err := NewPostgresBackend(p, "account_backgrounds_plain").Save(ctx, []byte(`{"doc":true}`), 0); err != nil {
		t.Fatal(err)
	}
	keys, err := mine.Keys(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !equalStrings(keys, []string{"k1"}) {
		t.Errorf("account_backgrounds lists %v, want only [k1]", keys)
	}
	if err := mine.Delete(ctx, "k2"); err != nil {
		t.Fatal(err)
	}
	if err := mine.Delete(ctx, "k1"); err != nil {
		t.Fatal(err)
	}
	if got, err := lookalike.Load(ctx, "k2", 1<<20); err != nil || !strings.Contains(string(got), "lookalike") {
		t.Errorf("another store's k2 was touched: %q, %v", got, err)
	}
	if got, err := lookalike.Load(ctx, "k1", 1<<20); err != nil || !strings.Contains(string(got), "lookalike-k1") {
		t.Errorf("another store's k1 was touched by a Delete of this one's k1: %q, %v", got, err)
	}
	snap, err := NewPostgresBackend(p, "account_backgrounds_plain").Load(ctx)
	if err != nil || !snap.Exists {
		t.Errorf("an ordinary store's row was touched: %v, %v", snap, err)
	}
}

// The ruling gives the row name: storeName + "/" + key, one row per key,
// no migration.
func TestPostgresCollectionUsesOneStoreBlobRowPerKey(t *testing.T) {
	p := newTestPool(t)
	ctx := context.Background()
	c := PostgresCollection(p, "account_backgrounds")
	if err := c.Put(ctx, "abc123", []byte(`{"v":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := c.Put(ctx, "def456", []byte(`{"v":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := c.Put(ctx, "abc123", []byte(`{"v":1,"again":true}`)); err != nil {
		t.Fatal(err)
	}
	// starts_with, not LIKE, and the store's real name: "_" is a LIKE wildcard
	// and this name holds two, which is the reason Keys() uses starts_with as
	// well. The LIKE pattern this used to carry also named a store that is
	// never created ("acct_backgrounds"), so it matched nothing and the check
	// below could not pass; test:postgres does not run in the lane this file
	// arrived on, so nothing said so until now (#1766).
	rows, err := p.Raw().Query(ctx, `SELECT name, version FROM store_blob WHERE starts_with(name, 'account_backgrounds/') ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]int64{}
	for rows.Next() {
		var n string
		var v int64
		if err := rows.Scan(&n, &v); err != nil {
			t.Fatal(err)
		}
		got[n] = v
	}
	if len(got) != 2 || got["account_backgrounds/abc123"] != 2 || got["account_backgrounds/def456"] != 1 {
		t.Errorf("store_blob rows = %v, want account_backgrounds/abc123 at version 2 and account_backgrounds/def456 at 1", got)
	}
}

// 7. Put that fails mid-write leaves the previous record readable.
func TestSealedDirFailedPutLeavesThePreviousRecord(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("a read-only directory does not stop root")
	}
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	if err := c.Put(ctx, "keep", []byte(`{"v":1,"n":"before"}`)); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	if err := c.Put(ctx, "keep", []byte(`{"v":1,"n":"after"}`)); err == nil {
		t.Fatal("a Put into a read-only directory reported success")
	}
	if err := c.Put(ctx, "fresh", []byte(`{"v":1}`)); err == nil {
		t.Fatal("a Put of a new key into a read-only directory reported success")
	}
	got, err := c.Load(ctx, "keep", 1<<20)
	if err != nil || string(got) != `{"v":1,"n":"before"}` {
		t.Errorf("after the failed Put, Load = %q, %v; want the previous record", got, err)
	}
	if _, err := c.Load(ctx, "fresh", 1<<20); !errors.Is(err, ErrNotFound) {
		t.Errorf("the failed Put of a new key left something: %v", err)
	}
}

// A leftover temp file (a Put killed before its rename) is not a record,
// and does not stop the next Put of the same key.
func TestSealedDirALeftoverTempFileDoesNotBlockAPut(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	if err := c.Put(ctx, "k", []byte(`{"v":1,"n":"one"}`)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "k.json.tmp-999"), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := c.Put(ctx, "k", []byte(`{"v":1,"n":"two"}`)); err != nil {
		t.Fatalf("Put beside a leftover temp file: %v", err)
	}
	if got, err := c.Load(ctx, "k", 1<<20); err != nil || string(got) != `{"v":1,"n":"two"}` {
		t.Errorf("Load = %q, %v", got, err)
	}
}

// Writes are serialised under one lock file in the directory, not one per
// key (the ruling: per-key lock files would double the directory).
func TestSealedDirUsesOneLockFileForTheDirectory(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	for _, k := range []string{"a", "b", "c", "d"} {
		if err := c.Put(ctx, k, []byte(`{"v":1}`)); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var locks, records int
	for _, e := range entries {
		switch {
		case strings.Contains(e.Name(), "lock"):
			locks++
		case strings.HasSuffix(e.Name(), ".json"):
			records++
		default:
			t.Errorf("unexpected entry %q left in the directory", e.Name())
		}
	}
	if records != 4 || locks > 1 {
		t.Errorf("directory holds %d records and %d lock files, want 4 and at most one", records, locks)
	}
}
