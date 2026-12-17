// SPDX-License-Identifier: AGPL-3.0-only

// Package settings holds the small set of configuration an admin may
// change from inside the running app, as opposed to in config.yaml.
//
// It exists because those two are not the same kind of setting even when
// they name the same field. config.yaml is how a deployment is built;
// this is how it is tuned by whoever is looking at it, and a change made
// here has to survive the restart that a change made in a browser would
// otherwise not survive. Where both name a value, the stored one wins --
// it is the more recent, more deliberate statement, made with the actual
// consequence on screen -- and mikroview says so at startup rather than
// leaving an operator to wonder why the file they edited had no effect
// (see main.go's "event buffer" line).
//
// Deliberately narrow. This is not a second configuration system: only
// settings whose whole point is being adjusted against live evidence
// belong here -- store.maxMemory (#796), and the on-disk event
// history's switch and two caps (#910), which sit beside it on the same
// screen and answer the same "how much is this worth to me" question.
// Anything that changes what mikroview *is* -- listen addresses, TLS,
// storage backends, credentials -- stays in the file, where it is
// reviewable, version-controllable and outside the blast radius of a
// session. history.keyFile and history.dir stay in the file for exactly
// that reason: one names a mounted secret, the other a filesystem path,
// and neither has any business being editable from a browser.
//
// The one exception to "credentials stay in the file" is the country
// data sources' API keys (#1352): owner decision 2026-09-27, "one source
// of truth -- they're no longer set in the config". They are held here
// only as ciphertext sealed by internal/geoip under the retention key,
// the way the router-backup vault seals its files, so neither this
// document, a Postgres row nor a backup envelope ever carries one in
// the clear. This package never sees a key's plaintext.
package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
)

var persistLog = logging.New("settings")

// storeFile is the on-disk shape.
//
// MaxMemoryBytes is a plain byte count rather than config's "120MiB"
// string form, because this document is written by the app and read by
// the app: a unit suffix here would only add a parse that can fail on a
// value nothing but mikroview ever wrote. Zero, or the field absent,
// means "nothing stored" -- the config file's figure then applies, which
// is the state every instance starts in.
type storeFile struct {
	Store   storeSection   `json:"store"`
	History historySection `json:"history"`
	// Backup is the router-backup drop box's stored switch position
	// (#1361), sitting beside History for the same reason: an on/off
	// control an admin moves against live evidence, not a config-file
	// value.
	Backup backupSection `json:"backup"`
	// Geo is the country data sources' sealed API keys (#1352), keyed
	// by source name ("ipinfo", "maxmind"). Absent until one is set.
	Geo map[string]geoKeySection `json:"geo,omitempty"`
}

// geoKeySection is one sealed key. Sealed is the ciphertext exactly as
// internal/geoip produced it (base64 in JSON, as encoding/json writes a
// []byte); SetAt and SetBy are plain, because the settings card shows
// them to admins and neither is a secret.
type geoKeySection struct {
	Sealed []byte    `json:"sealed"`
	SetAt  time.Time `json:"setAt"`
	SetBy  string    `json:"setBy"`
}

// GeoKey is one country data source's stored key: ciphertext only, plus
// when and by whom it was set. See the package comment.
type GeoKey struct {
	Sealed []byte
	SetAt  time.Time
	SetBy  string
}

type storeSection struct {
	MaxMemoryBytes int64 `json:"maxMemoryBytes"`
}

// historySection is the on-disk event history's three adjustable
// settings (#910). The other two -- keyFile and dir -- are deliberately
// absent: see the package comment.
//
// Days is the "is anything stored" marker, the same job
// MaxMemoryBytes's own positivity does above. It cannot be Enabled,
// because a stored false has to beat a config-file true (that is the
// whole point of the stored value winning) and false is also the zero
// value; Days can never legitimately be stored below 1, so zero or
// absent means nothing was ever set here and config.yaml's figures
// apply.
type historySection struct {
	Enabled  bool  `json:"enabled"`
	Days     int   `json:"days"`
	MaxBytes int64 `json:"maxBytes"`
}

// History is the on-disk event history's runtime state: the switch and
// the two caps, exactly as an admin last left them.
type History struct {
	Enabled  bool
	Days     int
	MaxBytes int64
}

// backupSection is the router-backup SFTP drop box's stored switch
// position (#1361). Enabled's zero value (false) is itself a legitimate
// stored position -- a fresh install starts closed, and an admin closing
// it again must not read as "nothing was ever set" -- so Set is an
// explicit marker rather than History's own Days>0 trick: there is no
// second field here whose positivity could double as one. ChangedAt/
// ChangedBy are what the 7-day admin banner and the change email both
// read; they are meaningless while Set is false.
type backupSection struct {
	Enabled   bool      `json:"enabled"`
	Set       bool      `json:"set"`
	ChangedAt time.Time `json:"changedAt,omitzero"`
	ChangedBy string    `json:"changedBy,omitempty"`
}

