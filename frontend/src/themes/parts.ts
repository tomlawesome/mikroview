// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663: the typed contract a theme's lazy chunk fulfils (decision 7, 8.4).
// A theme's chunk default-exports a ThemeParts. Scene stylesheets are
// imported by the chunk itself, so the bundler emits them with it and
// they load and unload with the theme; the token block stays in the main
// stylesheet. The chunk is fetched only when the theme is applied.

import type { Component } from 'svelte'
import type { BandView, FlagMark, SpanId } from '../lib/fallModel.svelte'
import type { MetricsHour, MinuteReading } from '../lib/metricsSeries'
import type { ClientEvent } from '../lib/types'
import type { DockController, HostPlace, HostRowDot, TopographyOptions } from './pack'

/**
 * The scene layers a theme may replace. The fall's ground is the first; its rig (#1697 step 12b) the second; its head
 * (#1727: the bar, the overview strip and the range) the third. Metrics' seismograph (#1749) the fourth.
 * #1764 (contract section 3): the top dock's mark, the scene bar's mark, a router card's rate and Topography's eight.
 */
// (one line: fallRig.layer.svelte.test.ts reads the declaration's line)
export type LayerId = 'fall.ground' | 'fall.rig' | 'fall.head' | 'metrics.seismograph' | 'dock.tucked' | 'bar.mark' | 'device.rate' | 'topography.defs' | 'topography.rib' | 'topography.boundary' | 'topography.lane' | 'topography.door' | 'topography.card' | 'topography.router' | 'topography.host'

/** What the fall's rig may do: each opens Stream filtered, as the app's own rig does, or chooses a line. */
export interface FallRigActions {
  openBand(band: BandView): void
  openCarrier(band: BandView, port: number): void
  /** "+n quieter": the whole boundary, no port. */
  openQuieter(band: BandView): void
  /** null clears the choice. */
  chooseLine(line: ClientEvent | null): void
}

/**
 * The drawing inside the fall's `.rig` (#1697 step 12b). The scene keeps the pane, its wheel and its width, and pages:
 * `bands` is the page in view. Labels a screen reader hears come from the model (bandHeadSummary, carrierSummary), so a
 * rig draws them, never words of its own.
 */
export interface FallRigProps {
  bands: BandView[]
  span: SpanId
  /** How many buckets the span is cut into. */
  buckets: number
  windowEvents: ClientEvent[]
  /** The time the window covers, epoch ms. */
  windowStart: number
  windowEnd: number
  /** Band key to lane colour. */
  laneColors: Map<string, string>
  /** Band key to its flag marks. */
  flagMarks: Record<string, FlagMark[]>
  chosenLine: ClientEvent | null
  /**
   * #1697 step 12d: the key of the band a line belongs to, matched over every boundary (not only the page in view).
   * The scene supplies it; a rig without it matches over `bands`.
   */
  lineKey?: (line: ClientEvent) => string
  /**
   * #1697 step 12d: the scene's Line detail is open and speaks the chosen line itself, so a rig's own status about it
   * stays silent (it may keep its words). Absent or false: the rig speaks the line.
   */
  lineSpoken?: boolean
  actions: FallRigActions
  /** The pane's width in px, measured by the scene; 0 before the first layout. */
  width?: number
  /**
   * The rig says how many bands it can show at once; the scene pages by it. Until a rig calls it, the scene pages as
   * the app's own rig would at this width.
   */
  onCapacity?: (bands: number) => void
}

/**
 * The fall's head (#1727): what the scene's own bar and overview strip carry, for a theme that draws them its own way.
 * The scene keeps the model and the strip's dragging; the head draws and hands the strip's element and events back.
 */
export interface FallHeadProps {
  span: SpanId
  setSpan(span: SpanId): void
  /** Every boundary, in order; the strip has one tick for each. */
  bands: BandView[]
  /** Band key to lane colour. */
  laneColors: Map<string, string>
  /** The run in view: from `viewStart`, `perPage` long; `maxStart` 0 means everything fits (no strip). */
  viewStart: number
  perPage: number
  maxStart: number
  /** The rule tables are still being read: nothing to count yet. */
  loading: boolean
  strip: {
    /** The strip's element, for the scene's drag arithmetic. */
    attach(el: HTMLElement | undefined): void
    pointerdown(e: PointerEvent): void
    keydown(e: KeyboardEvent): void
    dragging: boolean
    /** What a screen reader hears of the run in view. */
    valueText: string
  }
}

