// SPDX-License-Identifier: AGPL-3.0-only

package backupvault

// Cleaning every stored text export again with the secret rules in force
// (#1633, owner decision 25a: "every saved copy MUST have them blanked.
// Regardless of when it was created").
//
// Standard pattern: a versioned, repeatable data upgrade with whole-file
// atomic replace. Each stored export's index record says which
// export.RulesVersion last cleaned it (none means 0). A pass at start-up,
// and again at unlock, brings every older copy up to the current version:
// open, clean, seal again under the same slot and the same scheme, write
// the whole file atomically, then record the new version and size in the
// index. Files first, index after: a crash between the two leaves a clean
// file under an old record, and the next pass finds nothing to change in
// it and only records it. A copy that will not open is logged and left
// exactly as it is, and tried again the next time. The binary `.backup`
// halves are not text and are never touched.
//
// The pass and the live paths share the vault. Reading, cleaning and
// sealing run with no lock held; v.mu is taken per copy, only to check
// the copy is still in the index and still old, write its one file and
// update its record -- the same critical section Store has for one
// arrival. So a copy pruned while the pass worked on it (retention,
// low-space cycling, Unprotect) is gone from the index by the time the
// pass looks, and its file is not written back; a copy stored meanwhile
// is recorded current by Store and is not in the pass at all. At unlock
// the pass also claims the passphrase lock's busy flag, so a passphrase
// change cannot convert a file between this pass's read and its write.

import (
	"bytes"
	"crypto/ecdh"
	"fmt"
	"os"
	"path/filepath"

	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

// recleanSlot is one stored export the pass must look at: the router it
// belongs to, its generation and the directory it lives in, read under
// v.mu (see slot for why the directory is resolved there).
type recleanSlot struct {
	device, generation, dir string
}

// recleanTargets lists every stored export whose record is older than
// the rules in force. Entries recovered under a placeholder name are
// skipped, as storedSlots skips them: their files are sealed under a
// name this entry does not have, so they cannot be opened until the
// router pushes again; their record stays old, and the next pass after
// that cleans them.
func (v *Vault) recleanTargets() []recleanSlot {
	v.mu.Lock()
	defer v.mu.Unlock()
	var out []recleanSlot
	for device, rm := range v.meta.Routers {
		if rm.Dir != "" {
			continue
		}
		dir := v.dirFor(device, rm)
		for _, list := range [][]*generationMeta{rm.Generations, rm.Protected} {
			for _, g := range list {
				if !g.RscArrivedAt.IsZero() && g.RulesVersion < export.RulesVersion {
					out = append(out, recleanSlot{device, g.ID, dir})
				}
			}
		}
	}
	return out
}

// recleanOutcome is what the pass did with one copy.
type recleanOutcome int

const (
	recleanGone        recleanOutcome = iota // pruned or replaced meanwhile: nothing done
	recleanCurrent                           // already clean: only its record was brought up to date
	recleanChanged                           // cleaned, written, recorded
	recleanUnreadable                        // would not open: left as it is
	recleanLocked                            // sealed under the passphrase lock, which is locked
	recleanWriteFailed                       // cleaned, but the file could not be written
)

// recleanStored runs the pass over every old copy and logs one summary
// line. priv is the passphrase lock's private key when it is unlocked,
// pub its public key when a passphrase is set; both nil otherwise. It
// never fails: a copy it cannot finish is logged and left for the next
// pass, and the server starts either way.
func (v *Vault) recleanStored(priv *ecdh.PrivateKey, pub *ecdh.PublicKey, when string) {
	targets := v.recleanTargets()
	if len(targets) == 0 {
		return
	}
	counts := map[recleanOutcome]int{}
	recorded := false
	for _, t := range targets {
		outcome := v.recleanOne(t, priv, pub)
		counts[outcome]++
		recorded = recorded || outcome == recleanCurrent || outcome == recleanChanged
	}
	if recorded {
		v.mu.Lock()
		err := v.persistMetaLocked()
		v.mu.Unlock()
		if err != nil {
			// The files are already clean. The next pass finds nothing to
			// change in them and records them then.
			v.log.Error(fmt.Sprintf("cleaned stored exports again but could not record it in the vault index: %v -- the next start records it", err))
		}
	}

	checked := len(targets) - counts[recleanGone]
	msg := fmt.Sprintf("cleaned stored text exports again %s with secret rules version %d: %d checked, %d changed, %d could not be read",
		when, export.RulesVersion, checked, counts[recleanChanged], counts[recleanUnreadable])
	if n := counts[recleanLocked]; n > 0 {
		msg += fmt.Sprintf(", %d wait for the vault to be unlocked", n)
	}
	if n := counts[recleanWriteFailed]; n > 0 {
		msg += fmt.Sprintf(", %d could not be written", n)
	}
	if counts[recleanUnreadable]+counts[recleanWriteFailed] > 0 {
		v.log.Warn(msg + " -- those are left as they are and tried again at the next start")
		return
	}
	v.log.Info(msg)
}

// recleanOne brings one stored export up to the rules in force.
func (v *Vault) recleanOne(t recleanSlot, priv *ecdh.PrivateKey, pub *ecdh.PublicKey) recleanOutcome {
	path := filepath.Join(t.dir, v.fileName(t.generation, KindRsc))
	info := sealInfoPrefix + t.device + "/" + t.generation + "/" + KindRsc
	sealed, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			// Pruned meanwhile, or lost before the start (reconcile's
			// business, not this pass's).
			return recleanGone
		}
		v.log.Warn(fmt.Sprintf("could not read %s's stored export %s to clean it again: %v", t.device, t.generation, err))
		return recleanUnreadable
	}
	hybrid := bytes.HasPrefix(sealed, []byte(hybridMagic))
	var plain []byte
	switch {
	case hybrid && pub == nil:
		// Sealed to a passphrase lock whose document is gone.
		err = ErrNoPassphrase
	case hybrid && priv == nil:
		return recleanLocked
	default:
		plain, err = openSealedWith(v.key, priv, info, sealed)
	}
	if err != nil {
		v.log.Warn(fmt.Sprintf("could not open %s's stored export %s to clean it again: %v -- left as it is, tried again at the next start",
			t.device, t.generation, err))
		return recleanUnreadable
	}

	cleaned, red := export.Reclean(string(plain))
	var resealed []byte
	if red.Count > 0 {
		// The same slot and the same scheme the file had: a file sealed
		// to the passphrase lock stays sealed to it.
		if hybrid {
			resealed, err = sealToPublic(pub, info, []byte(cleaned))
		} else {
			resealed, err = v.key.SealDocument(info, []byte(cleaned))
		}
		if err != nil {
			v.log.Error(fmt.Sprintf("could not seal %s's stored export %s after cleaning it again: %v", t.device, t.generation, err))
			return recleanWriteFailed
		}
	}

	v.mu.Lock()
	defer v.mu.Unlock()
	g := v.recleanRecordLocked(t)
	if g == nil {
		// Pruned while this pass worked on it: writing the file now
		// would bring back a copy the vault has let go.
		return recleanGone
	}
	if resealed != nil {
		if err := v.write(path, resealed, 0o600); err != nil {
			v.log.Error(fmt.Sprintf("could not write %s's stored export %s after cleaning it again: %v -- left as it was, tried again at the next start",
				t.device, t.generation, err))
			return recleanWriteFailed
		}
	}
	g.RulesVersion = export.RulesVersion
	g.RscSize = int64(len(cleaned))
	if resealed != nil {
		return recleanChanged
	}
	return recleanCurrent
}

