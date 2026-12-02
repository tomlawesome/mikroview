<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The fall (#616): the ratified hero live view, and the landing page.
  // Bounding record: issue #616's body, amended twice by Fable's
  // 2026-08-29 review on #616. Visual reference:
  // docs/design/concepts/round-3/direction-o-waterfall.html, scene 1
  // only. The rig below is that scene's own SVG — its coordinate
  // system (a 76px time rail, spectrum baseline at y=170, NOW at y=186,
  // the fall pouring y=196..760), its class vocabulary (.blab/.bsub/
  // .plab/.spec/.anno/.tlab/.darkband/.horizon) and its CSS values move
  // across from the mockup as-is; only the coordinates are computed from
  // live data instead of being hand-drawn. The band pitch that scene's
  // own SVG used (a fixed 160 units) is no longer fixed -- #722 gives it
  // a sizing policy instead, read from round 30's own mockup; see the
  // "Band sizing policy" comment below.
  // Where the record's plain vocabulary contradicts the mockup's radio
  // ambience ("no antenna"), the record wins: dark bands say "nothing is
  // logged".
  //
  // What "boundary" means here is narrower than the ratified record asks
  // for, and that gap is deliberate and disclosed rather than invented
  // silently -- see lib/fall.svelte.ts's header comment and PR #620.
  import FailureLine from './FailureLine.svelte'
  import { authState } from '../lib/auth.svelte'
  import { appState } from '../lib/state.svelte'
  import AccountMenu from './AccountMenu.svelte'
  import {
    fallState,
    boundaryMatcher,
    brokenWatchesByKey,
    laneColors,
    openBoundaryInStream as openInStream,
    type FallBoundary,
  } from '../lib/fall.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { geoipState } from '../lib/geoip.svelte'
  import { DBIP_URL } from '../lib/geo'
  import { fetchEventsWindow } from '../lib/api'
  import { isCancelledFetch } from '../lib/cancelled'
  import { formatHM, formatRelative } from '../lib/format'
  import { lookupPort } from '../lib/commonPorts'
  import { nightlySummary } from '../lib/watchWindow'
  import type { ClientEvent, WatchlistEntry } from '../lib/types'
  import ConnectionIndicator from './ConnectionIndicator.svelte'
  import AlarmCluster from './AlarmCluster.svelte'

  // Bucket counts scale with the span so a ~64s knock still reads as
  // distinct dashes: 60 buckets at 15m is 15s/bucket. `railStep` is the
  // time-rail gridline interval, in minutes.
  const SPANS = [
    { id: '15m', label: '15 m', ms: 15 * 60 * 1000, buckets: 60, railStep: 3 },
    { id: '1h', label: '1 h', ms: 60 * 60 * 1000, buckets: 60, railStep: 15 },
    { id: '24h', label: '24 h', ms: 24 * 60 * 60 * 1000, buckets: 72, railStep: 360 },
    { id: '14d', label: '14 d', ms: 14 * 24 * 60 * 60 * 1000, buckets: 56, railStep: 4320 },
  ] as const
  type SpanId = (typeof SPANS)[number]['id']

  const POLL_MS = 5000
  // The review's cap: the 8 most recently active carriers per band render
  // as individual marks; the rest fold into "+n quieter".
  const MAX_CARRIERS = 8

  // Round 36 (#801) gives two of round 30's three unmounted surfaces a
  // home, in the words the drawing itself uses
  // (docs/design/concepts/round-38/the-whole.html #s2, shots/fall.png):
  // an empty-but-logged band now states "quiet, not dark" rather than
  // drawing nothing, and a folded carrier count now prints
  // "+n quieter ▸" beneath the band's port labels. Both were live logic
  // already; only their markup was gated off.
  //
  // The third stays gated, and deliberately so. Round 36's README rules
  // the window *range* out for good -- "The range itself is already the
  // time gutter; 'newest at the top' is documentation" -- so the
  // bottom-right caption is not being remounted. What round 36 does draw
  // is the narrower fact underneath it, that the window was truncated at
  // all, and that is the window-cap chip in the fall's head below, not
  // this caption.
  const WINDOW_RANGE_CAPTION_ENABLED: boolean = false

  // DB-IP's credit (#1352): DB-IP Lite's licence asks for a link, and the
  // owner settled where it goes -- a subtle line at the foot of the fall,
  // only while DB-IP is the source in use. Once an admin sets up IPinfo
  // or MaxMind it goes; it is never in About. Gated on the live source
  // the same way the caption above is gated on its const, so nothing is
  // drawn at all rather than drawn and hidden. /api/healthz says which
  // source is live, read once and shared (lib/geoip.svelte.ts).
  const dbipCreditShown = $derived(geoipState.source === 'dbip')
  $effect(() => {
    geoipState.ensureLoaded().catch(() => {})
  })

  // The fall's own event budget, and the number the window-cap chip
  // states. Named rather than written into the fetch below so the chip
  // can never claim a different figure from the one actually asked for.
  const WINDOW_LIMIT = 5000

  // ── The mockup's own geometry, in its own units ─────────────────────
  const RAIL = 76 // left time rail width
  const SPEC_TOP = 62 // spectrum strip top
  const SPEC_BASE = 170 // spectrum baseline
  const NOW_Y = 186 // the NOW line
  const FALL_TOP = 196 // the fall's top edge
  const FALL_BOT = 760 // the fall's floor
  const PORTLAB_Y = 775 // port labels under the floor
  // The quieter count sits below the port labels, not in the fall (#801).
  // The drawing's own gap: port labels 10 units under its floor, the
  // "+n quieter ▸" a further 16 under those (the-whole.html #s2, y=558
  // and y=574 over a floor at 548). This rig's floor-to-port-label gap is
  // 15 rather than 10, so the same proportion puts it 16 lower again,
  // still clear of RIG_H below.
  const QUIETER_Y = PORTLAB_Y + 16
  const RIG_H = 800
  // ── A band's own caption sits at the head of the pour (#1204) ───────
  // Fable's ruling of 2026-09-15: every lane shares one time axis, so a
  // quiet lane cannot be shorter than a busy one without breaking the
  // reading that a mark at the same height happened at the same moment.
  // Lanes keep equal height; what moves is the caption. It used to sit
  // at y=420, two thirds of the way down, with ~400 units of black above
  // it -- an all-quiet estate then said nothing in the first screenful
  // and the eye had to go looking for the sentence. Here, just under the
  // NOW line and inside the pour's first rows, the estate states itself
  // straight away and the black below is honest empty time.
  // Both captions ride these two lines -- "quiet, not dark" on a logged
  // band that caught nothing, "blank because nothing is logged" on a
  // dark one -- so the two read as one row across the rig.
  const ANNO_HEAD_Y1 = FALL_TOP + 12
  const ANNO_HEAD_Y2 = ANNO_HEAD_Y1 + 14 // the plate's own 14-unit leading
  const DASH_W = 2.4 // a carrier dash's width — thin, never a fill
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
  const IDEAL_PITCH = 171 // 150 × 8/7 ≈ 171.4 -- the mockup's own 9-band pitch at 1600px wide
  // Too few to fill the frame: bands may stretch past the ideal, but
  // capped so two (or one) boundaries never draw two comically wide
  // columns (owner's own wording). The mockup has no few-boundary scene
  // to measure, so this is chosen rather than read: roughly double the
  // ideal, wide enough to look deliberate without reading as a poster.
  const MAX_PITCH = 340
  // Slightly too many: shrink by "a very small amount" (owner) before
  // giving up and paginating -- about 88% of the ideal, enough give to
  // fit a couple more boundaries onto one page without the scene
  // reading cramped. Below this floor the policy stops shrinking and
  // pages instead.
  const MIN_PITCH = 150
  const GUTTER = 10 // the shipped rig's own band-to-band gutter -- unchanged, not part of this issue
  // Per-character pixel widths for the rig's own type, measured rather
  // than guessed (#1114): `.rig svg text { font-family: var(--font-mono) }`
  // puts every label in the rig -- band names, the epithet, peak and
  // carrier labels alike -- in the same monospace stack regardless of
  // which class sets its font-size or weight, so a flat per-class figure
  // is legitimate as long as it's measured for that class's actual size
  // and weight. Measured by rendering representative label/carrier text
  // (hostname-shaped strings, not a bare alphabet average) in a real
  // Chromium instance against this component's own font stack, then
  // rounded up for a safety margin across platforms whose installed
  // monospace font differs from the one this workstation resolved to --
  // the previous flat 6.2px/char guess pre-dates the shared monospace
  // rule and under-measured against it.
  const CHAR_W_13_BOLD = 8 // .blab: 13px / weight 700 -- the band label line
  const CHAR_W_10 = 6.5 // .bsub/.plab: 10px / weight 400 -- epithet, peak + carrier labels
  // Only used to size a carrier's invisible click target (below) before
  // the render pass has counted this page's bands and settled on a real
  // pitch; imprecision here only affects a hit-target's width slightly,
  // never anything drawn.
  const NOMINAL_BAND_W = IDEAL_PITCH - GUTTER
  // jsdom (tests) and the very first paint report a 0 clientWidth before
  // layout has run; 1600 is both this issue's own verification width and
  // a reasonable fallback meanwhile.
  const DEFAULT_FRAME_W = 1600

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
      const res = await fetchEventsWindow({ since: new Date(start).toISOString(), limit: WINDOW_LIMIT })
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

  type Lane = 'accept' | 'drop' | 'nat' | 'other'

  function laneOf(action: string): Lane {
    if (action === 'accept') return 'accept'
    if (action === 'drop' || action === 'reject') return 'drop'
    if (action === 'natted') return 'nat'
    return 'other'
  }

  function portOf(e: ClientEvent): number {
    if (typeof e.dstPort === 'number' && e.dstPort > 0) return e.dstPort
    if (typeof e.srcPort === 'number' && e.srcPort > 0) return e.srcPort
    return 0
  }

  function portLabel(port: number): string {
    if (port === 0) return 'no port'
    const known = lookupPort(port)?.[0]?.name
    return known ? `:${port} ${known}` : `:${port}`
  }

  interface Bucket {
    accept: number
    drop: number
    nat: number
    other: number
    total: number
  }

  function emptyBucket(): Bucket {
    return { accept: 0, drop: 0, nat: 0, other: 0, total: 0 }
  }

  function dominantLane(b: Bucket): Lane {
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

  interface Carrier {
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

  interface FlagMark {
    idx: number
    type: string
    hm: string
    n: number // how many flags this mark stands for, clustered
  }

  interface BandView extends FallBoundary {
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

    function carriersFor(ports: PortMap): { carriers: Carrier[]; quieterCount: number } {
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
      return { carriers: withX, quieterCount: Math.max(0, all.length - MAX_CARRIERS) }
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

  // ── Sizing policy budget: apply the policy above ────────────────────
  // `.rig`'s own measured width (see `bind:clientWidth` in the template)
  // -- the real budget the policy divides up, falling back to
  // DEFAULT_FRAME_W before the first layout pass (or under jsdom).
  let rigW = $state(0)
  const containerWidth = $derived(rigW || DEFAULT_FRAME_W)
  const bandsAreaW = $derived(Math.max(0, containerWidth - RAIL - 4))

  // The most boundaries a single window can hold, packed as tight as the
  // shrink floor (MIN_PITCH) allows -- past this count the policy stops
  // shrinking and windows instead.
  const maxPerPage = $derived(Math.max(1, Math.floor(bandsAreaW / MIN_PITCH)))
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

  function clampStart(n: number): number {
    return Math.min(maxStart, Math.max(0, n))
  }

  // The strip's own value text: the one place a screen reader learns
  // which boundaries are actually drawn, since the strip itself carries
  // no visible words (round 30 README §5, "no apparatus ... anywhere").
  const stripValueText = $derived.by(() => {
    if (allBands.length === 0) return ''
    const from = viewStart + 1
    const to = Math.min(allBands.length, viewStart + perPage)
    return `showing boundaries ${from} to ${to} of ${allBands.length}`
  })

  let stripEl = $state<HTMLDivElement | undefined>()
  const STRIP_WHEEL_STEP_PX = 60 // sideways scroll distance that shifts the window by one boundary
  let wheelCarry = 0

  // #731: the only state the affordance work needs -- whether a drag is
  // currently in progress, so the cursor can read "grabbing" instead of
  // "grab" while it is. Nothing else about the drag logic below changes.
  let stripDragging = $state(false)

  // A drag and a plain click land in the same place: the lit segment
  // centres on the pointer immediately (satisfying "click anywhere
  // moves the window there"), and staying down and moving keeps
  // recentring it underneath the pointer (the drag).
  function viewStartFromClientX(clientX: number): number {
    if (!stripEl || maxStart <= 0) return 0
    const rect = stripEl.getBoundingClientRect()
    const trackW = Math.max(1, rect.width)
    const thumbFrac = Math.min(1, (perPage || 1) / Math.max(1, allBands.length))
    const thumbPx = trackW * thumbFrac
    const maxLeft = Math.max(1, trackW - thumbPx)
    const desiredLeft = clientX - rect.left - thumbPx / 2
    const frac = Math.min(1, Math.max(0, desiredLeft / maxLeft))
    return clampStart(Math.round(frac * maxStart))
  }

  // #985: how far a lit tick stands proud of the rail -- a half-sine
  // over the run, 0 at either end and 1 in the middle, so the run
  // bulges like a lens and settles back to the rail at its ends.
  function stripLens(i: number): number {
    if (perPage <= 1) return 1
    return Math.sin((Math.PI * (i - viewStart)) / (perPage - 1))
  }

  function onStripPointerMove(e: PointerEvent) {
    viewStart = viewStartFromClientX(e.clientX)
  }
  function onStripPointerUp() {
    stripDragging = false
    window.removeEventListener('pointermove', onStripPointerMove)
    window.removeEventListener('pointerup', onStripPointerUp)
  }
  function onStripPointerDown(e: PointerEvent) {
    if (maxStart <= 0) return
    stripEl?.focus()
    stripDragging = true
    viewStart = viewStartFromClientX(e.clientX)
    window.addEventListener('pointermove', onStripPointerMove)
    window.addEventListener('pointerup', onStripPointerUp, { once: true })
    e.preventDefault()
  }

  function onStripKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      viewStart = clampStart(viewStart - 1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      viewStart = clampStart(viewStart + 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      viewStart = 0
    } else if (e.key === 'End') {
      e.preventDefault()
      viewStart = maxStart
    }
  }

  // Sideways scroll over the rig pans the window too -- but only once
  // there is somewhere to pan (maxStart > 0), and only in the direction
  // that still has room: at either edge a further swipe the same way is
  // left alone, so the browser's own back/forward swipe gesture still
  // fires there instead of being eaten by this control.
  function onRigWheel(e: WheelEvent) {
    if (maxStart <= 0) return
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const dir = e.deltaX > 0 ? 1 : -1
    if ((dir > 0 && viewStart >= maxStart) || (dir < 0 && viewStart <= 0)) return
    e.preventDefault()
    wheelCarry += e.deltaX
    while (Math.abs(wheelCarry) >= STRIP_WHEEL_STEP_PX) {
      const step = wheelCarry > 0 ? 1 : -1
      viewStart = clampStart(viewStart + step)
      wheelCarry -= step * STRIP_WHEEL_STEP_PX
    }
  }

  // The pitch this page actually renders at: stretch toward MAX_PITCH
  // when there's slack, sit at IDEAL_PITCH (or above) when the count is
  // comfortable, or give a little (down to MIN_PITCH) when it's
  // slightly over -- `perPage`, not the page's own possibly-smaller
  // last-page count, so every page in a paginated fall draws its bands
  // at the same size.
  const pitch = $derived.by(() => {
    const n = perPage || 1
    const natural = bandsAreaW / n
    if (natural >= IDEAL_PITCH) return Math.min(MAX_PITCH, natural)
    return Math.max(MIN_PITCH, natural)
  })
  const bandW = $derived(Math.max(20, pitch - GUTTER))
  // Character budgets for the band header's two free-text lines (#1114):
  // the inset the text starts at (6px, matching the `x={slot.bx + 6}`
  // the template already draws at) subtracted from the band's own
  // width, divided by that line's measured per-character width.
  const bandLabelBudget = $derived(Math.max(1, Math.floor((bandW - 6) / CHAR_W_13_BOLD)))
  const bandEpithetBudget = $derived(Math.max(1, Math.floor((bandW - 6) / CHAR_W_10)))

  // Middle-ellipsis truncation (#1114): an end ellipsis reads
  // "bridge-lan..." and "vlan-iot..." as the same prefix once both
  // overflow, which is exactly the pair a boundary name most needs to
  // stay distinguishable. Splitting the kept characters between both
  // ends (favouring the head by one on an odd remainder) keeps enough
  // of each side legible instead.
  function truncateMiddle(text: string, maxChars: number): string {
    if (maxChars < 1) return text.slice(0, 1)
    if (text.length <= maxChars) return text
    if (maxChars === 1) return '…'
    const keep = maxChars - 1
    const head = Math.ceil(keep / 2)
    const tail = Math.floor(keep / 2)
    return `${text.slice(0, head)}…${tail > 0 ? text.slice(text.length - tail) : ''}`
  }

  // ── Rig layout: every band on this page gets its own pitch-wide slot ─
  interface BandSlot {
    band: BandView
    bx: number // band's left edge in rig units
    laneColor: string // header underline colour
  }

  const rig = $derived.by(() => {
    const slotsSource = pageBands
    const n = slotsSource.length
    const width = RAIL + n * pitch + 4
    const slots: BandSlot[] = slotsSource.map((band, i) => ({
      band,
      bx: RAIL + i * pitch,
      laneColor: laneMap.get(band.key) || 'var(--o-ink3)',
    }))
    return { width, slots }
  })

  // A carrier's x within the rig.
  function cx(slot: BandSlot, c: Carrier): number {
    return slot.bx + 10 + (c.x / 100) * (bandW - 20)
  }

  // ── The time rail: gridlines at the span's own step ─────────────────
  const railLines = $derived.by(() => {
    if (!windowStart || !windowEnd) return []
    const stepMs = spanDef.railStep * 60 * 1000
    const lines: { y: number; label: string }[] = []
    const spanLen = windowEnd - windowStart
    for (let t = Math.ceil(windowStart / stepMs) * stepMs; t < windowEnd - stepMs * 0.08; t += stepMs) {
      const y = FALL_TOP + ((windowEnd - t) / spanLen) * (FALL_BOT - FALL_TOP)
      // Only the floor is the rail's own business now: a tick crowding
      // the brink at the top is dropped by rank below (#1204), not by a
      // guard of the rail's own that the other two label sources knew
      // nothing about.
      if (y > FALL_BOT - 4) continue
      const d = new Date(t)
      const label =
        span === '14d'
          ? `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
          : formatHM(d.toISOString())
      lines.push({ y, label })
    }
    return lines
  })

  const bucketH = $derived((FALL_BOT - FALL_TOP) / buckets)

  function bucketY(idx: number): number {
    return FALL_TOP + idx * bucketH
  }

  // ── The spectrum: one needle per carrier arriving this instant ──────
  // A needle's climb is capped so even the busiest carrier's peak (and
  // its label, and the curve's own overshoot past its tip -- see
  // wavePath) never reaches into the band head above: SPEC_TOP is the
  // head's own bottom edge, and its coloured bar (the `rect` at
  // y=56..59 in the template) sits just inside it. peakLabels puts a
  // label's baseline 8px above the tip; a label has no descenders here
  // (port labels are digits and capitals) but its own ascender still
  // runs another ~8px above that baseline. Reserving 20 units of
  // headroom above SPEC_TOP for the tallest possible tip clears both
  // the label's own rendered top and the curve's overshoot, with a
  // margin to spare. Not compared against the mockup's own peak heights:
  // #s2 draws its spectra on a 128 baseline, a different frame from this
  // scene's 170, so its raw coordinates say nothing about ours.
  const SPEC_CLIMB_MIN = 24 // a barely-active carrier's needle
  const SPEC_CLIMB_MAX = SPEC_BASE - (SPEC_TOP + 20) // the busiest carrier's needle
  interface Needle {
    x: number
    tipY: number
    lane: Lane
    port: number
  }

  function needlesFor(slot: BandSlot): Needle[] {
    const b = slot.band
    return b.carriers
      .filter((c) => c.buckets[0].total > 0)
      .map((c) => ({
        x: cx(slot, c),
        tipY: SPEC_BASE - (SPEC_CLIMB_MIN + (c.buckets[0].total / b.nowMax) * (SPEC_CLIMB_MAX - SPEC_CLIMB_MIN)),
        lane: dominantLane(c.buckets[0]),
        port: c.port,
      }))
  }

  // A wave, not a tent (#650, round 21/22): a smooth mound with soft
  // skirts that meets the baseline at both ends but never draws it --
  // the two cubics climb from base to the shoulder of the peak, and a
  // shallow quadratic caps it. No fill: the line is the only coloured
  // bit (round 22, owner).
  function wavePath(n: Needle): string {
    const halfW = 8
    const x0 = n.x - halfW
    const x1 = n.x + halfW
    const h = SPEC_BASE - n.tipY
    const cap = halfW * 0.18
    const overshoot = h * 0.1
    const shoulderX = halfW * 0.55
    const shoulderY = SPEC_BASE - h * 0.6
    return (
      `M ${x0},${SPEC_BASE} ` +
      `C ${x0 + halfW * 0.41},${SPEC_BASE - 1} ${x0 + shoulderX},${shoulderY} ${n.x - cap},${n.tipY} ` +
      `Q ${n.x},${n.tipY - overshoot} ${n.x + cap},${n.tipY} ` +
      `C ${x1 - shoulderX},${shoulderY} ${x1 - halfW * 0.41},${SPEC_BASE - 1} ${x1},${SPEC_BASE}`
    )
  }

  // ── Label placement: port of round-66/67's own placeLabel(placed, x,
  // y, w, lo, hi) (docs/design/concepts) ────────────────────────────
  // Two known-good moves from those theme concepts, ported rather than
  // copied: clamp a label into its own band's [lo, hi] bounds by
  // switching text-anchor instead of letting it run past the edge
  // (#1254 fault 2 -- :5001 Synology-HTTPS clipped at the rig's own
  // right edge), and lift a label clear of anything already occupying
  // that space rather than only checking other labels' baselines
  // within a fixed vertical band. The old peakLabels cull compared
  // candidates' y within 20 units of each other -- fine for two peaks
  // of similar height, but a short peak's label sits close to its own
  // (low) tip, and a much taller neighbour's curve reaches all the way
  // down to the same baseline, so the two can be 60+ units apart in y
  // and still visually cross (#1254 fault 1 -- :123 NTP drawn over the
  // :53 DNS peaks). Checking against the neighbour's actual rendered
  // curve footprint, not just its label, catches that.
  const LABEL_MARGIN = 6 // clamp margin off a band's own edge
  const LABEL_LIFT = 13 // one line, matching the concept's own step
  const LABEL_LIFT_MAX = 6 // bounded, matching the concept's own guard
  const LABEL_ASCENT = 9 // a 10px label's rendered height above its baseline (#1114)
  const LABEL_DESCENT = 3

  type LabelAnchor = 'start' | 'middle' | 'end'

  interface OccupiedBox {
    x1: number
    x2: number
    y1: number // top (smaller svg y)
    y2: number // bottom (larger svg y)
  }

  function boxesOverlap(a: OccupiedBox, b: OccupiedBox): boolean {
    return a.x1 < b.x2 + 4 && a.x2 > b.x1 - 4 && a.y1 < b.y2 && a.y2 > b.y1
  }

  function clampLabelX(x: number, w: number, lo: number, hi: number): { tx: number; anchor: LabelAnchor } {
    let anchor: LabelAnchor = 'middle'
    let tx = x
    if (tx + w / 2 > hi) {
      anchor = 'end'
      tx = hi
    }
    if (tx - w / 2 < lo) {
      anchor = 'start'
      tx = lo
    }
    return { tx, anchor }
  }

  // Clamps horizontally (clampLabelX above), then lifts the label by
  // LABEL_LIFT steps, up to LABEL_LIFT_MAX times or until minY, while
  // its box overlaps anything already in `occupied` -- another placed
  // label, or a neighbouring carrier's own curve. Pushes its own final
  // box into `occupied` before returning, so later candidates see it.
  //
  // A label that is still overlapping once the lifting stops folds:
  // null, drawn nowhere (#1430). Two near-busiest carriers squeezed
  // together by assignX both start within a line of the band head, so
  // neither can lift, and the old code then drew the second across the
  // first -- two unreadable labels where the foot rule (portLabels
  // below, #700) already says what to do with a crowded band: the
  // heaviest keeps its label and the rest fold.
  function placeLabel(
    occupied: OccupiedBox[],
    x: number,
    y: number,
    w: number,
    lo: number,
    hi: number,
    minY: number,
  ): { tx: number; ty: number; anchor: LabelAnchor } | null {
    const { tx, anchor } = clampLabelX(x, w, lo, hi)
    const x1 = anchor === 'middle' ? tx - w / 2 : anchor === 'end' ? tx - w : tx
    const x2 = x1 + w
    const boxAt = (cy: number): OccupiedBox => ({ x1, x2, y1: cy - LABEL_ASCENT, y2: cy + LABEL_DESCENT })
    const blocked = (cy: number) => occupied.some((o) => boxesOverlap(boxAt(cy), o))
    let ty = y
    let guard = 0
    while (guard++ < LABEL_LIFT_MAX && ty - LABEL_LIFT >= minY && blocked(ty)) ty -= LABEL_LIFT
    if (blocked(ty)) return null
    occupied.push(boxAt(ty))
    return { tx, ty, anchor }
  }

  // Peak labels: one per active carrier, tallest placed first so a
  // shorter neighbour's label is the one that lifts clear -- or, with
  // no room left to lift into, the one that folds (#1430).
  const peakLabels = $derived.by(() => {
    const cands: { x: number; y: number; text: string; lane: Lane; h: number; slot: BandSlot }[] = []
    const occupiedByBand = new Map<string, OccupiedBox[]>()
    for (const slot of rig.slots) {
      if (slot.band.coverage === 'dark') continue
      const needles = needlesFor(slot)
      // Seed each band's occupied space with every one of its own
      // curves' rendered footprints up front (wavePath's halfW=8),
      // so a short peak's label can never land on a taller
      // neighbour's curve regardless of placement order.
      occupiedByBand.set(
        slot.band.key,
        needles.map((n) => ({ x1: n.x - 8, x2: n.x + 8, y1: n.tipY, y2: SPEC_BASE })),
      )
      for (const n of needles)
        cands.push({ x: n.x, y: n.tipY - 8, text: portLabel(n.port), lane: n.lane, h: SPEC_BASE - n.tipY, slot })
    }
    cands.sort((a, b) => b.h - a.h)
    const placed: { x: number; y: number; anchor: LabelAnchor; text: string; lane: Lane }[] = []
    for (const c of cands) {
      const w = c.text.length * CHAR_W_10
      const occupied = occupiedByBand.get(c.slot.band.key)!
      const lo = c.slot.bx + LABEL_MARGIN
      const hi = c.slot.bx + bandW - LABEL_MARGIN
      const spot = placeLabel(occupied, c.x, c.y, w, lo, hi, SPEC_TOP + 12)
      if (spot) placed.push({ x: spot.tx, y: spot.ty, anchor: spot.anchor, text: c.text, lane: c.lane })
    }
    return placed
  })

  // Port labels under the floor, culled the same way as before
  // (heaviest carrier keeps its label; a crowded band folds the rest)
  // -- but only ever against another candidate on the *same* band
  // (#700). Comparing across bands let a heavy carrier on one boundary
  // silently suppress a lighter one several bands away whenever the
  // two candidates' absolute x (adjacent bands sit only pitch-bandW
  // apart, i.e. one gutter) happened to fall inside the text-width
  // gap, which is how the build ended up labelling only a couple of
  // ports total instead of every band along the foot. Kept labels are
  // then clamped into their own band's bounds (#1254 fault 2): a
  // carrier scaled toward the high end of its band (assignX maps port
  // number onto [10, 90]) otherwise centres a long label past the
  // rig's own right edge and gets clipped by the viewBox.
  const portLabels = $derived.by(() => {
    const cands: { x: number; text: string; lane: Lane; port: number; bandKey: string; bx: number; w: number }[] = []
    for (const slot of rig.slots) {
      for (const c of slot.band.carriers) {
        const text = portLabel(c.port)
        cands.push({ x: cx(slot, c), text, lane: c.lane, port: c.port, bandKey: slot.band.key, bx: slot.bx, w: c.total })
      }
    }
    cands.sort((a, b) => b.w - a.w)
    const kept: typeof cands = []
    for (const c of cands) {
      const w = c.text.length * CHAR_W_10
      // #1114: same measured-width correction as peakLabels above, plus
      // a wider same-band gap (4 -> 8) -- the flat 6.2 guess left too
      // little room between two carrier labels sharing one band's foot.
      if (
        kept.some(
          (k) => k.bandKey === c.bandKey && Math.abs(k.x - c.x) < (k.text.length * CHAR_W_10 + w) / 2 + 8,
        )
      )
        continue
      kept.push(c)
    }
    return kept.map((c) => {
      const w = c.text.length * CHAR_W_10
      const { tx, anchor } = clampLabelX(c.x, w, c.bx + LABEL_MARGIN, c.bx + bandW - LABEL_MARGIN)
      return { x: tx, anchor, text: c.text, lane: c.lane, port: c.port, bandKey: c.bandKey }
    })
  })

  // Flag horizons: each flagged moment draws the mockup's dotted line
  // through every band, its time on the rail, and its name on the band
  // it joined to.
  const flagHorizons = $derived.by(() => {
    const list: { y: number; hm: string; type: string; bx: number; n: number }[] = []
    for (const slot of rig.slots)
      for (const m of slot.band.flagMarks)
        list.push({ y: bucketY(m.idx) + bucketH / 2, hm: m.hm, type: m.type, bx: slot.bx, n: m.n })
    return list
  })

  // ── One label column, one rhythm (#1204) ────────────────────────────
  // The rail's ticks already land on clock multiples of the step (:00,
  // :03, :06 … at the 15 m span) -- see railLines above. The unevenness
  // Fable's 2026-09-15 ruling names ("09:07, 09:06, then 09:03, 09:00")
  // is not the rail's rhythm at all: it is three sources printing into
  // the same column at once -- the brink (the NOW row), an alarm row,
  // and a rail tick -- with each source guarding only itself.
  //
  // The rule is rank, not order of drawing: brink > alarm row > rail
  // tick, and a label is dropped when it would sit within LABEL_MIN_GAP
  // rig units of one that outranks it. The brink suppresses a rail
  // label beside it, and an alarm row at 09:03 replaces the rail's
  // 09:03 rather than doubling it. Equal rank never suppresses: two
  // alarm rows a few units apart are two different moments, and both
  // are theirs to state.
  //
  // The build had the rank backwards at the top of the axis: the brink
  // stood down for any flag within 16 units of it, which is the one
  // label on this axis that always means "now".
  //
  // Ink is not part of the rank: round 30 draws every gutter time in
  // the same quiet dim (`.gut`, the-whole.html #s2) and only the brink
  // carries its own colour, so this loop varies `now-t` and nothing
  // else.
  const LABEL_MIN_GAP = 12
  const LABEL_RANK = { brink: 0, alarm: 1, rail: 2 } as const
  type AxisRank = keyof typeof LABEL_RANK
  interface AxisLabel {
    y: number // the text's own baseline, in rig units
    text: string
    rank: AxisRank
  }

  const axisLabels = $derived.by(() => {
    const candidates: AxisLabel[] = [
      { y: FALL_TOP + 4, text: formatHM(new Date(windowEnd || Date.now()).toISOString()), rank: 'brink' },
    ]
    // One column means one label per moment: a flag horizon is carried
    // once per band it crosses, and those are all the same minute.
    const seen = new Set<string>()
    for (const f of flagHorizons) {
      const key = `${Math.round(f.y)}|${f.hm}`
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ y: f.y + 3, text: f.hm, rank: 'alarm' })
    }
    for (const l of railLines) candidates.push({ y: l.y + 3, text: l.label, rank: 'rail' })

    const kept: AxisLabel[] = []
    for (const rank of ['brink', 'alarm', 'rail'] as const)
      for (const c of candidates)
        if (
          c.rank === rank &&
          !kept.some((k) => LABEL_RANK[k.rank] < LABEL_RANK[c.rank] && Math.abs(k.y - c.y) < LABEL_MIN_GAP)
        )
          kept.push(c)
    return kept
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
      if (!cur) byType.set(f.type, { n: 1, t, hm: formatHM(f.firstSeen), boundaryLabel })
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
      .map(([type, v]) => ({ type, n: v.n, hm: v.hm, boundaryLabel: v.boundaryLabel }))
  })

  function keyActivate(e: KeyboardEvent, fn: () => void) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fn()
    }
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
  const UNMATCHED_INTERFACE_EXPLANATION = 'their chain is in a pushed table, but no rule there names these interfaces'

  function unmatchedExplanation(b: BandView): string {
    return b.interfaceMiss ? UNMATCHED_INTERFACE_EXPLANATION : UNMATCHED_EXPLANATION
  }

  function bandHeadSummary(b: BandView): string {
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

  function carrierSummary(c: Carrier): string {
    const now = c.buckets[0]
    const state = now.total > 0 ? `${now.accept} accepted, ${now.drop} dropped, ${now.nat} nat right now` : 'quiet right now'
    return `carrier ${portLabel(c.port)}, ${c.total} events this window, ${state}. Activate to open in Stream, filtered to this boundary and port.`
  }

  function nowClock(): string {
    return windowEnd ? new Date(windowEnd).toTimeString().slice(0, 8) : ''
  }

  // #994: the foot's (i) is a link to the user docs, never a UI-side
  // explanation (round 30 README §5, round 5's original ruling) -- the
  // same pattern lib/history.ts's HOW_TO_MOUNT_URL uses for its own docs
  // link.
  const FALL_DOCS_URL = 'https://github.com/tomlawesome/mikroview/blob/main/docs/reading-the-fall.md'
</script>

<!-- data-ready: the rule tables and the first window have both answered
     (or failed), so the columns this fall will draw are on the page. A
     reload's arrival waits for it before striking them (#1573,
     lib/reloadFx.ts). -->
<div class="fall" data-ready={(!fallState.loading && !windowLoading) || undefined}>
  <div class="bar">
    <span class="wm">MIKRO<em>VIEW</em></span>
    <!-- No name and no strap (#697/#700, owner verbatim: "I meant all...
         No page heading, no strap"). This bar drew its own rather than
         going through SceneBar, which is how it survived the first
         sweep. The rail says which card you are on. -->
    <div class="status-cluster">
      <!-- The fall's spans ride the status cluster, ahead of LIVE
           (round 30's README §4), not mid-bar under a SPAN label. -->
      <div class="span-control" role="group" aria-label="Time span">
        {#each SPANS as s (s.id)}
          <button type="button" class="rng" class:on={span === s.id} aria-pressed={span === s.id} onclick={() => (span = s.id)}>
            {s.label}
          </button>
        {/each}
      </div>
      <ConnectionIndicator />
      <AlarmCluster />
      <AccountMenu />
    </div>
  </div>

  <!-- Below the bar, not riding it (#683, round 29: the bar carries only
       wordmark · name · strap · the page's own control · LIVE·rate ·
       ⚑ · ◉○ · account -- these per-boundary alerts are the fall's own
       content, same as .fallwrap's fall-head in the mockup).

       Centred, not left-aligned: the mockup's own `.fall-head` example
       packs its two chips against the left edge, but the owner asked
       for the row to sit centred on the scene and fan outward in both
       directions as chips are added, rather than growing rightward from
       a fixed left start -- ratified in session on 2026-08-31, beyond
       what the mockup itself shows. `justify-content: center` on this
       row (below) is that instruction, not a mockup value. -->
  <span class="attention" aria-live="polite">
    {#each flagChips.slice(0, 3) as f, fi (fi)}
      <button type="button" class="att alarm" onclick={() => (appState.view = 'flags')}>
        <i></i>{f.type.replace(/_/g, ' ').toUpperCase()}{f.n > 1 ? ` ×${f.n}` : ''} — {f.hm}{f.boundaryLabel
          ? ` · ${f.boundaryLabel}`
          : ''}
      </button>
    {/each}
    {#if darkBands.length > 0}
      <button type="button" class="att dark" onclick={() => openInStream(darkBands[0])}>
        <i></i>{darkBands.length} dark boundar{darkBands.length === 1 ? 'y' : 'ies'} — nothing logged
      </button>
    {/if}
    <!-- #1255: the unmatched lane's own chip, so the sentence the caption's
         hover and the band head's aria-label already carry (unmatchedExplanation,
         above) reaches a sighted reader without hovering. Dim ink and a
         hollow marker like the window-cap chip below -- a fact, not an
         alarm -- but a real button like the dark-boundary chip above,
         since there is somewhere for this one to lead: the same
         openInStream this fall already opens every other band with. No
         new geometry: both `.att` and `.att.dim` are the rig's own
         classes, reused rather than duplicated. -->
    {#if unmatchedBand}
      {@const ub = unmatchedBand}
      <button type="button" class="att dim" onclick={() => openInStream(ub)}>
        <i></i>{ub.label} -- {unmatchedExplanation(ub)}
      </button>
    {/if}
    <!-- The window cap (#801, round 36 item 6.1): the third chip in the
         fall's head, dim, and present only when the window really does
         hold more than the fall was handed -- `windowHasMore` is the
         server's own answer to that, not a guess from the event count.
         A statement, not a control: there is nowhere for it to lead
         (the span pills are how you ask for a different window), so it
         is a span among the buttons, exactly as the drawing writes it
         (`<span class="fall-chip fc-dim">`, the-whole.html #s2). -->
    {#if windowHasMore}
      <span class="att dim">
        <i></i>the most recent {WINDOW_LIMIT.toLocaleString()} events — this window holds more
      </span>
    {/if}
  </span>

  {#if fallState.loading}
    <p class="state-msg">Reading pushed firewall rules…</p>
  {:else if fallState.error}
    <FailureLine verb="read" thing="the pushed rule tables" said={fallState.error} />
  {:else if windowError && windowEvents.length === 0}
    <!-- #737: a failed window load is not a quiet one. Without this, a
         fetchEventsWindow failure left every band's traffic at zero,
         which read exactly like the empty-window state below and like a
         quiet-but-covered band ("WATCH HOLDING ✓") -- an absence of ours
         presented as a fact about the network. Only takes over while
         there is no window data at all: once a load has ever succeeded,
         a later transient failure still has real (if ageing) events to
         draw instead of hiding them behind this message. -->
    <FailureLine verb="load" thing="the window" said={windowError} />
  {:else if allBands.length === 0 && !windowLoading}
    <!-- Unmissable, mid-page: an empty fall must read as waiting, never
         as broken or unbuilt (owner, 2026-08-30). -->
    <div class="state-block">
      <p class="state-msg">nothing has arrived yet — waiting for data, not broken</p>
      <p class="state-sub">
        the fall draws each boundary's log as it falls; it needs your router to push its filter rules.
        Settings → Run setup… prints the script.
      </p>
    </div>
  {:else}
    <!-- The overview strip (#722 amendment, 2026-08-31): replaces the
         pager. One tick per boundary in the whole estate -- every one
         of them, not just the ones currently drawn -- in that
         boundary's own lane colour; the contiguous run actually drawn
         (`viewStart` .. `viewStart + perPage`) sits bright, the
         rest dim. Drag or click anywhere on it to move the window;
         left/right arrow keys (and Home/End) do the same by keyboard.
         Along the top of the scene, not the middle, so the fall's own
         dashed band edges never run through it the way the old pager's
         arrows did. Never drawn once everything already fits
         (maxStart === 0), exactly as the old pager never drew when
         totalPages === 1. No page numbers, no arrows, no words -- round
         30 README §5, "no apparatus, anywhere" -- the visible range
         reaches a screen reader only through aria-valuetext. #731 gave
         it a control's look without adding any of that back: a recessed
         rail behind the ticks, a light edge on the two ends of the lit
         run (so the run reads as one thumb, not several bright ticks),
         a hover response, and a grab/grabbing cursor -- all CSS/state,
         no new text or markup semantics. -->
    {#if maxStart > 0}
      <div
        class="ovstrip"
        class:dragging={stripDragging}
        role="slider"
        tabindex="0"
        aria-label="Boundaries shown"
        aria-orientation="horizontal"
        aria-valuemin="0"
        aria-valuemax={maxStart}
        aria-valuenow={viewStart}
        aria-valuetext={stripValueText}
        bind:this={stripEl}
        onpointerdown={onStripPointerDown}
        onkeydown={onStripKeydown}
      >
        {#each allBands as b, i (b.key)}
          <span
            class="ovtick"
            class:inwin={i >= viewStart && i < viewStart + perPage}
            class:inwin-start={i === viewStart}
            class:inwin-end={i === viewStart + perPage - 1}
            style:background-color={laneMap.get(b.key) || 'var(--o-ink3)'}
            style:--lens={i >= viewStart && i < viewStart + perPage ? stripLens(i) : 0}
            aria-hidden="true"
          ></span>
        {/each}
      </div>
    {/if}
    <div class="rig" bind:clientWidth={rigW} onwheel={onRigWheel}>
      <!-- Explicit pixel width/height, not `width: 100%`: this is what
           actually fixes #722 -- the svg renders at its own chosen size
           (1 viewBox unit = 1px) instead of being rescaled to fit
           whatever the container happens to be, which is what silently
           divided the available width by the band count before. `.rig`'s
           own `justify-content: center` (below) centres it, leaving
           empty space on either side when the policy stretch-caps a
           small estate rather than filling the frame. -->
      <svg viewBox="0 0 {rig.width} {RIG_H}" width={rig.width} height={RIG_H}>
        <defs>
          <pattern id="fall-hatch" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
            <line x1="0" y1="0" x2="0" y2="8" class="hatch-line" />
          </pattern>
          <linearGradient id="fall-ramp" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" class="ramp-hi" /><stop offset="1" class="ramp-lo" />
          </linearGradient>
        </defs>

        <!-- ══ the time gutter: one label column, ranked brink > alarm
             row > rail tick (#1204, axisLabels above) -- round 30 draws
             no grid at all, here or between bands: the labels are the
             only marks in this margin (#700). ══ -->
        {#each axisLabels as l (`${l.rank}|${l.y}|${l.text}`)}
          <text class="tlab" class:now-t={l.rank === 'brink'} x={RAIL - 14} y={l.y} text-anchor="end">{l.text}</text>
        {/each}

        {#each rig.slots as slot (slot.band.key)}
          {@const b = slot.band}
          <g class="band" class:dark={b.coverage === 'dark'}>
            <!-- ══ the dial: this band's header ══ -->
            <g
              class="band-head"
              role="button"
              tabindex="0"
              aria-label={bandHeadSummary(b)}
              onclick={() => openInStream(b)}
              onkeydown={(e) => keyActivate(e, () => openInStream(b))}
            >
              <rect class="head-hit" x={slot.bx} y="6" width={bandW} height="56" />
              <text class="blab band-label" x={slot.bx + 6} y="22"
                >{truncateMiddle(b.label, bandLabelBudget)}<title>{b.label}</title></text
              >
              {#if b.epithet}<text class="bsub band-epithet" x={slot.bx + 6} y="36"
                  >{truncateMiddle(b.epithet, bandEpithetBudget)}<title>{b.epithet}</title></text
                >{/if}
              {#if b.key === '__unmatched__'}
                <text class="chip ch-mut band-caption quiet" x={slot.bx + 6} y="50"
                  ><title>{unmatchedExplanation(b)}</title>NOT IN A PUSHED TABLE</text
                >
              {:else if b.coverage === 'dark'}
                <text class="chip ch-bad band-caption bad" x={slot.bx + 6} y="50">DARK — NO LOG RULE</text>
              {:else if b.coverage === 'unknown'}
                <text class="chip ch-mut band-caption quiet" x={slot.bx + 6} y="50">COVERAGE UNKNOWN</text>
              {:else if b.brokenWatches.length > 0}
                <!-- #806: a scoped, enabled watcher whose ring broke on
                     this exact boundary -- entry.ring.broken, never the
                     estate-wide coverage[entry] === 'no-logging' (that
                     stays on the header's ○1 chip and the Watchlist row;
                     no band prints it). Outranks the flag caption below:
                     "dark > WATCH BROKEN > flag caption > WATCHED"
                     (#806's ratified order) -- a ring nobody can see is
                     the deeper fact, and the flag keeps its ✱ mark at
                     its own moment regardless of which caption wins this
                     line. -->
                <text class="chip ch-bad band-caption bad" x={slot.bx + 6} y="50">WATCH BROKEN</text>
              {:else if b.flagMarks.length > 0}
                {@const fired = b.flagMarks.reduce((a, m) => (m.idx > a.idx ? m : a), b.flagMarks[0])}
                <text class="chip ch-bad band-caption bad" x={slot.bx + 6} y="50"
                  >✱ {fired.type.replace(/_/g, ' ').toUpperCase()}</text
                >
              {:else}
                <!-- Round 30 reads a quiet-but-covered band the same as
                     a busy one: the watch holds either way (README
                     "quiet is a fact, not a fault") -- there is no
                     separate QUIET caption.
                     The words are round 36's, chosen by the owner over
                     round 30's "WATCH HOLDING ✓" (#790, #801): "watched
                     in green says everything we need". No tick -- the
                     ink carries the verdict, and every sibling caption
                     on this line ("✱ NEW CARRIER", "DARK — NO LOG RULE",
                     "NOT IN A PUSHED TABLE", "WATCH BROKEN") is a plain
                     statement too. -->
                <text class="chip ch-ok band-caption ok" x={slot.bx + 6} y="50">WATCHED</text>
              {/if}
              <rect x={slot.bx} y="56" width={bandW} height="3" rx="1.5" fill={slot.laneColor} />
            </g>

            <!-- ══ the panadapter: this band's live spectrum ══ -->
            <g class="spectrum" aria-hidden="true">
              {#if b.coverage === 'dark'}
                <line x1={slot.bx} y1={SPEC_BASE} x2={slot.bx + bandW} y2={SPEC_BASE} class="dark-baseline" />
                <text class="anno bad-anno" x={slot.bx + bandW / 2} y={SPEC_BASE - 32} text-anchor="middle"
                  >nothing logged —</text>
                <text class="anno bad-anno" x={slot.bx + bandW / 2} y={SPEC_BASE - 20} text-anchor="middle"
                  >no trace, and no claim of one</text>
              {:else}
                {#each needlesFor(slot) as n (n.port)}
                  <path class="spec {n.lane}" data-port={n.port} d={wavePath(n)} />
                {/each}
                {#if b.carriers.length > 0 && needlesFor(slot).length === 0}
                  <line x1={slot.bx} y1={SPEC_BASE} x2={slot.bx + bandW} y2={SPEC_BASE} class="spec-floor" />
                {/if}
              {/if}
            </g>

            <!-- ══ this band's stretch of the fall ══ -->
            <g class="waterfall">
              {#if b.coverage === 'dark'}
                <rect class="darkband" x={slot.bx} y={FALL_TOP} width={bandW} height={FALL_BOT - FALL_TOP} />
                <text class="anno bad-anno strong dark-anno" x={slot.bx + bandW / 2} y={ANNO_HEAD_Y1} text-anchor="middle"
                  >blank because nothing is logged</text>
                <text class="anno dark-anno" x={slot.bx + bandW / 2} y={ANNO_HEAD_Y2} text-anchor="middle"
                  >— not because nothing is sent</text>
              {:else}
                {#if b.dropShare > 0.5 && b.total > 0}
                  <!-- the red tide: a drop-dominated band carries the
                       mockup's top-heavy ramp behind its dashes -->
                  <!-- the wash reaches only as deep as the traffic does:
                       below the last active bucket the band is black to
                       the floor, the way the ratified scene draws it -->
                  <rect
                    x={slot.bx}
                    y={FALL_TOP}
                    width={bandW}
                    height={Math.min(FALL_BOT - FALL_TOP, (b.deepestActive + 2) * bucketH)}
                    fill="url(#fall-ramp)"
                    opacity={0.3 + 0.45 * b.dropShare}
                  />
                {/if}
                {#each b.carriers as c (c.port)}
                  {#if c.lane === 'accept' && b.total > 0 && c.total / b.total >= 0.55 && c.activeBuckets >= buckets * 0.5}
                    <!-- the broad warm carrier of the household -->
                    <rect x={cx(slot, c) - 24} y={FALL_TOP} width="48" height={FALL_BOT - FALL_TOP} class="glow glow-outer" />
                    <rect x={cx(slot, c) - 12} y={FALL_TOP} width="24" height={FALL_BOT - FALL_TOP} class="glow glow-inner" />
                  {/if}
                {/each}
                {#each b.carriers as c (c.port)}
                  <rect
                    class="carrier-hit"
                    data-port={c.port}
                    role="button"
                    tabindex="0"
                    aria-label={carrierSummary(c)}
                    x={cx(slot, c) - c.hitW / 2}
                    y={FALL_TOP}
                    width={c.hitW}
                    height={FALL_BOT - FALL_TOP}
                    onclick={() => openInStream(b, c.port)}
                    onkeydown={(e) => keyActivate(e, () => openInStream(b, c.port))}
                  />
                {/each}
                {#each b.carriers as c (c.port)}
                  {#each c.buckets as bucket, i (i)}
                    {#if bucket.total > 0}
                      {@const rate = bucket.total / b.maxBucket}
                      {@const dashH = Math.min(bucketH, 1.8 + rate * (bucketH - 1.8))}
                      <rect
                        class="mark {dominantLane(bucket)}"
                        data-port={c.port}
                        x={cx(slot, c) - DASH_W / 2}
                        y={bucketY(i) + (bucketH - dashH) / 2}
                        width={DASH_W}
                        height={dashH}
                        opacity={0.45 + rate * 0.5}
                        pointer-events="none"
                      />
                    {/if}
                  {/each}
                {/each}
                <!-- The quieter count (#801, round 36 item 6.1): beneath
                     the band's own port labels, not inside the fall --
                     the drawing puts it below the foot (`.quieter` at
                     y=574 under port labels at y=558, the-whole.html
                     #s2), where it reads as one more of that band's
                     names rather than a mark in the traffic. The "▸" is
                     the drawing's own: this is the way into the stream
                     for the ports too quiet to draw. -->
                {#if b.quieterCount > 0}
                  <text
                    class="quieter"
                    role="button"
                    tabindex="0"
                    aria-label="{b.quieterCount} quieter port{b.quieterCount === 1 ? '' : 's'} on {b.label}, folded out of the individual carriers above. Activate to open the whole boundary in Stream."
                    x={slot.bx + bandW / 2}
                    y={QUIETER_Y}
                    text-anchor="middle"
                    onclick={() => openInStream(b)}
                    onkeydown={(e) => keyActivate(e, () => openInStream(b))}>+{b.quieterCount} quieter ▸</text>
                {/if}
                <!-- The empty band's quiet statement (#801, round 36
                     item 6.1): a band that logs and caught nothing says
                     so, rather than leaving a blank column that reads
                     exactly like the dark one beside it. In `.anno`'s
                     ink-3 and never `bad-anno`'s red -- round 36: "quiet
                     is a fact, not a fault".
                     Only ever on an *observed* band, because that is the
                     whole claim: "logged — quiet, not dark" rests on a
                     pushed rule that really does log this boundary. An
                     unknown-coverage band has no such rule to point at,
                     so it says nothing instead of guessing, the same
                     rule lib/fall.svelte.ts's coverage answer follows.
                     The span is the live one, not the drawing's fixed
                     "15 m": the sentence counts the window it is drawn
                     over. -->
                {#if b.coverage === 'observed' && b.total === 0 && b.carriers.length === 0}
                  <text class="anno quiet-anno" x={slot.bx + bandW / 2} y={ANNO_HEAD_Y1} text-anchor="middle"
                    >nothing in these {spanDef.label}</text>
                  <text class="anno quiet-anno" x={slot.bx + bandW / 2} y={ANNO_HEAD_Y2} text-anchor="middle"
                    >logged — quiet, not dark</text>
                {/if}
              {/if}
            </g>

            <!-- flag annotations at their moment on this band. The
                 mockup's single wide "new_talker" callout (a red band
                 across the full rig width -- "✳ new_talker · cam-porch
                 → nas :445 · born 13:52 on a band blank for 41 days ·
                 ×14 · open ▸") has no counterpart here: `new_talker`
                 is not a FlagType this codebase raises (see
                 lib/types.ts's FlagType union -- the closest existing
                 detector, `new_device`, answers "has this device ever
                 been seen at all", not "has this device ever used this
                 boundary/port before"), so there is no evidence to draw
                 the callout from, not a styling gap. Tracked for #700
                 follow-up: a new detector and FlagType would need to
                 land server-side (internal/detect, internal/flags)
                 before this callout can be built here. -->
            {#each b.flagMarks as m, mi (mi)}
              {@const fy = bucketY(m.idx) + bucketH / 2}
              <g class="flag-mark" aria-hidden="true">
                <circle cx={slot.bx + 8} cy={fy} r="5" class="flag-ring" />
                <circle cx={slot.bx + 8} cy={fy} r="1.8" class="flag-core" />
                <text class="anno bad-anno" x={slot.bx + 18} y={fy - 5}
                  >◉ {m.type}{m.n > 1 ? ` ×${m.n}` : ''} · {m.hm}</text>
              </g>
            {/each}
          </g>
        {/each}

        <!-- ══ peak + port labels, clamped to band bounds and lifted
             clear of collisions (#1254) ══ -->
        {#each peakLabels as p, pi (pi)}
          <text class="plab {p.lane}" x={p.x} y={p.y} text-anchor={p.anchor}>{p.text}</text>
        {/each}
        {#each portLabels as p (p.bandKey + p.port)}
          <text class="plab carrier-label {p.lane}" data-port={p.port} x={p.x} y={PORTLAB_Y} text-anchor={p.anchor}
            >{p.text}</text>
        {/each}

        <!-- ══ flag horizons: the line through every band ══ -->
        {#each flagHorizons as f, fi (fi)}
          <!-- The line only: this moment's time is printed by the one
               ranked label column above (#1204), which is what keeps an
               alarm row from doubling a rail tick on the same minute. -->
          <line class="horizon" x1={RAIL} y1={f.y} x2={rig.width - 14} y2={f.y} />
        {/each}

        <!-- ══ the NOW edge ══ -->
        <text class="now-caption" x={RAIL} y={NOW_Y - 5}
          >NOW · {nowClock()}</text>
        <line class="nowline" x1={RAIL} y1={NOW_Y} x2={rig.width - 14} y2={NOW_Y} />
        <circle class="now-dot" cx={rig.width - 18} cy={NOW_Y} r="2.5" />
      </svg>
    </div>

    <!-- Deep explanation never sits in the UI (round 30 README §5, itself
         restating round 5's ruling): a learned display explains itself
         once, in the docs. What remains on-screen is a tiny (i), well
         out of the way -- not the toggleable key-plus-legend the build
         had grown, which round 30 never draws. #994: the (i) had no
         handler and did nothing when clicked; it is a link to
         docs/reading-the-fall.md, opened in a new tab. -->
    <div class="fall-foot">
      <a
        class="ibtn"
        href={FALL_DOCS_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="How to read the fall — full explanation in the docs"
        aria-label="How to read the fall (opens the docs)">i</a
      >
      {#if dbipCreditShown}
        <a class="geo-credit" href={DBIP_URL} target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a>
      {/if}
      {#if WINDOW_RANGE_CAPTION_ENABLED}
        <span class="window-caption">
          {#if windowHasMore}showing the most recent 5,000 events; more exist ·
          {/if}{#if windowStart && windowEnd}{formatHM(new Date(windowStart).toISOString())} – {formatHM(
              new Date(windowEnd).toISOString(),
            )}, newest at the top{/if}
        </span>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* The mockup's palette, routed through the theme tokens so the fall
     keeps its identity in every theme block (#492 revisits). */
  .fall {
    --o-ink: var(--fg);
    --o-ink2: var(--fg-muted);
    --o-ink3: var(--fg-dim);
    --o-grid2: color-mix(in srgb, var(--fg) 15%, transparent);
    --o-acc: var(--fall-accept);
    --o-drop: var(--fall-drop);
    --o-nat: var(--fall-nat);
    --o-other: var(--fall-other);
    --o-ok: var(--accept);
    padding: 14px 20px 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    /* The rig is the only thing that scrolls (#1204). This box used to
       carry `overflow-y: auto`, which made the whole scene a second
       scrolling box wrapped around the first, with the alert chip row
       inside it -- so anything that scrolled the scene carried the chips
       up off the top of the screen, which is the clipping the owner
       reported. Honest about what was measured: with the demo estate
       live-fall-composition.mjs seeds, the chips were never actually cut
       at 1920×1080 or 1366×768; the scene only overflows (and the chips
       only become scrollable out of view) once the window is short
       enough that the rig's own floor no longer fits, which that
       scenario pins at 1366×420. The rule stands either way -- the head
       of the fall is a fixed frame around the pour: the bar and the
       chips stay put, and `.rig` below scrolls to its own foot inside it
       (#1141's scroll-not-scale, unchanged). */
    overflow: hidden;
    height: 100%;
    background: var(--fall-canvas);
  }

  /* ── the bar ─────────────────────────────────────────────────────── */
  .bar {
    display: flex;
    align-items: baseline;
    gap: 20px;
    flex-wrap: wrap;
  }
  .scname {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .epi {
    font-weight: 400;
    color: var(--o-ink3);
    font-size: 12px;
  }
  .status-cluster {
    margin-left: auto;
    display: flex;
    gap: 16px;
    align-items: center;
  }
  /* Round 30's `.wordmark`, ported field-for-field (same fix as
     SceneBar.svelte's `.wm`/`.wm em`, #683/#700): MIKRO in the bar's own
     near-white ink, not dimmed, with VIEW carrying the accent -- this
     bar draws its own wordmark instead of going through SceneBar (that
     is how it missed the shared fix the first time), so the values are
     restated here rather than dimly wide-tracked. */
  .wm {
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: var(--fg);
  }
  .wm em {
    color: var(--accent);
    font-style: normal;
  }
  .span-control {
    display: flex;
    gap: 2px;
  }
  /* Round 30's `.spans`/`.spans span`/`.spans .on` (the-whole.html #s2):
     a compact quiet cluster, the active one lifted only by a subtle
     filled pill -- not the oversized, wide-spaced buttons with a heavy
     amber underline this bar drew before (same class of miss as the
     wordmark above: its own control, not routed through the shared
     switcher). */
  .rng {
    background: transparent;
    border: 1px solid transparent;
    font: 10.5px var(--font-mono);
    color: var(--o-ink3);
    padding: 3px 9px;
    border-radius: 6px;
    cursor: pointer;
  }
  .rng:hover {
    color: var(--o-ink);
  }
  .rng.on {
    color: var(--o-ink);
    background: var(--bg-elevated);
    border-color: var(--border);
  }

  /* ── attention chips, riding the bar ─────────────────────────────── */
  /* Centred and fanning outward as chips are added (owner, ratified
     2026-08-31 -- see the template comment above): a full-width flex
     row with justify-content: center, not the inline/left-packed row
     the mockup's own two-chip example draws. */
  .attention {
    display: flex;
    justify-content: center;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
  }
  /* Sized to the mockup's `.fall-chip` (the-whole.html #s2): font,
     padding and pill height brought down from the oversized, loosely
     spaced pills this bar drew before (owner: "comically oversized"). */
  .att {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.05em;
    font-family: inherit;
    border: 1px solid var(--o-grid2);
    border-radius: 12px;
    padding: 3px 12px;
    color: var(--o-ink2);
    background: transparent;
  }
  button.att {
    cursor: pointer;
  }
  button.att:hover {
    background: var(--bg-hover);
  }
  .att i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }
  .att.alarm {
    border-color: color-mix(in srgb, var(--o-drop) 50%, transparent);
    color: var(--o-drop);
  }
  .att.alarm i {
    background: var(--o-drop);
  }
  @media (prefers-reduced-motion: no-preference) {
    .att.alarm i {
      animation: fall-pulse 1.6s ease-in-out infinite;
    }
  }
  /* #807: every round of the drawing draws the dark-boundary chip dim
     (the-whole.html's `.fc-dim`, unchanged through round 38), never in
     the alarm ink -- only the flag chip beside it is alarm-red. `.att`'s
     own resting colour is already ink-2 and already carries the hairline
     border, so no `.att.dark` colour override belongs here at all; this
     rule is only the hollow "○" the base `.att i` has no border to draw,
     the same treatment the window-cap chip below already uses. */
  .att.dark i {
    background: transparent;
    border: 1px solid currentColor;
  }
  /* The window-cap chip (#801): the drawing's `.fc-dim` -- ink-2 text on
     the hairline border `.att` already carries, and the same hollow "○"
     the dark chip draws, in its own ink rather than the alarm's. `.att`
     is already ink-2 and already bordered, so this rule is only the
     circle. */
  .att.dim i {
    background: transparent;
    border: 1px solid currentColor;
  }

  .state-msg {
    color: var(--o-ink2);
    font-size: 14px;
    padding: 20px 0;
  }
  .state-block {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 2px;
  }
  .state-block .state-msg {
    padding: 0;
    font-size: 15px;
  }
  .state-sub {
    margin: 0;
    max-width: 460px;
    color: var(--o-ink3, var(--o-ink2));
    font-size: 12.5px;
  }
  /* ── the rig ─────────────────────────────────────────────────────── */
  .rig {
    flex: 1;
    /* Whatever height is left, and no more (#1204). A floor here used to
       be harmless because the scene itself scrolled; with the scene
       fixed, a floor taller than the space available would push the
       fall's own foot off the bottom of a short window instead. The rig
       scrolls inside itself, so even a short one reaches all of its
       own drawing. */
    min-height: 0;
    display: flex;
    justify-content: center;
    /* The rig is drawn at its own pixel size, 800 units tall, which is
       more than a 1366×768 screen has room for: the foot -- the port
       labels and each band's "+n quieter ▸" -- fell off the bottom with
       no way to reach it (#1141). It scrolls to the foot instead of
       being scaled down to fit, because scaling shrinks the labels
       through the app's 8px legibility floor and undoes the deliberate
       band width #722 chose. `onwheel` above only ever acts on a
       horizontal wheel, so an ordinary scroll down reaches the foot. */
    overflow-y: auto;
    overscroll-behavior-y: contain;
  }
  .rig svg {
    /* No width: 100% here (#722) -- the svg's own width/height
       attributes (set in the template from the sizing policy above) are
       its real size; `justify-content: center` on `.rig` centres it,
       which is how a stretch-capped small estate gets to leave empty
       space either side instead of being rescaled to fill the frame. */
    display: block;
    max-width: 100%;
  }
  .rig svg text {
    font-family: var(--font-mono);
  }

  .tlab {
    fill: var(--o-ink3);
    font-size: 11.5px;
  }
  .tlab.now-t {
    fill: var(--now);
  }
  .blab {
    fill: var(--o-ink);
    font-size: 13px;
    font-weight: 700;
    font-family: inherit;
  }
  .bsub {
    fill: var(--o-ink3);
    font-size: 10px;
    font-family: inherit;
  }
  .chip {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.07em;
    font-family: inherit;
  }
  .ch-ok {
    fill: var(--o-ok);
  }
  .ch-bad {
    fill: var(--o-drop);
  }
  .ch-mut {
    fill: var(--o-ink3);
  }
  .band-head {
    cursor: pointer;
  }
  .head-hit {
    fill: transparent;
  }
  .band-head:hover .head-hit {
    fill: color-mix(in srgb, var(--fg) 5%, transparent);
  }
  .band-head:focus-visible {
    outline: none;
  }
  .band-head:focus-visible .head-hit {
    stroke: var(--accent);
    stroke-width: 1.5;
  }

  /* ── spectrum ────────────────────────────────────────────────────── */
  .spec {
    fill: none;
    stroke-width: 1.4;
  }
  .spec.accept {
    stroke: var(--o-acc);
  }
  .spec.drop {
    stroke: var(--o-drop);
  }
  .spec.nat {
    stroke: var(--o-nat);
  }
  .spec.other {
    stroke: var(--o-other);
  }
  .spec-floor {
    stroke: var(--o-grid2);
    stroke-width: 1;
  }
  .dark-baseline {
    stroke: var(--o-grid2);
    stroke-width: 1;
    stroke-dasharray: 2 4;
  }
  .plab {
    fill: var(--o-ink2);
    font-size: 10px;
  }
  .plab.accept {
    fill: var(--o-acc);
  }
  .plab.drop {
    fill: var(--o-drop);
  }
  .plab.nat {
    fill: var(--o-nat);
  }
  .plab.other {
    fill: var(--o-ink2);
  }

  /* ── the NOW edge ────────────────────────────────────────────────── */
  .nowline {
    stroke: var(--now);
    stroke-width: 1.6;
  }
  .now-caption {
    fill: var(--now);
    font-size: 12px;
    font-weight: 700;
  }
  .now-dot {
    fill: var(--now);
  }
  @media (prefers-reduced-motion: no-preference) {
    .nowline,
    .now-dot {
      animation: fall-pulse 1.4s ease-in-out infinite;
    }
  }
  @keyframes fall-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  /* ── the fall ────────────────────────────────────────────────────── */
  .ramp-hi {
    stop-color: color-mix(in srgb, var(--fall-drop) 16%, transparent);
  }
  .ramp-lo {
    stop-color: color-mix(in srgb, var(--fall-drop) 2%, transparent);
  }
  .glow-outer {
    fill: color-mix(in srgb, var(--o-acc) 10%, transparent);
  }
  .glow-inner {
    fill: color-mix(in srgb, var(--o-acc) 14%, transparent);
  }
  .mark.accept {
    fill: var(--o-acc);
    color: var(--o-acc);
  }
  .mark.drop {
    fill: var(--o-drop);
    color: var(--o-drop);
  }
  .mark.nat {
    fill: var(--o-nat);
    color: var(--o-nat);
  }
  .mark.other {
    fill: var(--o-other);
    color: var(--o-other);
  }
  .mark {
    filter: drop-shadow(0 0 1.6px currentColor);
  }
  .darkband {
    fill: url(#fall-hatch);
    opacity: 0.45;
  }
  .hatch-line {
    stroke: var(--o-grid2);
    stroke-width: 1.5;
  }
  .anno {
    fill: var(--o-ink3);
    font-size: 10.5px;
  }
  .anno.bad-anno {
    fill: var(--o-drop);
  }
  .anno.strong {
    font-weight: 700;
  }
  .horizon {
    stroke: var(--o-drop);
    stroke-width: 1;
    stroke-dasharray: 2 6;
    opacity: 0.55;
    /* Decorative: a dashed line drawn the full width of the rig, over
       every band's own carrier-hit rects at that row. No handler, no
       role -- same click-through shape as .flag-mark below. */
    pointer-events: none;
  }
  /* #1026: the flag badge (ring, core dot and its "◉ type · time" label)
     is declared presentational (aria-hidden, template above) but drew
     with no pointer-events rule, so its own painted area -- the ring,
     the label text, whichever the flag's own time happens to land on --
     sat on top of the carrier-hit rect for the very carrier it names and
     silently ate the click meant for it (live-waterfall.mjs's click on
     ".carrier-hit" timed out, Playwright naming this g's subtree as the
     interceptor). There is nothing on the badge worth clicking -- the
     carrier underneath already opens the same boundary in Stream -- so
     this passes every pointer straight through to it.
     .flag-ring/.flag-core inherit this (SVG's pointer-events cascades
     like any other presentation property; neither sets its own). */
  .flag-mark {
    pointer-events: none;
  }
  .flag-ring {
    fill: var(--fall-canvas);
    stroke: var(--o-drop);
    stroke-width: 1.4;
  }
  .flag-core {
    fill: var(--o-drop);
  }

  .carrier-hit {
    fill: transparent;
    cursor: pointer;
  }
  .carrier-hit:hover,
  .carrier-hit:focus-visible {
    fill: color-mix(in srgb, var(--accent) 8%, transparent);
    outline: none;
  }
  .carrier-hit:focus-visible {
    stroke: var(--accent);
    stroke-width: 1;
  }

  /* The drawing's own `.quieter` (the-whole.html #s2): ink-3 at rest,
     the accent under the hand -- the same ink its focus ring already
     used here, so hover and keyboard focus now answer alike. */
  .quieter {
    fill: var(--o-ink3);
    font-size: 10.5px;
    cursor: pointer;
  }
  .quieter:hover {
    fill: var(--accent);
  }
  .quieter:focus-visible {
    outline: none;
    fill: var(--accent);
  }

  /* ── the overview strip (#722 amendment, 2026-08-31): replaces the
     pager -- see the template comment above the `{#if maxStart > 0}`
     block for what it is. Thin and along the top of the scene, not the
     middle, and carries no visible text of its own (round 30 README
     §5).
     #731: it worked but didn't read as a control, so it now sits in a
     faint recessed rail (background + hairline border, built from the
     same --o-grid2 tint used for borders elsewhere in this file -- no
     new colours), the lit run's two ends get a light bracket so the
     run reads as one thumb rather than several bright ticks, hovering
     grows the rail by 3px while margin-bottom shrinks by the same
     amount (the box `.ovstrip` + its margin occupies stays fixed, so
     `.rig` below never moves), and the cursor is grab/grabbing instead
     of a plain pointer. Still no text, numbers or arrows (round 30
     README §5) -- purely a look-and-feel change. */
  .ovstrip {
    display: flex;
    align-items: stretch;
    gap: 1px;
    --rail: 6px;
    height: var(--rail);
    margin: 2px 0 10px;
    padding: 1px;
    border-radius: 3px;
    background: var(--o-grid2);
    border: 1px solid var(--o-grid2);
    cursor: grab;
    touch-action: none;
    transition: height 150ms ease, margin-bottom 150ms ease;
  }
  .ovstrip:hover {
    --rail: 9px;
    margin-bottom: 7px;
  }
  .ovstrip.dragging {
    cursor: grabbing;
  }
  /* #984: focus lights the rail's own hairline rather than drawing a
     2px ring 2px outside it -- the ring read as a second box around a
     6px control, and pointerdown's focus() put it up on every mouse
     drag too, not only from the keyboard. */
  .ovstrip:focus-visible {
    outline: none;
    border-color: var(--accent);
  }
  .ovtick {
    flex: 1;
    min-width: 1px;
    border-radius: 1px;
    opacity: 0.32;
    transition: opacity 150ms ease;
  }
  .ovstrip:hover .ovtick {
    opacity: 0.55;
  }
  /* #985 (owner, 2026-09-06): the lit run bulges like a lens -- each
     tick stands proud of the rail by --lens (0 at the run's ends, 1 in
     the middle, set per tick from stripLens), and the two end ticks
     come to a point in their own colour. The #731 light edge on the
     ends is gone: "just the block colour of the segment is fine". */
  .ovtick.inwin {
    opacity: 1;
    align-self: center;
    /* --rail in px, not 100%: a percentage here resolved to ~2px in
       Chrome (thinner than the rail at the run's ends), so the ends
       now sit exactly at rail height and the middle 10px above it. */
    height: calc(var(--rail) + var(--lens, 0) * 10px);
  }
  .ovtick.inwin-start {
    clip-path: polygon(4px 0, 100% 0, 100% 100%, 4px 100%, 0 50%);
  }
  .ovtick.inwin-end {
    clip-path: polygon(0 0, calc(100% - 4px) 0, 100% 50%, calc(100% - 4px) 100%, 0 100%);
  }
  /* perPage === 1: the run's first and last tick are the same element,
     so it needs both points. Three classes outranks two, so this
     always applies over them when both match. */
  .ovtick.inwin-start.inwin-end {
    clip-path: polygon(4px 0, calc(100% - 4px) 0, 100% 50%, calc(100% - 4px) 100%, 4px 100%, 0 50%);
  }

  /* ── the foot: the (i), and (when enabled) the window caption ────── */
  .fall-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .ibtn {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1px solid var(--o-grid2);
    background: transparent;
    color: var(--o-ink3);
    font: italic 600 11px Georgia, serif;
    padding: 0;
    cursor: pointer;
    line-height: 1;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
  }
  .ibtn:hover {
    color: var(--accent);
    border-color: var(--accent);
  }
  /* DB-IP's credit: small and dim, on the (i)'s own line at the right,
     so its coming and going moves nothing -- the foot is already as tall
     as the (i). */
  .geo-credit {
    font-size: 10.5px;
    line-height: 1;
    color: var(--o-ink3);
    opacity: 0.8;
    text-decoration: none;
  }
  .geo-credit:hover {
    color: var(--accent);
    opacity: 1;
  }
  .window-caption {
    margin: 0;
    font-size: 11.5px;
    color: var(--o-ink3);
    font-family: var(--font-mono);
  }
</style>