/**
 * Metrics' seismograph (#1749): the drawing inside the scene's slider, data only. The scene keeps the hour, the poll, the
 * cursor and its keyboard, the slider role and its aria-valuetext, the screen-reader summary, the switcher and the other
 * two views; the layer draws the whole pane (its header, plot and figures) and moves the cursor through `onselect`.
 */
export interface MetricsSeismographProps {
  hour: MetricsHour
  /** The axis index under the cursor; -1 for none (the brink is then the minute in view). */
  cursor: number
  /** The minute under the cursor, read across every series; null for none. */
  reading: MinuteReading | null
  /** Moves the scene's cursor to an axis index. */
  onselect(index: number): void
  /** When this process began counting; null when not known. */
  liveSince: string | null
  /** The stats poll's events per second; null before stats arrive (not a measurement of zero). */
  eventsPerSecond: number | null
  /** What the hour is an account of after a restart (lib/provenance startStatement); null when nothing to say. */
  provenance: string | null
}

/** Each layer's props. */
export interface LayerProps {
  'fall.ground': Record<string, never>
  'fall.rig': FallRigProps
  'fall.head': FallHeadProps
  'metrics.seismograph': MetricsSeismographProps
  // #1764 (contract section 3): drawn by chunks 2 to 4; declared here so they do not collide in this file
  'dock.tucked': Record<string, never>
  'bar.mark': Record<string, never>
  /** Events a second; null when the router is not live. */
  'device.rate': { rate: number | null }
  'topography.defs': Record<string, never>
  'topography.rib': { d: string; of: 'trunk' | 'tunnel' }
  'topography.boundary': { key: string; mid: { x: number; y: number }; label: { words: string; pair: string } | null }
  'topography.lane': { zone: string; d: string; ink: string; events: number }
  'topography.door': { accepts: boolean; gap: string; tunnel: string }
  'topography.card': {
    of: 'internet' | 'tunnel' | 'zone' | 'plan'
    x: number
    y: number
    w: number
    h: number
    ink?: string
    dark?: boolean
  }
  'topography.router': { others: { id: string; name: string; full: string }[]; more: number }
  'topography.host': { dot: HostRowDot; place: HostPlace }
}

export interface ThemeParts {
  /** A component for each drawn layer a scene offers; absent means the scene's own. */
  layers?: { [K in LayerId]?: Component<LayerProps[K]> }
  /** Mounted once behind the whole app, outside every scene (decision 8.4). */
  backdrop?: Component
  /** #1686: mounted once, in front of every scene (Glass's round button and its pane). */
  overlay?: Component
  /**
   * #1697 (decision 7, a scene option): which of Stream's two built Line detail presentations the theme uses. 'aside'
   * is the side panel beside the table; absent is the sheet. A choice only: the theme supplies no behaviour, and the
   * scene still falls back to the sheet on a phone or where the table would be left under 560 px.
   */
  lineDetail?: 'aside'
  /**
   * #1700 (round 83 B): the dock shrinks to a blob when it is not in use, and ends with the theme's own place: a
   * button named `place.name` that opens the theme's pane, the element with id `place.pane` (mounted by `overlay`).
   * #1764: a controller (contract section 3), which the deck and the bottom bar drive. Absent: the dock stays as it is.
   */
  dock?: DockController
  /**
   * #1747 (round 86): 'one' shows one scene at a time: the deck mounts only the current card, in `[data-scene]`, with
   * no rolling between cards, and the dock is the way between scenes; the scene's own bar gives way to its title row,
   * and its status cluster rides at the dock's right end. Absent: the deck rolls as it does.
   */
  scenes?: 'one'
  /** #1764: the theme's own settings, shown in Settings' Theme group while the theme is applied (its heading too). */
  settings?: Component
  /** #1764: each card, table or column is a surface of its own on a bare stage (Entities, Fleet, LogEveryRule, EngineRoom). */
  surfaces?: 'separate'
  /** #1764: every scene has its heading row, apart from `scenes: 'one'`. */
  sceneHeading?: 'row'
  /** #1764: Topography's options. */
  topography?: TopographyOptions
}
