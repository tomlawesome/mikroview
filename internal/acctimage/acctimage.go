// SPDX-License-Identifier: AGPL-3.0-only

// Package acctimage is #1684: the one background image a signed-in account
// may keep as its page background (first for the Glass theme, decision 8.3 in docs/decisions/themes.md).
//
// Two halves. Reencode (image.go) is the standard untrusted-image upload
// (OWASP's file upload guidance): the type from the first bytes, a scan
// cap and the dimensions from the header before any decode, one decode at
// a time under a time budget, then a fresh baseline JPEG so nothing of
// the uploaded bytes is kept. Store (this file) keeps the re-encoded JPEG
// per account id.
//
// Store is one record per account, read on demand, failure isolated per
// record (the #1684 ruling; docs/decisions/postgres-backend.md §1b). Each
// account's image is its own record in a persist.Collection: a sealed
// file account-backgrounds/<id>.json beside the preferences file, or a
// store_blob row account_backgrounds/<id> on Postgres. A write replaces one
// record and nothing else; a damaged record harms only its own account;
// nothing but an index of ETags is held in memory. The total is bounded
// by the account count times MaxRecordBytes, because only a live account
// can write (Put's stillExists) and orphans go at the next start.
//
// Failure is open per record and never overwrites what could not be read:
// a record that does not load is not served, and is left exactly where it
// is until its owner uploads again or deletes it, the account is deleted,
// or the start-up sweep finds it orphaned. No write ever follows from a
// failed read.
package acctimage

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
)

var backgroundLog = logging.New("acctimage")

const (
	// MaxStoredBytes bounds the re-encoded JPEG Put keeps. Worst-case noise
	// at 2560 x 2560 re-encodes to about 4.9 MB, so only something that is
	// not Reencode's output can reach it.
	MaxStoredBytes = 6 << 20
	// MaxRecordBytes is the record limit Get loads under: base64 of
	// MaxStoredBytes plus the JSON around it.
	MaxRecordBytes = 9 << 20
	// recordVersion is the "v" of the record payload (EncodeRecord writes
	// it literally).
	recordVersion = 1
	// loadSlots bounds the loads running at once: a load holds about three
	// copies of a record for a moment.
	loadSlots = 2
	// staleTempAge is how old a leftover temp file must be before the
	// sweep removes it: a younger one may be a write in progress.
	staleTempAge = time.Hour
)

var (
	// ErrTooLarge: the JPEG is over MaxStoredBytes (422).
	ErrTooLarge = errors.New("acctimage: the image is too large to store")
	// ErrAccountGone: the account was removed before the write (401).
	ErrAccountGone = errors.New("acctimage: the account no longer exists")
	// ErrNotJPEG: Put was handed something that is not Reencode's output.
	ErrNotJPEG = errors.New("acctimage: not a JPEG")
)

// recordJSON is the payload of one record: {"v":1,"jpeg":"<base64>"}. JSON
// and base64 so the bytes are valid text on Postgres and identical on both
// backends.
type recordJSON struct {
	V    int    `json:"v"`
	JPEG string `json:"jpeg"`
}

// EncodeRecord is the record payload for a JPEG, built in one allocation
// (base64's alphabet needs no JSON escaping); DecodeRecord reads it with
// encoding/json.
func EncodeRecord(jpegBytes []byte) []byte {
	const head, tail = `{"v":1,"jpeg":"`, `"}`
	n := base64.StdEncoding.EncodedLen(len(jpegBytes))
	out := make([]byte, len(head)+n+len(tail))
	copy(out, head)
	base64.StdEncoding.Encode(out[len(head):], jpegBytes)
	copy(out[len(head)+n:], tail)
	return out
}

