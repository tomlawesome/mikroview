<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The whisper (issue #644, ratified round-9/round-22/round-23 "amazing!",
  // built to round-29's the-whole.html #wbar/#wsvg/#wline/#wcursor/#wband/
  // #wstat): a quiet full-width strip above the live table carrying the
  // rate curve, drop share, top talker and top port for the last
  // WHISPER_WINDOW_MINUTES -- and it commands the stream.
  //
  // #717 redrew the fence: the old "⧉ fence" pill (arm, then two clicks)
  // sat centred against the curve's own two-row stack and read as a mode
  // with a label rather than something that belongs to the curve. Now
  // the curve does both jobs itself -- a click seeks (unchanged), a drag
  // sets the fence to the range dragged, and a click outside a drawn
  // band both seeks *and* clears it, which is the whole of "clearing".
  // The curve is also the one focusable control: arrow keys move a
  // cursor along it, Enter marks one fence edge then the other, Escape
  // clears. Fencing still dims LiveTable rather than writing to
  // appState.filters, matching the-whole.html's own #wband/.outside
  // {opacity} treatment -- see lib/whisper.svelte.ts.
  //
  // The mockup's own #wstat only ever prints three of the four ratified
  // facts at a time (rolling: rate+drops+talker; seek: rate+drops; fence:
  // drops only) -- an artifact of each branch's demo copy being written
  // separately, not a stated rule about which fact matters when. This
  // shows whichever of the four are actually available for the active
  // window every time. Round 36 settles where "autoscroll: on/off" went:
  // it leaves the prose and becomes the `following` verb in the hand
  // below, so the state is a control rather than a sentence about one.
  //
  // ---- The hand (rounds 36-38, `#s5` `.spans.hand` + `#hwipe`/`#hcsv`)
  //
  // The whisper commands the stream, and its own seek is what stops the
  // lines following -- so the verbs sit right of its facts rather than
  // anywhere else: `following · pause · group` in the span pills'
  // segmented idiom, then `wipe` and `csv ↓` as quiet pills. Before
  // this they had no home at all: round 30 retired the toolbar that
  // carried them and SceneBar recorded them as gaps, which turned
  // Autoscroll from a toggle into a one-way trapdoor (#749).
  //
  // Following is two-way here, which is that defect drawn shut. A seek
  // or a fence turns it off and the pill reads `follow` in the now ink
  // until it is taken; taking it follows again and clears the cursor
  // and the window -- see whisperState.resumeFollowing.
  //
  // `columns ▸` joined this row after csv ↓ per the owner's ruling on
  // #1197: this hand is already control over what the table holds and
  // shows (hold the lines, fold repeats, empty the screen, give a copy),
  // and choosing which columns it draws is one more of those -- not a
  // filter, which is what FilterBar.svelte's own strip is for. It used
  // to live behind that strip's fold, where a reader who never opened it
  // never found the picker at all; FilterBar carries no second copy any
  // more (see the comment on its mobile-only column list, which the
  // ruling left alone).
  import { ringHolds as ringHoldsOf } from '../lib/ringHolds'
  import { appState } from '../lib/state.svelte'
  import { whisperState } from '../lib/whisper.svelte'
  import { groupModeState } from '../lib/groupMode.svelte'
  import { viewportState } from '../lib/viewport.svelte'
  import { columnState } from '../lib/columns.svelte'
  import { downloadEventsCsv } from '../lib/export'
  import { formatEps, formatHM, formatTime } from '../lib/format'
  import {
    WHISPER_WINDOW_MINUTES,
    bucketAt,
    bucketTotal,
    dropShare,
    recentBuckets,
    topPort,
    topTalker,
  } from '../lib/whisperStats'
  import type { ClientEvent, TimeBucket } from '../lib/types'
  import ColumnToggles from './ColumnToggles.svelte'

  // The desktop columns ▸ trigger and its popover (#1197, moved here from
  // FilterBar.svelte's own always-visible strip -- see the top-of-file
  // comment for why this row is where it belongs now). Same disclosure
  // shape as the rest of this file's popovers-that-aren't: closes on a
  // second click of the trigger, on Escape (focus returns to the
  // trigger), or on a click landing outside the panel.
  let columnsOpen = $state(false)
  let columnsMenuEl: HTMLDivElement | undefined = $state()
  let columnsTriggerEl: HTMLButtonElement | undefined = $state()

  function onColumnsWindowClick(e: MouseEvent) {
    const path = e.composedPath()
    if (columnsOpen && columnsMenuEl && !path.includes(columnsMenuEl)) columnsOpen = false
  }

  function onColumnsWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    if (columnsOpen) {
      columnsOpen = false
      columnsTriggerEl?.focus()
    }
  }

  // A drag shorter than this (screen pixels) is a sloppy click, not a
  // fence -- click and drag must never be ambiguous.
  const DRAG_THRESHOLD_PX = 6

  function hm(ms: number): string {
    return formatHM(new Date(ms).toISOString())
  }

  const buckets = $derived(recentBuckets(appState.stats?.timeSeries ?? [], WHISPER_WINDOW_MINUTES))
  const windowStartMs = $derived(buckets.length ? new Date(buckets[0].time).getTime() : null)
  const windowEndMs = $derived(windowStartMs === null ? null : windowStartMs + buckets.length * 60_000)
  const maxTotal = $derived(Math.max(1, ...buckets.map(bucketTotal)))

  // x position (0-1000, the SVG's own viewBox units) for the bucket at
  // index i -- shared by the polyline, the cursor/band and the pointer
  // math below so all of them always agree on where a minute sits.
  function xForIndex(i: number): number {
    return buckets.length > 1 ? (i / (buckets.length - 1)) * 1000 : 500
  }

  function xForMs(ms: number): number {
    if (windowStartMs === null || buckets.length === 0) return 500
    const idx = Math.min(Math.max(Math.floor((ms - windowStartMs) / 60_000), 0), buckets.length - 1)
    return xForIndex(idx)
  }

  function msAtIndex(i: number): number | null {
    const b = buckets[i]
    return b ? new Date(b.time).getTime() : null
  }

  const points = $derived(
    buckets.map((b, i) => `${xForIndex(i)},${30 - (bucketTotal(b) / maxTotal) * 28}`).join(' '),
  )

  // #1697: every bucket empty (a theme draws the line dotted), and the newest point (a theme may mark it)
  const flat = $derived(buckets.every((b) => bucketTotal(b) === 0))
  const endPoint = $derived.by(() => {
    const last = points.split(' ').pop() ?? ''
    const [x, y] = last.split(',')
    return { x, y }
  })

  let svgEl = $state<SVGSVGElement | undefined>()

  // The one focus/hover position on the curve, in bucket-index terms --
  // shared by the mouse (both a plain click and a drag move it) and the
  // keyboard (every arrow key moves it), so one piece of state drives
  // the cursor line and the drag/keyboard fence preview alike.
  let kbIndex = $state<number | null>(null)
  // The keyboard's own pending fence edge -- set by the first Enter,
  // consumed by the second. Never touched by the mouse.
  let kbAnchorIndex = $state<number | null>(null)
  // The mouse's own pending fence edge, from pointerdown -- null again
  // once the gesture ends, whether it turned into a click or a drag.
  let dragAnchorIndex = $state<number | null>(null)
  let dragging = $state(false)
  let announcement = $state('')

  // Plain (non-reactive) bookkeeping for the gesture in progress --
  // nothing on screen reads these directly.
  let activePointerId: number | null = null
  let downClientX = 0
  let downClientY = 0

  function indexFromClientX(clientX: number): number {
    const n = buckets.length
    if (n === 0 || !svgEl) return 0
    const rect = svgEl.getBoundingClientRect()
    const frac = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0
    return n > 1 ? Math.round(frac * (n - 1)) : 0
  }

  function onPointerDown(event: PointerEvent) {
    if (buckets.length === 0 || event.button !== 0) return
    svgEl?.focus()
    downClientX = event.clientX
    downClientY = event.clientY
    activePointerId = event.pointerId
    dragAnchorIndex = indexFromClientX(event.clientX)
    dragging = false
    kbAnchorIndex = null
    kbIndex = dragAnchorIndex
    svgEl?.setPointerCapture?.(event.pointerId)
  }

  function onPointerMove(event: PointerEvent) {
    if (activePointerId === null || event.pointerId !== activePointerId || dragAnchorIndex === null) return
    const dx = event.clientX - downClientX
    const dy = event.clientY - downClientY
    if (!dragging && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) dragging = true
    if (dragging) kbIndex = indexFromClientX(event.clientX)
  }

  function onPointerUp(event: PointerEvent) {
    if (activePointerId === null || event.pointerId !== activePointerId || dragAnchorIndex === null) return
    const endIndex = indexFromClientX(event.clientX)
    if (dragging) {
      const anchorMs = msAtIndex(dragAnchorIndex)
      const endMs = msAtIndex(endIndex)
      if (anchorMs !== null && endMs !== null) {
        const lo = Math.min(anchorMs, endMs)
        const hi = Math.max(anchorMs, endMs)
        whisperState.setFenceRange(lo, hi + 60_000)
        announcement = `Fenced ${hm(lo)}–${hm(hi)}`
      }
      kbIndex = endIndex
    } else {
      const ms = msAtIndex(dragAnchorIndex)
      if (ms !== null) whisperState.seek(ms)
      kbIndex = dragAnchorIndex
    }
    resetDrag()
  }

  function resetDrag() {
    dragging = false
    dragAnchorIndex = null
    activePointerId = null
  }

  function markEdge(idx: number) {
    const ms = msAtIndex(idx)
    if (ms === null) return
    if (kbAnchorIndex === null) {
      kbAnchorIndex = idx
      announcement = `Fence start marked at ${hm(ms)} — move and press Enter again to close it`
      return
    }
    const anchorMs = msAtIndex(kbAnchorIndex)
    kbAnchorIndex = null
    if (anchorMs === null) return
    const lo = Math.min(anchorMs, ms)
    const hi = Math.max(anchorMs, ms)
    whisperState.setFenceRange(lo, hi + 60_000)
    announcement = `Fenced ${hm(lo)}–${hm(hi)}`
  }

  function onKeyDown(event: KeyboardEvent) {
    const n = buckets.length
    if (n === 0) return
    const from = kbIndex ?? n - 1
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        kbIndex = Math.max(0, from - 1)
        break
      case 'ArrowRight':
      case 'ArrowUp':
        kbIndex = Math.min(n - 1, from + 1)
        break
      case 'Home':
        kbIndex = 0
        break
      case 'End':
        kbIndex = n - 1
        break
      case 'Enter':
        markEdge(from)
        break
      case 'Escape':
        if (kbAnchorIndex !== null) {
          kbAnchorIndex = null
          announcement = 'Fence start cleared'
        } else if (whisperState.fenceRange) {
          whisperState.clearFence()
          announcement = 'Fence cleared'
        }
        break
      default:
        return
    }
    event.preventDefault()
  }

  // The cursor marks whichever position is currently live -- the
  // pointer while dragging, the keyboard's own focus otherwise, or a
  // plain seek's single minute. Never more than one applies at a time.
  const cursorMs = $derived(kbIndex !== null ? msAtIndex(kbIndex) : whisperState.seekMs)
  const cursorX = $derived(cursorMs === null ? null : xForMs(cursorMs))

  // The range still being dragged or keyed in -- shown the same way the
  // closed fence is, so there is no visual jump when the gesture ends.
  const previewRange = $derived.by(() => {
    if (dragging && dragAnchorIndex !== null && kbIndex !== null) {
      const s = msAtIndex(Math.min(dragAnchorIndex, kbIndex))
      const e = msAtIndex(Math.max(dragAnchorIndex, kbIndex))
      return s === null || e === null ? null : { start: s, end: e + 60_000 }
    }
    if (kbAnchorIndex !== null && kbIndex !== null) {
      const s = msAtIndex(Math.min(kbAnchorIndex, kbIndex))
      const e = msAtIndex(Math.max(kbAnchorIndex, kbIndex))
      return s === null || e === null ? null : { start: s, end: e + 60_000 }
    }
    return null
  })

  const fenceBand = $derived.by(() => {
    const r = previewRange ?? whisperState.fenceRange
    if (!r) return null
    const x1 = xForMs(r.start)
    const x2 = xForMs(r.end - 1)
    return { x: Math.min(x1, x2), width: Math.max(Math.abs(x2 - x1), 6) }
  })

  // What the curve announces as its value on every move -- read by a
  // screen reader the way a native slider's value is, without a live
  // region talking over the page for something that isn't a mode
  // change (see kbValueText's own doc below for the mode changes that
  // do get a live announcement instead).
  const kbValueText = $derived.by(() => {
    const n = buckets.length
    if (n === 0) return 'No minutes to fence yet'
    const idx = kbIndex ?? n - 1
    const b = buckets[idx]
    const time = hm(new Date(b.time).getTime())
    const total = bucketTotal(b)
    const share = dropShare([b])
    const drops = share === null ? '' : `, ${Math.round(share * 100)}% drops`
    const which = kbAnchorIndex === null ? 'Fence start candidate' : 'Fence end candidate'
    return `${which}: ${time} — ${total} event${total === 1 ? '' : 's'}${drops}`
  })

  type StatWindow =
    | { kind: 'fence'; start: number; end: number }
    | { kind: 'seek'; bucket: TimeBucket; ms: number }
    | { kind: 'rolling' }

  // The stat line's own window: the fence when one is drawn, else a
  // plain seek's single minute, else the whole rolling span -- always
  // exactly one of these three.
  const statWindow = $derived.by((): StatWindow => {
    if (whisperState.fenceRange) return { kind: 'fence', ...whisperState.fenceRange }
    if (whisperState.seekMs !== null) {
      const b = bucketAt(buckets, whisperState.seekMs)
      if (b) return { kind: 'seek', bucket: b, ms: whisperState.seekMs }
    }
    return { kind: 'rolling' }
  })

  const statDropShare = $derived.by(() => {
    if (statWindow.kind === 'fence') {
      const inRange = buckets.filter((b) => {
        const t = new Date(b.time).getTime()
        return t >= statWindow.start && t < statWindow.end
      })
      return dropShare(inRange)
    }
    if (statWindow.kind === 'seek') return dropShare([statWindow.bucket])
    return dropShare(buckets)
  })

  // [start, end) for whichever events belong to the active window --
  // null only when there is no rolling window yet (stats haven't loaded).
  const statRangeMs = $derived.by((): [number, number] | null => {
    if (statWindow.kind === 'fence') return [statWindow.start, statWindow.end]
    if (statWindow.kind === 'seek') return [statWindow.ms, statWindow.ms + 60_000]
    if (windowStartMs === null || windowEndMs === null) return null
    return [windowStartMs, windowEndMs]
  })

  // #1304 E11: the forward scan this replaced (whisperStats.ts's
  // eventsBetween, since removed) walked whatever array it was handed --
  // fine for a bounded slice, but handing it the whole appState.events
  // buffer (up to MAX_CLIENT_EVENTS) meant every
  // statTalker/statPort recompute rescanned the entire live buffer just
  // to pull out a window a few minutes wide. appState.events arrives
  // oldest-first (state.svelte's own append order -- ringHolds above
  // already leans on this same ordering for its span), and every window
  // this panel ever asks about -- rolling, fenced, or a seek -- sits
  // inside the last WHISPER_WINDOW_MINUTES, i.e. at the *end* of the
  // buffer. Scanning backward from the end and stopping the moment an
  // event falls before the window turns that O(buffer) scan into
  // O(events actually in the window). Reversed back to oldest-first
  // before returning so topNBy's tie-breaks (stable-sorted on first
  // insertion order) land on the same event they always did.
  function recentEventsBetween(events: readonly ClientEvent[], startMs: number, endMs: number): ClientEvent[] {
    const out: ClientEvent[] = []
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.receivedAt < startMs) break
      if (e.receivedAt < endMs) out.push(e)
    }
    return out.reverse()
  }

  const statTalker = $derived(statRangeMs ? topTalker(recentEventsBetween(appState.events, ...statRangeMs)) : undefined)
  const statPort = $derived(statRangeMs ? topPort(recentEventsBetween(appState.events, ...statRangeMs)) : undefined)

  const statRate = $derived.by((): number | null => {
    if (statWindow.kind === 'seek') return bucketTotal(statWindow.bucket) / 60
    if (statWindow.kind === 'rolling') return appState.stats?.eventsPerSecond ?? null
    return null // the fence reports a range, not an instantaneous rate
  })

  const statReady = $derived(appState.stats !== null)

  // ---- the hand ----

  // What `csv ↓` would give, said on the control itself rather than
  // discovered by downloading it. The same set the table is drawn from
  // (the buffer this screen holds, under the filter that is on), so the
  // figure and the rows are one thing.
  const heldEvents = $derived(appState.filteredEvents)

  // Round 36's "ring holds 41 m" (#1005): the old buffer-% stat, said as
  // reach rather than a fraction -- how far back the events the stream
  // currently holds go. Off appState.events, the same raw buffer
  // statTalker/statPort read above via recentEventsBetween (not heldEvents,
  // which is the table's own filtered view for csv ↓) -- arrives
  // oldest-first (state.svelte's own append order), so the span is just
  // its two ends, not a scan for a min/max nothing here can put out of
  // order. Two units, space before the letter, matching
  // formatUptimeDaysHours' shape rather than formatDurationShort's
  // compact one -- the whisper's other clauses already read as clock
  // times ("13:47"), not as "5h33m" durations. Null (and so omitted
  // below, same as "no drops recorded yet") under two events: a single
  // line has no reach to name, and "0 m" would read as a hold that just
  // ended rather than one that never started.
  const ringHolds = $derived(ringHoldsOf(appState.events))

  function toggleFollow() {
    if (appState.autoscroll) whisperState.stopFollowing()
    else whisperState.resumeFollowing()
  }

  // hh:mm:ss for a moment the interface is reporting back ("held at",
  // "wiped") -- the same clock the time column reads in, without its
  // milliseconds, which are precision nobody needs to hear a hold in.
  function clock(ms: number): string {
    return formatTime(new Date(ms).toISOString())
  }
