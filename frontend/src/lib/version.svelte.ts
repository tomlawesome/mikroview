// SPDX-License-Identifier: AGPL-3.0-only

import { fetchHealthz } from './api'
import { loadOnce } from './loadOnce.svelte'

// The running server's build version (main.version's short commit SHA,
// "dev" for a plain local build) -- fetched once and cached, since it
// only changes on restart, never from anything the UI does. GET
// /api/healthz is reachable with no auth and no session regardless of
// deployment state, so this works identically for every viewer.
class VersionState {
  version = $state('')
  private once = loadOnce(async () => {
    const healthz = await fetchHealthz()
    this.version = healthz.version
  })

  ensureLoaded() {
    return this.once.ensureLoaded()
  }

  reset() {
    this.version = ''
    this.once.reset()
  }
}

export const versionState = new VersionState()
