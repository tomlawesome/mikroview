// SPDX-License-Identifier: AGPL-3.0-only

package recoverykeys

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// Recovery keys are the second factor on the CLI commands that change
// authentication state -- admin transfer, admin account recovery, and
// re-arming the first-run setup screen (issue #134).
//
// What they actually buy is worth stating plainly, because it is easy to
// mistake them for something stronger: an attacker who fully owns the
// host can already read and rewrite the accounts file directly, and no
// key stops that. What these do stop is a *lower-privileged* local
// account or a container exec that can run the binary but not write the
// data volume, and someone holding a stolen backup rather than live host
// access. They also make every use of those commands an auditable event.
const (
	// recoveryKeyCount: three keys, generated and rotated as a set.
	//
	// Under full-set rotation this is not "three recoveries" -- using any
	// key invalidates all of them, so functionally it is one key with two
	// spares. The spares exist to survive a smudged printout, a bad
	// paste, or a typo, which is the whole job. Comparisons with
	// implementations that issue 8-16 codes do not apply: those consume
	// codes individually, so N codes really are N recoveries.
	recoveryKeyCount = 3

	// recoveryKeyBits: 160 bits of entropy per key.
	//
	// NIST SP 800-63B requires a look-up secret at or above 112 bits to
	// be hashed with an approved one-way function, and only *below* that
	// threshold demands a salted KDF. 160 clears it with margin, which is
	// why a fast HMAC is the specified treatment here rather than a
	// compromise -- brute-force resistance comes from the search space,
	// not from the cost of the hash. Argon2id here would slow every
	// verification and make the key no harder to guess.
	recoveryKeyBits = 160

	// recoveryPepperBits: the server-side secret mixed into every digest.
	recoveryPepperBits = 256

	// algoHMAC tags each stored digest so the scheme can be changed later
	// without a flag day: a record written by an older build stays
	// verifiable, and is upgraded in place on the next rotation.
	algoHMAC = "hmac-sha256-v1"
)

var (
	// ErrNotPersisted is returned by Generate and Commit on a store with
	// no backend. It carries the text of gauntlet's error of the same
	// name, which this file used before the move out of that package
	// (#1202); nothing compared the two values.
	ErrNotPersisted = errors.New("recovery keys: storePath is not configured, refusing to make a recovery key that would not survive a restart")
	// ErrNoRecoveryKeys is returned when a gated command runs on a
	// deployment that has none. Deliberately not "allow through" -- an
	// absent key file must never read as "no gate configured".
	ErrNoRecoveryKeys = errors.New("auth: no recovery keys exist -- run -generate-recovery-keys first")
	// ErrRecoveryKeysExist is returned by Generate on a store that
	// already has keys. Regeneration would be a complete bypass of the
	// gate: anyone with host access could mint a fresh set and then
	// satisfy the check they were supposed to be stopped by. Rotation
	// happens automatically after a successful use instead.
	ErrRecoveryKeysExist = errors.New("auth: recovery keys already exist -- they rotate automatically after each use")
	// ErrInvalidRecoveryKey is returned for a key that doesn't verify,
	// and for a corrupt key file. Callers must not distinguish the two to
	// the user.
	ErrInvalidRecoveryKey = errors.New("auth: invalid recovery key")
)

// keyEncoding is unpadded base32 -- case-insensitive on input and free
// of the characters people mistranscribe from a printout.
var keyEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

type recoveryFile struct {
	Keys []recoveryRecord `json:"keys"`
}

type recoveryRecord struct {
	Algorithm string `json:"algorithm"`
	Digest    string `json:"digest"`
}

// RecoveryStore holds the hashed recovery keys.
//
// Deliberately a separate file from the accounts store: if the digests
// lived inside accounts.json, a corrupted or lost accounts file would
// also destroy the only thing able to validate a recovery key -- exactly
// the situation the gated commands exist to recover from.
type RecoveryStore struct {
	mu sync.Mutex
	// backend is where the digests live: a JSON file, or Postgres when
	// configured (issue #172). The pepper deliberately does NOT follow
	// them -- see pepperPath.
	backend persist.Backend
	version int64
	// pepperPath is always a local file on the mikroview host, even when
	// the digests are in Postgres. That separation is the entire point:
	// a database dump yields digests that cannot be tested against
	// anything, and this host yields a pepper with no digests to apply
	// it to. Putting both in one place would make the pepper decorative.
	pepperPath string
	pepper     []byte
	keys       []recoveryRecord
	// pending holds a generated-but-uncommitted set. Rotation is not
	// persisted until the operator confirms they have saved the new
	// keys -- otherwise a successful recovery whose output was lost
	// (piped to a file nobody reads, a rotated container log, scrollback
	// gone) leaves the deployment with zero valid keys and the next
	// lockout unrecoverable.
	pending []recoveryRecord
}

