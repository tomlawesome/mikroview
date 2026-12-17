// SPDX-License-Identifier: AGPL-3.0-only

package persist

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// MaxCollectionKeys bounds how many entries one listing of a collection
// reads: the directory entries of a sealed directory, or the rows of a
// Postgres one. It is far above any sane account count (a key is an
// account), so it is only ever reached by something wrong -- a directory
// filled by something else, a runaway writer. Over it, the listing logs
// and stops rather than reading without bound.
const MaxCollectionKeys = 1_000_000

// collectionListCap is MaxCollectionKeys; tests lower it.
var collectionListCap = MaxCollectionKeys

var collectionLog = logging.New("persist")

func logCollectionCap(where string) {
	collectionLog.Warn(fmt.Sprintf("%s holds more than %d entries; listing it stopped there and the rest is not read "+
		"-- something other than this server is filling it", where, collectionListCap))
}

// readDirCapped is os.ReadDir bounded by collectionListCap: it reads at
// most one entry past the cap, and over the cap logs and keeps only the
// first collectionListCap. Entries are in directory order, not sorted.
func readDirCapped(dir string) ([]os.DirEntry, error) {
	f, err := os.Open(dir) // #nosec G304 -- the collection's configured directory.
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }() // read-only handle: a close error loses nothing
	entries, err := f.ReadDir(collectionListCap + 1)
	if err != nil && len(entries) == 0 && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if len(entries) > collectionListCap {
		logCollectionCap(dir)
		entries = entries[:collectionListCap]
	}
	return entries, nil
}

// Collection is a set of small documents under one store name, one per key
// (#1684; docs/decisions/postgres-backend.md §1b). It is for per-account
// blobs, which do not fit the one-document-per-store shape of Backend: each
// key is its own unit of storage, write, damage and deletion.
//
// Put is an unconditional replace: a record is never read, changed and
// written back, so a version check would buy nothing.
type Collection interface {
	Keys(ctx context.Context) ([]string, error)
	// Load returns ErrNotFound, ErrCorrupt (wrapped) or a plain I/O error.
	// A record over maxBytes is ErrCorrupt, decided before it is read.
	Load(ctx context.Context, key string, maxBytes int64) ([]byte, error)
	Put(ctx context.Context, key string, payload []byte) error
	// Delete of an absent key is nil.
	Delete(ctx context.Context, key string) error
	Describe() string
}

var (
	// ErrNotFound is Load's answer for a key with no record.
	ErrNotFound = errors.New("persist: no such record")
	// ErrCorrupt is Load's answer for a record that is there but cannot be
	// used: over the size limit, or (sealed) not opening under this key and
	// this record's name.
	ErrCorrupt = errors.New("persist: record is damaged")
)

// ValidCollectionKey reports whether key has the only shape a key may
// have, ^[A-Za-z0-9_-]{1,64}$. It is the path-traversal guard for the
// sealed directory, so every method checks it before touching storage; it
// is not left to callers. A restore checks each record's key with it
// before anything is written. Account ids are 32 hex characters. A loop,
// not a regexp: it runs on every upload and costs no allocation.
func ValidCollectionKey(key string) bool {
	if len(key) == 0 || len(key) > 64 {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

func checkCollectionKey(key string) error {
	if !ValidCollectionKey(key) {
		return fmt.Errorf("persist: %q is not a valid record key", key)
	}
	return nil
}

// ---------------------------------------------------------------- memory

type memoryCollection struct {
	mu      sync.Mutex
	records map[string][]byte
}

// MemoryCollection keeps the records in a map: no preferences path, or no
// key to seal files with, means nothing is written to disk.
func MemoryCollection() Collection {
	return &memoryCollection{records: map[string][]byte{}}
}

func (m *memoryCollection) Describe() string { return "memory" }

func (m *memoryCollection) Keys(ctx context.Context) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, 0, len(m.records))
	for k := range m.records {
		out = append(out, k)
	}
	sort.Strings(out)
	return out, nil
}

func (m *memoryCollection) Load(ctx context.Context, key string, maxBytes int64) ([]byte, error) {
	if err := checkCollectionKey(key); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.records[key]
	if !ok {
		return nil, ErrNotFound
	}
	if int64(len(b)) > maxBytes {
		return nil, fmt.Errorf("record %q is over %d bytes: %w", key, maxBytes, ErrCorrupt)
	}
	return append([]byte(nil), b...), nil
}

func (m *memoryCollection) Put(ctx context.Context, key string, payload []byte) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.records[key] = append([]byte(nil), payload...)
	return nil
}

func (m *memoryCollection) Delete(ctx context.Context, key string) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.records, key)
	return nil
}

