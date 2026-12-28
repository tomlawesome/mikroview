// SPDX-License-Identifier: AGPL-3.0-only
//
// The fall's model (#1697 step 12a): the span, the window fetch, the bands,
// carriers, buckets and flag marks derived from it, the paging, and the
// sentences a screen reader hears. Moved out of components/Fall.svelte as it
// stood; the component keeps its own drawing and geometry and reads this.
// Call createFallModel() during component initialisation: it owns effects.
import { authState } from './auth.svelte'
import { appState } from './state.svelte'
import { fallState, boundaryMatcher, brokenWatchesByKey, laneColors, type FallBoundary } from './fall.svelte'
import { flagsState } from './flags.svelte'
import { fetchEventsWindow } from './api'
import { isCancelledFetch } from './cancelled'
import { formatHM, formatRelative } from './format'
import { lookupPort } from './commonPorts'
import { nightlySummary } from './watchWindow'
import type { ClientEvent, WatchlistEntry } from './types'

// Bucket counts scale with the span so a ~64s knock still reads as
// distinct dashes: 60 buckets at 15m is 15s/bucket. `railStep` is the
// time-rail gridline interval, in minutes.
export const SPANS = [
  { id: '15m', label: '15 m', ms: 15 * 60 * 1000, buckets: 60, railStep: 3 },
  { id: '1h', label: '1 h', ms: 60 * 60 * 1000, buckets: 60, railStep: 15 },
  {
    id: '24h',
    label: '24 h',
    ms: 24 * 60 * 60 * 1000,
    buckets: 72,
    railStep: 360,
  },
  {
    id: '14d',
    label: '14 d',
    ms: 14 * 24 * 60 * 60 * 1000,
    buckets: 56,
    railStep: 4320,
  },
] as const
export type SpanId = (typeof SPANS)[number]['id']

const POLL_MS = 5000
// The review's cap: the 8 most recently active carriers per band render
// as individual marks; the rest fold into "+n quieter".
const MAX_CARRIERS = 8

// The fall's own event budget, and the number the window-cap chip
// states. Named rather than written into the fetch below so the chip
// can never claim a different figure from the one actually asked for.
export const WINDOW_LIMIT = 5000

export const DASH_W = 2.4 // a carrier dash's width — thin, never a fill
const HIT_W = 14 // a carrier's invisible click/focus target width

// ── Band sizing policy (#722): an ideal width, elastic within limits,
// and pages beyond them ─────────────────────────────────────────────
// Before this, the rig gave every band a fixed 160-unit slot but drew
// its svg at `width: 100%` -- so the viewBox (which grows with the
// band count) always got rescaled to fit the same pixel width, which
// is exactly "divide the available width by however many there are"
// in disguise. At 16 boundaries the titles overlapped outright
// (#709's seeding took the fall from 3 bands to 16). The fix below
// gives the svg an intrinsic pixel size (see `rig`'s `width`/`height`
// attributes in the template) so a band's width is chosen on purpose,
// never a side effect of how many neighbours it has.
//
// Read off round 30's own mockup (docs/design/concepts/round-30/
// shots/fall.png; markup the-whole.html section #s2), which draws the
// comfortable case: nine bands across the frame. That mockup's own rig
// is a 1400×560 viewBox rendered into a 1600px-wide frame (scale
// 1600/1400 = 8/7); its nine band headers sit on a 150-unit pitch --
// compare consecutive `.bh-name` label x's: 120, 270, 420, … 1320,
// each 150 apart. Scaled to the real frame that pitch is the
// "comfortable" figure below.
export const IDEAL_PITCH = 171 // 150 × 8/7 ≈ 171.4 -- the mockup's own 9-band pitch at 1600px wide
// Too few to fill the frame: bands may stretch past the ideal, but
// capped so two (or one) boundaries never draw two comically wide
// columns (owner's own wording). The mockup has no few-boundary scene
// to measure, so this is chosen rather than read: roughly double the
// ideal, wide enough to look deliberate without reading as a poster.
export const MAX_PITCH = 340
// Slightly too many: shrink by "a very small amount" (owner) before
// giving up and paginating -- about 88% of the ideal, enough give to
// fit a couple more boundaries onto one page without the scene
// reading cramped. Below this floor the policy stops shrinking and
// pages instead.
export const MIN_PITCH = 150
export const GUTTER = 10 // the shipped rig's own band-to-band gutter -- unchanged, not part of this issue

