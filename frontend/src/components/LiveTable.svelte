<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import { appState, applyFilters } from '../lib/state.svelte'
  import { whisperState } from '../lib/whisper.svelte'
  import { authState } from '../lib/auth.svelte'
  import { MAX_RENDERED_ROWS } from '../lib/constants'
  import { formatTime } from '../lib/format'
  import { ringHolds } from '../lib/ringHolds'
  import { buildFilterChips } from '../lib/filterChips'
  import { emptyFilters } from '../lib/types'
  import { focusFilterBox } from '../lib/filterFocus'
  import { columnState } from '../lib/columns.svelte'
  import { groupModeState } from '../lib/groupMode.svelte'
  import { flagsBySource, groupEvents, drawerEvents, hiddenInDrawer } from '../lib/grouping'
  import { flagsState } from '../lib/flags.svelte'
  import { viewportState } from '../lib/viewport.svelte'
  import type { ClientEvent, FirewallEvent } from '../lib/types'
  import EventRow from './EventRow.svelte'
  import EventCardMobile from './EventCardMobile.svelte'
  import LineDetail from './LineDetail.svelte'
  import { themeLoader } from '../themes/loader.svelte'
  import GhostRows from './GhostRows.svelte'
  import FailureLine from './FailureLine.svelte'
  import { scrollFades } from '../lib/scrollFades'
  import { wizardState } from '../lib/wizard.svelte'

  // Both optional -- default to the live view's own state, so the
  // existing `<LiveTable />` call site (App.svelte's 'live' branch)
  // needs no change. A caller with its own independent event set,
  // filtered by some criteria the global FilterBar can't express, still
  // gets the same columns, resize handles, and EventRow click-to-filter
  // behavior for free. No current production caller does this (the old
  // Control Ports tab did, before #243 replaced it with Watchlist.svelte,
  // which shows watched destinations rather than a filtered event table)
  // -- kept for a future caller with the same shape, and exercised
  // directly by this component's own tests below.
  //
  // honorAutoscroll defaults true (the live view's own toolbar toggle
  // applies here) -- a caller with its own event set and no Autoscroll
  // control of its own would pass false, since the global toggle
  // freezing an unrelated table it doesn't render a control for would be
  // surprising, not helpful. Kept separate from "was an `events` prop
  // passed" so tests can supply a fixture `events` array while still
  // exercising the live view's freeze behavior.
  let {
    events,
    emptyMessage,
    honorAutoscroll = true,
  }: { events?: ClientEvent[]; emptyMessage?: string; honorAutoscroll?: boolean } = $props()

  let bodyEl: HTMLDivElement | undefined = $state()
  let gridEl: HTMLDivElement | undefined = $state()
  // Which event's EventDetailSheet.svelte is open -- null means none.
  // Originally issue #85's mobile card layout only; #644's squared
  // columns made it every row's detail surface, since the sheet is the
  // one place a row's full detail lives -- raw line, MAC/NAT lookups,
  // and (#717 restored these as columns too, but the sheet still has
  // them) device, chain, interfaces, src port, NAT, MAC. Typed as
  // FirewallEvent, not ClientEvent, to match EventRow/EventCardMobile's
  // own prop type -- applyFilters's declared return type is
  // FirewallEvent[] even though the real objects flowing through it are
  // ClientEvents (see state.svelte.ts), so `rendered` below is typed
  // FirewallEvent[] too.
  let selectedEvent: FirewallEvent | null = $state(null)

  // #1697 13c (ruling part 2): the chosen line opens as round 76's side panel when the applied theme asks for it
  // (ThemeParts.lineDetail, decision 7's scene option) on a window that is not a phone and with room to leave the table
  // 560 px; otherwise the sheet, as it always was. The stage that holds table and panel side by side is there whenever
  // the theme asks, open or not, so opening the panel never remounts the table; its width decides whether the panel
  // fits (0, not yet measured, counts as room).
  const ASIDE_SPAN = 332 // the panel's 320 px and its 12 px gap
  const TABLE_MIN = 560
  const uid = $props.id()
  const detailId = `line-detail-${uid}`
  let stageWidth = $state(0)
  const asideWanted = $derived(themeLoader.parts?.lineDetail === 'aside' && !viewportState.isMobile)
  const asideMode = $derived(asideWanted && (stageWidth === 0 || stageWidth - ASIDE_SPAN >= TABLE_MIN))
  // What opened the line (its time cell), for focus to go back to on close. The panel holds the line itself, so it
  // stays right if the row is evicted; focus then goes to the table's first row.
  let opener: HTMLElement | null = null

  function choose(e: FirewallEvent) {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    selectedEvent = e
    // Following stops so the table no longer jumps back to the newest row; the stream is not held (ruling (c)).
    if (asideMode) appState.stopFollowingForLine()
  }

  function closeDetail() {
    const wasAside = asideMode
    selectedEvent = null
    // the sheet hands focus back itself (its trap remembers its trigger); the panel is not a dialog, so this does
    if (!wasAside) return
    const back = opener?.isConnected ? opener : gridEl?.querySelector<HTMLElement>('.row .time-btn')
    opener = null
    back?.focus()
  }
  let headerEls: (HTMLDivElement | undefined)[] = $state([])

  // Column resize, mounted again by round 36 and drawing nothing at
  // rest: "the boundary reveals itself under the hand -- a hair on the
  // header's edge and a col-resize cursor -- and is otherwise
  // invisible." Round 30 had unmounted it because its own shots showed
  // no handle; what they showed no handle of was the *resting* header,
  // and the answer drawn here is a hover state, not an absent feature.
  // The visible half is entirely CSS (.header-cell::after and
  // .resizer's own hover/active rules below); the drag itself is
  // measureOffsets/handleOffsets/startResize/onResizeMove/endResize.
  // Which boundary is being dragged, twice over: the position (so the
  // handle under the pointer keeps its own `.active` look) and the
  // column's key (so the width lands on the right column whatever the
  // reader has hidden -- see columnState.setWidthForKey).
  let dragIndex = $state<number | null>(null)
  let dragKey: string | null = null
  let dragStartX = 0
  let dragStartWidth = 0

  // Absolutely-positioned children can't rely on percentage/inset-based
  // height (top:0;bottom:0) inside a grid item whose own height comes
  // from `align-self: stretch` -- that height isn't "definite" enough for
  // the browser to resolve the children against, so it collapses to 0.
  // Measuring the real header row height in JS sidesteps that entirely.
  let headerHeight = $state(38)

  // Resize handles are positioned from *measured* column boundaries
  // (getBoundingClientRect), not computed from columnState.widths --
  // several columns are `minmax(0, 1fr)` by default so they fill the
  // available width, and there's no way to know a flexible column's
  // actual rendered size without asking the DOM. Recomputed whenever the
  // grid's own size or template changes.
  let handleOffsets = $state<number[]>([])

  function measureOffsets() {
    if (!gridEl) return
    const gridLeft = gridEl.getBoundingClientRect().left
    handleOffsets = headerEls.slice(0, -1).map((el) => {
      if (!el) return 0
      const r = el.getBoundingClientRect()
      return r.left - gridLeft + r.width
    })
  }

  const deviceNames = $derived.by(() => {
    const map = new Map<string, string>()
    for (const d of appState.devices) map.set(d.id, d.name)
    return map
  })

  // A caller-supplied `events` array is used as-is, never re-filtered by
  // the global FilterBar -- such a caller applies its own, independent
  // match criteria before this ever sees it.
  const liveFiltered = $derived(
    events !== undefined ? events : applyFilters(appState.ageFilteredEvents, appState.filters, appState.ruleMatches),
  )
  const liveRendered = $derived(liveFiltered.slice(-MAX_RENDERED_ROWS))

  // Autoscroll off by the reader's hand (issue #232) means "don't move the
  // view", not just
  // "don't force-jump to the newest row" -- liveRendered is a sliding
  // window over MAX_RENDERED_ROWS, so once the total exceeds that cap,
  // rows keep falling off one end of this array as new ones arrive at
  // the other, regardless of autoscroll, which reads as the page
  // scrolling itself out from under you. (This array itself stays
  // oldest-first -- see displayRendered below for where newest-at-top
  // is actually applied. "Falling off" here is about eviction from the
  // buffer, not about which end of the screen it happens on.)
  //
  // frozenPool captures the RAW pool (pre-filter, post-age-cutoff) once,
  // the moment the stream is held (appState.streamHeld) -- not the
  // already-filtered/sliced liveRendered. Choosing a line in Line detail
  // turns following off without holding the stream (#1697 13c,
  // appState.stopFollowingForLine), so that alone freezes nothing. rendered then re-applies the *current* filters to that
  // frozen pool on every filter change, so narrowing/widening the filter
  // while frozen still works, but purely within what was already frozen:
  // an event that arrives after the freeze began can never appear, no
  // matter what the filter does afterward. Releases (frozenPool = null)
  // once the hold ends. Distinct from Pause, which also halts
  // the age-based display-duration cutoff and detection-adjacent
  // bookkeeping; this only stops what's on screen from moving.
  //
  // Scoped by honorAutoscroll to the live view's own table -- a
  // caller-supplied `events` array with no Autoscroll control of its own
  // passes honorAutoscroll={false}, so the global toggle never freezes
  // it. When it IS in scope and `events` was still explicitly supplied
  // (only test fixtures do this), there is no separate global filter to
  // re-apply -- the frozen pool is used as given.
  //
  // The pool itself lives on appState, not here: this component unmounts
  // when you switch views, and a local snapshot would be lost and
  // re-taken on return. See appState.frozenPool. An out-of-scope instance
  // returns early rather than clearing it -- otherwise merely mounting an
  // unrelated view would release the live view's freeze.
  // appState.streamHeld is the transient hold an open row-anchored
  // surface takes (see appState.holdStream), composed with the reader's
  // own Autoscroll-off into the one condition streamHeld reads, rather
  // than a second freeze mechanism.
  $effect(() => {
    if (!honorAutoscroll) return
    // streamHeld, not autoscroll: #413 holds the stream transiently
    // while a row-anchored surface is open, without touching the
    // Autoscroll preference. See appState.streamHolds.
    if (!appState.streamHeld) {
      appState.frozenPool = null
    } else if (appState.frozenPool === null) {
      appState.frozenPool = events ?? appState.ageFilteredEvents
    }
  })

  const frozenRendered = $derived(
    appState.frozenPool === null
      ? null
      : (events !== undefined
          ? appState.frozenPool
          : applyFilters(appState.frozenPool, appState.filters, appState.ruleMatches)
        ).slice(-MAX_RENDERED_ROWS),
  )

  const rendered = $derived(
    honorAutoscroll && appState.streamHeld ? (frozenRendered ?? liveRendered) : liveRendered,
  )

  // Grouping (#341): collapse repeats of the same connection. Built
  // from `rendered` rather than from the whole buffer, so grouping is a
  // lens over exactly what the view would have shown -- the counts
  // account for every row the ungrouped view has, and no more. Grouping
  // a wider set would quietly change what a filter means.
  //
  // `rendered` and `groups` both stay in arrival order (oldest first) --
  // that's what the freeze logic above and groupEvents' "head is the
  // first arrival" rule are written against. Newest-at-top (#363) is
  // purely a rendering concern, applied once, below, rather than
  // threaded back through either of those.
  const groups = $derived(groupModeState.enabled ? groupEvents(rendered) : [])

  // Newest-at-top (#363, decided 2026-08-13: "Most recent at the top,
  // older at the bottom is easy, simple design language"). `rendered`
  // and `groups` are oldest-first internally (see above); reversed only
  // here, at the last step before the template iterates them, so this is
  // the one place display order lives. A plain reverse of a `.slice()`
  // copy -- never the source arrays -- so it can't disturb the frozen
  // pool or the grouping key's "first arrival wins" rule.
  //
  // Groups still keep their position once display order is inverted:
  // "position" now means "how recently this group first appeared",
  // measured from the top instead of from the bottom, but a group being
  // hit again still doesn't move -- see groupEvents' head comment.
  const displayRendered = $derived([...rendered].reverse())
  const displayGroups = $derived([...groups].reverse())

  // Which rows carry the #644 band. Not `i % 2` from the top: with the
  // newest row first, that flips the stripe on every row below each
  // arrival, and WebKit re-resolves style for every cell of every row
  // whose class changed -- 450 events into an 800-row stream took
  // 45-85 s in Safari against 4 s in Chromium (#1308). So a row keeps
  // the stripe it was given, and a newcomer takes the opposite of the
  // row beneath it; the walk is oldest-first so the bottom is the
  // anchor and eviction there moves nobody. A row is only reassigned
  // when keeping it would put two of the same stripe together (a
  // filter change), which restyles once, on the user's action.
  function assignStripes<K>(kept: Map<K, boolean>, keys: K[]): Map<K, boolean> {
    const next = new Map<K, boolean>()
    let below: boolean | null = null
    for (let i = keys.length - 1; i >= 0; i--) {
      const had = kept.get(keys[i])
      const band: boolean = below === null ? (had ?? false) : had !== undefined && had !== below ? had : !below
      next.set(keys[i], band)
      below = band
    }
    return next
  }
  // One memory per list: rows are keyed by event id, groups by group
  // key, and each mode's derived only ever reads its own.
  let rowStripeMemory = new Map<number, boolean>()
  let groupStripeMemory = new Map<string, boolean>()
  const rowStripes = $derived((rowStripeMemory = assignStripes(rowStripeMemory, displayRendered.map((e) => e.id))))
  const groupStripes = $derived((groupStripeMemory = assignStripes(groupStripeMemory, displayGroups.map((g) => g.key))))

  // What the empty-body area shows when `rendered` has nothing in it --
  // one derived rather than the inline ternary chain this used to be,
  // because #549 adds a fourth case (still loading) ahead of the three
  // #373 already distinguished (failed, confirmed-empty, filtered-empty),
  // and a fifth reading on top of that (confirmed-empty *because setup
  // has never run*). Order matters: fetchFailed is checked first because
  // a failure can happen with a non-empty buffer still on screen (a
  // refetch that failed leaves the pre-refetch buffer in place -- see
  // refetchWithFilters' own comment) as well as an empty one, and it
  // always outranks every other reading once true.
  const emptyState = $derived.by((): { kind: 'ghost' } | { kind: 'text'; text: string } | { kind: 'failed'; text: string } | { kind: 'filtered' } => {
    if (emptyMessage) return { kind: 'text', text: emptyMessage }
    if (appState.fetchFailed) {
      return { kind: 'failed', text: 'Could not load events from the server — this is not a confirmed empty result.' }
    }
    // A real, non-empty buffer that the *current filter* happens to
    // exclude -- nothing to do with loading or first run, checked ahead
    // of both so a narrow filter on a healthy, populated buffer never
    // reads as either.
    if (appState.events.length > 0) {
      // Only when the filter has terms to name: an age cutoff, a frozen
      // pool or a regex flag with no pattern leaves nothing for the
      // sentence to say and nothing for the button to clear.
      if (buildFilterChips(appState.filters, appState.devices).length > 0) return { kind: 'filtered' }
      return { kind: 'text', text: 'No events match the current filters.' }
    }
    // Empty because the reader emptied it (round 36's `wipe`). Said
    // before every other empty reading below, all of which would be
    // wrong here -- ghost rows promise lines that are not coming, and
    // "waiting for events" blames the estate for a silence the operator
    // caused. The second half is the half that is not on screen: the
    // wipe took this browser's copy and nothing else.
    if (appState.wipedAt !== null) {
      return {
        kind: 'text',
        text: `Nothing since ${formatTime(new Date(appState.wipedAt).toISOString())} — wiped here, by you · the server's ring still holds every line`,
      }
    }
    // The buffer is empty and nothing has failed -- either the app's one
    // loadInitial() call (App.svelte's mount effect) hasn't come back
    // yet, or it has and the server genuinely has nothing. Ghost rows,
    // not a spinner, per the record's Loading state, cover the former;
    // ghost rows are the wrong answer to the latter (there is nothing
    // coming to fill them), which is why this only fires while
    // initialLoadDone is still false.
    if (!appState.initialLoadDone) return { kind: 'ghost' }
    // A filter the server applied (a rule term refetches the buffer) leaves
    // the buffer empty, not just the view: still a filter hiding everything,
    // not a silent estate. With nothing held, the sentence drops its duration.
    if (buildFilterChips(appState.filters, appState.devices).length > 0) return { kind: 'filtered' }
    // Confirmed empty, and no device has ever sent anything -- the
    // sharpest first-run signal available client-side, since it is
    // exactly what running setup (pointing a RouterOS device at
    // mikroview) produces. #490's grammar already keeps "Run setup…"
    // absent for viewers, never disabled, so the pointer only names it
    // for an admin who can actually reach it; a viewer is told who can.
    if (appState.devices.length === 0) {
      const base =
        authState.role === 'admin'
          ? 'No devices have sent anything yet — your account menu ▸ Run setup… to point a router at MikroView.'
          : 'No devices have sent anything yet. Ask an administrator to run setup.'
      // #487's "the record is the feature": where a setup step was
      // skipped or forced past, this silence has a recorded cause, and
      // the empty state names it rather than leaving the operator to
      // wonder. Null when the ledger explains nothing -- an empty
      // surface with no decision behind it is simply empty, and
      // inventing a cause would be the opposite of the point.
      const silence = wizardState.silence
      return { kind: 'text', text: silence ? `${base} ${silence}` : base }
    }
    return { kind: 'text', text: 'Waiting for events…' }
  })

  // The filtered-empty reading (#1697 13b): what the filter is, what the
  // buffer holds, and the way out. Terms are the filter chips, "a", "a and b",
  // "a, b and c"; the last clause says so when the view is held.
  const emptyTerms = $derived(buildFilterChips(appState.filters, appState.devices))
  const emptyHolds = $derived(ringHolds(appState.events, 'min'))
  // Held is a held stream or a pause, not following off: a line chosen in Line detail stops following without
  // holding the stream (#1697 13c), and a line that matches still arrives.
  const emptyHeld = $derived(appState.streamHeld || appState.paused)
  function clearTheFilter() {
    appState.filters = emptyFilters()
    focusFilterBox()
  }

  // The open flag(s) each source carries, for the row marker -- what
  // EventRow's ⚑ needs to know whether a row is flagged at all, which
  // flag to open, and whether to say "N open flags" (#1269). Recomputed
  // from the flag list rather than per row, so this is one pass rather
  // than a filter of the whole flag list per rendered row -- EventRow
  // used to do exactly that, independently, for every flagged row it
  // drew (see flagsBySource's own comment in lib/grouping.ts).
  const flagsBySourceMap = $derived(flagsBySource(flagsState.list))

  // The stream's foot band is gone (owner, round 36: "oh that thing, I
  // don't want that at all", closing #717's earlier "I hate it, remove
  // it"), and gone wholesale rather than gated off: round 37 removed it
  // from the drawing, so there is no round for it to come back in. Of
  // its three facts, a repeating refusal is already a flag and a dark
  // boundary is already on the fall and the topography; the `▲3.1×`
  // drops trend had no other home and is dropped with it -- if a rise
  // matters it is a watch that flags, not a strip. lib/footLine.ts and
  // its tests went with the band, and so did the on-mount read of
  // fallState's pushed rule tables that only the dark-boundary fact
  // needed -- this table never asked the server for a boundary for any
  // other reason.

  // Which groups are open. Keyed by the group key rather than by index,
  // so an open drawer stays with its group as new events arrive.
  let openGroups = $state(new Set<string>())

  function toggleGroup(key: string) {
    const next = new Set(openGroups)
    if (!next.delete(key)) next.add(key)
    openGroups = next
  }

  // An expansion does not outlive the group it expanded (#381, owner
  // decision 2026-08-22): when a group's key leaves the rendered window
  // -- its traffic aged out, a filter excluded it, or grouping was
  // turned off -- its open state goes with it, so the same connection
  // recurring later renders collapsed rather than silently pre-expanded
  // against a set of events the operator never chose to open. One
  // reactive prune covers every eviction path; the write is guarded so
  // an unchanged set does not re-trigger the effect.
  $effect(() => {
    const present = new Set(groups.map((g) => g.key))
    const kept = [...openGroups].filter((k) => present.has(k))
    if (kept.length !== openGroups.size) openGroups = new Set(kept)
  })

  function deviceName(id: string): string {
    return deviceNames.get(id) ?? id
  }

  // applyFilters is declared FirewallEvent[] even though the objects
  // flowing through it are always ClientEvents (see state.svelte.ts's
  // own comment on filteredEvents) -- this reads the receivedAt every
  // one of them actually carries, for the whisper's fence (#644).
  function isDimmed(event: FirewallEvent): boolean {
    return whisperState.dimmed((event as ClientEvent).receivedAt)
  }

  function startResize(index: number, key: string, e: PointerEvent) {
    dragIndex = index
    dragKey = key
    dragStartX = e.clientX
    dragStartWidth = headerEls[index]?.getBoundingClientRect().width ?? 120
    window.addEventListener('pointermove', onResizeMove)
    window.addEventListener('pointerup', endResize, { once: true })
    e.preventDefault()
  }

  function onResizeMove(e: PointerEvent) {
    if (dragKey === null) return
    columnState.setWidthForKey(dragKey, dragStartWidth + (e.clientX - dragStartX))
  }

  function endResize() {
    dragIndex = null
    dragKey = null
    window.removeEventListener('pointermove', onResizeMove)
  }

  // #1304 E5: startResize's pointermove listener only came off window via
  // endResize's own pointerup handler -- unmounting mid-drag (closing the
  // tab's other panel, navigating away) skipped that, leaking both the
  // listener and this component's closure for the rest of the page's
  // life. No dependency read on purpose: this effect's only job is its
  // own destroy-time cleanup, which fires exactly once, on unmount,
  // whether or not a drag was ever started -- removing a listener that
  // was never added is a harmless no-op.
  $effect(() => {
    return () => {
      window.removeEventListener('pointermove', onResizeMove)
      window.removeEventListener('pointerup', endResize)
    }
  })

  $effect(() => {
    // re-measure whenever the column template changes (resize, reset) or
    // the header row's own height/content changes
    columnState.gridTemplate
    headerHeight
    requestAnimationFrame(measureOffsets)
  })

  $effect(() => {
    if (!gridEl) return
    const ro = new ResizeObserver(() => measureOffsets())
    ro.observe(gridEl)
    return () => ro.disconnect()
  })

  $effect(() => {
    rendered.length // re-run this effect whenever the rendered set changes
    if (appState.autoscroll && !appState.streamHeld && !appState.paused && bodyEl) {
      // Newest-at-top (#363): the newest row renders first now, so
      // "follow the newest event" means holding scrollTop at 0, not
      // chasing scrollHeight. Still an rAF, not a synchronous set --
      // the DOM has to actually contain the new row before scrolling to
      // it means anything.
      requestAnimationFrame(() => {
        if (bodyEl) bodyEl.scrollTop = 0
      })
    }
  })
