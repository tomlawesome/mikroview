// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (contract section 2): the MikroviewHost a theme pack is installed with, built once per pack by
// themes/packs.ts. Frozen, and pinned by host.test.ts: a new member is a contract change. Everything here is the
// app's own function or component, handed over as it is; `record` is the one member made for the pack, so that it
// reaches its own preferences key (its id) and no other.

import * as fall from '../lib/fallModel.svelte'
import { formatEps, formatHM } from '../lib/format'
import { beforeCounting, peakOf, perMinuteTotals } from '../lib/metricsSeries'
import { preferencesState } from '../lib/preferences.svelte'
import { countingNote } from '../lib/provenance'
import { goToSection } from '../lib/sectionLink'
import SceneBar from '../components/SceneBar.svelte'
import type { MikroviewHost } from './pack'

export function buildHost(packId: string): MikroviewHost {
  const record: MikroviewHost['record'] = Object.freeze({
    register: (fn: (value: unknown) => void) => preferencesState.register(packId, fn),
    // the key is the pack's, whatever else a caller passes
    set: (value: unknown) => preferencesState.set(packId, value),
    get hasRecord() {
      return preferencesState.hasRecord
    },
  })
  return Object.freeze({
    version: 1 as const,
    fall: Object.freeze({
      SPANS: fall.SPANS,
      UNMATCHED_KEY: fall.UNMATCHED_KEY,
      bandHeadSummary: fall.bandHeadSummary,
      carrierSummary: fall.carrierSummary,
      lineKeyFor: fall.lineKeyFor,
      portLabel: fall.portLabel,
      quieterSummary: fall.quieterSummary,
      ribbonKey: fall.ribbonKey,
      windowCoverStart: fall.windowCoverStart,
      windowLinesByRibbon: fall.windowLinesByRibbon,
    }),
    metrics: Object.freeze({ beforeCounting, perMinuteTotals, peakOf, countingNote }),
    format: Object.freeze({ formatEps, formatHM }),
    record,
    components: Object.freeze({ SceneBar }),
    goToSection,
    // #1764: the account picture's address, the server's route (contract section 2); the pack's adapter reads it here.
    addresses: Object.freeze({ background: '/api/me/background' }),
  })
}