// recleanRecordLocked finds t's record if it is still in the index, still
// under the same name and directory, and still older than the rules in
// force; nil otherwise. v.mu must be held.
func (v *Vault) recleanRecordLocked(t recleanSlot) *generationMeta {
	rm := v.meta.Routers[t.device]
	if rm == nil || rm.Dir != "" || v.dirFor(t.device, rm) != t.dir {
		return nil
	}
	for _, list := range [][]*generationMeta{rm.Generations, rm.Protected} {
		for _, g := range list {
			if g.ID == t.generation && !g.RscArrivedAt.IsZero() && g.RulesVersion < export.RulesVersion {
				return g
			}
		}
	}
	return nil
}

// recleanAtStart is the pass Open runs before it returns, so before the
// web server listens. With a passphrase set the vault starts locked:
// copies sealed to the lock wait for the unlock, the rest are cleaned now.
func (v *Vault) recleanAtStart() {
	v.lockMu.RLock()
	var pub *ecdh.PublicKey
	if v.lock != nil {
		pub = v.lock.pub
	}
	v.lockMu.RUnlock()
	v.recleanStored(nil, pub, "at start-up")
}

// recleanAtUnlock is the pass Unlock runs once st holds the private key,
// for the copies a locked start could not read. It claims the lock's busy
// flag for its length, as a passphrase change does, so neither can
// rewrite a file the other is half way through; if a change holds it
// already, the pass is left for the next start or unlock (reads are
// cleaned on the way out meanwhile).
func (v *Vault) recleanAtUnlock(st *lockState) {
	if len(v.recleanTargets()) == 0 {
		return
	}
	v.lockMu.Lock()
	if v.lock != st || st.busy || st.priv == nil {
		v.lockMu.Unlock()
		v.log.Info("a passphrase change is under way, or the vault was locked again: cleaning stored exports again waits for the next start or unlock")
		return
	}
	st.busy = true
	priv, pub := st.priv, st.pub
	v.lockMu.Unlock()
	defer func() {
		v.lockMu.Lock()
		st.busy = false
		v.lockMu.Unlock()
	}()
	v.recleanStored(priv, pub, "at unlock")
}