</script>

{#snippet emptyBox()}
  {#if emptyState.kind === 'filtered'}
    <div class="empty">
      <div role="status"><h2>No lines match</h2></div>
      <p>
        Nothing held {#if emptyHolds}in the last <b>{emptyHolds}</b>{' '}{/if}has {#each emptyTerms as chip, i (chip.key)}{i === 0 ? '' : i === emptyTerms.length - 1 ? ' and ' : ', '}{chip.label} <b>{chip.value}</b>{/each}. {emptyHeld ? 'Held' : 'Still following'}: a line that matches will arrive here.
      </p>
      <div><button type="button" onclick={clearTheFilter}>clear the filter</button></div>
    </div>
  {:else if emptyState.kind === 'text'}
    <div class="empty">{emptyState.text}</div>
  {/if}
{/snippet}

{#snippet table()}
<div class="table-wrap">
  {#if viewportState.isMobile}
    <div class="body scrollbar">
      {#each displayRendered as event (event.id)}
        <EventCardMobile
          {event}
          deviceName={deviceName(event.deviceId)}
          dimmed={isDimmed(event)}
          onOpen={() => choose(event)}
        />
      {/each}
      {#if rendered.length === 0}
        {#if emptyState.kind === 'ghost'}
          <GhostRows label="Loading events…" rows={4} />
        {:else if emptyState.kind === 'failed'}
          <FailureLine text={emptyState.text} />
        {:else}
          {@render emptyBox()}
        {/if}
      {/if}
    </div>
  {:else}
    <div class="body grid-body scrollbar" bind:this={bodyEl} use:scrollFades>
      <!-- #1722: --row-cols hands the same template to each EventRow, which is its own grid spanning this one (so
           it can skip rendering off screen; see EventRow's .row). -->
      <div
        class="grid"
        bind:this={gridEl}
        style="grid-template-columns: {columnState.gridTemplate}; --row-cols: {columnState.gridTemplate}"
      >
        <!-- #729: the reader's chosen subset, not the fixed fifteen --
             columnState.visibleColumns already carries Time and Rule
             (pinned, always in it) plus whatever else the chooser in
             FilterBar left on. EventRow's own cells are gated on the same
             columnState.isColumnVisible(key) calls, column by column, so
             the two can never disagree about which columns are showing.
             #1149: every header carries its own label as a title -- a
             narrow or dragged-in column ellipses its text ("SRC…"), and
             without this there was nothing to hover to find out what it
             said. -->
        {#each columnState.visibleColumns as col, i (col.key)}
          <div
            class="header-cell"
            class:sticky-col={col.key === 'time'}
            class:sticky-col-right={col.key === 'rule'}
            bind:this={headerEls[i]}
            bind:clientHeight={headerHeight}
            title={col.label}
          >
            <span class="label-text">{col.label}</span>
          </div>
        {/each}

        <!-- The drag targets, one per column boundary. Over
             columnState.visibleColumns, not the fixed COLUMNS list:
             handleOffsets is measured from the header cells that are
             actually rendered (#729's chooser can leave any of them
             off), and startResize/setWidth index by the same position,
             so anything else silently drags the wrong column's edge.
             Invisible at rest -- see .resizer's own comment below. -->
        <div class="resize-overlay" style="height: {headerHeight}px">
          {#each columnState.visibleColumns.slice(0, -1) as col, i (col.key)}
            <span
              class="resizer"
              class:active={dragIndex === i}
              style="left: {(handleOffsets[i] ?? 0) - 5}px"
              onpointerdown={(e) => startResize(i, col.key, e)}
              ondblclick={() => columnState.reset()}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize {col.label} column"
              title="drag to resize"
            ></span>
          {/each}
        </div>

        {#if groupModeState.enabled}
          {#each displayGroups as group (group.key)}
            <EventRow
              event={group.head}
              deviceName={deviceName(group.head.deviceId)}
              count={group.count}
              sourceFlags={flagsBySourceMap.get(group.head.srcIp ?? '') ?? []}
              dimmed={isDimmed(group.head)}
              banded={groupStripes.get(group.key) ?? false}
              selected={selectedEvent?.id === group.head.id}
              detailId={asideMode && selectedEvent?.id === group.head.id ? detailId : undefined}
              expandable={group.count > 1}
              expanded={openGroups.has(group.key)}
              onToggle={() => toggleGroup(group.key)}
              onOpen={() => choose(group.head)}
            />
            <!-- Gated on group.count > 1 as well as the open flag, matching
                 the `expandable` predicate on the toggle above. The two used
                 to be written independently, and `groups` is $derived from
                 `rendered` while `openGroups` is not, so they diverged the
                 moment a group's count fell to 1 with its drawer open (a
                 filter narrowing to one member, or older members sliding out
                 of MAX_RENDERED_ROWS). The toggle disappeared while the
                 drawer stayed, rendering the one remaining event twice --
                 once as itself and once as a child of itself -- with no
                 control left to collapse it (#381). -->
            {#if group.count > 1 && openGroups.has(group.key)}
              {#each drawerEvents(group) as member (member.id)}
                <EventRow
                  event={member}
                  deviceName={deviceName(member.deviceId)}
                  sourceFlags={flagsBySourceMap.get(member.srcIp ?? '') ?? []}
                  dimmed={isDimmed(member)}
                  member
                  selected={selectedEvent?.id === member.id}
                  detailId={asideMode && selectedEvent?.id === member.id ? detailId : undefined}
                  onOpen={() => choose(member)}
                />
              {/each}
              {#if hiddenInDrawer(group) > 0}
                <div class="drawer-note">
                  Showing the most recent {drawerEvents(group).length} of {group.count}; the other
                  {hiddenInDrawer(group)} are older than this list.
                </div>
              {/if}
              {#if group.rules.length > 1}
                <div class="drawer-note">
                  Matched more than one rule ({group.rules.join(', ')}) — usually a rule-ordering
                  surprise.
                </div>
              {/if}
            {/if}
          {/each}
        {:else}
          {#each displayRendered as event (event.id)}
            <EventRow
              {event}
              deviceName={deviceName(event.deviceId)}
              sourceFlags={flagsBySourceMap.get(event.srcIp ?? '') ?? []}
              dimmed={isDimmed(event)}
              banded={rowStripes.get(event.id) ?? false}
              selected={selectedEvent?.id === event.id}
              detailId={asideMode && selectedEvent?.id === event.id ? detailId : undefined}
              onOpen={() => choose(event)}
            />
          {/each}
        {/if}
      </div>
      {#if rendered.length === 0}
        {#if emptyState.kind === 'ghost'}
          <GhostRows label="Loading events…" rows={6} />
        {:else if emptyState.kind === 'failed'}
          <FailureLine text={emptyState.text} />
        {:else}
          {@render emptyBox()}
        {/if}
      {/if}
    </div>
  {/if}

</div>
{/snippet}

{#if asideWanted}
  <div class="ld-stage" bind:clientWidth={stageWidth}>
    {@render table()}
    {#if selectedEvent && asideMode}
      <LineDetail
        mode="aside"
        id={detailId}
        event={selectedEvent}
        deviceName={deviceName(selectedEvent.deviceId)}
        sourceFlags={flagsBySourceMap.get(selectedEvent.srcIp ?? '') ?? []}
        onClose={closeDetail}
      />
    {/if}
  </div>
{:else}
  {@render table()}
{/if}

{#if selectedEvent && !asideMode}
  <LineDetail mode="sheet" event={selectedEvent} deviceName={deviceName(selectedEvent.deviceId)} onClose={closeDetail} />
{/if}

<style>
  /* Spans every column: it is about the group, not about a field. */
  .drawer-note {
    grid-column: 1 / -1;
    padding: var(--space-4) var(--space-10) var(--space-6) var(--space-22);
    font-size: var(--text-110);
    color: var(--fg-muted);
    border-left: var(--stroke-2) solid var(--accent);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  /* #733: the stream is the scene, not a card dropped on it -- no
     border, no corner radius, and the ground is the page's own
     (var(--bg)), not the elevated panel tint. The shared deck padding
     (Deck.svelte) already runs this flush to the scene's margins, so
     nothing here needs its own inset.

     No `overflow` here, deliberately, matching MetricsTable.svelte's
     own .table-wrap comment: .body below is the real, intentional
     scroll container (it needs its own scrollbar for the 1622px of
     fixed columns, #729), and .header-cell's `position: sticky` holds
     against .body's scrollport regardless of what this wrapper does --
     but giving this wrapper any overflow other than visible has no
     upside now that there's no border-radius left to clip, and it's
     one fewer ancestor to reason about if sticky ever moves. */
  .table-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg);
  }

  /* #1697 13c: table and Line detail side by side. The layout snaps when the panel opens or closes (one cut of each
     pane under Glass, none in between); only the panel's opacity and its contents' transform animate. */
  .ld-stage {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .ld-stage > .table-wrap {
    min-width: 0;
  }

  .body {
    flex: 1;
    overflow: auto;
    -webkit-overflow-scrolling: touch;
  }

  /* #1150: below ~1500px the right-hand columns fell off the edge with
     no affordance saying they were there -- a 1762px table in a 1308px
     box at 1366 simply stopped after Destination. The bar is drawn
     always, not on demand: `overflow-x: auto` hides it exactly when the
     table has nothing left to say sideways and, on a platform with
     overlay scrollbars, hides it while it does. Same answer the
     wizard's script boxes took (SetupWizard.svelte's `pre.script`,
     #1146) with app.css's own thin `scrollbar` dress, which the markup
     already carries. Desktop grid only: the mobile card list has
     nothing to scroll sideways, so a permanent bar there would be a
     mark with no meaning. */
  .grid-body {
    overflow-x: scroll;
  }

  .grid {
    display: grid;
    align-content: start;
    min-width: 100%;
  }

  .header-cell {
    position: sticky;
    top: 0;
    z-index: 2;
    /* For the boundary hairline below, which hangs on this cell's own
       right edge. */
    /* Opaque so rows scrolling underneath don't show through, but the
       scene's own ground (#733) now that .table-wrap carries no
       separate panel tint for this to stand apart from. */
    background: var(--bg);
    padding: var(--space-10);
    font-size: var(--text-120);
    text-transform: uppercase;
    letter-spacing: var(--tracking-05);
    color: var(--fg-dim);
    font-weight: 600;
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .label-text {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* #1197: nothing at rest, drawn from the header cell rather than only
     from the drag handle so hovering anywhere in a column reveals that
     column's boundary -- it should be findable without first landing on
     the ten pixels the handle itself occupies. Round 36's version drew
     only a 1px hairline here, which the bug report's own repro found:
     "hover the boundary and a hairline appears, but nobody finds it."
     This is a short bar instead -- wide and tall enough to read as a
     handle rather than a stray pixel -- in the header's own dim ink
     (var(--fg-dim), the label's own color) rather than the hairline
     token, which is closer to invisible than a first-time reader needs.
     The handle itself (.resizer below) still carries the actual
     drag/click target and its own title; this is purely the
     discoverability cue.

     Inset to `right: 1px` rather than flush: these header cells are
     opaque (they sit over scrolling rows), so the mark has to clear the
     cell's own edge to read as sitting on the boundary rather than
     against it. */
  .header-cell::after {
    content: '';
    position: absolute;
    right: 1px;
    top: 50%;
    transform: translateY(-50%);
    width: 3px;
    height: 16px;
    border-radius: var(--radius-2);
    cursor: col-resize;
    background: transparent;
    transition: background-color var(--motion-150);
  }

  .header-cell:last-child::after {
    /* No boundary past the last column: there is nothing on the other
       side of it to resize against. */
    display: none;
  }

  .header-cell:hover::after {
    background: var(--fg-dim);
  }

  @media (prefers-reduced-motion: reduce) {
    .header-cell::after {
      transition: none;
    }
  }

  /* Mirrors EventRow's .time sticky positioning so the header stays
     aligned with the sticky timestamp column beneath it while the table
     scrolls horizontally. */
  .sticky-col {
    position: sticky;
    left: 0;
    z-index: 3;
  }

  /* The same, at the other end: #1150 pins Rule to the right edge (see
     EventRow's .cell.rule), so its header has to travel with it. */
  .sticky-col-right {
    position: sticky;
    right: 0;
    z-index: 3;
  }

  /* A single overlay layer for all resize handles, rather than nesting a
     handle inside each header cell -- a sticky header cell's own z-index
     scopes its children's z-index, so a handle overlapping the *next*
     cell can't paint above that cell's content no matter how high its
     z-index is set. Height is set from JS (see headerHeight) rather than
     CSS stretch, since an absolutely-positioned child can't resolve
     top/bottom insets against a grid item whose own height comes from
     align-self: stretch. */
  .resize-overlay {
    grid-column: 1 / -1;
    grid-row: 1;
    position: sticky;
    top: 0;
    z-index: 4;
    pointer-events: none;
  }

  .resizer {
    position: absolute;
    top: 0;
    height: 100%;
    width: 10px;
    cursor: col-resize;
    pointer-events: auto;
    touch-action: none;
    display: flex;
    justify-content: center;
    /* #685: missing on purpose nowhere -- without it, a flex item with an
       explicit cross-size (::after's height: 60% below) does not stretch
       and falls back to flex-start (top), so the tick pinned itself to
       the header's top edge instead of centering in it. That read as an
       unexplained stroke hovering over the column label rather than a
       column-boundary divider, which is what it actually is: the drag
       handle for this column's resize. */
    align-items: center;
  }

  /* Nothing at rest (round 36). The handle used to draw a permanent
     tick so it could be found without hovering; the drawn answer to
     that is the header cell's own hover hairline above, which covers
     the whole column rather than the six pixels of the edge, so the
     handle itself now only marks the boundary while the hand is
     actually on it or dragging it.

     Matching the header's hairline exactly -- same width, same ink, same
     place -- so moving from the middle of a column onto its edge is one
     continuous line, not one mark replacing another. */
  .resizer::after {
    content: '';
    width: 1px;
    height: calc(100% - 10px);
    background: transparent;
  }

  .resizer:hover::after {
    background: var(--hair-2);
  }

  .resizer.active::after {
    background: var(--accent);
  }

  .empty {
    padding: 48px var(--space-16);
    text-align: center;
    color: var(--fg-dim);
    font-size: var(--text-150);
  }

  .empty h2 {
    margin: 0 0 var(--space-8);
    font-size: 17px;
    font-weight: 600;
    color: var(--fg);
  }

  .empty p {
    margin: 0 auto;
    max-width: 430px;
    font-size: var(--text-130);
    line-height: 1.5;
  }

  .empty p b {
    color: var(--fg);
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  .empty button {
    margin-top: var(--space-14);
    padding: var(--space-6) var(--space-12);
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-6);
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: var(--text-130);
    cursor: pointer;
  }

  .empty button:hover {
    border-color: var(--accent);
  }

  .empty button:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }
</style>
