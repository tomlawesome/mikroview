// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ai/glass ADR-0008 step M3, chunk 1): the theme-pack contract, .agents/specs/1763-theme-pack-contract.md.
// Patterns: plug-in with host-provided extension points, dependency inversion (a pack imports nothing of the app; it
// gets a MikroviewHost), observer (PackRuntime), strategy (HostRowDot -> HostPlace). A pack's own
// copies of these types are structurally equal (themes/packDrift.ts holds them so). Types only: no code.

import type { Component, Snippet } from 'svelte'
import type { View } from '../lib/state.svelte'
import type { ThemeParts } from './parts'

type FallModel = typeof import('../lib/fallModel.svelte')
type MetricsSeries = typeof import('../lib/metricsSeries')
type Provenance = typeof import('../lib/provenance')
type Format = typeof import('../lib/format')

/** A theme that comes from outside the app, listed by `virtual:theme-packs`. */
export interface ThemePack {
  /** /^[a-z][a-z0-9-]{0,31}$/; one that is not, that clashes with a built-in theme or repeats a pack's is dropped. */
  id: string
  name: string
  /** content of <meta name="theme-color"> while the theme is applied */
  themeColor: string
  // The next two are read from the *chosen* theme at first paint, so they sit here and not in the chunk.
  /** Status words without capitals: the fall's chips, and ActionBadge's word in lower case. */
  chipCase?: 'sentence'
  /** Topography's level when nothing is saved (lib/altitudeStop). */
  startAltitude?: 'services'
  /** Once, at start-up, whichever theme is applied. */
  install(host: MikroviewHost): PackRuntime | void
  /** The lazy chunk; the pack loads its own doors first. */
  load(): Promise<{ default: ThemeParts }>
}

/** What a pack hears of the app's life (observer); every member optional. */
export interface PackRuntime {
  /** After each switch of the document, the fall back to the default included. */
  onThemeApplied?(id: string): void
  /** Sign-out: forget local copies. */
  onSignOut?(): void
  /** Once, from App's start, with location.search. */
  onSearch?(search: string): void
}

/** Everything a pack may use of the app, and nothing else. The app's own signatures are the contract. */
export interface MikroviewHost {
  version: 1
  fall: Pick<
    FallModel,
    | 'SPANS'
    | 'UNMATCHED_KEY'
    | 'bandHeadSummary'
    | 'carrierSummary'
    | 'lineKeyFor'
    | 'portLabel'
    | 'quieterSummary'
    | 'ribbonKey'
    | 'windowCoverStart'
    | 'windowLinesByRibbon'
  >
  metrics: Pick<MetricsSeries, 'beforeCounting' | 'perMinuteTotals' | 'peakOf'> & Pick<Provenance, 'countingNote'>
  format: Pick<Format, 'formatEps' | 'formatHM'>
  /** The pack's own record, the preferences key equal to its id; it can read and write no other key. */
  record: { register(fn: (value: unknown) => void): void; set(value: unknown): void; readonly hasRecord: boolean }
  components: { SceneBar: Component<{ scene?: View | null; heading?: Snippet }> }
  goToSection(name: string): Promise<boolean>
  /** The account picture's route, '/api/me/background'. */
  addresses: { background: string }
}

/** One place in the dock (@glass/engine's DockItem). */
export interface DockItem {
  id: string
  label: string
  spoken?: string
  count?: number
  current?: boolean
  expanded?: boolean
}

/** What the app hands a theme's dock part: its places at each width, their icons, and its status parts (#14). */
export interface DockPartProps {
  /** the navigation's name for screen readers */
  label: string
  /** the cards above 700 px, the groups at 700 px and under; reads the app's state, which the dock follows */
  items(narrow: boolean): readonly DockItem[]
  /** draws a place's icon by its id, in currentColor */
  icon: Component<{ id: string }>
  /** the place was pressed */
  go(id: string): void
  /** the live word, the watch count and the account, at the wide dock's right end; absent while the theme's `statusInHeadQuery` matches */
  status?: Component
}

/** Topography's options for a theme (section 3). */
export interface TopographyOptions {
  /** One pane behind the router; px. `clipRadius`: the zones clip's corner radius (absent: square). */
  pane?: { zonesInset: { top: number; right: number; bottom: number; left: number }; zonesGap: number; clipRadius?: number }
  /** Phone width only: the smallest opening scale, in screen px per map unit. If the whole map would be smaller, the map opens
   * at this scale, centred across on the router. Absent, zero, negative or not finite: no option. */
  openScaleMin?: number
  /** Strategy; absent: the app's row of dots. */
  hostRow?(dots: HostRowDot[], box: { x0: number; x1: number; more: number }): HostPlace[]
  /** The host's card has no leader line. */
  leader?: false
}

export interface HostRowDot {
  key: string
  ip: string
  label: string
  named: boolean
  flag: string | null
}

export interface HostPlace {
  cx: number
  cy: number
  end: number
  /** Goes back to the topography.host layer. */
  mark?: unknown
}
