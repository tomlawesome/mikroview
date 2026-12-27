<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Metrics (#488, docs/design/screens/metrics/DESIGN.md): "three views
  // of one data set, chosen in the page header" -- Seismograph
  // (default), Register, Table.
  //
  // This file owns the three things the views share and must not each
  // decide for themselves: the hour (lib/metricsSeries.ts builds it
  // once from both payloads), the cursor (one minute, held by ISO time
  // in lib/metrics.svelte.ts so it survives a view switch and a sliding
  // axis), and the keyboard, which is here rather than inside a view so
  // the same keys move the same cursor whichever view is on screen.
  //
  // It replaced the old dashboard wholesale: the overlay charts
  // (EventsChart/FlagsChart) and the ranked-count cards are gone, their
  // magnitude answers rehoused in MetricsTotals.svelte -- the ledger,
  // which rounds 36-37 put above the Table's minutes and nowhere else.
  import { authState } from '../lib/auth.svelte'
  import { appState } from '../lib/state.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { metricsPref, METRICS_VIEWS } from '../lib/metrics.svelte'
  import { buildHour, minuteIndexOf, readMinute } from '../lib/metricsSeries'
  import { fetchStatsTops } from '../lib/api'
  import { formatEps, formatHM } from '../lib/format'
  import { themeLoader } from '../themes/loader.svelte'
  import { startStatement } from '../lib/provenance'
  import MetricsSeismograph from './MetricsSeismograph.svelte'
  import MetricsRegister from './MetricsRegister.svelte'
  import MetricsTable from './MetricsTable.svelte'
  import type { HourTopBucket } from '../lib/types'

  // #644 round 21's top-port/top-talker columns: GET /api/stats/tops is
  // its own poll, scoped to this page rather than riding App.svelte's
  // global STATS_REFRESH_MS -- same reasoning, and the same POLL_MS
  // pattern, as Fall.svelte's own per-page fetch. See fetchStatsTops'
  // own doc comment for why this isn't folded into appState.stats.
  const TOPS_POLL_MS = 5000
  let tops = $state<HourTopBucket[]>([])

  $effect(() => {
    // #1610: no polling once sign-out has ended the session.
    if (authState.sessionEnded) return
    let cancelled = false
    async function refresh() {
      try {
        const result = await fetchStatsTops()
        if (!cancelled) tops = result
      } catch {
        // A failed poll leaves the previous tops in place -- the table
        // then shows slightly stale (rather than blank) top port/talker
        // columns until the next successful poll, matching how a failed
        // appState.refreshDevicesAndStats() leaves the rest of the page
        // showing its last-known figures instead of clearing them.
      }
    }
    refresh()
    const id = setInterval(refresh, TOPS_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  })

  const hour = $derived(buildHour(appState.stats?.timeSeries ?? [], flagsState.timeSeries, tops))
  const cursor = $derived(minuteIndexOf(hour.axis, metricsPref.minute))
  const reading = $derived(readMinute(hour, cursor))

  const perMinuteNow = $derived(hour.traffic.reduce((a, s) => a + s.now, 0))

  // #1749: the seismograph is a drawn layer (decision 7.2), as the fall's
  // rig is (Fall.svelte): a theme's 'metrics.seismograph' when the applied
  // theme supplies one, else the app's own drum. A theme's layer draws the
  // whole pane, the hour's facts included, so the hour line above it goes;
  // the slider, its announcement and the keyboard stay here either way.
  const Layer = $derived(themeLoader.layer('metrics.seismograph'))
  const ownLine = $derived(!(Layer && metricsPref.view === 'seismograph'))

  // null rather than 0 when stats have not arrived, so the hour line says
  // nothing instead of claiming "0 events/s now" -- a fetch that has not
  // landed, or one that failed, is not a measurement of zero. Topography.svelte
  // already models it this way; this line had drifted from it (#750).
  const epsText = $derived(appState.stats ? formatEps(appState.stats.eventsPerSecond) : null)

  // What this hour is an account of (#795, round 41 #s4): restored from
  // a snapshot, or counted from a cold start, for the first hour after
  // boot. Built in lib/provenance.ts, which the docket's own chip reads
  // too -- one derivation, so the two surfaces cannot disagree about the
  // wording or about when it clears.
  //
  // The clock is read here rather than ticked: appState.stats is
  // replaced by App.svelte's own poll every STATS_REFRESH_MS, and that
  // replacement is what re-runs this. So the statement clears within one
  // poll of the hour, on both surfaces, off the same store update --
  // which is cheaper and less drifty than either surface owning a timer.
  const provenance = $derived(startStatement(appState.stats, new Date()))

  // Rounds 36-37 (#803): reading the minute under the cursor across every
  // series is the hourline's job, so the register's aside panel has no
  // work left and is gone. The episode count carries the type names that
  // panel used to print, so nothing it said is lost -- "2 flag episodes —
  // unplanned · ring broken", exactly as #s4 draws it.
  const episodeNames = $derived(
    reading ? reading.episodes.map((e) => `${e.label}${e.value > 1 ? ` ×${e.value}` : ''}`).join(' · ') : '',
  )

  function select(index: number) {
    if (index < 0 || index >= hour.axis.length) return
    metricsPref.select(hour.axis[index])
  }

  // Every move is announced with the minute and its figures, per the
  // record -- a cursor that moves silently is a cursor a screen-reader
  // user cannot use to read anything. It rides aria-valuetext rather
  // than a live region so it is spoken as the slider's value, not as a
  // second voice talking over the page.
  const valueText = $derived.by(() => {
    if (!reading) return 'No minute selected'
    const figures = reading.traffic.map((t) => `${t.label} ${t.value}`).join(', ')
    const episodes =
      reading.episodeTotal === 0
        ? 'no flag episodes'
        : `${reading.episodeTotal} flag episode${reading.episodeTotal === 1 ? '' : 's'}: ${reading.episodes
            .map((e) => `${e.label}${e.value > 1 ? ` times ${e.value}` : ''}`)
            .join(', ')}`
    return `${formatHM(reading.time)} — ${figures}; ${episodes}`
  })

  function move(delta: number) {
    const n = hour.axis.length
    if (n === 0) return
    const from = cursor >= 0 ? cursor : n - 1
    select(Math.min(n - 1, Math.max(0, from + delta)))
  }

  // Right/Up move toward the brink in both drawn views (the drum feeds
  // from the right, the register hangs from the top), so one mapping
  // means the same thing in all three.
  function onkeydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 10 : 1
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        move(-step)
        break
      case 'ArrowRight':
      case 'ArrowUp':
        move(step)
        break
      case 'Home':
        select(0)
        break
      case 'End':
        select(hour.axis.length - 1)
        break
      case 'Escape':
        if (metricsPref.minute === null) return
        metricsPref.select(null)
        break
      default:
        return
    }
    event.preventDefault()
  }
