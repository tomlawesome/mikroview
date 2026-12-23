// SPDX-License-Identifier: AGPL-3.0-only
//
// The one data set behind all three metrics views (#488,
// docs/design/screens/metrics/DESIGN.md). Seismograph, Register and
// Table are three readings of what this module produces, so the shape,
// the ordering, the per-series scale and the 12/min floor are decided
// once here rather than three times in three components that could
// drift apart.
//
// Pure functions over the two server payloads (GET /api/stats's
// timeSeries and GET /api/flags's timeSeries) -- no runes, no DOM -- so
// the record's load-bearing rules are unit-testable without rendering
// anything.
import type { Action, FlagTimeBucket, FlagType, HourTopBucket, TimeBucket } from './types'
import { createSubscriber } from 'svelte/reactivity'
import { ACTION_LABELS } from './actions'

// The record's floor: "per-series scale, declared beside the series
// name, floored at 12/min so a series that whispered all hour draws as
// a thread, never inflated to look busy". Without it, a series whose
// hour peaked at 2/min would be drawn against a scale of 2 and fill its
// strip -- reading as busy when it was nearly silent.
export const SCALE_FLOOR = 12

// The record's "two chart inks only": traffic blue, refused red. Which
// of the two a series wears is its *meaning*, never its identity --
// identity is always the label, which is why every view prints one.
export type ChartInk = 'traffic' | 'refused'

// drop and reject are the fall's refused grammar; everything else is
// traffic. This is the whole colour story on the page.
const REFUSED: ReadonlySet<Action> = new Set<Action>(['drop', 'reject'])

export function inkFor(action: Action): ChartInk {
  return REFUSED.has(action) ? 'refused' : 'traffic'
}

// Grouped, not the filter-bar order (lib/actions.ts's ACTIONS): the
// record's group brackets ("TRAFFIC and REFUSED group brackets replace a
// legend") only work if the two inks are contiguous. Every action is
// always drawn, including one that stayed at zero -- with the floor
// above, a silent series is an honest thread on its baseline, which is
// what the record asks for and what a hidden series cannot say.
export const METRIC_ACTION_ORDER: readonly Action[] = [
  'accept',
  'log',
  'marked',
  'natted',
  'unknown',
  'drop',
  'reject',
] as const

// The detector registry, in types.ts's own declaration order -- the
// record's "the flag-type list is the detector registry". Order within
// the spoke/silent halves is this order; which half a type is in is
// decided by whether it spoke.
export const FLAG_TYPE_ORDER: readonly FlagType[] = [
  'port_scan',
  'activity_spike',
  'critical_port',
  'global_spike',
  'distributed_brute_force',
  'outbound_anomaly',
  'internal_recon',
  'rule_spike',
  'repeated_drops',
  'low_slow_scan',
  'off_hours_activity',
  'device_silence',
  'new_device',
  'stale_rule',
  'unexpected_mail_sender',
  'known_bad_ip',
] as const

// The one flag-type wording record (#1519): every FlagType's wording in
// every place the app prints it, so a type cannot be spelled two ways.
// This replaced four tables that had drifted (FLAG_TYPE_LABELS and its
// short labels here, detectorCopy.ts's bench labels, EngineRoom.svelte's
// chips).
//   label: the full name -- Flags.svelte, AuditLog.svelte, Topography.svelte
//   short: the record allows labels "abbreviated only where a gutter
//     demands it" -- the register's rotated column heads are that gutter.
//     Every one is still a word an operator can read, never an initialism.
//   chip:  the engine room's lower-case, mockup-cased chip names -- a
//     deliberately separate field, not a derived one.
//   bench: the watchers bench's detector name (detectorCopy.ts).
export interface FlagWording {
  label: string
  short: string
  chip: string
  bench: string
}

