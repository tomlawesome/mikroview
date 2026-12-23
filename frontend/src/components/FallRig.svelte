<script module lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The fall's own rig (#616), the default for the fall.rig layer (#1697
  // step 12b): the drawing inside the scene's `.rig`, moved out of
  // Fall.svelte unchanged. The scene keeps the pane, its wheel, its width
  // and the paging; this draws the page of bands it is given, and says
  // how many bands it can show (rigCapacity below). The geometry and its
  // history are documented where they are declared.
  import { MIN_PITCH } from '../lib/fallModel.svelte'

  const RAIL_W = 76 // the time rail, as RAIL below
  const FALLBACK_FRAME_W = 1600 // as DEFAULT_FRAME_W below

  /**
   * How many bands this rig can show in a pane this wide: as many as fit
   * at the shrink floor (MIN_PITCH) -- past this count the policy stops
   * shrinking and the scene pages instead (#722). The scene also pages by
   * this until a theme's rig has said otherwise.
   */
  export function rigCapacity(paneW: number): number {
    const bandsAreaW = Math.max(0, (paneW || FALLBACK_FRAME_W) - RAIL_W - 4)
    return Math.max(1, Math.floor(bandsAreaW / MIN_PITCH))
  }
</script>

<script lang="ts">
  import {
    SPANS,
    DASH_W,
    IDEAL_PITCH,
    MAX_PITCH,
    GUTTER,
    dominantLane,
    portLabel,
    bandHeadSummary,
    carrierSummary,
    quieterSummary,
    unmatchedExplanation,
    type Lane,
    type Carrier,
    type BandView,
  } from '../lib/fallModel.svelte'
  import { flagTypeWords, isBuiltInFlagType, labelFor } from '../lib/metricsSeries'
  import type { FlagType } from '../lib/types'
  import { formatHM } from '../lib/format'
  import type { FallRigProps } from '../themes/parts'

  let {
    bands,
    span,
    buckets,
    windowStart,
    windowEnd,
    laneColors,
    flagMarks,
    actions,
    width = 0,
    onCapacity,
  }: FallRigProps = $props()

  const spanDef = $derived(SPANS.find((s) => s.id === span)!)
  const marksOf = (b: BandView) => flagMarks[b.key] ?? []

  // This rig's answer to the scene: how many bands fit in the pane.
  const capacity = $derived(rigCapacity(width))
  $effect(() => {
    onCapacity?.(capacity)
  })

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
  // jsdom (tests) and the very first paint report a 0 clientWidth before
  // layout has run; 1600 is both this issue's own verification width and
  // a reasonable fallback meanwhile.
  const DEFAULT_FRAME_W = 1600

  // The pane's own measured width (the scene's `bind:clientWidth` on
  // `.rig`) -- the real budget the policy divides up, falling back to
  // DEFAULT_FRAME_W before the first layout pass (or under jsdom).
  const containerWidth = $derived(width || DEFAULT_FRAME_W)
  const bandsAreaW = $derived(Math.max(0, containerWidth - RAIL - 4))
  // Every page the scene hands over holds the same count, its perPage.
  const perPage = $derived(bands.length)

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
    const slotsSource = bands
    const n = slotsSource.length
    const width = RAIL + n * pitch + 4
    const slots: BandSlot[] = slotsSource.map((band, i) => ({
      band,
      bx: RAIL + i * pitch,
      laneColor: laneColors.get(band.key) || 'var(--o-ink3)',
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
      for (const m of marksOf(slot.band))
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


  function keyActivate(e: KeyboardEvent, fn: () => void) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fn()
    }
  }


  function nowClock(): string {
    return windowEnd ? new Date(windowEnd).toTimeString().slice(0, 8) : ''
  }
</script>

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
              onclick={() => actions.openBand(b)}
              onkeydown={(e) => keyActivate(e, () => actions.openBand(b))}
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
              {:else if marksOf(b).length > 0}
                {@const fired = marksOf(b).reduce((a, m) => (m.idx > a.idx ? m : a), marksOf(b)[0])}
                <text class="chip ch-bad band-caption bad" x={slot.bx + 6} y="50"
                  >✱ {flagTypeWords(fired.type).toUpperCase()}</text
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
                    onclick={() => actions.openCarrier(b, c.port)}
                    onkeydown={(e) => keyActivate(e, () => actions.openCarrier(b, c.port))}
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
                    aria-label={quieterSummary(b)}
                    x={slot.bx + bandW / 2}
                    y={QUIETER_Y}
                    text-anchor="middle"
                    onclick={() => actions.openQuieter(b)}
                    onkeydown={(e) => keyActivate(e, () => actions.openQuieter(b))}>+{b.quieterCount} quieter ▸</text>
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
            {#each marksOf(b) as m, mi (mi)}
              {@const fy = bucketY(m.idx) + bucketH / 2}
              <g class="flag-mark" aria-hidden="true">
                <circle cx={slot.bx + 8} cy={fy} r="5" class="flag-ring" />
                <circle cx={slot.bx + 8} cy={fy} r="1.8" class="flag-core" />
                <text class="anno bad-anno" x={slot.bx + 18} y={fy - 5}
                  >◉ {isBuiltInFlagType(m.type) ? m.type : labelFor(m.type as FlagType)}{m.n > 1 ? ` ×${m.n}` : ''} · {m.hm}</text>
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

<style>
  :global(.rig) svg {
    /* No width: 100% here (#722) -- the svg's own width/height
       attributes (set in the template from the sizing policy above) are
       its real size; `justify-content: center` on `.rig` centres it,
       which is how a stretch-capped small estate gets to leave empty
       space either side instead of being rescaled to fill the frame. */
    display: block;
    max-width: 100%;
  }
  :global(.rig) svg text {
    font-family: var(--font-mono);
  }

  .tlab {
    fill: var(--o-ink3);
    font-size: var(--text-115);
  }
  .tlab.now-t {
    fill: var(--now);
  }
  .blab {
    fill: var(--o-ink);
    font-size: var(--text-130);
    font-weight: 700;
    font-family: inherit;
  }
  .bsub {
    fill: var(--o-ink3);
    font-size: var(--text-100);
    font-family: inherit;
  }
  .chip {
    font-size: var(--text-95);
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
    font-size: var(--text-100);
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
    font-size: var(--text-120);
    font-weight: 700;
  }
  .now-dot {
    fill: var(--now);
  }
  @media (prefers-reduced-motion: no-preference) {
    .nowline,
    .now-dot {
      animation: fall-pulse 1.4s var(--ease-in-out) infinite;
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
    font-size: var(--text-105);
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
    font-size: var(--text-105);
    cursor: pointer;
  }
  .quieter:hover {
    fill: var(--accent);
  }
  .quieter:focus-visible {
    outline: none;
    fill: var(--accent);
  }
</style>