// OpenRecovery loads the recovery-key store, generating the pepper on
// first use if it does not exist.
//
// The pepper lives in its own file, outside the backup set (issue #97),
// so someone holding a stolen backup has the digests but nothing to
// verify them against. It is created once, atomically, and never rewritten.
func OpenRecovery(path, pepperPath string) (*RecoveryStore, error) {
	if path == "" {
		return &RecoveryStore{pepperPath: pepperPath}, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	return OpenRecoveryWithBackend(persist.NewFileBackend(path), pepperPath)
}

// OpenRecoveryWithBackend is OpenRecovery against any persist.Backend --
// a JSON file by default, Postgres when configured.
//
// pepperPath stays a local filesystem path in both cases, on purpose.
func OpenRecoveryWithBackend(b persist.Backend, pepperPath string) (*RecoveryStore, error) {
	s := &RecoveryStore{backend: b, pepperPath: pepperPath}
	if b == nil {
		return s, nil
	}

	pepper, err := loadOrCreatePepper(pepperPath)
	if err != nil {
		return nil, err
	}
	s.pepper = pepper

	data, version, err := persist.LoadDocument(context.Background(), b)
	if err != nil {
		return nil, err
	}
	s.version = version
	if data == nil {
		return s, nil
	}
	var f recoveryFile
	if err := json.Unmarshal(data, &f); err != nil {
		// Fail closed. A corrupt key file must not read as an absent
		// one: absent has a legitimate path forward
		// (-generate-recovery-keys), and corrupt must not inherit it,
		// or truncating the file becomes the bypass.
		return nil, fmt.Errorf("%w: recovery key file is unreadable", ErrInvalidRecoveryKey)
	}
	s.keys = f.Keys
	return s, nil
}

// How long a pepper shorter than a whole one is given to be finished, and how
// often it is read again meanwhile (#1534).
const (
	shortPepperWait = 2 * time.Second
	shortPepperPoll = 20 * time.Millisecond
)

// readPepper reads the pepper at path. A file too short to be one may be
// another first-time command's, seen half written where hard links are not
// supported, so it is read again until it is whole or shortPepperWait is up.
// If that command fails and removes its file, the error is "not exist", as
// for a pepper that was never there.
func readPepper(path string) ([]byte, error) {
	deadline := time.Now().Add(shortPepperWait)
	for {
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		p, decErr := hex.DecodeString(string(raw))
		if decErr == nil && len(p) == recoveryPepperBits/8 {
			return p, nil
		}
		if len(raw) >= hex.EncodedLen(recoveryPepperBits/8) || !time.Now().Before(deadline) {
			return nil, fmt.Errorf("%w: recovery pepper is unreadable", ErrInvalidRecoveryKey)
		}
		time.Sleep(shortPepperPoll)
	}
}

func loadOrCreatePepper(path string) ([]byte, error) {
	return loadOrCreatePepperOnce(path, false)
}

// loadOrCreatePepperOnce re-reads at most once after losing the create
// race: a second EEXIST means the name exists but cannot be read, such as a
// dangling symlink, and retrying would loop forever.
func loadOrCreatePepperOnce(path string, retried bool) ([]byte, error) {
	if path == "" {
		return nil, errors.New("auth: recovery pepper path is not configured")
	}
	existing, err := readPepper(path)
	if err == nil || !os.IsNotExist(err) {
		return existing, err
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	p := make([]byte, recoveryPepperBits/8)
	if _, err := rand.Read(p); err != nil {
		return nil, err
	}
	// Written beside path and hard-linked into place once fsynced, so path
	// either does not exist or holds a complete pepper: a kill or power loss
	// mid-write leaves at most a stray .tmp- file, never a short pepper the
	// next run would refuse as unreadable (#1489). Link, not rename: a rename
	// would overwrite a pepper another process just created (#1485) and make
	// every digest written under it unverifiable; link fails with EEXIST
	// instead, and the loser reads theirs. Where the filesystem refuses hard
	// links, the pepper is created exclusively at path itself, so EEXIST still
	// means read theirs. The trade, on those filesystems only: a kill
	// mid-write can again leave a short pepper, which is refused as unreadable
	// and has to be deleted by hand. Stray temps are harmless and are not
	// swept.
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		return nil, err
	}
	tmp := path + ".tmp-" + hex.EncodeToString(suffix)
	if err := writePepperFile(tmp, p); err != nil {
		return nil, fmt.Errorf("auth: writing the recovery pepper %s: %w", path, err)
	}
	err = linkPepperFile(tmp, path)
	_ = os.Remove(tmp)
	if err != nil && !os.IsExist(err) {
		// No hard links here: create the final name exclusively instead.
		err = writePepperFile(path, p)
		if err != nil && !os.IsExist(err) {
			return nil, fmt.Errorf("auth: writing the recovery pepper %s: %w", path, err)
		}
	}
	if err != nil {
		if retried {
			return nil, fmt.Errorf("auth: recovery pepper %s exists but cannot be read", path)
		}
		return loadOrCreatePepperOnce(path, true) // lost the race; read theirs
	}
	if d, err := os.Open(filepath.Dir(path)); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return p, nil
}

// writePepperFile creates name exclusively and writes p to it durably
// (#1484): write, fsync, close, each error checked. On a write, sync or
// close failure the file it created is removed; an error from the create
// itself (EEXIST included) is returned as is, with nothing removed.
func writePepperFile(name string, p []byte) error {
	f, err := openPepperFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(hex.EncodeToString(p))
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(name)
	}
	return err
}