export const FLAG_WORDING: Record<FlagType, FlagWording> = {
  port_scan: { label: 'Port scan', short: 'Port scan', chip: 'port scan', bench: 'Port scan' },
  activity_spike: { label: 'Activity spike', short: 'Activity spike', chip: 'activity spike', bench: 'Activity spike' },
  critical_port: { label: 'Critical-port attempts', short: 'Critical port', chip: 'critical port', bench: 'Critical-port attempts' },
  global_spike: { label: 'Network-wide volume spike', short: 'Network spike', chip: 'network surge', bench: 'Network-wide volume spike' },
  distributed_brute_force: { label: 'Distributed brute-force', short: 'Brute force', chip: 'brute force', bench: 'Distributed brute-force' },
  outbound_anomaly: { label: 'Outbound anomaly', short: 'Outbound', chip: 'outbound', bench: 'Outbound anomaly' },
  internal_recon: { label: 'Internal reconnaissance', short: 'Internal recon', chip: 'internal recon', bench: 'Internal reconnaissance' },
  rule_spike: { label: 'Rule hit-rate spike', short: 'Rule spike', chip: 'rule spike', bench: 'Rule hit-rate spike' },
  repeated_drops: { label: 'Repeated drops on a port', short: 'Repeated drops', chip: 'repeated drops', bench: 'Repeated drops on a port' },
  low_slow_scan: { label: 'Low-and-slow port scan', short: 'Low and slow', chip: 'low & slow scan', bench: 'Low-and-slow port scan' },
  off_hours_activity: { label: 'Off-hours activity', short: 'Off-hours', chip: 'off hours', bench: 'Off-hours activity' },
  device_silence: { label: 'Device gone quiet', short: 'Device quiet', chip: 'gone quiet', bench: 'Device gone quiet' },
  new_device: { label: 'New device', short: 'New device', chip: 'new device', bench: 'New device' },
  stale_rule: { label: 'Stale firewall rule', short: 'Stale rule', chip: 'stale rule', bench: 'Stale firewall rule' },
  unexpected_mail_sender: { label: 'Unexpected mail sender', short: 'Mail sender', chip: 'mail sender', bench: 'Unexpected mail sender' },
  known_bad_ip: { label: 'Known-bad IP (blocklist match)', short: 'Known-bad IP', chip: 'known-bad IP', bench: 'Known-bad IP' },
}

// Derived views of the record, kept for the importers that read one field.
export const FLAG_TYPE_LABELS = Object.fromEntries(
  FLAG_TYPE_ORDER.map((t) => [t, FLAG_WORDING[t].label]),
) as Record<FlagType, string>

export const FLAG_TYPE_SHORT_LABELS = Object.fromEntries(
  FLAG_TYPE_ORDER.map((t) => [t, FLAG_WORDING[t].short]),
) as Record<FlagType, string>

// What the operator named their own detections, keyed by the definition id
// a flag of theirs carries as its type (engine.newDefinitionID: 32 lowercase
// hex characters; flagPalette.ts keys its register the same way). A
// register rather than a parameter on labelFor, for the reason
// flagPalette's customFamilies is one: a dozen call sites have a flag and
// nothing else. Reactive (createSubscriber), so a Docket already on screen
// re-reads it when the definitions arrive. `labelsLoaded` stays false until
// the first rememberCustomLabels, so that before the list has been read a
// custom flag is not yet known to be deleted.
let customLabels = new Map<string, string>()
let labelsLoaded = false
// Ids asked about again and not yet answered: not known to be deleted, so
// they read "Custom detection" like everything before the first load.
let pendingLabels = new Set<string>()
let notifyLabels: (() => void) | undefined
const watchLabels = createSubscriber((update) => {
  notifyLabels = update
  return () => {
    notifyLabels = undefined
  }
})

const DEFINITION_ID = /^[0-9a-f]{32}$/

// rememberCustomLabels replaces the register wholesale from the definitions
// list, so a detection that was deleted or renamed to nothing stops
// answering with its old name. Blank and missing names are not entered.
export function rememberCustomLabels(byType: Record<string, string | undefined>): void {
  const next = new Map<string, string>()
  for (const [type, name] of Object.entries(byType)) {
    if (name) next.set(type, name)
  }
  customLabels = next
  labelsLoaded = true
  pendingLabels = new Set()
  notifyLabels?.()
}