// DecodeRecord checks a record payload and returns its JPEG. Anything that
// is not a version-1 record holding a JPEG of at most MaxStoredBytes is
// persist.ErrCorrupt (wrapped). Backup and restore use it too.
func DecodeRecord(payload []byte) ([]byte, error) {
	if len(payload) > MaxRecordBytes {
		return nil, fmt.Errorf("acctimage: record over %d bytes: %w", MaxRecordBytes, persist.ErrCorrupt)
	}
	var rec recordJSON
	if err := json.Unmarshal(payload, &rec); err != nil {
		return nil, fmt.Errorf("acctimage: record does not parse: %w", persist.ErrCorrupt)
	}
	if rec.V != recordVersion {
		return nil, fmt.Errorf("acctimage: record version %d: %w", rec.V, persist.ErrCorrupt)
	}
	jpegBytes, err := base64.StdEncoding.DecodeString(rec.JPEG)
	if err != nil {
		return nil, fmt.Errorf("acctimage: record image does not decode: %w", persist.ErrCorrupt)
	}
	if !isJPEG(jpegBytes) || len(jpegBytes) > MaxStoredBytes {
		return nil, fmt.Errorf("acctimage: record image is not a stored JPEG: %w", persist.ErrCorrupt)
	}
	return jpegBytes, nil
}

// Image is one account's stored image as Get hands it out.
type Image struct {
	JPEG []byte
	// ETag is a strong validator, quoted, derived from the account id and
	// the bytes: it changes whenever the image does, and two accounts
	// holding the same picture still never share one.
	ETag string
}

// staleTempRemover is what a file collection offers the sweep: removing
// the temp files of writes that never reached their rename.
type staleTempRemover interface {
	RemoveStaleTemps(olderThan time.Duration) (int, error)
}

// Store holds every account's image as one record each. The zero value is
// not usable; construct with Open.
//
// Locks: writeMu serialises Put, Delete, the sweep and Reset across their
// I/O, so Put's account check and its write are one critical section
// with the account-delete hook's Delete. mu guards the index only and is
// never held across I/O, so no write blocks a read; a read racing a write
// sees the old or the new record whole (rename; one statement).
type Store struct {
	c     persist.Collection
	slots chan struct{}

	writeMu sync.Mutex

	mu      sync.RWMutex
	etags   map[string]string
	damaged map[string]bool // corrupt records already logged this process
	gen     uint64          // bumped by every write, so a racing Get does not re-fill the index
}

// Open builds a Store over c. It lists the keys at most -- start-up reads
// no record -- and fails only when that listing does; the caller logs that
// and carries on without the feature (the ruling's section 2), so a
// listing failure never stops the server.
func Open(c persist.Collection) (*Store, error) {
	if _, err := c.Keys(context.Background()); err != nil {
		return nil, fmt.Errorf("acctimage: listing the images in %s: %w", c.Describe(), err)
	}
	return &Store{
		c:       c,
		slots:   make(chan struct{}, loadSlots),
		etags:   map[string]string{},
		damaged: map[string]bool{},
	}, nil
}

// Describe names where the images are, for logs.
func (s *Store) Describe() string { return s.c.Describe() }

func etagFor(userID string, jpegBytes []byte) string {
	h := sha256.New()
	h.Write([]byte(userID))
	h.Write([]byte{0})
	h.Write(jpegBytes)
	return `"` + hex.EncodeToString(h.Sum(nil)[:16]) + `"`
}

// ETag answers from the index: known once the record was loaded or put by
// this process, so a conditional GET costs no load.
func (s *Store) ETag(userID string) (string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	tag, ok := s.etags[userID]
	return tag, ok
}

// Get loads userID's image: persist.ErrNotFound, persist.ErrCorrupt
// (wrapped) or an I/O error. At most loadSlots loads run at once; others
// wait on ctx. A corrupt record is logged once per account per process
// and left where it is.
func (s *Store) Get(ctx context.Context, userID string) (Image, error) {
	select {
	case s.slots <- struct{}{}:
	case <-ctx.Done():
		return Image{}, ctx.Err()
	}
	s.mu.RLock()
	gen := s.gen
	s.mu.RUnlock()
	raw, err := s.c.Load(ctx, userID, MaxRecordBytes)
	var jpegBytes []byte
	if err == nil {
		jpegBytes, err = DecodeRecord(raw)
	}
	<-s.slots

	switch {
	case err == nil:
	case errors.Is(err, persist.ErrNotFound):
		s.forget(userID, gen)
		return Image{}, err
	case errors.Is(err, persist.ErrCorrupt):
		s.forget(userID, gen)
		s.mu.Lock()
		first := !s.damaged[userID]
		s.damaged[userID] = true
		s.mu.Unlock()
		if first {
			backgroundLog.Error(fmt.Sprintf("the account background image for account %s is damaged and is not served; "+
				"a new upload replaces it", userID))
		}
		return Image{}, err
	default:
		return Image{}, err
	}
	img := Image{JPEG: jpegBytes, ETag: etagFor(userID, jpegBytes)}
	s.mu.Lock()
	if s.gen == gen {
		s.etags[userID] = img.ETag
	}
	s.mu.Unlock()
	return img, nil
}