// the render pass has counted this page's bands and settled on a real
// pitch; imprecision here only affects a hit-target's width slightly,
// never anything drawn.
const NOMINAL_BAND_W = IDEAL_PITCH - GUTTER

export type Lane = 'accept' | 'drop' | 'nat' | 'other'

function laneOf(action: string): Lane {
  if (action === 'accept') return 'accept'
  if (action === 'drop' || action === 'reject') return 'drop'
  if (action === 'natted') return 'nat'
  return 'other'
}

export function portOf(e: ClientEvent): number {
  if (typeof e.dstPort === 'number' && e.dstPort > 0) return e.dstPort
  if (typeof e.srcPort === 'number' && e.srcPort > 0) return e.srcPort
  return 0
}

/** The key of the band that gathers the lines no pushed boundary matches. */
export const UNMATCHED_KEY = '__unmatched__'

/** The band a line is drawn in: the boundary that matches it, or the unmatched band. */
export function lineKeyFor(boundaries: FallBoundary[]): (line: ClientEvent) => string {
  const matcher = boundaryMatcher(boundaries)
  return (line) => matcher.keyFor(line) || UNMATCHED_KEY
}

/** A ribbon's key: its band and its port. */
export const ribbonKey = (bandKey: string, port: number) => `${bandKey}|${port}`

/**
 * #1697 step 12d: the lines on each ribbon (a band and a port), oldest first, ties by id, only those whose time lies in
 * [from, to]. "Line n of N" counts n from the oldest, so the newest is N. The rig and the scene count with the same
 * list, so the status and the panel's heading agree.
 */
function linesByRibbon(
  events: ClientEvent[],
  keyOf: (line: ClientEvent) => string,
  from: number,
  to: number,
): Map<string, ClientEvent[]> {
  const out = new Map<string, ClientEvent[]>()
  for (const e of events) {
    const t = new Date(e.time).getTime()
    if (!(t >= from && t <= to)) continue
    const k = ribbonKey(keyOf(e), portOf(e))
    let list = out.get(k)
    if (!list) out.set(k, (list = []))
    list.push(e)
  }
  const at = (e: ClientEvent) => new Date(e.time).getTime()
  for (const list of out.values()) list.sort((a, b) => at(a) - at(b) || a.id - b.id)
  return out
}

/**
 * Where the window's lines really start: its start, or, when it is full (WINDOW_LIMIT), its oldest line. The ribbons
 * are drawn from here.
 */
export function windowCoverStart(events: ClientEvent[], windowStart: number, windowEnd: number): number {
  if (events.length < WINDOW_LIMIT) return windowStart
  let edge = windowEnd
  for (const e of events) {
    const t = new Date(e.time).getTime()
    if (t < edge) edge = t
  }
  return edge
}

/** The lines on each ribbon over the time the window covers: the one range the rig and the scene's panel count in. */
export function windowLinesByRibbon(
  events: ClientEvent[],
  keyOf: (line: ClientEvent) => string,
  windowStart: number,
  windowEnd: number,
): Map<string, ClientEvent[]> {
  const from = Math.max(windowStart, windowCoverStart(events, windowStart, windowEnd))
  return linesByRibbon(events, keyOf, from, windowEnd)
}

export function portLabel(port: number): string {
  if (port === 0) return 'no port'
  const known = lookupPort(port)?.[0]?.name
  return known ? `:${port} ${known}` : `:${port}`
}

export interface Bucket {
  accept: number
  drop: number
  nat: number
  other: number
  total: number
}

export function emptyBucket(): Bucket {
  return { accept: 0, drop: 0, nat: 0, other: 0, total: 0 }
}