// forgetCustomLabels drops everything the register holds, back to "not
// loaded": a sign-out must leave none of the previous person's names.
export function forgetCustomLabels(): void {
  customLabels = new Map()
  labelsLoaded = false
  pendingLabels = new Set()
  notifyLabels?.()
}

// unregisteredCustomIds picks out of `types` the definition-id-shaped ones the
// register lacks, once the definitions have loaded at all (before that,
// everything is unknown and the first load is already due). Built-in types
// never match.
export function unregisteredCustomIds(types: Iterable<string>): string[] {
  if (!labelsLoaded) return []
  const out = new Set<string>()
  for (const t of types) if (DEFINITION_ID.test(t) && !customLabels.has(t)) out.add(t)
  return [...out]
}

// markLabelsPending records that these ids are being looked up again; they
// read "Custom detection" until the next rememberCustomLabels answers.
export function markLabelsPending(ids: Iterable<string>): void {
  for (const id of ids) pendingLabels.add(id)
  notifyLabels?.()
}

export function isBuiltInFlagType(type: string): boolean {
  return Object.hasOwn(FLAG_WORDING, type)
}

// The words a flag's type is spelled in where the record's label is too long
// (the Fall's captions and chips): a built-in type from its key, a custom
// detection by its name via labelFor (#1799).
export function flagTypeWords(type: string): string {
  return isBuiltInFlagType(type) ? type.replace(/_/g, ' ') : labelFor(type as FlagType)
}

// The one label lookup. A built-in type reads from the wording record and
// nothing in the register can change it. A custom detection's flag carries
// its definition id as its type, which reads as the detection's name; one
// whose definition is not in the register reads "Deleted detection", or
// "Custom detection" until the definitions have loaded at all. Any other
// type the record does not hold comes back unchanged.
export function labelFor(type: FlagType): string {
  if (Object.hasOwn(FLAG_WORDING, type)) return FLAG_WORDING[type].label
  watchLabels()
  const name = customLabels.get(type)
  if (name) return name
  if (DEFINITION_ID.test(type)) return labelsLoaded && !pendingLabels.has(type) ? 'Deleted detection' : 'Custom detection'
  return type
}

/** One traffic action, as a rate per minute across the hour. */
interface RateSeries {
  key: Action
  label: string
  ink: ChartInk
  /** One value per axis minute, oldest first. */
  values: number[]
  /** The brink minute's value -- what the gutter prints as "now". */
  now: number
  /** The hour's total, which is what the Table and ledger add up. */
  total: number
  /** The declared, per-series scale: the hour's peak, floored. */
  scale: number
}

/** One flag type, as discrete episodes raised per minute. */
interface EpisodeSeries {
  key: FlagType
  label: string
  short: string
  values: number[]
  total: number
  /** False for a type that raised nothing this hour: a labelled hairline. */
  spoke: boolean
}

/**
 * One axis minute's top talker and top port (#644 round 21's table
 * columns), read from GET /api/stats/tops. complete is false whenever
 * that minute is unknown -- not yet fetched, or the server itself
 * couldn't answer for it because the ring buffer no longer holds every
 * event from that minute (see internal/store/ring.go's HourTop). Either
 * way the table shows an honest em dash, never a number that might be
 * short.
 */
interface MinuteTop {
  talker?: string
  port?: string
  complete: boolean
}

export interface MetricsHour {
  /** Minute-aligned ISO times, oldest first. Empty before first data. */
  axis: string[]
  traffic: RateSeries[]
  /** Spoke first, then silent; registry order within each half. */
  flags: EpisodeSeries[]
  /** Episodes raised in each axis minute, all types summed. */
  episodesPerMinute: number[]
  /** One entry per axis minute -- see MinuteTop. */
  tops: MinuteTop[]
  eventsInHour: number
  episodesInHour: number
  typesThatSpoke: number
  /** The newest minute on the axis -- the brink. Null when empty. */
  brink: string | null
}

const MINUTE_MS = 60_000

function minuteKey(iso: string): number | null {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  return Math.floor(t / MINUTE_MS)
}

