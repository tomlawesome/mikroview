<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Every scene's own bar, under the Atlas identity (owner, 2026-08-29:
  // pages are the site -- no persistent chrome). Carries the wordmark,
  // the page's view switcher, the live+rate reading, the flag/watch
  // markers and the account chip -- round 30's ratified content (#683,
  // #700). No scene name and no strap: the owner struck both on every
  // deck in turn and then ratified it in words (#697, 2026-08-31, "I
  // meant all... No page heading, no strap"), and round 30 deleted
  // `.scname`/`.epi` from its own stylesheet so nobody restores them
  // from it. The rail names the card you are on; the bar does not.
  //
  // Where the heading stood, the switchers ride instead: metrics'
  // seismograph/register/table and the docket's flags/watchlist/audit
  // log. Round 30 draws them absolutely positioned at the bar's own
  // line, just right of the wordmark; here the bar is a real flex row,
  // so they simply follow the wordmark and land in the same place.
  // ported field-for-field from docs/design/concepts/round-29/the-
  // whole.html rather than approximated.
  //
  // The stream's own filter box/spans (#s5's `.filterline`) do NOT ride
  // here (#697, round 30's "the top is a flow column": chrome, then the
  // filter, then the bar, then the whisper, then the lines -- each its
  // own row, not folded into this one). They moved to FilterBar.svelte,
  // which sits below this bar for the stream -- see #700/#691.
  //
  // Nor do the old toolbar's stream verbs. Round 30 left
  // Autoscroll/Pause/Group/Clear homeless here, which turned Autoscroll
  // into a one-way trapdoor (#749); rounds 36-38 put them on the
  // whisper's own line instead, as `following · pause · group` and
  // `wipe`, because the whisper commands the stream and its seek is what
  // stops the lines following. They are Whisper.svelte's now -- do not
  // restore them to this bar. Of the rest, eps and buffer% are the
  // whisper's stat line, and the max-age selector is the span pills on
  // the filter line (#703).
  //
  // Inside the deck every card carries its own bar, so the scene named
  // here is the card's own, passed as a prop; outside the deck (the
  // operate pages) it defaults to the current view.
  import { appState, type View } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { METRICS_VIEWS, metricsPref } from '../lib/metrics.svelte'
  import ConnectionIndicator from './ConnectionIndicator.svelte'
  import AlarmCluster from './AlarmCluster.svelte'
  import AccountMenu from './AccountMenu.svelte'
  import type { Snippet } from 'svelte'
  import { retentionState } from '../lib/retention.svelte'
  import { deckCards } from '../lib/deckCards'
  import { SPANS, describeReach, reachSeconds, spanAvailable, unavailableReason } from '../lib/spans'
  import { flagsState } from '../lib/flags.svelte'
  import { themeLoader } from '../themes/loader.svelte'
  import { statusInHead } from '../themes/statusInHead.svelte'
  import { themeDockPart } from '../themes/dockPart.svelte'

  // #1727 item 2: under Glass (round 76) the bar is the dark glass bar across the top, and under it a heading row
  // names the screen in large type with its slips and the page's switcher -- the mock-up's `.mb` and `.title`. Atlas II
  // keeps the bar above as it is: no heading (#697). `heading` is the rest of the row a screen brings (the fall's
  // overview and range).
  let { scene = null, heading }: { scene?: View | null; heading?: Snippet } = $props()
  const view = $derived(scene ?? appState.view)
  // #1764: the applied theme's `sceneHeading: 'row'` gives every scene its heading row; `bar.mark` is its own drawing
  // before the wordmark
  const headingRow = $derived(themeLoader.parts?.sceneHeading === 'row')
  const Mark = $derived(themeLoader.layer('bar.mark'))
  // #1747 (round 86): one scene at a time (Glass) has no top bar: the title row is the scene's top, and the bar's status
  // cluster rides at the theme dock's right end (ThemeDock.svelte, DockStatus.svelte) -- or in the title row's right end
  // at 700 px and under, where the bottom bar carries no status, and wherever no theme dock is drawn (#1828)
  const oneScene = $derived(themeLoader.parts?.scenes === 'one')
  // viewportState's line (700 px), watched here rather than imported: this module rides in Glass's chunk (GlassFallHead),
  // which must load where the page has no matchMedia
  let narrow = $state(false)
  $effect(() => {
    if (!oneScene || typeof matchMedia !== 'function') return
    const mq = matchMedia('(max-width: 700px)')
    narrow = mq.matches
    const follow = (e: MediaQueryListEvent) => (narrow = e.matches)
    mq.addEventListener?.('change', follow)
    return () => mq.removeEventListener?.('change', follow)
  })
  const inHead = statusInHead()
  // a theme's own head (Glass's fall.head) brings its row's content: it always has the row
  const titled = $derived(headingRow || !!heading)
  // the screen's name, the deck's own word for its card
  const name = $derived(deckCards(authState.role === 'admin', authState.canEdit).find((c) => c.views.includes(view))?.name ?? '')
  // Stream's slip: how far back the table holds -- the window chosen, or the buffer's reach where that is shorter
  const reach = $derived(reachSeconds(appState.stats?.oldestHeld, appState.now))
  const holding = $derived.by(() => {
    const win = retentionState.maxAgeSeconds
    if (win === null) return describeReach(reach)
    return describeReach(reach === null ? win : Math.min(win, reach))
  })

  // The docket's three tabs, mirroring Docket.svelte's own derivation so
  // the bar and the pane can never disagree about which tab is on: an
  // absent tier falls back to flags rather than showing a tab nobody can
  // reach (#653 -- absent, not disabled, as everywhere else).
  const isAdmin = $derived(authState.role === 'admin')
  const canEdit = $derived(authState.canEdit)
  const isDocket = $derived(view === 'flags' || view === 'watchlist' || view === 'audit')
  const docketTab = $derived.by(() => {
    if (appState.view === 'watchlist' && canEdit) return 'watchlist'
    if (appState.view === 'audit' && isAdmin) return 'audit'
    return 'flags'
  })
