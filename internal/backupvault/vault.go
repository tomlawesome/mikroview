// SPDX-License-Identifier: AGPL-3.0-only

// Package backupvault keeps the RouterOS configuration backups pushed
// over SFTP (#394), encrypted at rest under the same retention key #853
// covers the state store and event history with.
//
// A "generation" is one script run's pair of files -- the binary
// `.backup` that restores a router whole, and the `.rsc` text export
// kept for reading and, later, config scanning (#895/#435). Ten
// generations are kept per router, oldest dropped first, and a
// generation is never overwritten in place: a new arrival either starts
// one (the `.backup`, which is always sent first by the wizard's
// script) or completes the most recently opened one (the `.rsc`).
//
// Nothing here talks to a router, and nothing here decides what may
// write into it -- that is internal/backupsftp's job, which calls
// Store only after its own login and per-device isolation checks.
package backupvault

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sys/unix"

	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// MaxGenerations is how many generations the vault keeps per router
// before the oldest is dropped (#394, owner decision 2026-09-05).
//
//apitype:const
const MaxGenerations = 10

// MaxFileBytes is the per-file cap. A loaded router's `.backup` measured
// at ~460KB (#394 notes); 16MiB is far above any real configuration and
// exists to bound a misbehaving or hostile sender, not to accommodate a
// legitimate one.
const MaxFileBytes = 16 << 20

// The free-space numbers low-space mode turns on (#1125). Both were
// confirmed by the owner on 2026-09-11.
//
// lowSpaceFloorFiles and lowSpaceFloorPercent make the floor: whichever
// is larger of two whole files' worth of headroom and a twentieth of
// the filesystem. Below it the vault stops growing and starts cycling.
// lowSpaceExitPercent is how far above the floor free space must climb
// before normal retention resumes, so a disk sitting on the line does
// not flap in and out of the mode.
const (
	lowSpaceFloorFiles   = 2 * MaxFileBytes
	lowSpaceFloorPercent = 5
	lowSpaceExitPercent  = 25
)

// Kinds a login may write. Anything else is refused before it reaches
// Store at all -- see internal/backupsftp's filename check -- but Store
// checks again since it is the security boundary, not the SFTP layer.
const (
	KindBackup = "backup"
	KindRsc    = "rsc"
)

// auditActorSystem is ProtectedBy for a generation this package
// protected itself -- a rebuilt index's recovered generations
// (rebuildFromDisk, #1294) -- rather than an admin acting through
// Protect. Matches internal/api's own "system" audit actor for the same
// idea: an entry with nobody's hand behind it.
const auditActorSystem = "system"

var (
	// ErrDisabled reports that no retention key is configured. Per #394's
	// "no key, no backups" rule this is the drop box being closed, not a
	// fault -- the caller (internal/backupsftp) turns it into a refused
	// login.
	ErrDisabled = errors.New("backupvault: no retention key configured -- the drop box is closed")
	// ErrNotABackup is a refusal reason: a file claiming to be a
	// `.backup` whose first bytes match neither RouterOS header.
	ErrNotABackup = errors.New("backupvault: the first bytes are not a RouterOS backup header")
	// ErrOverCap is a refusal reason: the file is larger than
	// MaxFileBytes.
	ErrOverCap = errors.New("backupvault: file exceeds the per-file cap")
	// ErrUnknownKind is a refusal reason: the destination name is
	// neither `.backup` nor `.rsc`.
	ErrUnknownKind = errors.New("backupvault: unrecognised destination file name")
	// ErrNotFound is returned by Open/Download for a router or
	// generation this vault does not hold.
	ErrNotFound = errors.New("backupvault: no such router or generation")
	// ErrRecoveredNameUnknown is returned by Open/Download for a
	// generation that is really there -- rebuildFromDisk recovered it
	// -- but was sealed under a device name the rebuild could not
	// match to this directory (#1294). It stays refused, not attempted
	// and failed, until either the original device pushes again or a
	// deleted device's ingest token is recreated under the same name:
	// sealing binds the name string, not the token.
	ErrRecoveredNameUnknown = errors.New("backupvault: this router's name could not be recovered -- its backups are held protected but unreadable until the original name pushes again")
)

// HeaderLabel is what Store found in a `.backup`'s first bytes.
type HeaderLabel string

const (
	// HeaderPlain is `88 ac a1 b1` -- dont-encrypt=yes, the restore copy
	// the wizard's script asks for.
	HeaderPlain HeaderLabel = "plain"
	// HeaderEncrypted is `ef a8 91 xx` -- accepted, but the router's own
	// password is needed to open it; mikroview never holds that.
	HeaderEncrypted HeaderLabel = "encrypted"
	// HeaderText is a `.rsc` export -- no magic bytes, read as text.
	HeaderText HeaderLabel = "text"
)

var (
	plainMagic     = []byte{0x88, 0xac, 0xa1, 0xb1}
	encryptedMagic = []byte{0xef, 0xa8, 0x91} // 4th byte varies: 0x72 rc4, 0x73 aes-sha256
)

// classifyBackup reports what a `.backup` file's header says it is.
func classifyBackup(data []byte) (HeaderLabel, bool) {
	if len(data) >= len(plainMagic) && bytes.Equal(data[:len(plainMagic)], plainMagic) {
		return HeaderPlain, true
	}
	if len(data) >= len(encryptedMagic) && bytes.Equal(data[:len(encryptedMagic)], encryptedMagic) {
		return HeaderEncrypted, true
	}
	return "", false
}

// LooksLikeBackup reports whether data's header matches a RouterOS
// `.backup` file (plain or encrypted), without saying which. Exported so
// internal/backupslice can reject slice 0 of an upload that is not a
// backup before the other ~14 POSTs of a 461KB file arrive, using the
// same magic-byte rule classifyBackup uses (#1127: previously a second
// hand-copy of this check).
func LooksLikeBackup(data []byte) bool {
	_, ok := classifyBackup(data)
	return ok
}

// Generation is one script run's pair, as reported to callers -- the
// vault's own persisted shape (generationMeta) is not exported, so a
// caller can't reach around Store/Open to touch the files directly.
type Generation struct {
	ID              string
	BackupArrivedAt time.Time
	RscArrivedAt    time.Time
	BackupSize      int64
	RscSize         int64
	// Header is the `.backup`'s header label. Empty if the backup half
	// of this generation has not arrived (the `.rsc` came alone, or the
	// backup upload is still pending).
	Header HeaderLabel
	// Comment, ProtectedAt and ProtectedBy are set only for a
	// generation in this router's protected pool (#1126): the admin's
	// note saying why it is being held, when they said so, and who
	// they were. Empty for an ordinary cycling generation.
	Comment     string
	ProtectedAt time.Time
	ProtectedBy string
}

// HasBackup/HasRsc report which half of the pair has arrived.
func (g Generation) HasBackup() bool { return !g.BackupArrivedAt.IsZero() }
func (g Generation) HasRsc() bool    { return !g.RscArrivedAt.IsZero() }

// ArrivedAt is the generation's own timestamp for ordering and display:
// whichever file arrived, most recently.
func (g Generation) ArrivedAt() time.Time {
	if g.RscArrivedAt.After(g.BackupArrivedAt) {
		return g.RscArrivedAt
	}
	return g.BackupArrivedAt
}

// generationMeta is the persisted shape of one Generation.
type generationMeta struct {
	ID              string      `json:"id"`
	BackupArrivedAt time.Time   `json:"backupArrivedAt,omitzero"`
	RscArrivedAt    time.Time   `json:"rscArrivedAt,omitzero"`
	BackupSize      int64       `json:"backupSize,omitempty"`
	RscSize         int64       `json:"rscSize,omitempty"`
	Header          HeaderLabel `json:"header,omitempty"`
	// The protected pool's own fields (#1126), persisted inside the
	// sealed index like everything else here -- the comment is an
	// admin's note about this router's configuration ("before the
	// office move"), so it is never written anywhere unsealed.
	Comment     string    `json:"comment,omitempty"`
	ProtectedAt time.Time `json:"protectedAt,omitzero"`
	ProtectedBy string    `json:"protectedBy,omitempty"`
	// RulesVersion is the export.RulesVersion that last cleaned this
	// generation's text export (#1633); absent means 0, a copy stored
	// before versions were recorded. Store records the version in force;
	// recleanStored brings older copies up to it.
	RulesVersion int `json:"rulesVersion,omitempty"`
}