// ------------------------------------------------------------ sealed dir

// collectionLockName is the directory's one lock file. One for the
// directory, not one per key: writes are rare and small, and per-key lock
// files would double the directory.
const collectionLockName = ".lock"

// collectionRecordSuffix ends every record's file name.
const collectionRecordSuffix = ".json"

// SealedDir is the file implementation of Collection; SealedDirCollection
// returns one.
type SealedDir struct {
	dir   string
	store string
	key   *retention.Key
}

// SealedDirCollection keeps each record in dir/<key>.json, sealed exactly
// as every other store's file is (the retention key, StateStoreKeyInfo),
// bound to the name storeName + "/" + key: a file copied onto another
// key's name, or another store's, does not open. Writes are atomic
// (temp, fsync, rename) under one lock file, dir/.lock.
func SealedDirCollection(dir, storeName string, key *retention.Key) *SealedDir {
	return &SealedDir{dir: dir, store: storeName, key: key}
}

func (c *SealedDir) Describe() string { return "sealed directory " + c.dir }

// Dir is the directory holding the records.
func (c *SealedDir) Dir() string { return c.dir }

func (c *SealedDir) aad(key string) []byte {
	return []byte(storeBindingPrefix + c.store + "/" + key)
}

func (c *SealedDir) path(key string) string {
	return filepath.Join(c.dir, key+collectionRecordSuffix)
}

// Keys lists the regular files named <key>.json, key matching the pattern.
// Everything else -- the lock file, temp files, stray names, directories
// -- is ignored. A directory that does not exist yet holds no keys.
func (c *SealedDir) Keys(ctx context.Context) ([]string, error) {
	entries, err := readDirCapped(c.dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if !e.Type().IsRegular() {
			continue
		}
		name := e.Name()
		key, ok := strings.CutSuffix(name, collectionRecordSuffix)
		if !ok || checkCollectionKey(key) != nil {
			continue
		}
		out = append(out, key)
	}
	return out, nil
}

func (c *SealedDir) Load(ctx context.Context, key string, maxBytes int64) ([]byte, error) {
	if err := checkCollectionKey(key); err != nil {
		return nil, err
	}
	p := c.path(key)
	// #nosec G304 -- the key matched the pattern above; the path is the configured directory plus it.
	f, err := os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	defer func() { _ = f.Close() }() // read-only handle: a close error loses nothing
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("record %q is not a regular file: %w", key, ErrCorrupt)
	}
	// The sealed envelope adds a little to the payload; the limit is the
	// caller's for the payload, so allow the seal's overhead on top.
	if fi.Size() > maxBytes+sealOverhead {
		return nil, fmt.Errorf("record %q is over %d bytes: %w", key, maxBytes, ErrCorrupt)
	}
	raw := make([]byte, fi.Size())
	if _, err := readFull(f, raw); err != nil {
		return nil, err
	}
	plain, err := c.key.Open(retention.StateStoreKeyInfo, c.aad(key), raw)
	if err != nil {
		return nil, fmt.Errorf("record %q in %s did not open: it was not sealed under this key "+
			"as this record, or it was altered: %w", key, c.dir, ErrCorrupt)
	}
	if int64(len(plain)) > maxBytes {
		return nil, fmt.Errorf("record %q is over %d bytes: %w", key, maxBytes, ErrCorrupt)
	}
	return plain, nil
}

// sealOverhead bounds what sealing adds to a payload (magic, nonce, tag,
// header); generous, since it only widens the pre-read size check.
const sealOverhead = 1 << 10