</script>

{#snippet hourFacts()}
  <!-- the hour's facts, on their own line above the view -->
  {#if reading}
    <span class="big">{formatHM(reading.time)}<span class="unit">the minute under the cursor</span></span>
    <!-- One fact per series, in the hour's own order, refused in the
         refused ink: the whole minute read in one line rather than a
         ratio ("9 refused of 61 events") that named two series and hid
         the rest. -->
    {#each reading.traffic as row (row.key)}
      <span class="sep">·</span>
      <span class="fact" class:ref={row.ink === 'refused'}><b>{row.value}</b> {row.label}</span>
    {/each}
    <span class="sep">·</span>
    <span class="fact"
      ><b>{reading.episodeTotal}</b> flag episode{reading.episodeTotal === 1 ? '' : 's'}{episodeNames
        ? ` — ${episodeNames}`
        : ''}</span
    >
  {/if}
  <span class="rate">
    {#if epsText}
      <span class="big">{epsText}<span class="unit">events/s now</span></span>
      <span class="sep">·</span>
    {/if}
    <span class="fact"><b>{perMinuteNow}</b>/min</span>
    <span class="sep">·</span>
    <span class="fact"><b>{hour.eventsInHour}</b> events in the hour</span>
    {#if hour.brink}
      <span class="sep">·</span>
      <!-- #1167: what "the brink" means, for a reader meeting the word
           for the first time. -->
      <span class="brinkmark" title="The brink is the newest minute on this hour's axis"
        >the brink · {formatHM(hour.brink)}</span
      >
    {/if}
    <!-- The last fact on the line (#795, round 41 #s4): what the hour
         is an account of, after a restart. A fact, not a control --
         there is nowhere for it to lead, so it is a `.fact` among the
         facts, dimmed one step, exactly as the drawing writes it. Its
         separator sits inside the `{#if}` so an absent statement takes
         its `·` with it, the same way the events/s reading does. -->
    {#if provenance}
      <span class="sep">·</span>
      <span class="fact stmt">{provenance}</span>
    {/if}
  </span>
{/snippet}

<div class="metrics scrollbar" onkeydown={onkeydown} role="presentation">
  {#if !appState.initialLoadDone}<p class="first-load" role="status">Reading the metrics…</p>{/if}
  <!-- No page heading (#697/#700), and the view switcher rides the
       scene bar where it used to sit -- round 30 puts it beside the
       wordmark, and #488's "three views of one data set" is satisfied
       there. -->
  <!-- Round 30's arrangement (#s4): the minute under the cursor and its
       own facts on the left, the hour's rate facts pinned to the right
       by `.rate`'s own margin-left:auto -- the reverse of what this
       used to draw (rate on the left, nothing meaningful on the
       right). -->
  {#if ownLine}<div class="hourline">{@render hourFacts()}</div>{/if}

  <!-- A slider is what this actually is: one value moving along the
       hour, with exactly the arrows/Shift/Home/End contract the record
       asks for. It also gets the record's "each move is announced with
       the minute and its figures" from aria-valuetext, which is read on
       change without a live region shouting over the page. -->
  <div
    class="surface"
    tabindex="0"
    role="slider"
    aria-label="The minute under the cursor"
    aria-orientation={metricsPref.view === 'seismograph' ? 'horizontal' : 'vertical'}
    aria-valuemin="0"
    aria-valuemax={Math.max(0, hour.axis.length - 1)}
    aria-valuenow={cursor >= 0 ? cursor : Math.max(0, hour.axis.length - 1)}
    aria-valuetext={valueText}
  >
    {#if metricsPref.view === 'seismograph' && Layer}
      <Layer
        {hour}
        {cursor}
        {reading}
        onselect={select}
        liveSince={appState.stats?.liveSince ?? null}
        eventsPerSecond={appState.stats ? appState.stats.eventsPerSecond : null}
        {provenance}
      />
    {:else if metricsPref.view === 'seismograph'}
      <!-- #1192: the drum leaves the minutes that ended before this
           process started counting as blank paper, the same fact the
           table prints as an em dash. -->
      <MetricsSeismograph
        {hour}
        {cursor}
        onselect={select}
        liveSince={appState.stats?.liveSince ?? null}
      />
    {:else if metricsPref.view === 'register'}
      <MetricsRegister {hour} {cursor} onselect={select} />
    {:else}
      <!-- #1169: the table prints "—", not "0", for the minutes that
           ended before this process started counting -- the same fact
           the hourline's provenance statement above is built from. -->
      <MetricsTable {hour} {cursor} onselect={select} liveSince={appState.stats?.liveSince ?? null} />
    {/if}
  </div>

  <!-- No keyboard hint printed on the page (#697/#700 -- round 30 draws
       no aids to understanding anywhere, and the surface keeps every
       one of those keys working regardless; the slider announces itself
       to a screen reader through its own aria-valuetext). -->
  <p class="sr-only" role="status">{metricsPref.announcement}</p>
</div>

<style>
  /* #1540 (C5): the one-line status while the first load is in flight, for
     a screen with no room for ghost rows. */
  .first-load {
    margin: 0;
    padding: var(--space-8) var(--space-16);
    font-size: var(--text-125);
    color: var(--fg-muted);
  }

  .metrics {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
    overflow-y: auto;
    /* #1189: a scroll that runs out here stops here. Without this,
       over-scrolling the minute table past its last row chained into
       .deck's own scroll, which snapped the next card into view -- the
       operator landed on Stream with nothing saying why. The deck
       already contains its own chaining to the page; this is the same
       guard one level in. */
    overscroll-behavior: contain;
    /* The scroll track sits inside this box, so without a right inset the
       content runs under it -- the register's own scroll and the table's
       right-hand column both did (#743). Padding lives on the scrolling
       element itself, so it holds whether or not the track is showing. */
    padding-right: var(--space-14);
    padding-bottom: var(--space-10);
  }

  .hourline {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-10);
    padding-bottom: var(--space-10);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .big {
    font-family: var(--font-mono);
    font-size: 24px;
    font-weight: 650;
    color: var(--fg);
    line-height: 1;
  }

  .big .unit {
    font-family: var(--font-sans);
    font-size: var(--text-115);
    font-weight: 500;
    color: var(--fg-dim);
    margin-left: var(--space-6);
  }

  .sep {
    color: var(--fg-dim);
    opacity: 0.6;
  }

  .fact {
    font-size: var(--text-115);
    color: var(--fg-muted);
  }

  .fact b {
    color: var(--fg);
    font-family: var(--font-mono);
    font-weight: 600;
  }

  /* Round 37's `.hourline .fact.ref b`: refused wears the refused ink
     here too, so the one series that means "turned away" is legible
     without reading its name -- the same token the table's own refused
     column and the drum's inner stroke already use. */
  .fact.ref b {
    color: var(--chart-refused);
  }

  /* Round 41's `.hourline .stmt { color: var(--ink-3) }` (#795): the
     restart statement is a fact about the other facts, so it is set one
     step dimmer than they are -- --fg-dim against their --fg-muted,
     which is the same step the separators and the `.big` captions take. */
  .fact.stmt {
    color: var(--fg-dim);
  }

  /* The right-hand rate group (round 30's `.hourline .gap { flex: 1 }`
     spacer, folded into the group itself since it is the only thing
     that ever sits on this side): pinned to the far right regardless
     of whether the left-hand cursor group is present. */
  .rate {
    margin-left: auto;
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-10);
  }

  .brinkmark {
    font-family: var(--font-mono);
    font-size: var(--text-100);
    letter-spacing: var(--tracking-08);
    color: var(--now);
  }

  .surface {
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  .surface:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 4px;
    border-radius: var(--radius-4);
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
</style>