/**
 * The shared time axis both payloads are read against.
 *
 * The two series arrive from different endpoints on different refresh
 * cadences, so their bucket lists are not guaranteed to be the same
 * length or to start at the same minute. The record's "flags share the
 * traffic coordinate space" only holds if one axis is derived from both
 * and every series is then mapped onto it -- otherwise a flag tick at
 * 13:52 would not sit under the traffic burst at 13:52, which is the
 * whole reason the two are on one surface.
 *
 * Times are normalised to the minute rather than compared as strings:
 * two endpoints can spell the same minute differently, and a mismatch
 * would silently split one minute into two columns.
 */
export function buildAxis(traffic: TimeBucket[], flags: FlagTimeBucket[]): string[] {
  const keys = new Set<number>()
  for (const b of traffic) {
    const k = minuteKey(b.time)
    if (k !== null) keys.add(k)
  }
  for (const b of flags) {
    const k = minuteKey(b.time)
    if (k !== null) keys.add(k)
  }
  return [...keys].sort((a, b) => a - b).map((k) => new Date(k * MINUTE_MS).toISOString())
}

/** The declared scale for a series: its own hour peak, floored. */
export function scaleFor(values: number[]): number {
  return Math.max(SCALE_FLOOR, ...values, 0)
}

/** The axis position of a minute, or -1 if that minute has aged off. */
export function minuteIndexOf(axis: string[], iso: string | null): number {
  if (!iso) return -1
  const want = minuteKey(iso)
  if (want === null) return -1
  return axis.findIndex((t) => minuteKey(t) === want)
}

/**
 * True where a minute ended before this process began counting (#1169).
 *
 * Those minutes are on the axis with every count at zero, which reads as
 * "nothing happened" when what it means is "nobody was watching" -- the
 * same distinction Top port and Top talker already draw by printing an
 * em dash for a minute they cannot answer for.
 *
 * Strictly earlier minutes only: the minute `liveSince` falls inside
 * holds real, if partial, counts, and a figure that undercounts is still
 * a figure. Unknown `liveSince` (an older server, a fixture) means no
 * minute is claimed to predate anything -- the same "never guess a
 * provenance" rule lib/provenance.ts states for its own sentence.
 */
export function beforeCounting(minuteIso: string, liveSince: string | null | undefined): boolean {
  if (!liveSince) return false
  const start = minuteKey(liveSince)
  const minute = minuteKey(minuteIso)
  if (start === null || minute === null) return false
  return minute < start
}