</script>

{#snippet switcher()}
  {#if view === 'metrics'}
    <span class="switch" role="group" aria-label="Metrics view">
      {#each METRICS_VIEWS as option (option.value)}
        <button
          class="sw"
          class:on={metricsPref.view === option.value}
          aria-pressed={metricsPref.view === option.value}
          title={option.title}
          onclick={() => metricsPref.setView(option.value)}>{option.label}</button
        >
      {/each}
    </span>
  {:else if isDocket}
    <!-- No counts under these labels (round 30): they were tried inline
         and beneath and both were called clumsy, and the counts already
         live in this same bar's flag and watcher marks. -->
    <span class="switch" role="tablist" aria-label="The docket">
      <button
        class="sw"
        class:on={docketTab === 'flags'}
        role="tab"
        aria-selected={docketTab === 'flags'}
        onclick={() => (appState.view = 'flags')}>flags</button
      >
      {#if canEdit}
        <button
          class="sw"
          class:on={docketTab === 'watchlist'}
          role="tab"
          aria-selected={docketTab === 'watchlist'}
          onclick={() => (appState.view = 'watchlist')}>watchlist</button
        >
      {/if}
      {#if isAdmin}
        <button
          class="sw"
          class:on={docketTab === 'audit'}
          role="tab"
          aria-selected={docketTab === 'audit'}
          onclick={() => (appState.view = 'audit')}>audit log</button
        >
      {/if}
    </span>
  {/if}
{/snippet}

{#snippet bar()}
<div class="scene-bar">
  <span class="wm"
    >{#if Mark}<Mark />{/if}MIKRO<em>VIEW</em></span
  >
  {#if !titled}
    {@render switcher()}
  {/if}

  <div class="status-cluster">
    <ConnectionIndicator showRate={view !== 'live'} />
    <AlarmCluster />
    <AccountMenu />
  </div>
</div>
{/snippet}

{#if titled}
  <div class="scene-head">
    {#if !oneScene}{@render bar()}{/if}
    <div class="title">
      <!-- #1747: under one scene at a time a change of scene puts the focus on its title (the theme pack's dock) -->
      {#if name}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (-1 only: a target for the focus, never a tab stop) -->
        <h1 tabindex={oneScene ? -1 : undefined}>{name}</h1>
      {/if}
      {#if view === 'live'}
        <span class="sub">{holding}</span>
        <!-- the stream's range rides the heading row here (round 76), the same window the filter line's pills set;
             Glass's stylesheet hides those -->
        <span class="switch" role="group" aria-label="How far back the stream shows — {holding}">
          {#each SPANS as sp (sp.key)}
            {@const available = spanAvailable(sp, reach)}
            <button
              type="button"
              class="sw"
              class:on={retentionState.maxAgeSeconds === sp.seconds}
              disabled={!available}
              aria-pressed={retentionState.maxAgeSeconds === sp.seconds}
              title={available ? `Show the last ${sp.label}` : unavailableReason(sp, reach)}
              onclick={() => retentionState.set(sp.seconds)}>{sp.label}</button
            >
          {/each}
        </span>
      {/if}
      {@render switcher()}
      {#if isDocket && docketTab === 'flags'}<span class="sub">by type · {flagsState.activeCount} open</span>{/if}
      {@render heading?.()}
      {#if oneScene && (narrow || inHead.value || !themeDockPart())}
        <div class="status-cluster">
          <ConnectionIndicator showRate={false} />
          <AlarmCluster flags={false} />
          <AccountMenu />
        </div>
      {/if}
    </div>
  </div>
{:else}
  {@render bar()}
{/if}

<style>
  .scene-bar {
    display: flex;
    align-items: baseline;
    gap: var(--space-16);
    padding: var(--space-12) var(--space-20) var(--space-4);
    flex-wrap: wrap;
  }
  /* Round 30's `.wordmark`, ported field-for-field: MIKRO tight in the
     bar's own ink (not dimmed) with VIEW carrying the accent -- not the
     wide-tracked, uniformly dim reading a stale letter-spacing value
     drew here before. */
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
  /* The switchers, from round 30's `.dtabs`/`.mviews`: quiet sans
     labels, the active one in full ink over an accent rule. */
  .switch {
    display: flex;
    gap: var(--space-16);
    align-items: baseline;
  }
  .sw {
    background: transparent;
    border: none;
    padding: 0 0 var(--space-2);
    font: 500 var(--text-110) var(--font-sans);
    color: var(--fg-dim);
    cursor: pointer;
    border-bottom: var(--stroke-1) solid transparent;
  }
  .sw:hover {
    color: var(--fg);
  }
  .sw.on {
    color: var(--fg);
    border-bottom-color: var(--accent);
  }

  .status-cluster {
    margin-left: auto;
    display: flex;
    gap: var(--space-16);
    align-items: center;
  }
</style>
