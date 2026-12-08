// SPDX-License-Identifier: AGPL-3.0-only

import {
  allowNextSignIn,
  clearUserPasskeys,
  clearUserTOTP,
  createUser,
  deleteUser,
  fetchUsers,
  resetUserPassword,
  unlockUser,
  USER_DELETED_TOKENS_REMAIN,
} from './api'
import type { AllowedSignIn, PasswordResetCode, UserSummary } from './types'

// Admin-only account management (issue #133) -- its own small state
// module, matching tokens.svelte.ts rather than growing authState, which
// is about the *current* session and is read on every view.
class UsersState {
  list = $state<UserSummary[]>([])

  // Settings re-reads the list every minute (#1445), so a read can still
  // be out when something here changes the list. Only the newest may
  // write it: an older answer would put back a lockout just lifted, a
  // person just removed, or the whole list after a sign-out.
  private newest = 0

  async refresh() {
    const mine = ++this.newest
    const list = await fetchUsers()
    if (mine === this.newest) this.list = list
  }

  // role defaults to 'user' so an existing caller creates exactly the
  // account it always did -- see api.ts's createUser for why admin is
  // not on offer.
  async create(
    username: string,
    password: string,
    role: 'user' | 'viewer' = 'user',
  ): Promise<string | null> {
    const err = await createUser(username, password, role)
    if (err) return err
    await this.refresh()
    return null
  }

  // The admin actions on another account (remove, resetPassword,
  // clearFactor, clearPasskeys, unlock, allowNextSignIn) take the calling admin's own password
  // (#1202 U8) and pass it straight to api.ts: this module is a
  // long-lived singleton, so none of them keeps a copy.
  //
  // resetPassword returns the one-time code on success (#1251) and
  // error text otherwise. The code is handed straight back to the caller
  // and never held here: this module is a long-lived singleton, and a
  // credential that outlives the dialog showing it is a credential
  // sitting in memory for the rest of the session with nothing left to
  // do. The list is refreshed because the reset ends that account's
  // sessions, which changes what its row says.
  async resetPassword(id: string, password: string): Promise<PasswordResetCode | string> {
    const result = await resetUserPassword(id, password)
    if (typeof result === 'string') return result
    await this.refresh()
    return result
  }

  // clearFactor is the admin's side of a lost phone (#1249) -- turns
  // someone else's authenticator app off.
  // Refreshed rather than patched locally: unlike remove/resetPassword
  // above, this is the one row field EngineRoom's people group reads
  // straight off the list (user.hasTOTP), so the row has to see the
  // server's new answer, not an assumption that the call did what it said.
  async clearFactor(id: string, password: string): Promise<string | null> {
    const err = await clearUserTOTP(id, password)
    if (err) return err
    await this.refresh()
    return null
  }

  // clearPasskeys mirrors clearFactor above for #1250's own lost-device
  // path -- a separate method, not a parameter on clearFactor, since the
  // two clear different server routes and EngineRoom offers them as two
  // distinct buttons (an account can hold either factor, or both).
  async clearPasskeys(id: string, password: string): Promise<string | null> {
    const err = await clearUserPasskeys(id, password)
    if (err) return err
    await this.refresh()
    return null
  }

  // #1445 and #1446. Refreshed for clearFactor's reason: the pills and
  // lines a row shows are the server's answer.
  async unlock(id: string, password: string): Promise<string | null> {
    const err = await unlockUser(id, password)
    if (err) return err
    await this.refresh()
    return null
  }

  async allowNextSignIn(id: string, password: string): Promise<AllowedSignIn | string> {
    const result = await allowNextSignIn(id, password)
    if (typeof result === 'string') return result
    await this.refresh()
    return result
  }

  async remove(id: string, password: string): Promise<string | null> {
    const err = await deleteUser(id, password)
    // #1202 U12: the account WAS deleted but its tokens were not revoked.
    // Refreshed so the row goes, and the message handed back for the admin.
    if (err === USER_DELETED_TOKENS_REMAIN) {
      await this.refresh()
      return err
    }
    if (err) return err
    // Dropped locally rather than re-fetching: the server has already
    // confirmed, and nothing else in this list can have changed as a
    // result. (The token list can -- deletion revokes that account's
    // tokens -- but TokensOverlay refreshes on open, so it never shows
    // a stale row.)
    this.newest++
    this.list = this.list.filter((u) => u.id !== id)
    return null
  }

  // #1083, v0.6.0 pre-release audit Security stage: usersState was
  // missed from the original batch. `list` is the admin account list,
  // rendered by EngineRoom with no role guard of its own -- it must not
  // still be sitting there for whoever signs in next on this tab.
  reset() {
    this.newest++
    this.list = []
  }
}

export const usersState = new UsersState()