func (g *generationMeta) toGeneration() Generation {
	return Generation{
		ID:              g.ID,
		BackupArrivedAt: g.BackupArrivedAt,
		RscArrivedAt:    g.RscArrivedAt,
		BackupSize:      g.BackupSize,
		RscSize:         g.RscSize,
		Header:          g.Header,
		Comment:         g.Comment,
		ProtectedAt:     g.ProtectedAt,
		ProtectedBy:     g.ProtectedBy,
	}
}

// routerMeta is one router's generations, oldest first.
type routerMeta struct {
	Generations []*generationMeta `json:"generations"`
	// Protected is this router's kept pool (#1126), also oldest first:
	// generations an admin has marked, each with a comment saying why.
	// They are out of Generations entirely, which is what makes every
	// promise about them true at once -- they do not count towards
	// MaxGenerations, ordinary retention cannot reach them, low-space
	// cycling cannot reach them, and there is no limit on how many a
	// router holds. Unprotecting puts one back, oldest-first by id,
	// where the cap applies to it again.
	Protected []*generationMeta `json:"protected,omitempty"`
	// Anchor is the generation this router had newest when low-space
	// mode was entered -- the safe copy from before anything was wrong.
	// It is never the one cycled out while the mode lasts, and it is
	// cleared when the mode ends. Persisted so a restart keeps it.
	Anchor string `json:"anchor,omitempty"`
	// Dir is the one stated place this router's map key is not its
	// device name (#1294): set when rebuildFromDisk cannot resolve a
	// recovered directory to any candidate device name, and when
	// removeUnreferencedFiles adopts an orphan found in a directory
	// nothing names -- both key the entry by a not-a-device-name
	// placeholder instead, because the real name is genuinely unknown,
	// not merely unresolved this time. Cleared (and the entry re-keyed
	// to the real name) the moment a push supplies it. While set, Dir
	// names the physical directory this entry's files actually live in
	// -- dirNameFor(the placeholder key) would otherwise hash the
	// placeholder itself, landing on a directory that only
	// coincidentally exists, if at all. Empty means the ordinary case:
	// the map key is the device name, and dirNameFor(key) is the
	// directory. dirFor is the only place that reads this field, so
	// every caller that needs this router's directory -- reconcile,
	// Store, Protect, download, the lock path -- agrees on the answer.
	Dir string `json:"dir,omitempty"`
}

// recoveredDeviceUnknown prefixes the map key rebuildFromDisk and
// removeUnreferencedFiles use for a router whose real name could not be
// resolved, with dirNameFor's own hash output kept as the suffix so the
// placeholder is still unique per directory. Deliberately not just the
// bare hash: Routers() returns map keys directly, and the API surface
// built on that should not have to guess whether one is a 32-hex device
// name or a directory hash standing in for a name nobody has supplied
// yet (#1294).
const recoveredDeviceUnknown = "recovered, name unknown: "

// vaultMeta is the whole persisted document, sealed under the retention
// key as a single blob (metaFileName) beside the per-generation files it
// describes.
type vaultMeta struct {
	Routers map[string]*routerMeta `json:"routers"`
	// LowSpace is true while the vault is cycling generations rather
	// than growing the set (#1125). Persisted alongside the anchors it
	// goes with, so a restart in the middle of the trouble does not
	// forget which copies were the safe ones.
	LowSpace bool `json:"lowSpace,omitempty"`
}

const metaFileName = "meta.enc"

// sealInfoPrefix namespaces this package's use of retention.Key.
// SealDocument/OpenDocument, per that method's own doc comment: a
// document sealed for one purpose must not silently open for another.
const sealInfoPrefix = "backupvault/v1/"

// Vault is the router-backup store. A nil *retention.Key means no key is
// configured, and Store/Open refuse accordingly (ErrDisabled) -- the
// zero-value contract every other nil-means-disabled dependency in this
// codebase uses (Server.NetClass, Server.History, ...).
type Vault struct {
	dir string
	key *retention.Key
	log *slog.Logger

	mu   sync.Mutex
	meta vaultMeta
	// spaceUnmeasured is true once a free-space check has come back
	// unusable and has been logged, so the next hundred pushes on the
	// same filesystem do not repeat it. Cleared by the first usable
	// measurement.
	spaceUnmeasured bool

	// lockMu guards the optional admin passphrase's state (lock.go). Its
	// own mutex rather than mu: a read path takes mu only to consult the
	// index, then seals or opens outside it, and the lock is consulted in
	// both halves.
	lockMu sync.RWMutex
	lock   *lockState
	// seq disambiguates two generations opened within the same
	// nanosecond -- possible on a fast filesystem or in a test driving
	// the clock by hand.
	seq atomic.Uint64

	// writeFile commits one file; nil means persist.WriteFileAtomic.
	// statfs measures the vault filesystem's free and total bytes; nil
	// means the real unix.Statfs. Both are fields so a test can fail a
	// write or fake a full disk without having to make either happen
	// for real.
	writeFile func(path string, data []byte, perm os.FileMode) error
	statfs    func(dir string) (free, total int64, err error)

	// notifyMu guards onLowSpace, which is set once at wiring time and
	// read on whichever goroutine is storing.
	notifyMu   sync.Mutex
	onLowSpace func(low bool, detail string)
}

// Open loads (or prepares to create) the vault at dir. key nil means no
// retention key is configured -- the returned Vault is still safe to
// hold and query (Enabled() reports false, Routers()/Generations() report
// empty), but Store and Open both return ErrDisabled. This mirrors
// #853's "no key, no storage" rule: the drop box exists as a concept
// (so Settings can say so) but holds nothing and accepts nothing.
//
// candidates is every device name worth trying a lost index's rebuild
// against (#1294) -- the caller's union of live ingest-token Device
// fields and device-registry ids (backups.go's recoveryCandidates).
// Recovery is a one-shot match over a small set at start-up, not an
// ongoing lookup, which is why this is a plain slice rather than a
// resolver callback: it keeps this package from importing gauntlet
// or internal/device to get one, and the caller already has the answer
// in hand from stores an index loss never touches.
func Open(dir string, key *retention.Key, candidates []string) (*Vault, error) {
	v := &Vault{dir: dir, key: key, log: logging.New("backupvault"), meta: vaultMeta{Routers: map[string]*routerMeta{}}}
	if key == nil {
		return v, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("backupvault: creating %s: %w", dir, err)
	}
	if err := v.loadLock(); err != nil {
		return nil, err
	}
	sealed, err := os.ReadFile(filepath.Join(dir, metaFileName))
	if err != nil {
		if os.IsNotExist(err) {
			// A fresh vault has no per-router directories to find, so
			// this state only ever means one thing when it does find
			// some: the index was lost (#1294, Defect A). Rebuilding
			// from disk is what stops the sequence that used to follow
			// -- an operator deletes an unreadable meta.enc to get the
			// service started, a clean empty index takes new pushes,
			// and the *next* ordinary restart's reconcile sweeps every
			// file the small index does not name, protected and anchor
			// included.
			if err := v.rebuildFromDisk(candidates); err != nil {
				return nil, err
			}
			v.recleanAtStart()
			return v, nil
		}
		return nil, fmt.Errorf("backupvault: reading %s: %w", metaFileName, err)
	}
	plain, err := key.OpenDocument(sealInfoPrefix+"meta", sealed)
	if err != nil {
		return nil, errUnreadableIndex(err)
	}
	if err := json.Unmarshal(plain, &v.meta); err != nil {
		return nil, errUnreadableIndex(err)
	}
	if v.meta.Routers == nil {
		v.meta.Routers = map[string]*routerMeta{}
	}
	v.reconcile()
	v.recleanAtStart()
	return v, nil
}

