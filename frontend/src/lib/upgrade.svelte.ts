// SPDX-License-Identifier: AGPL-3.0-only

// The upgrade notice's state (#1240, GET/POST /api/upgrade).
//
// After an upgrade there is exactly one thing MikroView cannot do for
// the operator: the setup wizard's pasted script changes between
// versions and the router does not update itself. This holds what the
// server says about that -- which version this install came from, and
// how much of the fleet is still on the old setup -- and the two rules
// that decide whether the line shows and whether `done` is offered.
//
// The rules live here rather than in the component so they can be read
// in one place and tested without rendering: they are the design ruling
// on the issue, not styling.

import { acknowledgeUpgrade, fetchUpgrade } from './api'
import { loadOnce } from './loadOnce.svelte'
import { SETUP_BLOCK } from './setupsteps'
import type { Upgrade } from './api.gen'

// The wire shape is generated from internal/api's upgradeResponse (#1530).
export type { Upgrade } from './api.gen'

class UpgradeState {
  upgrade = $state<Upgrade | null>(null)
  // Through lib/api.ts (#1520), so a session expiry or forced-auth gate
  // on these routes is not dropped; what it throws is caught here. A
  // failure is silent and final until reset() (cacheFailure).
  // Reads are numbered as they start, and `applied` is the newest one on
  // screen: an answer older than that is dropped (#1846). A newer read
  // that fails drops nothing.
  private started = 0
  private applied = 0
  private async read() {
    const mine = ++this.started
    const u = await fetchUpgrade()
    if (mine < this.applied) return
    this.applied = mine
    this.upgrade = u
  }
  private once = loadOnce(
    async () => {
      try {
        await this.read()
      } catch {
        // A failed fetch must never break the page: the boot log still
        // says what this build upgraded from.
      }
    },
    { cacheFailure: true },
  )

  ensureLoaded() {
    return this.once.ensureLoaded()
  }

  // reload reads the answer again (#1846), for when a router's standing
  // has changed under an open page. A failure keeps the old answer: a
  // line that is out of date is better than none.
  async reload() {
    try {
      await this.read()
    } catch {
      // Keep what is on screen.
    }
  }

  reset() {
    this.upgrade = null
    this.once.reset()
  }

  // acknowledge is the notice's `done`. It replaces the local answer
  // with the server's own rather than setting a flag here: what hides
  // the line is what the server now holds, which is also what the next
  // session and the next reload will read. Reads still out when it
  // answers may predate it, so they are dropped.
  async acknowledge() {
    try {
      const u = await acknowledgeUpgrade()
      this.applied = ++this.started
      this.upgrade = u
    } catch {
      // Same as above -- the line stays up, which is the safe failure:
      // it is still true.
    }
  }

  // show is the design ruling's four silences. No upgrade to speak of
  // (a first install, or a plain restart), one the operator has already
  // settled, and -- once routers report their own setup (#1241) -- a
  // fleet that has caught up on its own, which clears the line without
  // anyone having to press anything.
  get show(): boolean {
    const u = this.upgrade
    if (!u || !u.previous || u.previous === u.current) return false
    if (u.acknowledged) return false
    if (u.routers.total > 0 && u.routers.behind === 0) return false
    return true
  }

  // offersDone is the ruling's last paragraph. Where every router has
  // reported, the count is the truth and the line clears itself as they
  // catch up, so `done` has nothing to add and is not offered -- an
  // operator dismissing a line that names three routers still on the old
  // setup would be dismissing the work, not finishing it. Where some
  // router has never reported at all, MikroView cannot tell, and the
  // operator's own `done` remains the only way to settle it.
  get offersDone(): boolean {
    const r = this.upgrade?.routers
    if (!r) return false
    return r.behind === 0 || r.reported < r.total
  }

  // line is the notice's whole text, in the app's voice: lower case,
  // middle dots, the previous version always named (the current one is
  // already in the header). The count appears only once there is a
  // count to give.
  get line(): string {
    const u = this.upgrade
    if (!u) return ''
    const r = u.routers
    let line: string
    if (r.total > 0 && r.behind > 0) {
      line = `upgraded from ${u.previous} · ${r.behind} of ${r.total} routers still on the old setup · Re-enrol… on each gives ${SETUP_BLOCK} to paste again`
    } else {
      line = `upgraded from ${u.previous} · routers set up before it need ${SETUP_BLOCK} pasted again · Re-enrol… on each gives it`
    }
    // #1373: named beside the crossing, not as a reason to show the
    // banner on its own -- a router's card carries the actual fix, this
    // only says one is waiting there.
    if (r.staleLogging > 0) {
      line += ` · ${r.staleLogging} router${r.staleLogging === 1 ? '' : 's'} ${r.staleLogging === 1 ? 'has' : 'have'} an old logging setup · show the fix on its card`
    }
    return line
  }
}

export const upgradeState = new UpgradeState()
