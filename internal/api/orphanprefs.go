// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"fmt"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/acctimage"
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
// A sweep that cannot be saved changes nothing and is left for the next
// start. main.go calls SweepOrphanedAccountData, which runs this same
// sweep over the account background images too.
func SweepOrphanedPreferences(accounts *gauntlet.Store, store *prefs.Store) {
	SweepOrphanedAccountData(accounts, store, nil)
}

// SweepOrphanedAccountData is the start-up sweep over every per-account
// store: the preferences records and the account background images
// (#1684), judged against one reading of who exists. Called once from
// main.go, before the listener opens. A nil store is skipped.
func SweepOrphanedAccountData(accounts *gauntlet.Store, prefsStore *prefs.Store, backgrounds *acctimage.Store) {
	if accounts == nil || !accounts.Persisted() {
		return
	}
	live := map[string]bool{}
	for _, u := range accounts.List() {
		live[u.ID] = true
	}
	if len(live) == 0 {
		return
	}
	exists := func(id string) bool {
		if live[id] {
			return true
		}
		// Asked again on its own: an account another process made since
		// the list was read keeps its record.
		_, ok := accounts.Get(id)
		return ok
	}
	if prefsStore != nil {
		sweepOne("preferences record(s)", exists, prefsStore.DeleteOrphans)
	}
	if backgrounds != nil {
		sweepOne("account background image(s)", exists, backgrounds.DeleteOrphans)
	}
}

func sweepOne(what string, exists func(string) bool, deleteOrphans func(func(string) bool) (int, error)) {
	removed, err := deleteOrphans(exists)
	if err != nil {
		apiLog.Error("removing the " + what + " of accounts that no longer exist failed, so every one is kept and it is tried again at the next start: " + err.Error())
		return
	}
	if removed > 0 {
		apiLog.Info(fmt.Sprintf("removed %d %s whose account no longer exists", removed, what))
	}
}