// errUnreadableIndex wraps meta.enc's open/parse failure with what
// removing the file to unblock the service will and will not cost
// (#1294). The index is refused rather than rebuilt around, unlike an
// absent one -- storage_preflight.go's rule that a file present but not
// trusted is a hard stop, never a guess -- but the old refusal named no
// way out, which is what drove the deletion that used to be
// catastrophic (Defect A). It no longer is: the very next start with no
// index at all recovers every generation on disk as protected.
func errUnreadableIndex(reason error) error {
	return fmt.Errorf("backupvault: the vault index (%s) will not open: %w -- "+
		"removing it to unblock the service loses the protection notes (which generations are kept and why), "+
		"their protected-since record, and the low-space anchor; it never loses the backup files themselves, "+
		"which the vault recovers -- as newly protected -- the next time it starts and finds no index at all",
		metaFileName, reason)
}

// rebuildFromDisk reconstructs the index from whatever per-generation
// files are already on disk, for the one situation an absent meta.enc
// can mean (#1294): the index was lost. Every recovered generation goes
// into the protected pool with a fixed system comment, never the
// cycling set -- protection status cannot be recovered from a file
// alone, and the two ways to be wrong here are not symmetric: wrongly
// cycling a kept backup destroys it forever, wrongly keeping a cycling
// one costs disk space and one click to release.
//
// candidates -- the caller's live ingest-token Device fields and
// device-registry ids, neither of which an index loss touches -- lets
// most directories recover under their real name immediately: this
// package keys and seals by that same name, so a directory whose hash
// matches dirNameFor(name) for some candidate is exactly as usable from
// this moment as any router that never lost its index. A directory no
// candidate explains -- a revoked token, or recovery running before the
// caller had any candidates to offer -- recovers under a
// recoveredDeviceUnknown placeholder instead: still protected, but its
// files were sealed under a name this rebuild cannot supply, so they
// stay refused (ErrRecoveredNameUnknown) until the real name reaches
// the vault again, in a push storeLocked re-keys the entry to.
func (v *Vault) rebuildFromDisk(candidates []string) error {
	nameForHash := make(map[string]string, len(candidates))
	for _, name := range candidates {
		nameForHash[dirNameFor(name)] = name
	}
	entries, err := os.ReadDir(v.dir)
	if err != nil {
		return fmt.Errorf("backupvault: reading %s to rebuild the vault index: %w", v.dir, err)
	}
	var matched, unmatched int
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dirHash := entry.Name()
		dir := filepath.Join(v.dir, dirHash)
		files, err := os.ReadDir(dir)
		if err != nil {
			v.log.Warn(fmt.Sprintf("could not read %s to rebuild the vault index: %v", dir, err))
			continue
		}
		var ids []string
		seen := map[string]bool{}
		for _, f := range files {
			id, _, ok := parseGenerationFileName(f.Name())
			if !ok || seen[id] {
				continue
			}
			seen[id] = true
			ids = append(ids, id)
		}
		if len(ids) == 0 {
			continue
		}
		recoveredAt := time.Now()
		gens := make([]*generationMeta, 0, len(ids))
		for _, id := range ids {
			gen, ok := recoveredGeneration(dir, id)
			if !ok {
				// A well-shaped `<id>.<kind>.enc` whose id this package
				// never minted: not one of ours to recover, but worth
				// saying so rather than leaving it silent forever --
				// removeUnreferencedFiles will not touch it either,
				// since a healthy index is not yet in play to sweep
				// against.
				v.log.Warn(fmt.Sprintf("%s: %s has an id this package never minted -- left alone, neither recovered nor removed", dir, id))
				continue
			}
			gen.Comment = fmt.Sprintf("recovered after index loss, %s", recoveredAt.Format("2006-01-02"))
			gen.ProtectedAt = recoveredAt
			gen.ProtectedBy = auditActorSystem
			gens = append(gens, gen)
		}
		if len(gens) == 0 {
			continue
		}
		sort.Slice(gens, func(i, j int) bool { return gens[i].ID < gens[j].ID })
		if name, ok := nameForHash[dirHash]; ok {
			v.meta.Routers[name] = &routerMeta{Protected: gens}
			matched++
			continue
		}
		v.meta.Routers[recoveredDeviceUnknown+dirHash] = &routerMeta{Protected: gens, Dir: dirHash}
		unmatched++
	}
	if matched == 0 && unmatched == 0 {
		return nil
	}
	msg := fmt.Sprintf("the vault index (%s) was missing at start-up: rebuilt it from backup files on disk for %d router(s), "+
		"recovering every generation found as protected -- comments, protection notes and the low-space anchor from before the loss are gone, but no backup file is",
		metaFileName, matched+unmatched)
	switch {
	case unmatched == 0:
		msg += "; every one matched a known device name and is readable now"
	case matched == 0:
		msg += fmt.Sprintf("; none matched any of the %d device name(s) tried, so all %d are held under a placeholder, unreadable until the original name pushes again "+
			"(recreating a deleted device's ingest token under its original name works too -- sealing binds the name, not the token)",
			len(candidates), unmatched)
	default:
		msg += fmt.Sprintf("; %d matched a known device name and are readable now, %d did not and are held under a placeholder, unreadable until the original name pushes again",
			matched, unmatched)
	}
	v.log.Warn(msg)
	return v.persistMetaLocked()
}

// reconcile puts the index and the directories back into agreement at
// start-up, both ways round (#1125). The live paths clean up after
// themselves, but a killed process cannot, so a crash or a failed index
// write can leave either side holding something the other does not.
//
// An index entry whose file is gone is dropped: the vault would
// otherwise list it, offer it and 404 on the download. A file no
// generation refers to is deleted: nothing but this package ever
// reaches into these directories, so it is dead weight -- up to 16MiB
// a time on the disk whose fullness most likely caused it. Both are
// logged; deleting or forgetting a backup silently is not something
// this package does. The repaired index is written once, at the end,
// and only if something changed.
func (v *Vault) reconcile() {
	if v.repairIndexAgainstDisk() {
		if err := v.persistMetaLocked(); err != nil {
			v.log.Error(fmt.Sprintf("could not commit the repaired vault index: %v", err))
		}
	}
	v.removeUnreferencedFiles()
}

// repairIndexAgainstDisk drops generations whose files are not on disk
// and reports whether it changed anything. Only the halves the index
// claims arrived are looked for: a generation whose `.rsc` never came
// is complete as it stands.
func (v *Vault) repairIndexAgainstDisk() bool {
	var changed bool
	for device, rm := range v.meta.Routers {
		dir := v.dirFor(device, rm)
		var lostGeneration, lostProtected bool
		// Both lists, on the same terms: a kept generation whose file
		// has gone is still an entry the vault would list, offer and
		// then 404 on, and being protected does not make it readable.
		rm.Generations, lostGeneration = v.presentOnDisk(device, dir, rm.Generations, "generation")
		rm.Protected, lostProtected = v.presentOnDisk(device, dir, rm.Protected, "kept generation")
		changed = changed || lostGeneration || lostProtected
		if len(rm.Generations) == 0 && len(rm.Protected) == 0 {
			// Nothing left to hold: the router should not appear in
			// Settings' list with an empty strip.
			delete(v.meta.Routers, device)
			changed = true
			continue
		}
		if rm.Anchor != "" && !generationsHave(rm.Generations, rm.Anchor) {
			// The anchor went with a dropped generation. The newest
			// cycling copy the vault still has becomes the one
			// low-space mode cycles around -- never a protected one,
			// which is not in the cycling set to be spared from it.
			rm.Anchor = ""
			if n := len(rm.Generations); n > 0 {
				rm.Anchor = rm.Generations[n-1].ID
			}
			changed = true
		}
	}
	return changed
}