// forget drops userID's index entry after a load found no usable record,
// unless a write has happened since the load began.
func (s *Store) forget(userID string, gen uint64) {
	s.mu.Lock()
	if s.gen == gen {
		delete(s.etags, userID)
	}
	s.mu.Unlock()
}

// Put replaces userID's image with jpegBytes, which must be Reencode's
// output: a JPEG of at most MaxStoredBytes (else ErrNotJPEG or
// ErrTooLarge, and nothing is written). stillExists is called under
// writeMu, the lock Delete takes: false is ErrAccountGone and nothing is
// written. So either the account's deletion comes after the write and
// removes it, or it came first and the write never happens. A failed
// write leaves the previous record and the index as they were.
func (s *Store) Put(ctx context.Context, userID string, jpegBytes []byte, stillExists func() bool) error {
	if !isJPEG(jpegBytes) {
		return ErrNotJPEG
	}
	if len(jpegBytes) > MaxStoredBytes {
		return ErrTooLarge
	}
	payload := EncodeRecord(jpegBytes)
	tag := etagFor(userID, jpegBytes)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if !stillExists() {
		return ErrAccountGone
	}
	if err := s.c.Put(ctx, userID, payload); err != nil {
		return err
	}
	s.mu.Lock()
	s.gen++
	s.etags[userID] = tag
	delete(s.damaged, userID)
	s.mu.Unlock()
	return nil
}

// Delete removes userID's image; absent is not an error. It does not read
// the record, so a damaged one goes like any other.
func (s *Store) Delete(userID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return s.deleteLocked(userID)
}

func (s *Store) deleteLocked(userID string) error {
	if err := s.c.Delete(context.Background(), userID); err != nil {
		return err
	}
	s.mu.Lock()
	s.gen++
	delete(s.etags, userID)
	delete(s.damaged, userID)
	s.mu.Unlock()
	return nil
}

// DeleteOrphans removes every image whose account exists reports gone,
// without reading any record, so a damaged orphan goes like any other.
// One key that fails is logged and the sweep goes on; the count is what
// was removed. On files it also removes temp files older than an hour.
func (s *Store) DeleteOrphans(exists func(string) bool) (int, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	keys, err := s.c.Keys(context.Background())
	if err != nil {
		return 0, err
	}
	removed := 0
	var errs []error
	for _, id := range keys {
		if exists(id) {
			continue
		}
		if err := s.deleteLocked(id); err != nil {
			backgroundLog.Warn(fmt.Sprintf("the account background image of account %s, which no longer exists, "+
				"could not be removed (%v); tried again at the next start", id, err))
			errs = append(errs, err)
			continue
		}
		removed++
	}
	if r, ok := s.c.(staleTempRemover); ok {
		if _, err := r.RemoveStaleTemps(staleTempAge); err != nil {
			errs = append(errs, err)
		}
	}
	return removed, errors.Join(errs...)
}

// Reset removes every image (the test hooks' reset).
func (s *Store) Reset() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	keys, err := s.c.Keys(context.Background())
	if err != nil {
		return err
	}
	var errs []error
	for _, id := range keys {
		if err := s.deleteLocked(id); err != nil {
			errs = append(errs, err)
		}
	}
	s.mu.Lock()
	s.gen++
	s.etags = map[string]string{}
	s.damaged = map[string]bool{}
	s.mu.Unlock()
	return errors.Join(errs...)
}
