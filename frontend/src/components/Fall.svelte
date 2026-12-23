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
  import { appState } from '../lib/state.svelte'
  import AccountMenu from './AccountMenu.svelte'
  import { fallState, laneColors, openBoundaryInStream as openInStream, type FallBoundary } from '../lib/fall.svelte'
  import {
    createFallModel,
    SPANS,
    UNMATCHED_KEY,
    WINDOW_LIMIT,
    lineKeyFor,
    windowLinesByRibbon,
    portOf,
    ribbonKey,
    unmatchedExplanation,
    type BandView,
  } from '../lib/fallModel.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { flagsBySource } from '../lib/grouping'
  import LineDetail from './LineDetail.svelte'
  import type { ClientEvent, FlagType } from '../lib/types'
  import { FLAG_WORDING, labelFor } from '../lib/metricsSeries'
  import { geoipState } from '../lib/geoip.svelte'
  import { DBIP_URL } from '../lib/geo'
  import { formatHM } from '../lib/format'
  import { themeLoader } from '../themes/loader.svelte'
  import { shownTheme } from '../themes/index'
  import { themeState } from '../lib/theme.svelte'
  import type { FallRigActions } from '../themes/parts'
  import FallRig, { rigCapacity } from './FallRig.svelte'
  import ConnectionIndicator from './ConnectionIndicator.svelte'
  import AlarmCluster from './AlarmCluster.svelte'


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


  // `.rig`'s own measured width (see `bind:clientWidth` in the template),
  // 0 before the first layout pass (or under jsdom). The rig is told it.
  let rigW = $state(0)

  // #1697 step 12b: the drawing inside `.rig` is the fall.rig layer -- a
  // theme's, or the app's own (FallRig.svelte) when the theme has none.
  // The rig says how many bands it can show; until it has, and for a rig
  // that never says, the fall pages as the app's own rig would.
  const Rig = $derived(themeLoader.layer('fall.rig') ?? FallRig)
  let reported = $state<{ rig: unknown; bands: number } | undefined>()
  function onCapacity(bands: number) {
    if (reported?.rig === Rig && reported.bands === bands) return
    reported = { rig: Rig, bands }
  }
  const capacity = $derived(reported && reported.rig === Rig ? reported.bands : rigCapacity(rigW))

  // The fall's model (lib/fallModel.svelte.ts, #1697 step 12a): the span,
  // the window, the bands and their paging. The rig draws them.
  const model = createFallModel({ capacity: () => capacity })
  const span = $derived(model.span)
  const buckets = $derived(model.buckets)
  const windowStart = $derived(model.windowStart)
  const windowEnd = $derived(model.windowEnd)
  const windowEvents = $derived(model.windowEvents)
  const windowHasMore = $derived(model.windowHasMore)
  const windowLoading = $derived(model.windowLoading)
  const windowError = $derived(model.windowError)
  const allBands = $derived(model.allBands)
  const darkBands = $derived(model.darkBands)
  const unmatchedBand = $derived(model.unmatchedBand)
  const laneMap = $derived(model.laneMap)
  const maxPerPage = $derived(model.maxPerPage)
  const totalPages = $derived(model.totalPages)
  const perPage = $derived(model.perPage)
  const maxStart = $derived(model.maxStart)
  const pageBands = $derived(model.pageBands)
  const flagChips = $derived(model.flagChips)
  const flagMarks = $derived(Object.fromEntries(pageBands.map((b) => [b.key, b.flagMarks])))

  // The line a rig has chosen (#1697 part 2); the app's own rig draws none. #1697 12d: the fall holds it and shows it in
  // Line detail beside `.rig` when the theme asks for the side panel (ThemeParts.lineDetail) and there is room, the
  // sheet otherwise. The panel holds the line itself, so it stays open, and right, when the window no longer holds it.
  let chosenLine = $state.raw<ClientEvent | null>(null)
  // what had focus when a line was first chosen (the ribbon), for Escape and Close to go back to
  let lineOpener: HTMLElement | null = null
  const actions: FallRigActions = {
    openBand: (b: BandView) => openInStream(b),
    openCarrier: (b: BandView, port: number) => openInStream(b, port),
    openQuieter: (b: BandView) => openInStream(b),
    chooseLine: (line: ClientEvent | null) => {
      if (!line) return closeLine()
      if (!chosenLine) {
        const a = document.activeElement
        lineOpener = a instanceof HTMLElement || a instanceof SVGElement ? (a as unknown as HTMLElement) : null
      }
      chosenLine = line
    },
  }

  // "show on the fall" from Stream's Line detail: the fall opens at 15 m with that line chosen
  const handed = fallState.takeLineToShow()
  if (handed) {
    model.span = '15m'
    chosenLine = handed
  }

  function closeLine() {
    chosenLine = null
    const back = lineOpener?.isConnected ? lineOpener : rigEl?.querySelector<HTMLElement>('.carrier-hit')
    lineOpener = null
    back?.focus()
  }

  // which band a line is in, over every boundary; the rig and the panel count a ribbon's lines with it
  const lineKey = $derived(lineKeyFor(fallState.boundaries))
  const chosenRibbon = $derived.by(() => {
    if (!chosenLine) return null
    const list = windowLinesByRibbon(windowEvents, lineKey, windowStart, windowEnd).get(ribbonKey(lineKey(chosenLine), portOf(chosenLine))) ?? []
    const at = list.findIndex((e) => e.id === chosenLine!.id)
    return { list, at }
  })
  const chosenPlace = $derived(chosenRibbon && chosenRibbon.at >= 0 ? { n: chosenRibbon.at + 1, of: chosenRibbon.list.length } : null)
  function stepLine(d: -1 | 1) {
    if (!chosenRibbon || chosenRibbon.at < 0) return
    const next = chosenRibbon.list[chosenRibbon.at + d]
    if (next) chosenLine = next
  }
  // "show in stream": the line's boundary (the unmatched band when none) and port
  const chosenGo = $derived.by(() => {
    if (!chosenLine) return undefined
    const line = chosenLine
    const key = lineKey(line)
    const band = key === UNMATCHED_KEY ? allBands.find((b) => b.key === key) : fallState.boundaries.find((b) => b.key === key)
    if (!band) return undefined
    return { label: 'show in stream', run: () => openInStream(band, portOf(line)) }
  })

  const lineAsideAsked = $derived(themeLoader.parts?.lineDetail === 'aside')
  // #1752 item 1: a flag's type in the attention chips, in capitals unless the shown theme writes it in sentence case
  // (the registry's chipCase). Read from the document, which follows themeState.id.
  const chipSentence = $derived.by(() => {
    void themeState.id
    return shownTheme().chipCase === 'sentence'
  })
  function chipType(type: string): string {
    // A built-in type is spelled from its key; a custom detection's key is a
    // definition id, so it reads by name (#1799).
    const words = Object.hasOwn(FLAG_WORDING, type) ? type.replace(/_/g, ' ') : labelFor(type as FlagType)
    return chipSentence ? words.charAt(0).toUpperCase() + words.slice(1) : words.toUpperCase()
  }
  // the stage's width; until it has been read once (stageKnown) no panel is mounted, so a line chosen at the first paint
  // (one Stream handed over) never mounts the side panel and then swaps it for the sheet, taking focus twice. 0 once
  // read means no layout to read (as in a test's DOM): the side panel.
  let stageW = $state(0)
  let stageKnown = $state(false)
  let stageEl = $state<HTMLDivElement | undefined>()
  $effect(() => {
    if (!stageEl || stageKnown) return
    stageW = stageEl.clientWidth
    stageKnown = true
  })
  // the panel's 320 px and its 12 px gap, and the least the pour is left with beside it
  const LINE_ASIDE_SPAN = 332
  const RIG_MIN = 560
  // (a phone is narrower than this, so it gets the sheet, as Stream's does)
  const lineAside = $derived(lineAsideAsked && (stageW === 0 || stageW - LINE_ASIDE_SPAN >= RIG_MIN))
  const deviceName = (id: string) => appState.devices.find((d) => d.id === id)?.name ?? id
  const sourceFlags = $derived(chosenLine ? (flagsBySource(flagsState.list).get(chosenLine.srcIp ?? '') ?? []) : [])
  let rigEl = $state<HTMLDivElement | undefined>()


  function clampStart(n: number): number {
    return Math.min(maxStart, Math.max(0, n))
  }

  // The strip's own value text: the one place a screen reader learns
  // which boundaries are actually drawn, since the strip itself carries
  // no visible words (round 30 README §5, "no apparatus ... anywhere").
  const stripValueText = $derived.by(() => {
    if (allBands.length === 0) return ''
    const from = model.viewStart + 1
    const to = Math.min(allBands.length, model.viewStart + perPage)
    return `showing boundaries ${from} to ${to} of ${allBands.length}`
  })

  let stripEl = $state<HTMLElement | undefined>()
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
    return Math.sin((Math.PI * (i - model.viewStart)) / (perPage - 1))
  }

  function onStripPointerMove(e: PointerEvent) {
    model.viewStart = viewStartFromClientX(e.clientX)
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
    model.viewStart = viewStartFromClientX(e.clientX)
    window.addEventListener('pointermove', onStripPointerMove)
    window.addEventListener('pointerup', onStripPointerUp, { once: true })
    e.preventDefault()
  }

  function onStripKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      model.viewStart = clampStart(model.viewStart - 1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      model.viewStart = clampStart(model.viewStart + 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      model.viewStart = 0
    } else if (e.key === 'End') {
      e.preventDefault()
      model.viewStart = maxStart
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
    if ((dir > 0 && model.viewStart >= maxStart) || (dir < 0 && model.viewStart <= 0)) return
    e.preventDefault()
    wheelCarry += e.deltaX
    while (Math.abs(wheelCarry) >= STRIP_WHEEL_STEP_PX) {
      const step = wheelCarry > 0 ? 1 : -1
      model.viewStart = clampStart(model.viewStart + step)
      wheelCarry -= step * STRIP_WHEEL_STEP_PX
    }
  }


  // #1663: the theme's replacement for the fall's ground, if it has one.
  const Ground = $derived(themeLoader.layer('fall.ground'))
  // #1727: the theme's own head, if it has one: it draws the bar, the overview strip and the range in its place
  const Head = $derived(themeLoader.layer('fall.head'))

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
  <!-- #1663: the fall's ground is the first layer a theme may replace. -->
  {#if Ground}
    <Ground />
  {/if}
  {#if Head}
    <Head
      {span}
      setSpan={(id) => (model.span = id)}
      bands={allBands}
      laneColors={laneMap}
      viewStart={model.viewStart}
      {perPage}
      {maxStart}
      loading={fallState.loading}
      strip={{
        attach: (el) => (stripEl = el),
        pointerdown: onStripPointerDown,
        keydown: onStripKeydown,
        dragging: stripDragging,
        valueText: stripValueText,
      }}
    />
  {:else}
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
            <button type="button" class="rng" class:on={span === s.id} aria-pressed={span === s.id} onclick={() => (model.span = s.id)}>
              {s.label}
            </button>
          {/each}
        </div>
        <ConnectionIndicator />
        <AlarmCluster />
        <AccountMenu />
      </div>
    </div>
  {/if}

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
        <!-- the detail is its own span only where the theme asks for sentence case (Glass, which shows it muted);
             elsewhere it stays in the one run of text, so Atlas II's chip is one flex item as before -->
        <i></i>{chipType(f.type)}{f.n > 1 ? ` ×${f.n}` : ''}{#if chipSentence}<span
            > — {f.hm}{f.boundaryLabel ? ` · ${f.boundaryLabel}` : ''}</span
          >{:else}{` — ${f.hm}${f.boundaryLabel ? ` · ${f.boundaryLabel}` : ''}`}{/if}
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

  <!-- #1697 12d: under a theme that asks for the side panel, the pour and Line detail sit side by side in a stage
       that is there whether a line is chosen or not, so choosing one never remounts the rig. -->
  {#if lineAsideAsked}
    <div class="fall-stage" bind:this={stageEl} bind:clientWidth={stageW}>
      <div class="fall-main">
        {@render body()}
      </div>
      {#if chosenLine && stageKnown && lineAside}
        <LineDetail
          mode="aside"
          event={chosenLine}
          deviceName={deviceName(chosenLine.deviceId)}
          {sourceFlags}
          place={chosenPlace}
          step={stepLine}
          go={chosenGo}
          onClose={closeLine}
        />
      {/if}
    </div>
  {:else}
    {@render body()}
  {/if}
</div>

{#if chosenLine && !lineAside && (stageKnown || !lineAsideAsked)}
  <LineDetail mode="sheet" event={chosenLine} deviceName={deviceName(chosenLine.deviceId)} onClose={closeLine} />
{/if}

{#snippet body()}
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
         (`model.viewStart` .. `model.viewStart + perPage`) sits bright, the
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
    {#if maxStart > 0 && !Head}
      <div
        class="ovstrip"
        class:dragging={stripDragging}
        role="slider"
        tabindex="0"
        aria-label="Boundaries shown"
        aria-orientation="horizontal"
        aria-valuemin="0"
        aria-valuemax={maxStart}
        aria-valuenow={model.viewStart}
        aria-valuetext={stripValueText}
        bind:this={stripEl}
        onpointerdown={onStripPointerDown}
        onkeydown={onStripKeydown}
      >
        {#each allBands as b, i (b.key)}
          <span
            class="ovtick"
            class:inwin={i >= model.viewStart && i < model.viewStart + perPage}
            class:inwin-start={i === model.viewStart}
            class:inwin-end={i === model.viewStart + perPage - 1}
            style:background-color={laneMap.get(b.key) || 'var(--o-ink3)'}
            style:--lens={i >= model.viewStart && i < model.viewStart + perPage ? stripLens(i) : 0}
            aria-hidden="true"
          ></span>
        {/each}
      </div>
    {/if}
    <div class="rig" bind:clientWidth={rigW} bind:this={rigEl} onwheel={onRigWheel}>
      <!-- #1697 step 12b: the fall.rig layer draws the page in view. -->
      <Rig
        bands={pageBands}
        {span}
        {buckets}
        {windowEvents}
        {windowStart}
        {windowEnd}
        laneColors={laneMap}
        {flagMarks}
        {chosenLine}
        {lineKey}
        lineSpoken={!!chosenLine}
        {actions}
        width={rigW}
        {onCapacity}
      />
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
{/snippet}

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
    padding: var(--space-14) var(--space-20) var(--space-20);
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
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
    gap: var(--space-20);
    flex-wrap: wrap;
  }
  .scname {
    display: flex;
    align-items: baseline;
    gap: var(--space-8);
  }
  .epi {
    font-weight: 400;
    color: var(--o-ink3);
    font-size: var(--text-120);
  }
  .status-cluster {
    margin-left: auto;
    display: flex;
    gap: var(--space-16);
    align-items: center;
  }
  /* Round 30's `.wordmark`, ported field-for-field (same fix as
     SceneBar.svelte's `.wm`/`.wm em`, #683/#700): MIKRO in the bar's own
     near-white ink, not dimmed, with VIEW carrying the accent -- this
     bar draws its own wordmark instead of going through SceneBar (that
     is how it missed the shared fix the first time), so the values are
     restated here rather than dimly wide-tracked. */
  .wm {
    font-size: var(--text-150);
    font-weight: 800;
    letter-spacing: var(--tracking-04);
    color: var(--fg);
  }
  .wm em {
    color: var(--accent);
    font-style: normal;
  }
  .span-control {
    display: flex;
    gap: var(--space-2);
  }
  /* Round 30's `.spans`/`.spans span`/`.spans .on` (the-whole.html #s2):
     a compact quiet cluster, the active one lifted only by a subtle
     filled pill -- not the oversized, wide-spaced buttons with a heavy
     amber underline this bar drew before (same class of miss as the
     wordmark above: its own control, not routed through the shared
     switcher). */
  .rng {
    background: transparent;
    border: var(--stroke-1) solid transparent;
    font: var(--text-105) var(--font-mono);
    color: var(--o-ink3);
    padding: var(--space-3) var(--space-9);
    border-radius: var(--radius-6);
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
    gap: var(--space-10);
    align-items: center;
    flex-wrap: wrap;
  }
  /* Sized to the mockup's `.fall-chip` (the-whole.html #s2): font,
     padding and pill height brought down from the oversized, loosely
     spaced pills this bar drew before (owner: "comically oversized"). */
  .att {
    display: inline-flex;
    align-items: center;
    gap: var(--space-7);
    font-size: var(--text-105);
    font-weight: 600;
    letter-spacing: var(--tracking-05);
    font-family: inherit;
    border: var(--stroke-1) solid var(--o-grid2);
    border-radius: var(--radius-12);
    padding: var(--space-3) var(--space-12);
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
    border-radius: var(--radius-circle);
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
      animation: fall-pulse 1.6s var(--ease-in-out) infinite;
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
    border: var(--stroke-1) solid currentColor;
  }
  /* The window-cap chip (#801): the drawing's `.fc-dim` -- ink-2 text on
     the hairline border `.att` already carries, and the same hollow "○"
     the dark chip draws, in its own ink rather than the alarm's. `.att`
     is already ink-2 and already bordered, so this rule is only the
     circle. */
  .att.dim i {
    background: transparent;
    border: var(--stroke-1) solid currentColor;
  }

  .state-msg {
    color: var(--o-ink2);
    font-size: var(--text-140);
    padding: var(--space-20) 0;
  }
  .state-block {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: var(--space-2);
  }
  .state-block .state-msg {
    padding: 0;
    font-size: var(--text-150);
  }
  .state-sub {
    margin: 0;
    max-width: 460px;
    color: var(--o-ink3, var(--o-ink2));
    font-size: var(--text-125);
  }
  /* ── the rig ─────────────────────────────────────────────────────── */
  /* #1697 12d: the pour and Line detail side by side (only under a theme that asks for the side panel) */
  .fall-stage {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .fall-main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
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
  @keyframes fall-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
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
    gap: var(--space-1);
    --rail: 6px;
    height: var(--rail);
    margin: var(--space-2) 0 var(--space-10);
    padding: var(--space-1);
    border-radius: var(--radius-3);
    background: var(--o-grid2);
    border: var(--stroke-1) solid var(--o-grid2);
    cursor: grab;
    touch-action: none;
    transition: height var(--motion-150) var(--ease-default), margin-bottom var(--motion-150) var(--ease-default);
  }
  .ovstrip:hover {
    --rail: 9px;
    margin-bottom: var(--space-7);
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
    transition: opacity var(--motion-150) var(--ease-default);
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
    gap: var(--space-12);
  }
  .ibtn {
    width: 18px;
    height: 18px;
    border-radius: var(--radius-circle);
    border: var(--stroke-1) solid var(--o-grid2);
    background: transparent;
    color: var(--o-ink3);
    font: italic 600 var(--text-110) var(--font-serif-caption);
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
    font-size: var(--text-105);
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
    font-size: var(--text-115);
    color: var(--o-ink3);
    font-family: var(--font-mono);
  }
</style>