</script>

<svelte:window onclick={onColumnsWindowClick} onkeydown={onColumnsWindowKeydown} />

<div
  class="whisper"
  aria-label="The last {WHISPER_WINDOW_MINUTES} minutes, whispered — click the curve to seek, drag to fence a time range"
>
  <div class="wbar">
    <svg
      bind:this={svgEl}
      viewBox="0 0 1000 30"
      preserveAspectRatio="none"
      class="wsvg"
      class:flat
      role="slider"
      tabindex="0"
      aria-label="Event rate curve — click to seek, drag to fence a range; arrow keys move the cursor, Enter marks a fence edge, Escape clears the fence"
      aria-orientation="horizontal"
      aria-valuemin="0"
      aria-valuemax={Math.max(0, buckets.length - 1)}
      aria-valuenow={kbIndex ?? Math.max(0, buckets.length - 1)}
      aria-valuetext={kbValueText}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={resetDrag}
      onlostpointercapture={resetDrag}
      onkeydown={onKeyDown}
    >
      <polyline class="wline" fill="none" points={points} />
      {#if buckets.length > 0}<circle class="wend" cx={endPoint.x} cy={endPoint.y} r="0.01"></circle>{/if}
      {#if fenceBand}
        <rect class="wband" x={fenceBand.x} y="0" width={fenceBand.width} height="30"></rect>
      {/if}
      {#if cursorX !== null}
        <line class="wcursor" x1={cursorX} x2={cursorX} y1="0" y2="30"></line>
      {/if}
    </svg>
    <div class="wtimes">
      <span class="wt0">{windowStartMs !== null ? hm(windowStartMs) : ''}</span>
      <span class="wt1">{windowEndMs !== null ? `${hm(windowEndMs)} · now` : ''}</span>
    </div>
  </div>

  <span class="wstat">
    {#if !statReady}
      <span class="dim">gathering the last {WHISPER_WINDOW_MINUTES} minutes…</span>
    {:else}
      <!-- The two facts the hand creates, ahead of the window's own
           (round 36: `paused` holds the lines and the stat counts what
           waits; a wipe says when it happened). Neither is recoverable
           from the buffer afterwards, which is why appState records the
           moment -- and the wipe clause stands only while the lines are
           still gone, since once they are back "wiped at" is no longer
           what is true of what you are looking at. -->
      {#if appState.paused && appState.pausedAt !== null}
        <b class="k">held at {clock(appState.pausedAt)}</b>
        {' · '}<b class="k">{appState.pendingCount}</b>{' arrived since, waiting · '}
      {:else if appState.wipedAt !== null && appState.events.length === 0}
        <b class="k">wiped {clock(appState.wipedAt)}</b>{' · '}
      {/if}
      <!-- The rate stands down while the stream is held: "34/s now" is a
           reading off a stream the reader has just stopped watching, and
           the held clause above has already said what is happening
           instead. The drawing does the same (round 36's stat drops its
           first clause when paused). The separator rides inside each
           branch rather than after them, so a branch that says nothing
           does not leave a leading "·" behind. -->
      {#if statWindow.kind === 'fence'}
        <b class="k">fenced {hm(statWindow.start)}–{hm(statWindow.end)}</b>{' · '}
      {:else if statRate !== null && !appState.paused}
        <b class="k">{formatEps(statRate)}/s</b>
        {statWindow.kind === 'seek' ? hm(statWindow.ms) : 'now'}{' · '}
      {/if}
      {#if statDropShare === null}
        <span class="dim">no drops recorded yet</span>
      {:else}
        <b class="r">drops {Math.round(statDropShare * 100)}%</b>{statWindow.kind === 'fence' ? ' in the fence' : ''}
      {/if}
      {#if statTalker}
        {' · top talker '}<b class="k">{statTalker}</b>
      {/if}
      {#if statPort}
        {' · top port '}<b class="k">{statPort}</b>
      {/if}
      <!-- Round 36 (#1005): the reach clause, last on the line and kept
           through a pause -- it says what the held buffer is, which
           pausing does not change. -->
      {#if ringHolds}
        {' · ring holds '}<b class="k">{ringHolds}</b>
      {/if}
    {/if}
  </span>

  <!-- The hand. Real buttons, not the mockup's role="button" spans: each
       one is a toggle a keyboard has to reach and a screen reader has to
       be able to read the state of, which aria-pressed on a real button
       gives for nothing. The pills' own look is ported from the drawing
       (`.spans`/`.spans .on`, `.hand .on`, `#hpause.on`, `#hfollow:not(.on)`). -->
  <span class="spans hand" role="group" aria-label="The stream's hand">
    <button
      type="button"
      class="hand-btn follow"
      class:on={appState.autoscroll}
      aria-pressed={appState.autoscroll}
      title={appState.autoscroll
        ? 'Follow the newest line as it arrives — off while you are reading back'
        : 'Following is off — the table stays put where you left it. Follow the newest line again, clearing the cursor and the window'}
      onclick={toggleFollow}>{appState.autoscroll ? 'following' : 'follow'}</button
    >
    <button
      type="button"
      class="hand-btn held"
      class:on={appState.paused}
      aria-pressed={appState.paused}
      title="Hold the lines where they are; what arrives waits, counted"
      onclick={() => appState.togglePause()}>{appState.paused ? 'paused' : 'pause'}</button
    >
    <!-- Absent at phone width, where it would do nothing: below 700px
         LiveTable renders EventCardMobile, which has no grouped-row path
         at all. Carried over from the retired scene-bar control, which
         was hidden there for the same reason -- a toggle that changes
         nothing is worse than one that is not offered. -->
    {#if !viewportState.isMobile}
      <button
        type="button"
        class="hand-btn"
        class:on={groupModeState.enabled}
        aria-pressed={groupModeState.enabled}
        title="Fold repeats of the same line into one, with a count"
        onclick={() => groupModeState.toggle()}>group</button
      >
    {/if}
  </span>

  <button
    type="button"
    class="wpill"
    title="Wipe the lines held on this screen — the server keeps its own"
    onclick={() => appState.clearBuffer()}>wipe</button
  >
  <!-- Says what it gives before it gives it, and is absent as a working
       control when there is nothing to give -- disabled rather than
       hidden, so the way to an export never silently stops existing. -->
  <button
    type="button"
    class="wpill"
    disabled={heldEvents.length === 0}
    title="The lines held on this screen, as a CSV file — {heldEvents.length} rows, every column"
    onclick={() => downloadEventsCsv(heldEvents)}>csv ↓</button
  >

  <!-- #1197 (owner ruling, 2026-09-13): columns ▸ stands on this
       always-visible hand now, after csv ↓ -- not inside FilterBar's
       fold, where an operator who never opens the filters never learned
       the table had hidden columns at all. Same popover panel, same
       persistence, same columnsOpen/columnsMenuEl/columnsTriggerEl state
       -- only the trigger's home moved (#1197), and FilterBar's own copy
       of the trigger/panel is gone: one door to this panel, not two.
       Desktop only -- the mobile drawer keeps its own always-open list
       (FilterBar.svelte). The checkbox list itself is ColumnToggles.svelte
       now, shared with that drawer rather than duplicated (#1218 audit
       finding 13). -->
  {#if !viewportState.isMobile}
    <div class="columns-menu" bind:this={columnsMenuEl}>
      <button
        type="button"
        class="wpill tf-columns"
        class:on={columnsOpen}
        bind:this={columnsTriggerEl}
        onclick={(e) => {
          e.stopPropagation()
          columnsOpen = !columnsOpen
        }}
        aria-haspopup="true"
        aria-expanded={columnsOpen}
        aria-label="Choose which columns the stream shows"
        title="Choose which columns the stream shows">columns ▸</button
      >
      {#if columnsOpen}
        <div class="col-toggles col-panel" role="group" aria-label="Choose which columns the stream shows">
          <ColumnToggles />
          <!-- One click undoes a bad drag. Disabled once every width
               already matches DEFAULT_WIDTHS -- nothing to reset, same
               idiom csv ↓'s own disabled state uses for "nothing to
               give". -->
          <button
            type="button"
            class="col-reset"
            onclick={() => columnState.reset()}
            disabled={columnState.isDefault}
            title="Reset every column back to its default width"
            >reset widths</button
          >
        </div>
      {/if}
    </div>
  {/if}

  <p class="sr-only" role="status">{announcement}</p>
</div>

<style>
  .whisper {
    display: flex;
    gap: var(--space-14);
    align-items: center;
    padding: var(--space-2) 0 var(--space-6);
    /* #1197's own move: neither .card nor .card-body (the shared
       ancestor of this row and LiveTable's .table-wrap) is itself a
       stacking context, so a descendant's z-index and .table-wrap's
       sticky header cells' own (.header-cell, z-index 2-4) climb straight
       past both and are compared as if they were siblings at the
       document root -- the same defect FilterBar's own .bar.thin
       comment recorded for the fold-out strip, caught there as the
       header painting straight through the open column panel despite
       its z-index of 40 nominally outranking it. This row sits directly
       above LiveTable in that same flex column, so it inherits the same
       fix: position + a z-index clear of LiveTable's own puts it in the
       race and gives the columns ▸ panel (below) the header's own
       weapon back. */
    position: relative;
    z-index: 10;
  }

  .wbar {
    position: relative;
    flex: 1;
    min-width: 0;
  }

  .wsvg {
    display: block;
    width: 100%;
    height: 30px;
    cursor: crosshair;
    outline: none;
  }

  .wsvg:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-3);
  }

  .wline {
    stroke: var(--accent);
    stroke-width: 1.3;
    opacity: 0.75;
  }

  .wend,
  .wsvg.flat .wend {
    display: none;
  }

  .wband {
    fill: color-mix(in srgb, var(--now) 13%, transparent);
    stroke: color-mix(in srgb, var(--now) 50%, transparent);
    stroke-width: 0.5;
  }

  .wcursor {
    stroke: var(--now);
    stroke-width: 1.4;
  }

  .wtimes {
    display: flex;
    justify-content: space-between;
    margin-top: var(--space-2);
    font: var(--text-90) var(--font-mono);
    color: var(--fg-dim);
  }

  .wstat {
    flex: none;
    font: var(--text-110) var(--font-mono);
    color: var(--fg-dim);
    white-space: nowrap;
  }

  .wstat .k {
    color: var(--fg-muted);
    font-weight: 600;
  }

  .wstat .r {
    color: var(--fall-drop);
    font-weight: 600;
  }

  .wstat .dim {
    color: var(--fg-dim);
  }

  /* Round 30's `.spans` idiom, which the span pills on the filter line
     already wear -- the hand borrows it rather than inventing a third
     kind of toggle for the same page. */
  .spans {
    flex: none;
    display: flex;
    gap: var(--space-2);
    font: var(--text-105) var(--font-mono);
    color: var(--fg-dim);
  }

  .hand-btn {
    padding: var(--space-3) var(--space-9);
    border-radius: var(--radius-6);
    /* Transparent at rest rather than absent, so a pill lighting up
       does not shove its neighbours a pixel sideways. */
    border: var(--stroke-1) solid transparent;
    background: transparent;
    font: inherit;
    color: inherit;
    cursor: pointer;
    white-space: nowrap;
  }

  .hand-btn:hover {
    color: var(--fg);
  }

  .hand-btn.on {
    color: var(--accent);
    background: var(--bg-elevated);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  }

  /* A hold is attention, not alarm, so it takes the now ink -- the same
     ink the cursor and the fence band are already drawn in. */
  .hand-btn.held.on {
    color: var(--now);
    background: var(--bg-elevated);
    border-color: color-mix(in srgb, var(--now) 50%, transparent);
  }

  /* "Held is a state worth noticing: the way back wears the now ink
     until it is taken" (round 36). This is the one control here that is
     louder switched *off* than on, and deliberately so -- a stream that
     has quietly stopped following is exactly what #749 was. */
  .hand-btn.follow:not(.on) {
    color: var(--now);
    border-color: color-mix(in srgb, var(--now) 50%, transparent);
  }

  .hand-btn:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }

  /* `wipe` and `csv ↓`: quiet pills, from the drawing's own `.wfence`. */
  .wpill {
    flex: none;
    font: 600 var(--text-100) var(--font-mono);
    letter-spacing: var(--tracking-06);
    color: var(--fg-dim);
    background: transparent;
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-pill);
    padding: var(--space-3) var(--space-12);
    cursor: pointer;
    white-space: nowrap;
  }

  .wpill:hover:not(:disabled) {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .wpill:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  /* columns ▸ (#1197, moved from FilterBar.svelte): a .wpill like wipe
     and csv ↓ either side of it, plus its own open-state ink so the
     picker being open reads as clearly here as `pause`/`group` do above. */
  .columns-menu {
    position: relative;
  }

  .tf-columns.on {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  }

  /* Floats over the row (the account menu's dress, same as
     FilterPresetsMenu's .fpmenu) instead of joining the flex flow, so
     opening it never pushes anything after it onto another line. */
  .col-panel {
    position: absolute;
    top: calc(100% + 6px);
    /* Right-anchored, not left: the trigger is the last pill on the row,
       so a panel opening rightward from there would run past the
       viewport edge (the defect this ported from, FilterBar's own #710).
       Opening leftward keeps it over the row that's already on screen. */
    right: 0;
    z-index: 40;
    width: 320px;
    max-width: 80vw;
    padding: var(--space-10) var(--space-14);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-10);
    box-shadow: 0 10px 30px var(--shadow-menu);
    cursor: default;
  }

  .col-toggles {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4) var(--space-14);
  }

  /* .col-toggle/.col-group-heading are ColumnToggles.svelte's own
     styles now (#1218 audit finding 13) -- this container's flex
     layout is all that stays here. */

  /* One click undoes a bad drag, set off from the checkboxes above it by
     the same hairline .col-group-heading already uses, so it doesn't
     read as one more column toggle. */
  .col-reset {
    display: block;
    width: 100%;
    margin-top: var(--space-8);
    padding: var(--space-8) 0 0;
    border: none;
    border-top: var(--stroke-1) solid var(--border);
    background: none;
    color: var(--fg-dim);
    font: var(--text-110) var(--font-mono);
    text-align: left;
    cursor: pointer;
  }

  .col-reset:hover:not(:disabled) {
    color: var(--fg);
  }

  .col-reset:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .col-reset:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }

  /* Clipped rather than hidden -- display:none would remove the live
     region from the accessibility tree and silence every announcement. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @media (max-width: 900px) {
    .whisper {
      flex-wrap: wrap;
    }

    .wstat {
      flex-basis: 100%;
      white-space: normal;
    }
  }
</style>