// Backup is the router-backup drop box's stored switch position: whether
// it is open, and who last moved it and when.
type Backup struct {
	Enabled   bool
	ChangedAt time.Time
	ChangedBy string
}

// Store holds the admin-adjustable settings. The zero value is not
// usable; construct with Open or OpenWithBackend.
type Store struct {
	mu      sync.RWMutex
	backend persist.Backend
	// version is the backend's token for the document as of the last
	// load or save -- see persist.SaveWithRetry.
	version        int64
	maxMemoryBytes int64
	history        History
	backup         Backup
	backupSet      bool
	geo            map[string]GeoKey
}

// Open loads path if it exists (a missing file is the expected first-run
// case, not an error) and returns a Store that persists to it from then
// on. An empty path is the expected "persistence not configured" case: a
// fully usable, in-memory-only Store is returned, in which a change
// applies to the running instance and is simply not there after a
// restart. A document that exists but cannot be read or parsed is a hard
// error, same contract as every sibling store -- see persist.Open and
// #378 for why a store is never built around a backend whose load
// failed.
func Open(path string) (*Store, error) {
	if path == "" {
		return OpenWithBackend(nil)
	}
	return OpenWithBackend(persist.NewFileBackend(path))
}

// OpenWithBackend is Open against any persist.Backend -- a JSON file by
// default, or Postgres when configured.
func OpenWithBackend(b persist.Backend) (*Store, error) {
	s := &Store{backend: b}

	version, existed, err := persist.Open(context.Background(), b, "the settings store", func(data []byte) error {
		var file storeFile
		if err := json.Unmarshal(data, &file); err != nil {
			return err
		}
		// A negative figure is not a smaller buffer, it is a corrupt
		// document, and treating it as "nothing stored" quietly hands
		// the operator the config file's value instead of refusing.
		// Refuse: this store is small enough that a bad document is
		// always worth a look, and startup is where someone is looking.
		if file.Store.MaxMemoryBytes < 0 {
			return fmt.Errorf("store.maxMemoryBytes is %d, which is not a size", file.Store.MaxMemoryBytes)
		}
		s.maxMemoryBytes = file.Store.MaxMemoryBytes
		// Same refusal for the same reason: a negative day count or
		// byte cap is a corrupt document, not a smaller history, and
		// quietly falling back to the config file's figures would hide
		// that at the one moment somebody is watching.
		if file.History.Days < 0 {
			return fmt.Errorf("history.days is %d, which is not a number of days", file.History.Days)
		}
		if file.History.MaxBytes < 0 {
			return fmt.Errorf("history.maxBytes is %d, which is not a size", file.History.MaxBytes)
		}
		s.history = History{
			Enabled:  file.History.Enabled,
			Days:     file.History.Days,
			MaxBytes: file.History.MaxBytes,
		}
		s.backup = Backup{
			Enabled:   file.Backup.Enabled,
			ChangedAt: file.Backup.ChangedAt,
			ChangedBy: file.Backup.ChangedBy,
		}
		s.backupSet = file.Backup.Set
		for name, k := range file.Geo {
			// An entry with no ciphertext is a corrupt document, not an
			// absent key: refusing is the same call the two checks
			// above make, for the same reason.
			if len(k.Sealed) == 0 {
				return fmt.Errorf("geo.%s holds no sealed key", name)
			}
			if s.geo == nil {
				s.geo = map[string]GeoKey{}
			}
			s.geo[name] = GeoKey(k)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if existed {
		s.version = version
	}
	return s, nil
}

// MaxMemory returns the stored event-buffer budget in bytes, and whether
// one is stored at all. False means the config file's figure applies.
func (s *Store) MaxMemory() (int64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.maxMemoryBytes, s.maxMemoryBytes > 0
}

// SetMaxMemory records a new event-buffer budget, in bytes.
//
// Bounds are the caller's business, not this store's: internal/config
// owns what an acceptable store.maxMemory is (see MemoryBounds), and
// duplicating that judgement here is how two answers to the same
// question come to disagree. This refuses only what it cannot store at
// all.
//
// The error is the persistence failure, if any, and it means nothing
// changed: the store answers what it did before the call, so a later save
// of another setting cannot carry the refused value to disk. Returned
// rather than only logged, because the operator is standing in front of
// the control that caused it, and the caller tells them so.
func (s *Store) SetMaxMemory(bytes int64) error {
	if bytes <= 0 {
		return fmt.Errorf("%d is not a usable event-buffer budget", bytes)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.maxMemoryBytes
	s.maxMemoryBytes = bytes
	if err := s.persistLocked(); err != nil {
		s.maxMemoryBytes = prev
		return err
	}
	return nil
}

// History returns the stored on-disk-history settings, and whether any
// are stored at all. False means the config file's history.enabled,
// history.days and history.maxBytes apply -- the state every instance
// starts in.
func (s *Store) History() (History, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.history, s.history.Days > 0 && s.history.MaxBytes > 0
}

// SetHistory records the switch and the two caps.
//
// Bounds are the caller's business for the same reason SetMaxMemory
// says so: internal/config owns what an acceptable history.days and
// history.maxBytes are (see Config.validateHistory and
// retention.MinBytes), and a second opinion here is how two answers to
// one question come to disagree. What is refused here is only what this
// store cannot represent: a day count or cap below 1 is
// indistinguishable from "nothing stored" once written, so accepting
// one would silently hand the config file's figures back at the next
// restart.
//
// A failed save changes nothing, as SetMaxMemory says.
func (s *Store) SetHistory(h History) error {
	if h.Days < 1 {
		return fmt.Errorf("%d is not a number of days to keep", h.Days)
	}
	if h.MaxBytes < 1 {
		return fmt.Errorf("%d is not a usable cap on the retained history", h.MaxBytes)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.history
	s.history = h
	if err := s.persistLocked(); err != nil {
		s.history = prev
		return err
	}
	return nil
}

// Backup returns the stored router-backup switch position, and whether
// one is stored at all. False means no admin, and no migrated legacy
// config value, has ever set a position -- the fresh-install case, which
// the caller reads as closed.
func (s *Store) Backup() (Backup, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.backup, s.backupSet
}

// SetBackup records a new switch position along with who moved it and
// when. Unlike history's days and byte cap, there is no position this
// store refuses; the one error is a failed save, which changes nothing, as
// SetMaxMemory says.
func (s *Store) SetBackup(b Backup) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, prevSet := s.backup, s.backupSet
	s.backup, s.backupSet = b, true
	if err := s.persistLocked(); err != nil {
		s.backup, s.backupSet = prev, prevSet
		return err
	}
	return nil
}

// GeoKey returns the stored key for a country data source, and whether
// one is stored.
func (s *Store) GeoKey(source string) (GeoKey, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	k, ok := s.geo[source]
	return k, ok
}

// SetGeoKey stores (or replaces) a country data source's sealed key.
// Unlike SetMaxMemory, the in-memory value is updated even when the write
// fails; the error says it will not survive a restart.
func (s *Store) SetGeoKey(source string, k GeoKey) error {
	if source == "" || len(k.Sealed) == 0 {
		return fmt.Errorf("a geo key needs a source name and ciphertext")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.geo == nil {
		s.geo = map[string]GeoKey{}
	}
	s.geo[source] = k
	return s.persistLocked()
}

// ClearGeoKey removes a country data source's key. Removing one that is
// not stored is not an error: the outcome the caller asked for holds.
func (s *Store) ClearGeoKey(source string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.geo[source]; !ok {
		return nil
	}
	delete(s.geo, source)
	return s.persistLocked()
}

// persistLocked writes the document if persistence is configured. Every
// caller changes an operator-set value and returns this error rather
// than swallowing it -- there is no log-and-carry-on variant in this
// package, unlike gauntlet's.
func (s *Store) persistLocked() error {
	if s.backend == nil {
		return nil
	}
	var geo map[string]geoKeySection
	if len(s.geo) > 0 {
		geo = make(map[string]geoKeySection, len(s.geo))
		for name, k := range s.geo {
			geo[name] = geoKeySection(k)
		}
	}
	data, err := json.MarshalIndent(storeFile{
		Store: storeSection{MaxMemoryBytes: s.maxMemoryBytes},
		History: historySection{
			Enabled:  s.history.Enabled,
			Days:     s.history.Days,
			MaxBytes: s.history.MaxBytes,
		},
		Backup: backupSection{
			Enabled:   s.backup.Enabled,
			Set:       s.backupSet,
			ChangedAt: s.backup.ChangedAt,
			ChangedBy: s.backup.ChangedBy,
		},
		Geo: geo,
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("encoding the settings document: %w", err)
	}
	version, conflicted, err := persist.SaveWithRetry(context.Background(), s.backend, data, s.version)
	if err != nil {
		return fmt.Errorf("writing the settings document to %s: %w", s.backend.Describe(), err)
	}
	if conflicted {
		persistLog.Warn(fmt.Sprintf("the settings document was modified by another process while this change was pending (%s); this change was applied on top", s.backend.Describe()))
	}
	s.version = version
	return nil
}