export function dominantLane(b: Bucket): Lane {
  let best: Lane = 'other'
  let bestN = -1
  for (const lane of ['accept', 'drop', 'nat', 'other'] as const) {
    if (b[lane] > bestN) {
      best = lane
      bestN = b[lane]
    }
  }
  return best
}

export interface Carrier {
  port: number
  buckets: Bucket[] // index 0 = most recent
  total: number
  mostRecentActive: number
  maxBucketTotal: number
  activeBuckets: number
  lane: Lane // the carrier's dominant lane over the whole window
  x: number // 0-100 within the band -- "position = port"
  hitW: number // click target width, shrunk where carriers crowd
}

export interface FlagMark {
  idx: number
  type: string
  hm: string
  n: number // how many flags this mark stands for, clustered
}

export interface BandView extends FallBoundary {
  carriers: Carrier[]
  quieterCount: number
  total: number
  nowMax: number // busiest carrier's current-instant rate, for spectrum scaling
  maxBucket: number // busiest single bucket on the band, for dash scaling
  dropShare: number // 0-1 over the window, for the red ramp wash
  deepestActive: number // deepest bucket with traffic -- below it the band is black
  flagMarks: FlagMark[]
  // #806: enabled, scoped watchlist entries whose ring broke on this
  // exact boundary -- empty on every band until an entry both names
  // this boundary and its ring actually breaks.
  brokenWatches: WatchlistEntry[]
  // #1196: only ever true on the unmatched lane, and only when its
  // traffic is there because of the interfaces rather than because
  // nothing in its chain was pushed at all.
  interfaceMiss: boolean
}

// portX maps carriers onto [10, 90] linearly by port number.
function assignX(all: { port: number }[]): number[] {
  if (all.length === 0) return []
  if (all.length === 1) return [50]
  const ports = all.map((c) => c.port)
  const lo = Math.min(...ports)
  const hi = Math.max(...ports)
  if (lo === hi) return all.map(() => 50)
  return ports.map((p) => 10 + ((p - lo) / (hi - lo)) * 80)
}

function laneTotals(bl: Bucket[]): Bucket {
  const t = emptyBucket()
  for (const b of bl) {
    t.accept += b.accept
    t.drop += b.drop
    t.nat += b.nat
    t.other += b.other
    t.total += b.total
  }
  return t
}

// #806: names the watch and the break, the same "no invented
// specifics" discipline Watchlist.svelte's own watchStory() follows --
// the since clause is dropped rather than guessed when the record
// carries none, and the nightly count comes from nightlySummary's own
// real tally rather than a made-up streak.
function watchBrokenSummary(e: WatchlistEntry): string {
  const since = e.ring?.since ? ` since ${formatRelative(e.ring.since, appState.now)}` : ''
  const nights = nightlySummary(e.nights)
  return `watch broken -- ${e.name || 'unnamed watch'}: nothing has matched inside its window${since}${nights ? ` (${nights})` : ''}`
}

// #1164: the same sentence the band head's aria description carries,
// so the caption explains itself to a sighted reader too rather than
// only to a screen reader.
const UNMATCHED_EXPLANATION = 'events whose boundary is not in a pushed rule table yet'
// #1196: the narrower reason, when there is one. "Not in a pushed
// table" is true of both cases but only explains the first; an
// operator who can see their own forward rules right there needs to
// be told it is the interfaces that missed, not the chain.
const UNMATCHED_INTERFACE_EXPLANATION =
  'their chain is in a pushed table, but no rule there names these interfaces'

export function unmatchedExplanation(b: BandView): string {
  return b.interfaceMiss ? UNMATCHED_INTERFACE_EXPLANATION : UNMATCHED_EXPLANATION
}

