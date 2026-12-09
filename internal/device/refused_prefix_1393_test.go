// SPDX-License-Identifier: AGPL-3.0-only

package device

import (
	"fmt"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/evict"
)

// #1393 Q1B-F3: when a newly refused address takes its prefix over
// maxRefusedPerPrefix, the prune sheds one-shot senders (Lines == 1)
// first, then repeat senders, oldest LastSeen first inside each group,
// and never the address whose arrival triggered it (a segmented LRU).

type prefixFamily struct {
	name string
	addr func(i int) string
}

var prefixFamilies = []prefixFamily{
	{"IPv4 /24", func(i int) string { return fmt.Sprintf("203.0.113.%d", i) }},
	{"IPv6 /64", func(i int) string { return fmt.Sprintf("2001:db8:1:1::%x", i) }},
}

// seedRefused plants entry i at addr(i) with the given line count and a
// LastSeen that grows with ageRank (rank 0 is the oldest).
func seedRefused(r *Registry, addr string, lines uint64, ageRank int) {
	base := time.Now().Add(-48 * time.Hour)
	ts := base.Add(time.Duration(ageRank) * time.Minute)
	r.mu.Lock()
	defer r.mu.Unlock()
	r.addRefusedLocked(addr, &Refused{Address: addr, FirstSeen: ts, LastSeen: ts, Lines: lines})
}

func present(r *Registry, addr string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, ok := r.refused[addr]
	return ok
}

func checkIndexesAgree(t *testing.T, r *Registry) {
	t.Helper()
	r.mu.RLock()
	defer r.mu.RUnlock()
	indexed := 0
	for p, set := range r.refusedByPrefix {
		for k := range set {
			indexed++
			if _, ok := r.refused[k]; !ok {
				t.Errorf("refusedByPrefix[%s] holds %s, which is not in refused", p, k)
			}
		}
	}
	if indexed != len(r.refused) {
		t.Errorf("refusedByPrefix indexes %d keys, refused holds %d", indexed, len(r.refused))
	}
}

func prefixCount(r *Registry, f prefixFamily, max int) int {
	n := 0
	for i := 0; i <= max; i++ {
		if present(r, f.addr(i)) {
			n++
		}
	}
	return n
}

// entries 1..16 fill the share; 100 is the newcomer.
const newcomerIdx = 100

func TestPrefixPruneKeepsAnOldRepeatSenderAndShedsTheOldestOneShots(t *testing.T) {
	for _, f := range prefixFamilies {
		t.Run(f.name, func(t *testing.T) {
			r := NewRegistry(nil)
			// Entry 1 is a repeat sender with the OLDEST LastSeen of all.
			seedRefused(r, f.addr(1), 3, 0)
			for i := 2; i <= maxRefusedPerPrefix; i++ {
				seedRefused(r, f.addr(i), 1, i)
			}
			shed := maxRefusedPerPrefix + 1 - evict.Target(maxRefusedPerPrefix)

			r.Refuse(f.addr(newcomerIdx), []byte("x"))

			if !present(r, f.addr(1)) {
				t.Error("the repeat sender was shed while one-shot senders were available")
			}
			if !present(r, f.addr(newcomerIdx)) {
				t.Error("the newcomer was shed by its own arrival")
			}
			for i := 2; i <= maxRefusedPerPrefix; i++ {
				gone := i < 2+shed
				if present(r, f.addr(i)) == gone {
					t.Errorf("one-shot %d: present = %v, want %v (the %d oldest one-shots go)", i, gone, !gone, shed)
				}
			}
			if got := prefixCount(r, f, newcomerIdx); got != evict.Target(maxRefusedPerPrefix) {
				t.Errorf("prefix holds %d, want %d", got, evict.Target(maxRefusedPerPrefix))
			}
			checkIndexesAgree(t, r)
		})
	}
}

