// SPDX-License-Identifier: AGPL-3.0-only

import { fetchPersistence } from './api'
import { loadOnce } from './loadOnce.svelte'
import type { PersistenceInfo } from './types'

// Which backend mikroview's persisted stores (flags, definitions,
// watchlist entries, entities, tokens/accounts) actually use right now
// (#677's settings persistence row) -- fetched once and cached, same
// "only changes on restart" shape as versionState.ensureLoaded.
//
// GET /api/persistence is admin-gated (a filesystem directory is
// infrastructure detail, same reasoning /api/config/problems already
// applies), so a non-admin's ensureLoaded() throws and info stays null
// -- EngineRoom.svelte's onMount swallows that the same way it already
// swallows fetchSetupStatus's failure, and the persistence row states
// only the role-independent half of its sentence for that caller.
class PersistenceState {
  info = $state<PersistenceInfo | null>(null)
  private once = loadOnce(async () => {
    this.info = await fetchPersistence()
  })

  ensureLoaded() {
    return this.once.ensureLoaded()
  }

  // #1083, v0.6.0 pre-release audit Security stage: persistenceState was
  // missed from the original batch. `loaded` is private and never reset
  // on its own, so ensureLoaded() never fetched again once an admin had
  // opened DiskControl once -- a non-admin signing in next on the same
  // tab kept seeing this admin-only info for the rest of the tab's life.
  reset() {
    this.info = null
    this.once.reset()
  }
}

export const persistenceState = new PersistenceState()