// pepperFile is what loadOrCreatePepper writes the pepper through; an
// *os.File, or a test double whose Sync or Close fails.
type pepperFile interface {
	io.Writer
	io.StringWriter
	Sync() error
	Close() error
}

// linkPepperFile publishes the pepper; a test double stands in for a
// filesystem that refuses hard links.
var linkPepperFile = os.Link

var openPepperFile = func(name string, flag int, perm os.FileMode) (pepperFile, error) {
	return os.OpenFile(name, flag, perm)
}

func (s *RecoveryStore) digest(key string) recoveryRecord {
	mac := hmac.New(sha256.New, s.pepper)
	mac.Write([]byte(normaliseKey(key)))
	return recoveryRecord{Algorithm: algoHMAC, Digest: hex.EncodeToString(mac.Sum(nil))}
}

// normaliseKey makes transcription forgiving without weakening the key:
// case and the separators people insert when copying from a printout are
// not part of the secret.
func normaliseKey(k string) string {
	out := make([]byte, 0, len(k))
	for i := 0; i < len(k); i++ {
		c := k[i]
		switch {
		case c >= 'a' && c <= 'z':
			out = append(out, c-32)
		case (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'):
			out = append(out, c)
		}
	}
	return string(out)
}

// Exists reports whether this deployment has recovery keys.
func (s *RecoveryStore) Exists() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.keys) > 0
}

// Generate creates a fresh set and returns the cleartext keys, which are
// shown to the operator exactly once and never persisted in the clear.
//
// The new set is NOT yet active: it is held pending until Commit. If the
// process dies before then, the previous keys remain valid. Callers must
// not treat Generate as having rotated anything.
func (s *RecoveryStore) Generate() ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.backend == nil {
		return nil, ErrNotPersisted
	}
	if len(s.keys) > 0 {
		return nil, ErrRecoveryKeysExist
	}
	return s.generateLocked()
}

func (s *RecoveryStore) generateLocked() ([]string, error) {
	clear := make([]string, 0, recoveryKeyCount)
	records := make([]recoveryRecord, 0, recoveryKeyCount)
	for i := 0; i < recoveryKeyCount; i++ {
		buf := make([]byte, recoveryKeyBits/8)
		if _, err := rand.Read(buf); err != nil {
			return nil, err
		}
		k := keyEncoding.EncodeToString(buf)
		clear = append(clear, k)
		records = append(records, s.digest(k))
	}
	s.pending = records
	return clear, nil
}

// Commit persists a set produced by Generate or Redeem. This is the
// acknowledgement gate: nothing rotates until the operator confirms they
// have saved the new keys.
func (s *RecoveryStore) Commit() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending == nil {
		return errors.New("auth: nothing to commit")
	}
	prev := s.keys
	s.keys = s.pending
	if err := s.persistLocked(); err != nil {
		s.keys = prev // leave the old set valid rather than neither
		return err
	}
	s.pending = nil
	return nil
}

// Redeem verifies key and, on success, generates a replacement set,
// returning the new cleartext keys. The rotation is pending until
// Commit -- see Generate.
//
// Verification is constant-time over the MAC. A wrong key and a corrupt
// store both yield ErrInvalidRecoveryKey; callers must not tell the user
// which, since the distinction is only useful to someone probing.
func (s *RecoveryStore) Redeem(key string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.keys) == 0 {
		return nil, ErrNoRecoveryKeys
	}

	want := s.digest(key)
	matched := false
	for _, rec := range s.keys {
		// Every candidate is compared even after a match, so the time
		// taken does not reveal which key was used.
		if rec.Algorithm == want.Algorithm &&
			subtle.ConstantTimeCompare([]byte(rec.Digest), []byte(want.Digest)) == 1 {
			matched = true
		}
	}
	if !matched {
		return nil, ErrInvalidRecoveryKey
	}
	return s.generateLocked()
}

func (s *RecoveryStore) persistLocked() error {
	if s.backend == nil {
		return ErrNotPersisted
	}
	data, err := json.MarshalIndent(recoveryFile{Keys: s.keys}, "", "  ")
	if err != nil {
		return err
	}
	version, _, err := persist.SaveWithRetry(context.Background(), s.backend, data, s.version)
	if err != nil {
		return err
	}
	s.version = version
	return nil
}