export function bandHeadSummary(b: BandView): string {
  const parts: string[] = [b.label]
  if (b.key === '__unmatched__') parts.push(unmatchedExplanation(b))
  else if (b.coverage === 'dark') parts.push('dark -- blank because nothing is logged, not because nothing is sent')
  else if (b.coverage === 'unknown') parts.push('coverage unknown -- no router has pushed its rule table yet')
  else if (b.brokenWatches.length > 0) parts.push(watchBrokenSummary(b.brokenWatches[0]))
  if (b.total === 0) parts.push('no traffic in this window')
  else parts.push(`${b.total} events this window`)
  parts.push('activate to open in Stream, filtered to this boundary')
  return parts.join('. ')
}

export function carrierSummary(c: Carrier): string {
  const now = c.buckets[0]
  const state =
    now.total > 0 ? `${now.accept} accepted, ${now.drop} dropped, ${now.nat} nat right now` : 'quiet right now'
  return `carrier ${portLabel(c.port)}, ${c.total} events this window, ${state}. Activate to open in Stream, filtered to this boundary and port.`
}

// The "+n quieter" button's sentence (#801), moved here with the fall.rig
// layer (#1697 step 12b) so every rig reads it from the model.
export function quieterSummary(b: BandView): string {
  return `${b.quieterCount} quieter port${b.quieterCount === 1 ? '' : 's'} on ${b.label}, folded out of the individual carriers above. Activate to open the whole boundary in Stream.`
}

export interface FallModelOptions {
  // How many bands the rig drawing the fall can show at once (#1697 step
  // 12b): the fall.rig layer says, the model pages by it.
  capacity: () => number
  // #1825: the line a rig has chosen. Its port keeps a place among its
  // boundary's shown ports while the line is in the window.
  chosen?: () => ClientEvent | null
}