func readFull(f *os.File, buf []byte) (int, error) {
	n := 0
	for n < len(buf) {
		m, err := f.Read(buf[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func (c *SealedDir) lock() (func(), error) {
	return lockFile(filepath.Join(c.dir, collectionLockName))
}

func (c *SealedDir) Put(ctx context.Context, key string, payload []byte) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	sealed, err := c.key.Seal(retention.StateStoreKeyInfo, c.aad(key), payload)
	if err != nil {
		return fmt.Errorf("persist: sealing record %q: %w", key, err)
	}
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return err
	}
	unlock, err := c.lock()
	if err != nil {
		return err
	}
	defer unlock()
	return WriteFileAtomic(c.path(key), sealed, 0o600)
}

func (c *SealedDir) Delete(ctx context.Context, key string) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	if _, err := os.Stat(c.dir); os.IsNotExist(err) {
		return nil
	}
	unlock, err := c.lock()
	if err != nil {
		return err
	}
	defer unlock()
	if err := os.Remove(c.path(key)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return syncDir(c.dir)
}

// RemoveStaleTemps removes the temp files of writes that never reached
// their rename (*.tmp-*) and are older than olderThan, and returns how
// many went. A fresh one may belong to a write in progress in another
// process, so it is kept.
func (c *SealedDir) RemoveStaleTemps(olderThan time.Duration) (int, error) {
	entries, err := readDirCapped(c.dir)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	unlock, err := c.lock()
	if err != nil {
		return 0, err
	}
	defer unlock()
	removed := 0
	var firstErr error
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.Contains(e.Name(), ".tmp-") {
			continue
		}
		fi, err := e.Info()
		if err != nil || time.Since(fi.ModTime()) < olderThan {
			continue
		}
		if err := os.Remove(filepath.Join(c.dir, e.Name())); err != nil && !os.IsNotExist(err) {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		removed++
	}
	return removed, firstErr
}

func syncDir(dir string) (err error) {
	// #nosec G304 -- the configured directory.
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer func() {
		// A failed close after a good sync is still reported, but never
		// replaces the sync's own error.
		if cerr := d.Close(); err == nil {
			err = cerr
		}
	}()
	if err := d.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) {
		return err
	}
	return nil
}

// -------------------------------------------------------------- postgres

const (
	sqlCollectionKeys = `SELECT name FROM store_blob WHERE starts_with(name, $1) LIMIT $2`

	sqlCollectionLoad = `SELECT octet_length(payload),
	                            CASE WHEN octet_length(payload) <= $2 THEN payload ELSE '' END
	                     FROM store_blob WHERE name = $1`

	sqlCollectionPut = `INSERT INTO store_blob (name, payload, version, updated_at)
	                    VALUES ($1, $2, 1, now())
	                    ON CONFLICT (name) DO UPDATE
	                    SET payload = EXCLUDED.payload, version = store_blob.version + 1, updated_at = now()`

	sqlCollectionDelete = `DELETE FROM store_blob WHERE name = $1`
)

type postgresCollection struct {
	pool  *Pool
	store string
}

// PostgresCollection keeps each record in its own store_blob row, named
// storeName + "/" + key. No new table, so no migration and no schema
// number. Rows are not sealed by mikroview; the database protects them,
// as it does the preferences row.
func PostgresCollection(p *Pool, storeName string) Collection {
	return &postgresCollection{pool: p, store: storeName}
}

func (c *postgresCollection) prefix() string { return c.store + "/" }

func (c *postgresCollection) Describe() string {
	return fmt.Sprintf("%s rows %q", c.pool.Describe(), c.prefix()+"*")
}

func (c *postgresCollection) Keys(ctx context.Context) ([]string, error) {
	// starts_with, not LIKE: "_" is a LIKE wildcard, and the store name
	// holds one.
	// One row past the cap, so going over it is seen without reading on.
	rows, err := c.pool.pool.Query(ctx, sqlCollectionKeys, c.prefix(), collectionListCap+1)
	if err != nil {
		return nil, fmt.Errorf("persist: listing %q: %w", c.prefix(), err)
	}
	defer rows.Close()
	var out []string
	for seen := 0; rows.Next(); seen++ {
		if seen == collectionListCap {
			logCollectionCap(c.Describe())
			break
		}
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		key := strings.TrimPrefix(name, c.prefix())
		if checkCollectionKey(key) != nil {
			continue
		}
		out = append(out, key)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("persist: listing %q: %w", c.prefix(), err)
	}
	return out, nil
}

func (c *postgresCollection) Load(ctx context.Context, key string, maxBytes int64) ([]byte, error) {
	if err := checkCollectionKey(key); err != nil {
		return nil, err
	}
	var size int64
	var payload string
	err := c.pool.pool.QueryRow(ctx, sqlCollectionLoad, c.prefix()+key, maxBytes).Scan(&size, &payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("persist: loading %q: %w", c.prefix()+key, err)
	}
	if size > maxBytes {
		return nil, fmt.Errorf("record %q is over %d bytes: %w", key, maxBytes, ErrCorrupt)
	}
	return []byte(payload), nil
}

func (c *postgresCollection) Put(ctx context.Context, key string, payload []byte) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	if _, err := c.pool.pool.Exec(ctx, sqlCollectionPut, c.prefix()+key, string(payload)); err != nil {
		return fmt.Errorf("persist: saving %q: %w", c.prefix()+key, err)
	}
	return nil
}

func (c *postgresCollection) Delete(ctx context.Context, key string) error {
	if err := checkCollectionKey(key); err != nil {
		return err
	}
	if _, err := c.pool.pool.Exec(ctx, sqlCollectionDelete, c.prefix()+key); err != nil {
		return fmt.Errorf("persist: removing %q: %w", c.prefix()+key, err)
	}
	return nil
}