func TestPrefixFullOfRepeatSendersStillAdmitsANewcomer(t *testing.T) {
	for _, f := range prefixFamilies {
		t.Run(f.name, func(t *testing.T) {
			r := NewRegistry(nil)
			for i := 1; i <= maxRefusedPerPrefix; i++ {
				seedRefused(r, f.addr(i), 2, i)
			}
			shed := maxRefusedPerPrefix + 1 - evict.Target(maxRefusedPerPrefix)

			r.Refuse(f.addr(newcomerIdx), []byte("x"))

			if !present(r, f.addr(newcomerIdx)) {
				t.Fatal("a prefix full of repeat senders refused the newcomer")
			}
			for i := 1; i <= maxRefusedPerPrefix; i++ {
				gone := i <= shed
				if present(r, f.addr(i)) == gone {
					t.Errorf("repeat sender %d: present = %v, want %v (the %d oldest go)", i, gone, !gone, shed)
				}
			}
			if got := prefixCount(r, f, newcomerIdx); got != evict.Target(maxRefusedPerPrefix) {
				t.Errorf("prefix holds %d, want %d", got, evict.Target(maxRefusedPerPrefix))
			}
			checkIndexesAgree(t, r)
		})
	}
}

func TestPrefixPruneWithFewOneShotsShedsThemAllThenTheOldestRepeats(t *testing.T) {
	for _, f := range prefixFamilies {
		t.Run(f.name, func(t *testing.T) {
			r := NewRegistry(nil)
			shed := maxRefusedPerPrefix + 1 - evict.Target(maxRefusedPerPrefix)
			oneShots := shed - 1 // fewer than the number to shed; the rest come from the repeats
			if oneShots < 1 {
				t.Fatalf("shed = %d: the fixture needs at least two to shed", shed)
			}
			// Entries 1..oneShots are one-shots but NEWER than every repeat
			// sender; the repeats are entries oneShots+1..16, oldest first.
			for i := 1; i <= oneShots; i++ {
				seedRefused(r, f.addr(i), 1, 100+i)
			}
			for i := oneShots + 1; i <= maxRefusedPerPrefix; i++ {
				seedRefused(r, f.addr(i), 2, i)
			}

			r.Refuse(f.addr(newcomerIdx), []byte("x"))

			for i := 1; i <= oneShots; i++ {
				if present(r, f.addr(i)) {
					t.Errorf("one-shot %d survived while repeat senders were shed", i)
				}
			}
			if present(r, f.addr(oneShots+1)) {
				t.Errorf("the oldest repeat sender (%d) survived, want it to make up the rest", oneShots+1)
			}
			for i := oneShots + 2; i <= maxRefusedPerPrefix; i++ {
				if !present(r, f.addr(i)) {
					t.Errorf("repeat sender %d was shed, want only the oldest one", i)
				}
			}
			if !present(r, f.addr(newcomerIdx)) {
				t.Error("the newcomer was shed by its own arrival")
			}
			if got := prefixCount(r, f, newcomerIdx); got != evict.Target(maxRefusedPerPrefix) {
				t.Errorf("prefix holds %d, want %d", got, evict.Target(maxRefusedPerPrefix))
			}
			checkIndexesAgree(t, r)
		})
	}
}

func TestPrefixPruneLeavesOtherPrefixesAlone(t *testing.T) {
	r := NewRegistry(nil)
	for i := 1; i <= maxRefusedPerPrefix; i++ {
		seedRefused(r, fmt.Sprintf("203.0.113.%d", i), 1, i)
		seedRefused(r, fmt.Sprintf("198.51.100.%d", i), 1, i)
	}

	r.Refuse("203.0.113.200", []byte("x"))

	for i := 1; i <= maxRefusedPerPrefix; i++ {
		if !present(r, fmt.Sprintf("198.51.100.%d", i)) {
			t.Errorf("198.51.100.%d was shed by another prefix's prune", i)
		}
	}
	checkIndexesAgree(t, r)
}
