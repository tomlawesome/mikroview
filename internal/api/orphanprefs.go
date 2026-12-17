// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"fmt"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/prefs"
)

// SweepOrphanedPreferences removes the preferences of accounts that no
// longer exist. Deleting an account and deleting its preferences are two
// writes: a failed or interrupted second one leaves the record behind,
// and nothing else would look for it again. The same start-up sweep shape
// as gauntlet's for API tokens, matched by account id, never username.
//
// It removes nothing unless the accounts can vouch for who exists: a
// store that is missing, not persisted, or holds no account (a first run,
// or an accounts file moved aside) says nothing about whose record is an
// orphan.
//
// Called once from main.go, before the listener opens. A sweep that
// cannot be saved changes nothing and is left for the next start.
func SweepOrphanedPreferences(accounts *gauntlet.Store, store *prefs.Store) {
	if accounts == nil || store == nil || !accounts.Persisted() {
		return
	}
	live := map[string]bool{}
	for _, u := range accounts.List() {
		live[u.ID] = true
	}
	if len(live) == 0 {
		return
	}
	removed, err := store.DeleteOrphans(func(id string) bool {
		if live[id] {
			return true
		}
		// Asked again on its own: an account another process made since
		// the list was read keeps its record.
		_, ok := accounts.Get(id)
		return ok
	})
	if err != nil {
		apiLog.Error("removing the preferences of accounts that no longer exist failed, so every record is kept and it is tried again at the next start: " + err.Error())
		return
	}
	if removed > 0 {
		apiLog.Info(fmt.Sprintf("removed %d preferences record(s) whose account no longer exists", removed))
	}
}