// presentOnDisk demotes an entry in gens to whichever half of its pair
// is still on disk, and reports whether it changed anything. Only the
// halves the index claims arrived are looked for: a generation whose
// `.rsc` never came is complete as it stands, exactly the state a
// demoted entry converges to. An entry is dropped outright only once
// both halves are gone -- demoting rather than dropping is what stops
// repair from taking the surviving half of a damaged generation, the
// very thing a protected generation's promise depends on (#1294, Defect
// B). what names the list for the log line, since losing part of a kept
// generation is worth reading differently from losing part of one the
// vault was going to cycle out anyway.
func (v *Vault) presentOnDisk(device, dir string, gens []*generationMeta, what string) ([]*generationMeta, bool) {
	var changed bool
	kept := gens[:0]
	for _, g := range gens {
		var lostBackup, lostRsc bool
		if !g.BackupArrivedAt.IsZero() {
			if _, err := os.Stat(filepath.Join(dir, v.fileName(g.ID, KindBackup))); err != nil {
				lostBackup = true
			}
		}
		if !g.RscArrivedAt.IsZero() {
			if _, err := os.Stat(filepath.Join(dir, v.fileName(g.ID, KindRsc))); err != nil {
				lostRsc = true
			}
		}
		if !lostBackup && !lostRsc {
			kept = append(kept, g)
			continue
		}
		changed = true
		if lostBackup {
			g.BackupArrivedAt, g.BackupSize, g.Header = time.Time{}, 0, ""
		}
		if lostRsc {
			g.RscArrivedAt, g.RscSize = time.Time{}, 0
		}
		if g.BackupArrivedAt.IsZero() && g.RscArrivedAt.IsZero() {
			v.log.Warn(fmt.Sprintf("repaired the vault index: dropped %s's %s %s, whose backup and export files are both gone",
				device, what, g.ID))
			continue
		}
		kept = append(kept, g)
		switch {
		case lostBackup:
			v.log.Warn(fmt.Sprintf("repaired the vault index: %s's %s %s lost its backup file -- keeping the export file that survived",
				device, what, g.ID))
		case lostRsc:
			v.log.Warn(fmt.Sprintf("repaired the vault index: %s's %s %s lost its export file -- keeping the backup file that survived",
				device, what, g.ID))
		}
	}
	return kept, changed
}

func generationsHave(gens []*generationMeta, id string) bool {
	for _, g := range gens {
		if g.ID == id {
			return true
		}
	}
	return false
}

// openGeneration finds the generation a `.rsc` arrival should complete:
// the one most recently started by a `.backup` that has no `.rsc` yet.
// Searched across both the cycling set and the protected pool, not just
// the cycling set's last entry -- Protect does not wait for a
// generation's `.rsc` to arrive before moving it out of rm.Generations,
// so an admin who protects a generation the moment its `.backup` lands
// moves the very generation an in-flight `.rsc` is about to complete
// (#1262). Without checking both pools, that `.rsc` finds nothing to
// attach to and starts a second, permanently bare generation instead.
//
// Generation IDs are minted by nextGenerationID in arrival order and
// are lexicographically sortable (its timestamp-prefixed form), so the
// greatest id among open generations is the most recently opened one --
// the same generation the old last-of-rm.Generations check picked, when
// it was still there to pick.
func openGeneration(rm *routerMeta) *generationMeta {
	var open *generationMeta
	consider := func(g *generationMeta) {
		if g.BackupArrivedAt.IsZero() || !g.RscArrivedAt.IsZero() {
			return
		}
		if open == nil || g.ID > open.ID {
			open = g
		}
	}
	for _, g := range rm.Generations {
		consider(g)
	}
	for _, g := range rm.Protected {
		consider(g)
	}
	return open
}

// removeUnreferencedFiles is reconcile's other half: every file under a
// router directory that no generation in the (already repaired) index
// refers to. Only two things this package cannot name are deleted: a
// crash temp file left by a killed persist.WriteFileAtomic, and a name
// that is neither that nor a well-formed `<id>.<kind>.enc`. A well-formed
// file the index simply does not reference is adopted into the cycling
// set instead, unprotected -- with a healthy index the likely cause is
// a crash between writing the file and committing the index entry for
// it, and if it really was meant to go, ordinary retention cycles it
// out again harmlessly (#1294; before this, such a file -- possibly a
// real, undamaged backup -- was deleted outright on the same terms as
// genuine junk).
func (v *Vault) removeUnreferencedFiles() {
	referenced := make(map[string]map[string]bool, len(v.meta.Routers))
	// deviceForDir lets an adopted file rejoin the router that already
	// owns its directory -- rm.Dir when the entry is keyed by a
	// recoveredDeviceUnknown placeholder rather than its device name,
	// dirNameFor(device) otherwise, the same rule dirFor applies
	// (#1294). A directory with no entry at all belongs to a router the
	// vault holds nothing named for, and is recovered fresh below under
	// its own new placeholder.
	deviceForDir := make(map[string]string, len(v.meta.Routers))
	for device, rm := range v.meta.Routers {
		names := make(map[string]bool, 2*(len(rm.Generations)+len(rm.Protected)))
		// The protected pool counts as referenced exactly like the
		// cycling set (#1126): a kept backup's whole point is that
		// nothing sweeps it away.
		for _, g := range append(append([]*generationMeta{}, rm.Generations...), rm.Protected...) {
			names[v.fileName(g.ID, KindBackup)] = true
			names[v.fileName(g.ID, KindRsc)] = true
		}
		dirName := rm.Dir
		if dirName == "" {
			dirName = dirNameFor(device)
		}
		referenced[dirName] = names
		deviceForDir[dirName] = device
	}
	entries, err := os.ReadDir(v.dir)
	if err != nil {
		v.log.Warn(fmt.Sprintf("could not read %s to check for unreferenced files: %v", v.dir, err))
		return
	}
	var adopted bool
	for _, entry := range entries {
		// Only the per-router directories: metaFileName and
		// lockFileName are files, and sit beside them.
		if !entry.IsDir() {
			continue
		}
		dirName := entry.Name()
		dir := filepath.Join(v.dir, dirName)
		// A directory with no entry in the index at all belongs to a
		// router the vault no longer holds anything for: everything in
		// it is unreferenced.
		names := referenced[dirName]
		files, err := os.ReadDir(dir)
		if err != nil {
			v.log.Warn(fmt.Sprintf("could not read %s to check for unreferenced files: %v", dir, err))
			continue
		}
		handled := map[string]bool{}
		for _, f := range files {
			if f.IsDir() || names[f.Name()] {
				continue
			}
			path := filepath.Join(dir, f.Name())
			if isCrashTempFile(f.Name()) {
				if err := os.Remove(path); err != nil {
					v.log.Warn(fmt.Sprintf("could not remove the crash-temp file %s: %v", path, err))
					continue
				}
				v.log.Info(fmt.Sprintf("removed the crash-temp file %s", path))
				continue
			}
			id, _, ok := parseGenerationFileName(f.Name())
			if !ok {
				if err := os.Remove(path); err != nil {
					v.log.Warn(fmt.Sprintf("could not remove the unreferenced file %s: %v", path, err))
					continue
				}
				v.log.Info(fmt.Sprintf("removed %s: not a name this package writes", path))
				continue
			}
			if handled[id] {
				// Its sibling half already adopted this id.
				continue
			}
			handled[id] = true
			gen, ok := recoveredGeneration(dir, id)
			if !ok {
				// A well-shaped `<id>.<kind>.enc` whose id this package
				// never minted: not adoptable, but worth saying rather
				// than leaving it silently unnoticed forever (#1294).
				v.log.Warn(fmt.Sprintf("%s has an id this package never minted -- left alone, neither adopted nor removed", path))
				continue
			}
			device, known := deviceForDir[dirName]
			if !known {
				device = recoveredDeviceUnknown + dirName
			}
			rm := v.meta.Routers[device]
			if rm == nil {
				rm = &routerMeta{Dir: dirName}
				v.meta.Routers[device] = rm
			}
			rm.Generations = insertGeneration(rm.Generations, gen)
			adopted = true
			v.log.Warn(fmt.Sprintf("adopted %s's generation %s into the cycling set, unprotected: "+
				"the vault index did not reference it, but it looks like one of ours", device, id))
		}
	}
	if adopted {
		if err := v.persistMetaLocked(); err != nil {
			v.log.Error(fmt.Sprintf("could not commit the vault index after adopting unreferenced files: %v", err))
		}
	}
}