export function createFallModel(opts: FallModelOptions) {
  let span = $state<SpanId>('15m')
  let windowEvents = $state<ClientEvent[]>([])
  let windowHasMore = $state(false)
  let windowLoading = $state(true)
  let windowError = $state<string | null>(null)
  let windowStart = $state(0)
  let windowEnd = $state(0)

  const spanDef = $derived(SPANS.find((s) => s.id === span)!)
  const spanMs = $derived(spanDef.ms)
  const buckets = $derived(spanDef.buckets)

  // True once the effect below has been torn down -- the span changed,
  // or the fall was left. A request still in flight then has nowhere to
  // land, so #1298's shared reading of a cut-off fetch applies to it:
  // whatever it rejects with is a cancellation, not a failure worth
  // putting on screen. A failure while the poll is still running is
  // untouched and still draws the window's own message.
  let windowPollStopped = false

  // #1345 R4B-F2: two window polls can be in flight at once (a span
  // change, or one tick answering slower than POLL_MS), and nothing
  // makes them answer in the order they were sent -- EngineRoom's #1275
  // overtaken() problem. Same answer: each poll remembers its place in
  // line and stands down, failure path included, if a later one has
  // already been answered. A counter rather than EngineRoom's clock, so
  // two polls issued in the same millisecond (a span click right after
  // a tick) still order.
  let windowIssued = 0
  let windowAnswered = 0

  async function loadWindow() {
    const seq = ++windowIssued
    const end = Date.now()
    const start = end - spanMs
    // Flags come from the shared flagsState store (App.svelte already
    // refreshes it every 5s) rather than a second fetchFlags() here --
    // Fall used to poll flags on its own tick too, doubling the request.
    try {
      const res = await fetchEventsWindow({
        since: new Date(start).toISOString(),
        limit: WINDOW_LIMIT,
      })
      if (seq < windowAnswered) return
      windowAnswered = seq
      const receivedAt = Date.now()
      windowEvents = res.events.map((e) => ({ ...e, receivedAt }))
      windowHasMore = res.hasMore
      windowError = null
    } catch (e) {
      if (seq < windowAnswered) return
      if (!isCancelledFetch(e, windowPollStopped)) {
        windowError = e instanceof Error ? e.message : String(e)
      }
    }
    windowStart = start
    windowEnd = end
    windowLoading = false
  }

  $effect(() => {
    // Polled, not fetched once: which boundaries exist can change while
    // the fall is open (a router pushes a fresh rule table).
    if (authState.sessionEnded) return // #1610
    fallState.refresh()
    const id = setInterval(() => fallState.refresh(), POLL_MS)
    return () => clearInterval(id)
  })

  $effect(() => {
    // Re-run whenever `span` (and so bucket count) changes, and every
    // POLL_MS besides -- a poll-and-rebucket over a bounded server
    // query, never one computation per arriving event.
    void span
    if (authState.sessionEnded) return // #1610
    windowLoading = true
    windowPollStopped = false
    loadWindow()
    const id = setInterval(loadWindow, POLL_MS)
    return () => {
      windowPollStopped = true
      clearInterval(id)
    }
  })

  // bands buckets every event in the current window, once, into
  // buckets-per-(boundary, port) slices -- O(events + pairs * buckets),
  // never one DOM node per event.
  const bandsData = $derived.by((): BandView[] => {
    const boundaries = fallState.boundaries
    const bucketCount = buckets
    type PortMap = Map<number, Bucket[]>
    const portsByKey = new Map<string, PortMap>()
    const totalByKey = new Map<string, number>()
    const span2 = Math.max(windowEnd - windowStart, 1)
    const mkBuckets = () => Array.from({ length: bucketCount }, emptyBucket)

    for (const b of boundaries) portsByKey.set(b.key, new Map())
    let unmatchedPorts: PortMap | null = null
    let unmatchedTotal = 0
    // #1196: true once some event in the unmatched lane is there for the
    // narrower reason -- its chain IS in a pushed table, and no rule in
    // that chain names the interfaces it came through. The lane says
    // which of the two it is rather than one sentence for both.
    let unmatchedInterfaceMiss = false
    const ipToKey = new Map<string, string>()

    // #1196: a blank interface on the rule side is a wildcard, most
    // specific match wins, a unique log-prefix slug outranks both. Built
    // once per pass, not per event.
    const matcher = boundaryMatcher(boundaries)

    const chosenId = opts.chosen?.()?.id
    let chosenPorts: PortMap | null = null
    let chosenPort = 0

    for (const e of windowEvents) {
      const t = new Date(e.time).getTime()
      if (Number.isNaN(t)) continue
      const key = matcher.keyFor(e)
      const isUnmatched = key === ''
      let ports: PortMap
      if (isUnmatched) {
        if (!unmatchedPorts) unmatchedPorts = new Map()
        ports = unmatchedPorts
        if (matcher.chainIsPushed(e.chain)) unmatchedInterfaceMiss = true
      } else {
        ports = portsByKey.get(key)!
      }
      // The flag join: a flag names only its target IP, so a flag is
      // placed on the band its target actually appeared on this window
      // -- an honest join, never a guess. First sighting wins.
      if (!isUnmatched) {
        if (e.srcIp && !ipToKey.has(e.srcIp)) ipToKey.set(e.srcIp, key)
        if (e.dstIp && !ipToKey.has(e.dstIp)) ipToKey.set(e.dstIp, key)
      }
      // Newest at the top: bucket 0 is the most recent slice.
      const age = windowEnd - t
      let idx = Math.floor((age / span2) * bucketCount)
      if (idx < 0) idx = 0
      if (idx >= bucketCount) idx = bucketCount - 1

      const port = portOf(e)
      if (chosenId !== undefined && e.id === chosenId) {
        chosenPorts = ports
        chosenPort = port
      }
      let list = ports.get(port)
      if (!list) {
        list = mkBuckets()
        ports.set(port, list)
      }
      const lane = laneOf(e.action)
      list[idx][lane]++
      list[idx].total++

      if (isUnmatched) unmatchedTotal++
      else totalByKey.set(key, (totalByKey.get(key) ?? 0) + 1)
    }

    function carriersFor(ports: PortMap): {
      carriers: Carrier[]
      quieterCount: number
    } {
      const all: Omit<Carrier, 'x' | 'hitW'>[] = []
      for (const [port, bucketList] of ports) {
        let total = 0
        let mostRecentActive: number = bucketCount
        let maxBucketTotal = 0
        let activeBuckets = 0
        for (let i = 0; i < bucketList.length; i++) {
          total += bucketList[i].total
          if (bucketList[i].total > 0) {
            activeBuckets++
            if (mostRecentActive === bucketCount) mostRecentActive = i
          }
          maxBucketTotal = Math.max(maxBucketTotal, bucketList[i].total)
        }
        all.push({
          port,
          buckets: bucketList,
          total,
          mostRecentActive,
          maxBucketTotal,
          activeBuckets,
          lane: dominantLane(laneTotals(bucketList)),
        })
      }
      all.sort((a, b) => a.mostRecentActive - b.mostRecentActive || b.total - a.total)
      const shown = all.slice(0, MAX_CARRIERS)
      // #1825: a chosen port ranked lower takes the last place
      if (ports === chosenPorts && !shown.some((c) => c.port === chosenPort)) {
        const mine = all.find((c) => c.port === chosenPort)
        if (mine) shown[MAX_CARRIERS - 1] = mine
      }
      const xs = assignX(shown)
      const withX: Carrier[] = shown.map((c, i) => {
        let nearest = Infinity
        for (let j = 0; j < xs.length; j++) if (j !== i) nearest = Math.min(nearest, Math.abs(xs[j] - xs[i]))
        // 0-100 band space → band units happens at render; keep the
        // target no wider than the gap to its neighbour so an overlapped
        // target never steals its neighbour's clicks.
        const hitW = Math.max(DASH_W + 1, Math.min(HIT_W, (nearest / 100) * NOMINAL_BAND_W))
        return { ...c, x: xs[i], hitW }
      })
      return {
        carriers: withX,
        quieterCount: Math.max(0, all.length - MAX_CARRIERS),
      }
    }

    // Flags at their moment: every uncleared flag whose target IP
    // appeared on a band this window, bucketed by when it FIRED
    // (firstSeen) -- "flag at its moment", not at its latest repeat.
    // Flags of one type landing within a couple of buckets of each
    // other on the same band cluster into one mark carrying a count,
    // so a storm of near-simultaneous flags never prints as a stack of
    // colliding rings and labels.
    const flagsByKey = new Map<string, FlagMark[]>()
    for (const f of flagsState.list) {
      if (f.cleared) continue
      const key = ipToKey.get(f.target)
      if (!key) continue
      const t = new Date(f.firstSeen).getTime()
      if (Number.isNaN(t) || t < windowStart || t > windowEnd) continue
      let idx = Math.floor(((windowEnd - t) / span2) * bucketCount)
      if (idx < 0) idx = 0
      if (idx >= bucketCount) idx = bucketCount - 1
      const list = flagsByKey.get(key) ?? []
      const near = list.find((m) => m.type === f.type && Math.abs(m.idx - idx) <= 2)
      if (near) {
        near.n++
        if (idx < near.idx) {
          near.idx = idx
          near.hm = formatHM(f.firstSeen)
        }
      } else {
        list.push({ idx, type: f.type, hm: formatHM(f.firstSeen), n: 1 })
      }
      flagsByKey.set(key, list)
    }

    // #806: the fall's own join of watchlist entries by the boundary
    // they name, computed once per bandsData pass alongside flagsByKey.
    const brokenByKey = brokenWatchesByKey(fallState.entries)

    function toView(b: FallBoundary, ports: PortMap, total: number): BandView {
      const { carriers, quieterCount } = carriersFor(ports)
      const nowMax = Math.max(1, ...carriers.map((c) => c.buckets[0]?.total ?? 0))
      const maxBucket = Math.max(1, ...carriers.map((c) => c.maxBucketTotal))
      let drops = 0
      let tot = 0
      let deepestActive = 0
      for (const [, bl] of ports)
        for (let i = 0; i < bl.length; i++) {
          drops += bl[i].drop
          tot += bl[i].total
          if (bl[i].total > 0 && i > deepestActive) deepestActive = i
        }
      return {
        ...b,
        carriers,
        quieterCount,
        total,
        nowMax,
        maxBucket,
        dropShare: tot > 0 ? drops / tot : 0,
        deepestActive,
        flagMarks: flagsByKey.get(b.key) ?? [],
        brokenWatches: brokenByKey.get(b.key) ?? [],
        interfaceMiss: false,
      }
    }

    const known = boundaries.map((b) => toView(b, portsByKey.get(b.key)!, totalByKey.get(b.key) ?? 0))
    if (unmatchedPorts)
      known.push({
        ...toView(
          {
            key: '__unmatched__',
            chain: '',
            inInterface: '',
            outInterface: '',
            srcAddressList: '',
            slugs: [],
            label: 'other traffic',
            coverage: 'unknown',
            epithet: '',
          },
          unmatchedPorts,
          unmatchedTotal,
        ),
        interfaceMiss: unmatchedInterfaceMiss,
      })
    return known
  })

  const allBands = $derived(bandsData)
  const darkBands = $derived(allBands.filter((b) => b.coverage === 'dark'))
  // #1255: the unmatched lane's own attention chip. bandsData only ever
  // pushes the '__unmatched__' band once some event actually landed
  // there, so its mere presence here already means "has traffic" -- no
  // separate total > 0 guard needed.
  const unmatchedBand = $derived(allBands.find((b) => b.key === '__unmatched__'))
  // One boundary, one colour, everywhere: shared by the rig's band-head
  // underlines and the overview strip's ticks below, the same lane map
  // the atlas overlay's zones draw from (fall.svelte.ts's laneColors) --
  // computed once here rather than separately in each consumer.
  const laneMap = $derived(laneColors(allBands))

  // The most boundaries a single window can hold: the rig's own answer
  // (the app's rig packs them as tight as its shrink floor, MIN_PITCH,
  // allows -- see FallRig.svelte's rigCapacity). Past this count the
  // fall windows instead.
  const maxPerPage = $derived(Math.max(1, Math.floor(opts.capacity()) || 1))
  const totalPages = $derived(allBands.length === 0 ? 1 : Math.max(1, Math.ceil(allBands.length / maxPerPage)))
  // Boundaries per window, spread evenly across `totalPages` (never the
  // lopsided "15 in the first window, 1 in the second" the owner ruled
  // out) -- unchanged from #722: this still decides the window's size
  // and the pitch below, only how the window's *position* moves is new
  // (see "The window" below).
  const perPage = $derived(allBands.length === 0 ? 0 : Math.ceil(allBands.length / totalPages))

  // ── The window: which contiguous slice of the estate is drawn ───────
  // #722 gave the fall a pager that flipped between whole, non-
  // overlapping pages. The owner ruled that out (2026-08-31, issue
  // #722 amendment: "We need a better way to switch between pages
  // anyway as I dont like it") for a single freely positioned window:
  // `viewStart` is the index of the first boundary currently drawn,
  // not a page number, and can sit anywhere from 0 to `maxStart` rather
  // than jumping in whole `perPage` steps. This is the one place the
  // windowing maths above had to change: `pageBands` no longer
  // partitions the estate into non-overlapping `perPage`-sized chunks
  // (which is what made the old last page lopsided when the count
  // didn't divide evenly) -- it always slices exactly `perPage`
  // boundaries starting at `viewStart`, so every reachable window is
  // the same width, never a shrunken remainder. `maxPerPage`,
  // `totalPages` and `perPage` themselves are untouched.
  const maxStart = $derived(Math.max(0, allBands.length - perPage))

  let viewStart = $state(0)
  $effect(() => {
    // Clamp when the estate shrinks (or the frame narrows, shrinking
    // maxPerPage) pulls maxStart below the current viewStart -- the
    // same job the old pager's page-clamp effect did. Never reads or
    // sets viewStart when it's already in range, so this can't loop.
    if (viewStart > 0 && viewStart > maxStart) viewStart = maxStart
  })

  const pageBands = $derived.by(() => {
    if (allBands.length === 0) return []
    return allBands.slice(viewStart, viewStart + perPage)
  })

  // The same identity join bandsData's own flagsByKey uses (a flag names
  // only its target IP; the boundary it belongs to is whichever band
  // that IP actually appeared on this window) -- kept as its own
  // derived, independent of the per-bucket pass above, so flagChips can
  // resolve a boundary label without being tied to bandsData's window
  // gating.
  const ipToBoundaryKey = $derived.by(() => {
    // The same matcher bandsData buckets with (#1196), so a flag chip
    // names the boundary its target's traffic was actually drawn on.
    const matcher = boundaryMatcher(fallState.boundaries)
    const m = new Map<string, string>()
    for (const e of windowEvents) {
      const key = matcher.keyFor(e)
      if (!key) continue
      if (e.srcIp && !m.has(e.srcIp)) m.set(e.srcIp, key)
      if (e.dstIp && !m.has(e.dstIp)) m.set(e.dstIp, key)
    }
    return m
  })

  // The attention chips: one per flag type among every currently open
  // (uncleared) flag -- deliberately independent of the visible span.
  // Round 30's own defect (#700): the build derived these from
  // flagHorizons, which only ever carries flags whose firstSeen falls
  // inside the current window AND whose target IP happened to appear in
  // that same window's events -- so a flag raised more than one span ago
  // (a `15 m` default is a common case) silently dropped off every chip,
  // even though the header's own flag count (⚑) is span-independent and
  // kept counting it. The chips are the fall's restatement of that same
  // current state, not a narrower one, so they read straight off
  // `flagsState.list` instead. The boundary label (", iot → bridge1") is still
  // window-scoped best-effort via ipToBoundaryKey above -- omitted, not
  // guessed, when the flagged IP hasn't produced a matching event in the
  // window currently loaded.
  const flagChips = $derived.by(() => {
    const byKeyLabel = new Map(fallState.boundaries.map((b) => [b.key, b.label]))
    const byType = new Map<string, { n: number; t: number; hm: string; boundaryLabel?: string }>()
    for (const f of flagsState.list) {
      if (f.cleared) continue
      const t = new Date(f.firstSeen).getTime()
      if (Number.isNaN(t)) continue
      const boundaryKey = ipToBoundaryKey.get(f.target)
      const boundaryLabel = boundaryKey ? byKeyLabel.get(boundaryKey) : undefined
      const cur = byType.get(f.type)
      if (!cur)
        byType.set(f.type, {
          n: 1,
          t,
          hm: formatHM(f.firstSeen),
          boundaryLabel,
        })
      else {
        cur.n++
        if (t > cur.t) {
          cur.t = t
          cur.hm = formatHM(f.firstSeen)
          if (boundaryLabel) cur.boundaryLabel = boundaryLabel
        }
      }
    }
    return [...byType.entries()]
      .sort((a, b) => b[1].t - a[1].t)
      .map(([type, v]) => ({
        type,
        n: v.n,
        hm: v.hm,
        boundaryLabel: v.boundaryLabel,
      }))
  })

  return {
    get span() {
      return span
    },
    set span(v: SpanId) {
      span = v
    },
    get spanDef() {
      return spanDef
    },
    get windowEvents() {
      return windowEvents
    },
    get windowHasMore() {
      return windowHasMore
    },
    get windowLoading() {
      return windowLoading
    },
    get windowError() {
      return windowError
    },
    get windowStart() {
      return windowStart
    },
    get windowEnd() {
      return windowEnd
    },
    get buckets() {
      return buckets
    },
    loadWindow,
    get allBands() {
      return allBands
    },
    get darkBands() {
      return darkBands
    },
    get unmatchedBand() {
      return unmatchedBand
    },
    get laneMap() {
      return laneMap
    },
    get maxPerPage() {
      return maxPerPage
    },
    get totalPages() {
      return totalPages
    },
    get perPage() {
      return perPage
    },
    get maxStart() {
      return maxStart
    },
    get viewStart() {
      return viewStart
    },
    set viewStart(v: number) {
      viewStart = v
    },
    get pageBands() {
      return pageBands
    },
    get flagChips() {
      return flagChips
    },
  }
}
