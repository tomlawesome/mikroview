// SPDX-License-Identifier: AGPL-3.0-only

import { fetchHealthz } from './api'
import { loadOnce } from './loadOnce.svelte'
import type { GeoSourceName } from './types'

/** The GeoIP setup section, for the "no database" messaging's own link
 *  (#1198) -- the country filter's disabled row and the ingest card's
 *  line both point here rather than each holding the URL themselves. */
export const GEOIP_DOCS_URL =
  'https://github.com/tomlawesome/mikroview/blob/main/docs/configuration.md#geoip-country-flags-optional'

// Whether the running server has a GeoIP country database open (#1198).
// Two surfaces need this to explain missing flags rather than just show
// them blank -- FilterBar's country selects (a disabled explainer row)
// and EngineRoom's ingest card (one line) -- and both read this same
// cached value rather than each fetching /api/healthz on their own.
//
// null until the first fetch resolves, so neither surface flashes "no
// database" before it actually knows -- only an explicit false triggers
// the messaging. Fetched once and cached like versionState: this only
// changes on a restart, never from anything the UI does.
//
// source (#1352) is which of the three country sources is live -- the
// fall's foot credits DB-IP only while it is the one in use. Unlike
// `enabled` it can change without a restart: an admin setting or
// removing a key in the Engine Room switches it, so that card hands the
// server's new answer to setSource rather than this refetching.
class GeoipState {
  enabled = $state<boolean | null>(null)
  source = $state<GeoSourceName | null>(null)
  // Each load takes a number when it starts; only the newest may write, so
  // an older answer arriving late cannot overwrite a newer one.
  private latest = 0
  private once = loadOnce(async () => {
    const mine = ++this.latest
    const healthz = await fetchHealthz()
    if (mine !== this.latest) return
    // A setup-only answer carries no country fields: leave both unknown.
    if ('geoip' in healthz) {
      this.enabled = healthz.geoip
      this.source = healthz.geoSource
    }
  })

  ensureLoaded() {
    return this.once.ensureLoaded()
  }

  /** Asks the server again, whatever is cached: the settings panel calls it
   *  when it opens, so a change made elsewhere shows. */
  refresh() {
    this.once.reset()
    return this.once.ensureLoaded()
  }

  reset() {
    this.enabled = null
    this.source = null
    this.once.reset()
  }

  setSource(source: GeoSourceName | null) {
    this.source = source
  }
}

export const geoipState = new GeoipState()