export function buildHour(traffic: TimeBucket[], flags: FlagTimeBucket[], tops: HourTopBucket[] = []): MetricsHour {
  const axis = buildAxis(traffic, flags)
  const slot = new Map<number, number>()
  axis.forEach((t, i) => {
    const k = minuteKey(t)
    if (k !== null) slot.set(k, i)
  })

  const zeros = () => new Array<number>(axis.length).fill(0)

  const byAction = new Map<Action, number[]>()
  for (const action of METRIC_ACTION_ORDER) byAction.set(action, zeros())
  for (const bucket of traffic) {
    const k = minuteKey(bucket.time)
    const i = k === null ? undefined : slot.get(k)
    if (i === undefined) continue
    for (const action of METRIC_ACTION_ORDER) {
      const v = bucket.byAction[action] ?? 0
      byAction.get(action)![i] += v
    }
  }

  const byType = new Map<FlagType, number[]>()
  for (const type of FLAG_TYPE_ORDER) byType.set(type, zeros())
  for (const bucket of flags) {
    const k = minuteKey(bucket.time)
    const i = k === null ? undefined : slot.get(k)
    if (i === undefined) continue
    for (const type of FLAG_TYPE_ORDER) {
      const v = bucket.byType[type] ?? 0
      byType.get(type)![i] += v
    }
  }

  const trafficSeries: RateSeries[] = METRIC_ACTION_ORDER.map((key) => {
    const values = byAction.get(key)!
    return {
      key,
      label: ACTION_LABELS[key],
      ink: inkFor(key),
      values,
      now: values.length > 0 ? values[values.length - 1] : 0,
      total: values.reduce((a, b) => a + b, 0),
      scale: scaleFor(values),
    }
  })

  const flagSeries: EpisodeSeries[] = FLAG_TYPE_ORDER.map((key) => {
    const values = byType.get(key)!
    const total = values.reduce((a, b) => a + b, 0)
    return {
      key,
      label: FLAG_TYPE_LABELS[key],
      short: FLAG_TYPE_SHORT_LABELS[key],
      values,
      total,
      spoke: total > 0,
    }
  })
  // "Live rows sort to the paper's top with their ticks; silent rows
  // sink, dimmed": a stable partition, not a sort by count -- the eye
  // meets news first, and the registry order is still readable inside
  // each half.
  const ordered = [...flagSeries.filter((s) => s.spoke), ...flagSeries.filter((s) => !s.spoke)]

  const episodesPerMinute = zeros()
  for (const s of flagSeries) s.values.forEach((v, i) => (episodesPerMinute[i] += v))

  // Unmatched by default -- a minute GET /api/stats/tops hasn't answered
  // for yet (not fetched, or aged off the tops payload's own axis) reads
  // as unknown, the same honest blank a server-reported incomplete
  // minute gets. Never left undefined: every axis minute gets an entry,
  // matching every other per-minute array this hour carries.
  const topsSeries: MinuteTop[] = axis.map(() => ({ complete: false }))
  for (const bucket of tops) {
    const k = minuteKey(bucket.time)
    const i = k === null ? undefined : slot.get(k)
    if (i === undefined) continue
    topsSeries[i] = { talker: bucket.talker, port: bucket.port, complete: bucket.complete }
  }

  return {
    axis,
    traffic: trafficSeries,
    flags: ordered,
    episodesPerMinute,
    tops: topsSeries,
    eventsInHour: trafficSeries.reduce((a, s) => a + s.total, 0),
    episodesInHour: flagSeries.reduce((a, s) => a + s.total, 0),
    typesThatSpoke: flagSeries.filter((s) => s.spoke).length,
    brink: axis.length > 0 ? axis[axis.length - 1] : null,
  }
}

/**
 * Every figure for one minute, in one object -- the record's "the
 * cursor reads a whole minute at once across every series". One
 * function so the drum's gutter readings, the register's cross-section
 * and the keyboard announcement can never disagree about what a minute
 * contained.
 */
export interface MinuteReading {
  time: string
  traffic: { key: Action; label: string; ink: ChartInk; value: number }[]
  episodes: { key: FlagType; label: string; value: number }[]
  episodeTotal: number
}

export function readMinute(hour: MetricsHour, index: number): MinuteReading | null {
  if (index < 0 || index >= hour.axis.length) return null
  return {
    time: hour.axis[index],
    traffic: hour.traffic.map((s) => ({ key: s.key, label: s.label, ink: s.ink, value: s.values[index] })),
    episodes: hour.flags
      .filter((s) => s.values[index] > 0)
      .map((s) => ({ key: s.key, label: s.label, value: s.values[index] })),
    episodeTotal: hour.episodesPerMinute[index] ?? 0,
  }
}

/**
 * #1749: one value per axis minute, oldest first, for the two inks every seismograph draws: traffic is every event of
 * the minute (all seven actions, the page's "traffic"), refused the drop and reject part of it. Both drawings read
 * these, so the app's drum and a theme's chart cannot disagree about a minute.
 */
export function perMinuteTotals(hour: MetricsHour): { traffic: number[]; refused: number[] } {
  const n = hour.axis.length
  const traffic = new Array<number>(n).fill(0)
  const refused = new Array<number>(n).fill(0)
  for (const s of hour.traffic) {
    for (let i = 0; i < n; i++) {
      const v = s.values[i] ?? 0
      traffic[i] += v
      if (s.ink === 'refused') refused[i] += v
    }
  }
  return { traffic, refused }
}

/** #1749: the hour's highest minute (the earliest, on a tie); null for no minutes or a flat zero hour. */
export function peakOf(values: number[]): { index: number; value: number } | null {
  let best = -1
  for (let i = 0; i < values.length; i++) if (best < 0 || values[i] > values[best]) best = i
  if (best < 0 || !(values[best] > 0)) return null
  return { index: best, value: values[best] }
}