// Enabled reports whether a retention key is configured -- whether the
// drop box a login reaches is open at all.
func (v *Vault) Enabled() bool { return v != nil && v.key != nil }

// RecoveredNameUnknown reports whether device -- a key Routers() or
// ProtectedGenerations() returned, not necessarily a real device name
// -- is a router recovered from disk whose name a lost index's rebuild
// could not resolve (#1294). Its generations are genuinely held and
// protected, but Open/download refuses every one of them with
// ErrRecoveredNameUnknown until the original name pushes again; the API
// surface built on this package should read the key as "recovered, name
// unknown" and not offer a download that can only fail, rather than
// asking this method first and hoping nobody forgets to.
func (v *Vault) RecoveredNameUnknown(device string) bool {
	if v == nil {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	rm := v.meta.Routers[device]
	return rm != nil && rm.Dir != ""
}

// dirNameFor is the on-disk directory a device's files live under: a
// fixed-length hash of the device name, never the name itself. Device
// names pass gauntlet's validDeviceID (printable, <=64 chars,
// control characters refused) but that still permits "..", "/" and
// friends, and this is the one place a login-scoped write turns into a
// filesystem path -- worth being unconditionally safe about rather than
// trusting a sibling package's validation to keep doing so.
func dirNameFor(device string) string {
	sum := sha256.Sum256([]byte(device))
	return hex.EncodeToString(sum[:16])
}

// dirFor is the directory device's files live in, given the routerMeta
// already fetched for it (rm may be nil, for a device the vault holds
// nothing for yet). Ordinarily that is dirNameFor(device); an entry
// recovered under a recoveredDeviceUnknown placeholder key records its
// real, physical directory in rm.Dir instead, since dirNameFor(the
// placeholder) would hash the placeholder itself into a directory that
// only coincidentally exists, if at all (#1294). Pure and lock-free, so
// a caller that already read rm under v.mu can keep using the result
// after releasing the lock -- see storedSlots/resealSlot and Vault.
// Open's download path -- without a second, racing read of the map
// routerDir would otherwise need.
func (v *Vault) dirFor(device string, rm *routerMeta) string {
	if rm != nil && rm.Dir != "" {
		return filepath.Join(v.dir, rm.Dir)
	}
	return filepath.Join(v.dir, dirNameFor(device))
}

// routerDir is dirFor with its own fresh read of device's routerMeta,
// for the callers that already hold v.mu (or run single-threaded, as
// reconcile does at start-up) and so can read the map safely. A caller
// that will use the directory after releasing the lock must call
// dirFor directly with the rm it already fetched, not this.
func (v *Vault) routerDir(device string) string {
	return v.dirFor(device, v.meta.Routers[device])
}

func (v *Vault) fileName(generationID, kind string) string {
	return generationID + "." + kind + ".enc"
}

// isCrashTempFile reports whether name is the shape
// persist.WriteFileAtomic (internal/persist/file.go:90) leaves behind
// when a process dies between the temp write and the rename: the
// destination's own name plus ".tmp-" and a random suffix. This is the
// one pattern removeUnreferencedFiles may delete without first checking
// whether it names a generation (#1294) -- nothing else in this package
// ever writes a name shaped like this.
func isCrashTempFile(name string) bool {
	return strings.Contains(name, ".tmp-")
}

// parseGenerationFileName is fileName's inverse: it recovers the id and
// kind a per-generation file's on-disk name encodes, or reports
// ok=false for anything this package would not have written itself --
// including a crash temp file, which isCrashTempFile names instead.
// Shared by rebuildFromDisk (a whole lost index) and
// removeUnreferencedFiles (one orphan file a healthy index does not
// name), per #1294.
func parseGenerationFileName(name string) (id, kind string, ok bool) {
	const suffix = ".enc"
	if !strings.HasSuffix(name, suffix) || isCrashTempFile(name) {
		return "", "", false
	}
	base := strings.TrimSuffix(name, suffix)
	dot := strings.LastIndex(base, ".")
	if dot <= 0 {
		return "", "", false
	}
	id, kind = base[:dot], base[dot+1:]
	if kind != KindBackup && kind != KindRsc {
		return "", "", false
	}
	return id, kind, true
}

// arrivalFromGenerationID recovers a generation's arrival time from its
// own id, which nextGenerationID mints as a timestamp prefix plus a
// disambiguating sequence number (the format has no hyphens of its own,
// so the last one is always the separator).
func arrivalFromGenerationID(id string) (time.Time, bool) {
	sep := strings.LastIndex(id, "-")
	if sep < 0 {
		return time.Time{}, false
	}
	t, err := time.Parse("20060102T150405.000000000Z", id[:sep])
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// recoveredGeneration builds a generationMeta for id from whichever of
// its two files exist in dir right now, or reports ok=false if neither
// does. Header is left empty either way: it is display-only, and
// reading it back would mean decrypting a file this package would
// otherwise never open again (#1294).
func recoveredGeneration(dir, id string) (*generationMeta, bool) {
	gen := &generationMeta{ID: id}
	var found bool
	for _, kind := range []string{KindBackup, KindRsc} {
		info, err := os.Stat(filepath.Join(dir, id+"."+kind+".enc"))
		if err != nil {
			continue
		}
		found = true
		arrived, ok := arrivalFromGenerationID(id)
		if !ok {
			// Not one of ours after all -- id doesn't parse as a
			// timestamp this package minted.
			continue
		}
		switch kind {
		case KindBackup:
			gen.BackupArrivedAt, gen.BackupSize = arrived, info.Size()
		case KindRsc:
			gen.RscArrivedAt, gen.RscSize = arrived, info.Size()
		}
	}
	if !found || (gen.BackupArrivedAt.IsZero() && gen.RscArrivedAt.IsZero()) {
		// Either no file was there, or the one(s) found had an id this
		// package never minted -- nothing usable to recover.
		return nil, false
	}
	return gen, true
}

// nextGenerationID mints an id for a new generation, ordered by arrival
// and unique even within the same nanosecond.
func (v *Vault) nextGenerationID(now time.Time) string {
	n := v.seq.Add(1)
	return fmt.Sprintf("%s-%06d", now.UTC().Format("20060102T150405.000000000Z"), n%1000000)
}

// Store commits one uploaded file to the vault. kind is KindBackup or
// KindRsc, derived by the caller from the SFTP destination name's
// extension. now is passed in rather than read here so tests -- and the
// missed-push arithmetic that shares this clock -- stay deterministic.
//
// A `.backup` always starts a new generation: the wizard's script always
// sends it first (backup save, export, then two fetches), so treating it
// as "a new run has started" is exactly what it means. A `.rsc` attaches
// to the most recently opened generation that has no `.rsc` yet -- the
// cycling set or the protected pool, wherever it now lives (#1262: it
// can be protected before its `.rsc` arrives) -- see openGeneration --
// or starts a bare one of its own if none is open, the case where
// mikroview restarted between the two fetches of one run.
//
// Store never refuses an arrival because the disk is filling up (owner
// ruling, #1125): when free space falls below lowSpaceFloor the vault
// enters low-space mode and each new arrival replaces the oldest
// ordinary generation instead of adding one, so the router's data keeps
// two guaranteed points -- the anchor from before the trouble, and the
// latest. The refusals above are about the file itself (no key, over
// the cap, not a backup), which is a different thing entirely.
func (v *Vault) Store(device, kind string, data []byte, now time.Time) error {
	if v == nil || v.key == nil {
		return ErrDisabled
	}
	if len(data) > MaxFileBytes {
		v.log.Warn(fmt.Sprintf("refused a push from %s: %s is %d bytes, over the %d-byte cap -- nothing kept",
			device, kind, len(data), MaxFileBytes))
		return ErrOverCap
	}

	var header HeaderLabel
	switch kind {
	case KindBackup:
		label, ok := classifyBackup(data)
		if !ok {
			v.log.Warn(fmt.Sprintf("refused a push from %s: the first bytes are not a RouterOS backup header -- nothing kept", device))
			return ErrNotABackup
		}
		header = label
	case KindRsc:
		header = HeaderText
		// Redaction at ingest (#895), here rather than in either
		// caller, because here is the last place both the SFTP drop box
		// and the HTTPS slice channel still meet: whatever route a text
		// export took, this is the only function that can write it
		// down, so this is where the guarantee that an unredacted copy
		// is never written can actually be made. Nothing below this
		// line has ever seen the original.
		//
		// What went is logged as a count, never as a value, and the
		// count only when there was one -- an ordinary hide-sensitive
		// export redacts to nothing and has nothing to say.
		redacted, red := export.Redact(string(data))
		if red.Count > 0 {
			v.log.Warn(fmt.Sprintf("%s's export carried %d secret values past /export hide-sensitive -- removed at ingest, before anything was stored",
				device, red.Count))
			data = []byte(redacted)
		}
	default:
		v.log.Warn(fmt.Sprintf("refused a push from %s: unrecognised destination name kind %q", device, kind))
		return ErrUnknownKind
	}

	// Measured before the lock: statfs is a syscall against a
	// filesystem that may already be in trouble, and every reader of the
	// index would queue behind it (#1125).
	space := v.measureSpace()
	v.mu.Lock()
	change, err := v.storeLocked(device, kind, header, data, now, space)
	v.mu.Unlock()
	if change != nil {
		v.notifyLowSpace(change.low, change.detail)
	}
	return err
}

// lowSpaceChange is one crossing of the free-space floor, reported to
// the caller's callback once the vault's own lock is released.
type lowSpaceChange struct {
	low    bool
	detail string
}

// storeLocked is Store's body with v.mu held. It commits the file
// before it touches the index (#1125): a write that fails leaves the
// index exactly as it was, rather than keeping a generation with no
// file behind it that the next successful push would persist, count
// towards MaxGenerations and 404 on download.
func (v *Vault) storeLocked(device, kind string, header HeaderLabel, data []byte, now time.Time, space spaceReading) (*lowSpaceChange, error) {
	change := v.updateSpaceModeLocked(space)
	// dirty tracks whether the index has already changed independently
	// of this arrival -- the mode flip, or a generation cycled out to
	// make room -- so a failed write still persists what did happen.
	dirty := change != nil

	rm := v.meta.Routers[device]
	// reassociatedFrom is the recoveredDeviceUnknown placeholder key
	// this push re-keys to device's real name, once the write below
	// succeeds -- see rebuildFromDisk and removeUnreferencedFiles
	// (#1294): either can recover a router whose name candidates at the
	// time did not explain, keyed by a placeholder over the directory
	// hash it was found under, until the router's own next push carries
	// the name back. Re-keying it here rather than starting a second,
	// empty routerMeta under device's real name keeps that entry's
	// protected pool reachable under the name every other caller
	// (Protect, Generations, the API) already uses.
	var reassociatedFrom string
	if rm == nil {
		placeholder := recoveredDeviceUnknown + dirNameFor(device)
		if recovered, ok := v.meta.Routers[placeholder]; ok {
			rm, reassociatedFrom = recovered, placeholder
		}
	}
	if rm == nil {
		rm = &routerMeta{}
	}

	// Work out what this arrival is without changing anything yet.
	var (
		newGen *generationMeta // a generation to add, nil when completing one
		attach *generationMeta // the open generation this `.rsc` completes
	)
	switch kind {
	case KindBackup:
		newGen = &generationMeta{ID: v.nextGenerationID(now), BackupArrivedAt: now, BackupSize: int64(len(data)), Header: header}
	case KindRsc:
		if g := openGeneration(rm); g != nil {
			attach = g
		} else {
			newGen = &generationMeta{ID: v.nextGenerationID(now), RulesVersion: export.RulesVersion}
		}
	}
	gen := newGen
	if gen == nil {
		gen = attach
	}

	// fail reports err after persisting whatever the vault itself
	// changed. The arrival is not in the index either way, so nothing
	// phantom is kept. The router does hear about it -- the error
	// reaches it as a 503 -- but as a fault on mikroview's side, which
	// is what it is. What the router is never told is that its backup
	// was refused for want of space: a disk this full is mikroview's
	// problem, not the router's (#1125).
	fail := func(err error) (*lowSpaceChange, error) {
		v.log.Error(fmt.Sprintf("could not keep %s's %s: %v", device, kind, err))
		if dirty {
			if perr := v.persistMetaLocked(); perr != nil {
				v.log.Error(fmt.Sprintf("could not commit the vault index after a failed write: %v", perr))
			}
		}
		return change, err
	}

	sealed, err := v.sealBody(sealInfoPrefix+device+"/"+gen.ID+"/"+kind, data)
	if err != nil {
		return fail(fmt.Errorf("backupvault: sealing %s: %w", kind, err))
	}
	dir := v.dirFor(device, rm)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fail(fmt.Errorf("backupvault: creating %s: %w", dir, err))
	}

	// In low-space mode the set does not grow: the arrival replaces the
	// oldest ordinary generation. The anchor is never the one dropped,
	// so every router keeps the safe copy from before the trouble as
	// well as the latest. If the anchor is all that is left the arrival
	// is written beside it -- two files per router is the floor, and
	// the disk is still not the vault's to refuse.
	//
	// The replacement is written before the old generation is dropped.
	// The other order destroys a generation and then discovers it
	// cannot store the new one, so a run of failing pushes erodes every
	// router to its anchor. persist.WriteFileAtomic writes through a
	// temp file in this same directory, so the room the old generation
	// would free is not available to it either way.
	replacing := v.meta.LowSpace && newGen != nil
	path := filepath.Join(dir, v.fileName(gen.ID, kind))
	err = v.write(path, sealed, 0o600)
	if err != nil && replacing && errors.Is(err, unix.ENOSPC) {
		// Last resort, and only here: the disk genuinely has no room
		// for the new file beside the old one, so the only way to keep
		// the router storing anything at all is to free the old one
		// first and try again. This is the case that can cost a
		// generation for nothing, which is why it needs the filesystem
		// itself to have said ENOSPC rather than any write failure.
		if dropped := v.dropOldestNonAnchorLocked(rm, dir); dropped != nil {
			dirty = true
			replacing = false
			v.log.Warn(fmt.Sprintf("no space for %s's %s beside its oldest generation: dropped %s and retried",
				device, newGen.ID, dropped.ID))
			err = v.write(path, sealed, 0o600)
		}
	}
	if err != nil {
		return fail(fmt.Errorf("backupvault: writing %s: %w", path, err))
	}

	// The file is on disk: now the generation it replaces can go.
	if replacing {
		if dropped := v.dropOldestNonAnchorLocked(rm, dir); dropped != nil {
			dirty = true
			v.log.Info(fmt.Sprintf("low on disk space: dropped %s's generation %s now that %s is written",
				device, dropped.ID, newGen.ID))
		}
	}

	// The file is committed: only now does the index learn about it.
	// prevAnchor and hadRouter are what a failed index write rolls back
	// to, below.
	prevAnchor := rm.Anchor
	_, hadRouter := v.meta.Routers[device]
	if newGen != nil {
		rm.Generations = append(rm.Generations, newGen)
	} else {
		attach.RscArrivedAt = now
		attach.RscSize = int64(len(data))
		// Cleaned by Store with the rules in force, so current (#1633).
		attach.RulesVersion = export.RulesVersion
	}
	v.meta.Routers[device] = rm
	if reassociatedFrom != "" {
		delete(v.meta.Routers, reassociatedFrom)
		// The entry is keyed by device's real name from here on, so
		// dirNameFor(device) is its directory again -- which is the
		// same physical directory rm.Dir already named, since that
		// hash was dirNameFor(device) all along.
		rm.Dir = ""
	}

	// A router that first appears while the mode is on has no anchor
	// from before the trouble, so its first kept generation becomes
	// one: it is the copy every later arrival is cycled around, and
	// without it the router would never have a second guaranteed point.
	if v.meta.LowSpace && rm.Anchor == "" && len(rm.Generations) > 0 {
		rm.Anchor = rm.Generations[len(rm.Generations)-1].ID
	}

	// Evict the oldest generations beyond the cap. Their files are
	// deleted outright -- there is no undo, matching "the eleventh pair
	// lets the oldest go" (round 44). In low-space mode the set never
	// grows, so this does not run and cannot reach an anchor.
	if !v.meta.LowSpace {
		for len(rm.Generations) > MaxGenerations {
			oldest := rm.Generations[0]
			rm.Generations = rm.Generations[1:]
			for _, k := range []string{KindBackup, KindRsc} {
				_ = os.Remove(filepath.Join(dir, v.fileName(oldest.ID, k)))
			}
		}
	}

	if err := v.persistMetaLocked(); err != nil {
		// The index write is the likely failure on a disk this full,
		// and the file it would have named is now referenced by
		// nothing on disk or in memory -- up to 16MiB of dead weight
		// per push (#1125). Take the arrival back out and remove it.
		if newGen != nil {
			rm.Generations = rm.Generations[:len(rm.Generations)-1]
		} else if attach != nil {
			attach.RscArrivedAt = time.Time{}
			attach.RscSize = 0
			attach.RulesVersion = 0
		}
		rm.Anchor = prevAnchor
		switch {
		case reassociatedFrom != "":
			// rm existed before this push, just under the
			// recoveredDeviceUnknown placeholder key it was recovered
			// under -- put it back exactly where it was, Dir included,
			// rather than losing its protected pool under a key
			// nothing else looks it up by.
			delete(v.meta.Routers, device)
			rm.Dir = strings.TrimPrefix(reassociatedFrom, recoveredDeviceUnknown)
			v.meta.Routers[reassociatedFrom] = rm
		case !hadRouter && len(rm.Generations) == 0:
			delete(v.meta.Routers, device)
		}
		if rerr := os.Remove(path); rerr != nil && !os.IsNotExist(rerr) {
			v.log.Error(fmt.Sprintf("could not remove %s after the vault index failed to commit: %v", path, rerr))
		}
		return change, err
	}
	if reassociatedFrom != "" {
		v.log.Warn(fmt.Sprintf("%s pushed again: re-associated its recovered backups, held protected under a placeholder since a lost index could not resolve the name, with its real name -- they are readable now", device))
	}
	return change, nil
}

// dropOldestNonAnchorLocked deletes the oldest generation that is not
// this router's anchor -- files first, then the index entry -- and
// returns it. nil means there was nothing to drop: the anchor is all
// the router has left.
func (v *Vault) dropOldestNonAnchorLocked(rm *routerMeta, dir string) *generationMeta {
	for i, g := range rm.Generations {
		if g.ID == rm.Anchor {
			continue
		}
		for _, k := range []string{KindBackup, KindRsc} {
			_ = os.Remove(filepath.Join(dir, v.fileName(g.ID, k)))
		}
		rm.Generations = append(rm.Generations[:i:i], rm.Generations[i+1:]...)
		return g
	}
	return nil
}

// LowSpace reports whether the vault is cycling generations because the
// filesystem it lives on is nearly full (#1125). The API surfaces it as
// `lowSpace` on GET /api/router-backups so Settings can warn.
func (v *Vault) LowSpace() bool {
	if v == nil {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.meta.LowSpace
}

// OnLowSpaceChange registers the callback fired when the vault enters
// or leaves low-space mode. The vault has no audit log of its own -- it
// never knows who is asking, and says so of downloads too -- so the
// caller that does holds the accountability entry. The callback runs on
// the storing goroutine with no vault lock held, so it may call back
// into the vault.
func (v *Vault) OnLowSpaceChange(fn func(low bool, detail string)) {
	if v == nil {
		return
	}
	v.notifyMu.Lock()
	defer v.notifyMu.Unlock()
	v.onLowSpace = fn
}

func (v *Vault) notifyLowSpace(low bool, detail string) {
	v.notifyMu.Lock()
	fn := v.onLowSpace
	v.notifyMu.Unlock()
	if fn != nil {
		fn(low, detail)
	}
}

// write commits one file, through the field so a test can fail a write
// without filling a disk.
func (v *Vault) write(path string, data []byte, perm os.FileMode) error {
	if v.writeFile != nil {
		return v.writeFile(path, data, perm)
	}
	return persist.WriteFileAtomic(path, data, perm)
}

// SetSpaceProbeForTest replaces the free-space measurement with one a
// test controls. It exists because low-space mode (#1125) cannot be
// driven from outside this package any other way -- no test may fill a
// real filesystem -- and the flag it sets is reported by
// internal/api's router-backups list, which has its own tests to write.
// Production code never calls this, and it must be called before the
// vault is handed to anything that stores: the probe is read without a
// lock, exactly as the in-package tests set it.
func (v *Vault) SetSpaceProbeForTest(measure func(dir string) (free, total int64, err error)) {
	if v == nil {
		return
	}
	v.statfs = measure
}

// statfsBytes is the real free/total measurement of the filesystem dir
// lives on. Bavail rather than Bfree: the blocks an unprivileged
// process may actually use, which is what the vault has.
func statfsBytes(dir string) (free, total int64, err error) {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return 0, 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), int64(st.Blocks) * int64(st.Bsize), nil
}

// lowSpaceFloor is the free-space level the mode turns on below.
func lowSpaceFloor(total int64) int64 {
	floor := int64(lowSpaceFloorFiles)
	if share := total / 100 * lowSpaceFloorPercent; share > floor {
		floor = share
	}
	return floor
}

// spaceReading is one free-space measurement of the vault's
// filesystem, taken before v.mu so a slow or sick filesystem does not
// hold up every reader of the index (#1125).
type spaceReading struct {
	free  int64
	total int64
	err   error
}

// measureSpace reads the filesystem the vault lives on. No lock is
// held: the probe field is set at wiring time and never afterwards.
func (v *Vault) measureSpace() spaceReading {
	measure := v.statfs
	if measure == nil {
		measure = statfsBytes
	}
	free, total, err := measure(v.dir)
	return spaceReading{free: free, total: total, err: err}
}

// updateSpaceModeLocked enters or leaves low-space mode on the strength
// of a measurement Store already took. A measurement that says nothing
// changes nothing: the vault carries on as it was, because a backup is
// never lost over the vault's own inability to read a number.
func (v *Vault) updateSpaceModeLocked(space spaceReading) *lowSpaceChange {
	free, total := space.free, space.total
	switch {
	case space.err != nil:
		v.warnUnmeasuredLocked(fmt.Sprintf("could not measure free space on %s: %v -- carrying on unchanged", v.dir, space.err))
		return nil
	case total <= 0:
		// A filesystem claiming no blocks at all has not told us it is
		// full, it has told us nothing. Believing it would put the
		// vault in low-space mode for good: free=0 is under every
		// floor, and it can never climb over the exit margin again.
		v.warnUnmeasuredLocked(fmt.Sprintf("free-space check on %s reported a total of zero bytes -- carrying on unchanged", v.dir))
		return nil
	}
	v.spaceUnmeasured = false
	floor := lowSpaceFloor(total)
	detail := fmt.Sprintf("free=%d floor=%d total=%d", free, floor, total)
	switch {
	case !v.meta.LowSpace && free < floor:
		v.meta.LowSpace = true
		// The anchor is each router's newest generation as things
		// stand. Every generation in the index has its file on disk --
		// the index is only written after the file is -- so the newest
		// one is a fully written copy from before the trouble.
		for _, rm := range v.meta.Routers {
			if n := len(rm.Generations); n > 0 {
				rm.Anchor = rm.Generations[n-1].ID
			}
		}
		v.log.Warn("low on disk space: keeping each router's newest generation and cycling the rest -- " + detail)
		return &lowSpaceChange{low: true, detail: detail}
	case v.meta.LowSpace && free >= floor+floor/100*lowSpaceExitPercent:
		v.meta.LowSpace = false
		for _, rm := range v.meta.Routers {
			rm.Anchor = ""
		}
		v.log.Info("free space recovered: normal retention resumes -- " + detail)
		return &lowSpaceChange{low: false, detail: detail}
	}
	return nil
}

// warnUnmeasuredLocked logs the first unusable measurement and stays
// quiet about those after it: on a filesystem that always answers this
// way, every push would otherwise repeat the same line.
func (v *Vault) warnUnmeasuredLocked(msg string) {
	if v.spaceUnmeasured {
		return
	}
	v.spaceUnmeasured = true
	v.log.Warn(msg)
}

func (v *Vault) persistMetaLocked() error {
	plain, err := json.Marshal(v.meta)
	if err != nil {
		return fmt.Errorf("backupvault: encoding the vault index: %w", err)
	}
	sealed, err := v.key.SealDocument(sealInfoPrefix+"meta", plain)
	if err != nil {
		return fmt.Errorf("backupvault: sealing the vault index: %w", err)
	}
	if err := v.write(filepath.Join(v.dir, metaFileName), sealed, 0o600); err != nil {
		return fmt.Errorf("backupvault: committing the vault index: %w", err)
	}
	return nil
}

// Routers lists every router the vault holds at least one generation
// for, sorted for a stable Settings render.
func (v *Vault) Routers() []string {
	if v == nil {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	names := make([]string, 0, len(v.meta.Routers))
	for name := range v.meta.Routers {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// Generations returns device's kept generations, oldest first -- the
// order round 44's strip draws them in, newest at the right.
func (v *Vault) Generations(device string) []Generation {
	if v == nil {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	rm := v.meta.Routers[device]
	if rm == nil {
		return nil
	}
	out := make([]Generation, 0, len(rm.Generations))
	for _, g := range rm.Generations {
		out = append(out, g.toGeneration())
	}
	return out
}

// Stats is the backups group's "kept" row: pairs (generations, whether
// or not both halves have arrived), the number of routers holding at
// least one, and total bytes across every kept file.
type Stats struct {
	Generations int
	Routers     int
	Bytes       int64
}

func (v *Vault) Stats() Stats {
	if v == nil {
		return Stats{}
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	var s Stats
	for _, rm := range v.meta.Routers {
		if len(rm.Generations) == 0 && len(rm.Protected) == 0 {
			continue
		}
		s.Routers++
		// Protected generations are counted here (#1126): the row is
		// what the vault is holding on this disk, and a kept backup is
		// as real a pair of files as any other.
		for _, g := range append(append([]*generationMeta{}, rm.Generations...), rm.Protected...) {
			s.Generations++
			s.Bytes += g.BackupSize + g.RscSize
		}
	}
	return s
}

// Open decrypts and returns one generation's file. The caller (the
// download handler) is responsible for the audit entry -- this package
// only ever reads/writes, it never knows who is asking.
func (v *Vault) Open(device, generationID, kind string) ([]byte, error) {
	if v == nil || v.key == nil {
		return nil, ErrDisabled
	}
	if kind != KindBackup && kind != KindRsc {
		return nil, ErrUnknownKind
	}
	v.mu.Lock()
	rm := v.meta.Routers[device]
	var found, nameUnknown bool
	var dir string
	if rm != nil {
		// Both lists: a protected generation is downloaded through the
		// same route as any other (#1126), and being kept has never
		// meant being unreadable.
		found = generationsHave(rm.Generations, generationID) || generationsHave(rm.Protected, generationID)
		nameUnknown = rm.Dir != ""
		// Computed here, under the lock, and used after it is released:
		// dirFor is pure and takes no further lock of its own, but
		// v.meta.Routers itself is not safe to read again once
		// unlocked (#1294).
		dir = v.dirFor(device, rm)
	}
	v.mu.Unlock()
	if !found {
		return nil, ErrNotFound
	}
	if nameUnknown {
		// The file is really there -- found says so -- but it was
		// sealed under a device name this router's rebuilt entry does
		// not have (rebuildFromDisk, #1294). Refusing here is the
		// honest answer reconcile's own doc comment insists on
		// elsewhere: attempting the read would either 404 on the wrong
		// directory (the bug this refusal replaces) or fail
		// decryption in a way indistinguishable from corruption, when
		// the real story is simply "not readable yet".
		return nil, ErrRecoveredNameUnknown
	}

	path := filepath.Join(dir, v.fileName(generationID, kind))
	sealed, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("backupvault: reading %s: %w", path, err)
	}
	plain, err := v.openBody(sealInfoPrefix+device+"/"+generationID+"/"+kind, sealed)
	if err != nil {
		return nil, fmt.Errorf("backupvault: opening %s: %w", path, err)
	}
	if kind == KindRsc {
		// Every read of a text export is cleaned on the way out (#1633),
		// so a copy the start-up or unlock pass has not reached yet --
		// locked then, unreadable then, or planted since -- never shows
		// a secret. Read only: the file is not written here. A clean
		// copy comes back byte-identical.
		if cleaned, red := export.Reclean(string(plain)); red.Count > 0 {
			plain = []byte(cleaned)
		}
	}
	return plain, nil
}

// Missed reports what mikroview can say about a router's push schedule
// from the arrivals themselves (owner decision, 2026-09-05: the interval
// is learned, not read off the scheduler line an admin could change).
type Missed struct {
	// IntervalKnown is false until a router has at least two arrivals --
	// one push carries no interval and no missed count (#394's build
	// note).
	IntervalKnown bool
	Interval      time.Duration
	LastArrival   time.Time
	// Count is the number of expected pushes since LastArrival. One
	// missed interval is enough to report (build note): Count >= 1 means
	// amber.
	Count int
}

// Missed computes the interval and missed-push count for device as of
// now. The interval is the median gap between consecutive `.backup`
// arrivals -- median rather than mean so one long gap (a router held
// off, or a generation whose backup upload failed) does not itself
// distort the expectation used to judge every gap after it.
func (v *Vault) Missed(device string, now time.Time) Missed {
	if v == nil {
		return Missed{}
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	rm := v.meta.Routers[device]
	if rm == nil {
		return Missed{}
	}
	// Protected generations are arrivals like any other, and are read
	// here as well (#1126): the newest push is exactly the one an admin
	// reaches for `keep…` on, and leaving the pool out would make the
	// router's last arrival look older than it is and put an amber
	// "none since" receipt on a router that pushed this morning.
	var arrivals []time.Time
	for _, g := range append(append([]*generationMeta{}, rm.Generations...), rm.Protected...) {
		if !g.BackupArrivedAt.IsZero() {
			arrivals = append(arrivals, g.BackupArrivedAt)
		}
	}
	sort.Slice(arrivals, func(i, j int) bool { return arrivals[i].Before(arrivals[j]) })
	if len(arrivals) == 0 {
		return Missed{}
	}
	last := arrivals[len(arrivals)-1]
	if len(arrivals) < 2 {
		return Missed{LastArrival: last}
	}

	gaps := make([]time.Duration, 0, len(arrivals)-1)
	for i := 1; i < len(arrivals); i++ {
		gaps = append(gaps, arrivals[i].Sub(arrivals[i-1]))
	}
	sort.Slice(gaps, func(i, j int) bool { return gaps[i] < gaps[j] })
	interval := medianDuration(gaps)
	if interval <= 0 {
		return Missed{IntervalKnown: true, Interval: interval, LastArrival: last}
	}

	sinceLast := now.Sub(last)
	count := int(sinceLast / interval)
	return Missed{IntervalKnown: true, Interval: interval, LastArrival: last, Count: count}
}

func medianDuration(sorted []time.Duration) time.Duration {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	if n%2 == 1 {
		return sorted[n/2]
	}
	return (sorted[n/2-1] + sorted[n/2]) / 2
}
