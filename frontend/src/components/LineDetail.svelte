<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #1697 13c (ruling part 2): the detail of one line, in two presentations of the same rows.
  //  - `sheet`: the full-detail bottom sheet EventDetailSheet always was, its markup and contract unchanged -- a modal
  //    dialog with a scrim, a focus trap and Escape. Every theme gets it on a phone, and Atlas II everywhere.
  //  - `aside`: round 76's side panel beside Stream's table, for a theme that asks for it (ThemeParts.lineDetail,
  //    decision 7's scene option). A landmark, not a dialog: no scrim, no trap, nothing behind it inert. Focus goes to
  //    its heading when it opens; a new line replaces the content without moving focus, and a polite status says what is
  //    now shown. Escape inside it, or Close, calls onClose; the opener puts focus back. A value filters without
  //    closing it.
  // Behaviour lives here, in the scene (decision 3); a theme only chooses the presentation and styles it.
  import { onMount, untrack } from 'svelte'
  import { trapFocus } from '../lib/focusTrap'
  import ActionBadge from './ActionBadge.svelte'
  // Full-detail bottom sheet for one event, opened by tapping a card in
  // EventCardMobile.svelte -- chosen over expanding the card in place
  // (see issue #85's locked design decision) since it scales better if
  // more detail (e.g. the reputation/evidence data desktop's Flags view
  // already shows) needs to live here later, without redesigning the
  // card again.
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { NAT_CHAIN_DST, NAT_CHAIN_SRC } from '../lib/api.gen'
  import { formatTime, formatTimeMs, formatAddr, countryFlag, isPublicIp } from '../lib/format'
  import { lookupPort } from '../lib/commonPorts'
  import { boundaryMatcher, fallState, laneNameFor } from '../lib/fall.svelte'
  import { portOf } from '../lib/fallModel.svelte'
  import { topologyNavState } from '../lib/topologyNav.svelte'
  import { themeLoader } from '../themes/loader.svelte'
  import { headlineFor } from '../lib/flagNarrative'
  import { watchDraftForLine } from '../lib/watchDraft'
  import type { ClientEvent, Flag, FirewallEvent } from '../lib/types'
  import IpInvestigateButton from './IpInvestigateButton.svelte'
  import PortInvestigateButton from './PortInvestigateButton.svelte'
  // #439: raw-value copy per field, mobile's answer to desktop's
  // hover-revealed CopyButton in EventRow.svelte. There's no hover here
  // (touch), so unlike EventRow's, these are just always shown -- see
  // CopyButton.svelte's own doc comment for why that's the default
  // rather than something this file has to turn back on.
  import CopyButton from './CopyButton.svelte'
  // #445: mobile's NAT lookup. Desktop anchors it to the row's "i"
  // button; there is no row to anchor to behind an open sheet and no
  // hover to reveal anything, so the same lookup opens as a section of
  // this sheet instead -- same store, same two modes, same wording.
  import RouterNatLookup from './RouterNatLookup.svelte'
  import { routerLookupState, natChip, natTitle } from '../lib/routerLookup.svelte'
  import { natFactsFromEvent } from '../lib/natMatch'
  // #413: mobile has no hover, so the pencil sits beside each copy
  // button here as a permanently visible action (admins only -- see
  // EditNameButton). It opens the same single editor the desktop
  // pencil does; this sheet is stationary, so nothing anchored to it
  // moves while it is open.
  import EditNameButton from './EditNameButton.svelte'

  let {
    event,
    deviceName,
    onClose,
    mode = 'sheet',
    id,
    sourceFlags = [],
    place,
    step,
    go,
  }: {
    event: FirewallEvent
    deviceName: string
    onClose: () => void
    mode?: 'sheet' | 'aside'
    /** The aside's id, for the chosen time cell's aria-controls. */
    id?: string
    /** The open flags on the line's source (LiveTable's flagsBySource join); the aside lists them. */
    sourceFlags?: Flag[]
    /**
     * #1697 12d, the fall's aside: where the line sits among those its ribbon holds ("Line n of N held"), null when the
     * window no longer holds it. Only with `step`.
     */
    place?: { n: number; of: number } | null
    /** The fall's earlier (-1) and later (+1) line on the same ribbon; its presence draws the two buttons. */
    step?: (d: -1 | 1) => void
    /** The aside's first action: "show in stream" on the fall, "show on the fall" in Stream. Absent, never disabled. */
    go?: { label: string; run: () => void }
  } = $props()
  const ldUid = $props.id()

  const aside = $derived(mode === 'aside')

  function openNatLookup() {
    routerLookupState.openNatInSheet(event.deviceId, {
      ruleLabel: event.ruleLabel,
      facts: natFactsFromEvent(event),
      // A sheet is always opened from one tapped card, never from a
      // group head, so the evaluation is always exactly this event's.
      evidence: 'row',
    })
  }

  // The section closes with the sheet, and with any change of the event
  // it is about. The lookup store is a singleton, so without this the
  // next sheet would come up already showing the previous event's
  // answer -- an answer about a different translation, under a heading
  // that says nothing about which one.
  $effect(() => {
    event.id
    routerLookupState.close()
    return () => routerLookupState.close()
  })

  const srcFlag = $derived(countryFlag(event.srcCountry))
  const dstFlag = $derived(countryFlag(event.dstCountry))

  // Mirrors EventRow.svelte's natFilterKey exactly -- see that file's
  // comment for why only the two dedicated NAT chains say which side was
  // translated.
  const natFilterKey = $derived(
    event.chain?.toLowerCase() === NAT_CHAIN_SRC
      ? 'srcQuery'
      : event.chain?.toLowerCase() === NAT_CHAIN_DST
        ? 'dstQuery'
        : null,
  )

  // Same click-to-filter convention every other cell in the app uses
  // (see EventRow.svelte, Flags.svelte's target button). The sheet closes
  // too, since the live view behind it is about to change under it
  // anyway; the side panel stays (#1697 (c)): the table beside it is in
  // view, and the panel holds its own line.
  function filterAndClose<K extends keyof typeof appState.filters>(key: K, value: (typeof appState.filters)[K]) {
    appState.setFilter(key, value)
    if (!aside) onClose()
  }

  function filterRule() {
    appState.filters = { ...appState.filters, rule: event.ruleLabel, ruleRegex: false }
    if (!aside) onClose()
  }

  // The sheet's Escape, from anywhere (it is modal). The aside's is its own, below: only with focus inside it.
  function onKeydown(e: KeyboardEvent) {
    if (!aside && e.key === 'Escape') onClose()
  }

  // ---- the aside's own parts ----------------------------------------------------------------------------------------

  let headingEl: HTMLElement | undefined = $state()
  onMount(() => {
    if (aside) headingEl?.focus({ preventScroll: true })
  })

  // An action rather than an onkeydown attribute: the aside is a landmark, not a control, and only listens for Escape
  // bubbling up from the controls inside it.
  function escapeCloses(node: HTMLElement) {
    const onkey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // this Escape is the panel's: a window-level one (the filter strip folding) must not also take it
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    node.addEventListener('keydown', onkey)
    return { destroy: () => node.removeEventListener('keydown', onkey) }
  }

  // "Line n of N held", and why a step button has nowhere to go (it stays focusable, aria-disabled)
  const posText = $derived(place ? `Line ${place.n} of ${place.of} held` : 'Line')
  const noEarlier = $derived(
    !place ? 'This line is no longer in the window.' : place.n <= 1 ? 'This is the oldest line the window holds on this ribbon.' : '',
  )
  const noLater = $derived(
    !place ? 'This line is no longer in the window.' : place.n >= place.of ? 'This is the newest line on this ribbon.' : '',
  )

  const refused = $derived(event.action === 'drop' || event.action === 'reject')
  // the lane of the boundary the line crossed ('' for none: no dot), and that boundary, from the fall's own matcher
  const lane = $derived(aside ? laneNameFor(event) : '')
  const boundary = $derived.by(() => {
    if (!aside) return null
    const key = boundaryMatcher(fallState.boundaries).keyFor(event)
    return key ? (fallState.boundaries.find((b) => b.key === key) ?? null) : null
  })
  // #1697 12d: Stream's panel offers "show on the fall" (ruling part 2 (b)) only when the applied theme draws lines on
  // the fall (it supplies a fall.rig layer) and the line matches a boundary; absent otherwise, never disabled. The fall
  // takes the line when it mounts, opens at 15 m and chooses it. The fall's own panel passes its "show in stream".
  const action = $derived.by(() => {
    if (go || step) return go
    if (!aside || !boundary || !themeLoader.layer('fall.rig')) return undefined
    const line = event
    return {
      label: 'show on the fall',
      run: () => {
        fallState.lineToShow = line as ClientEvent
        appState.view = 'fall'
      },
    }
  })
  const dstPortName = $derived(
    event.dstPortName || (event.dstPort ? (lookupPort(event.dstPort)?.[0]?.name ?? '') : ''),
  )
  const end = (ip?: string, port?: number) => (ip ? (port ? `${ip} : ${port}` : ip) : port ? `port ${port}` : '—')
  // what the polite status says is shown; it changes with the line, and names its source address
  const plainSaid = $derived(
    `Showing the ${event.action} line from ${event.srcIp || 'an unknown source'} to ${event.dstIp || 'an unknown destination'}, ${formatTimeMs(event.time)}`,
  )
  // The fall's panel (it steps lines) says where the line is first, in the rig's order: "Line n of N, action, time,
  // port"; a line with no place in the window gets the plain words. Written only when the line itself changes (chosen
  // or stepped to), so a poll that changes N is not spoken.
  const placeSaid = () =>
    place
      ? `Line ${place.n} of ${place.of}, ${event.action}, ${new Date(event.time).toTimeString().slice(0, 8)}, port ${portOf(event as ClientEvent)}`
      : plainSaid
  let spoken = $state('')
  $effect(() => {
    void event.id
    if (step) spoken = untrack(placeSaid)
  })
  const status = $derived(step ? spoken : plainSaid)

  // "watch source" (ruling (b)): admins only, absent otherwise (#490). It opens the watchlist's draft through the same
  // handoff a flag's "watch this source" uses, prefilled toward the line's destination and port (watchDraftForLine).
  const canWatch = $derived(authState.isAdmin && !!event.srcIp)
  function watchSource() {
    const draft = watchDraftForLine(event)
    if (!draft) return
    topologyNavState.requestWatchDraft(draft)
    appState.view = 'watchlist'
  }

  // a flag on the line's source opens in the Docket, as the row's own flag mark does
  function openFlag(e: MouseEvent, f: Flag) {
    e.preventDefault()
    topologyNavState.requestFlag(f.id)
    appState.view = 'flags'
  }
</script>

<!-- The rows, one snippet each: the sheet lists them in its own order, the aside puts Device, Chain and Rule first, as
     the mock-up does, and the rest the sheet knows under them (ruling (b): the panel must not know less). -->
{#snippet deviceRow()}
  <div class="row">
    <span class="k">Device</span>
    <span class="v-group">
      <button class="v link" onclick={() => filterAndClose('device', event.deviceId)}>{deviceName}</button>
      <CopyButton value={event.deviceId} label="device id" />
      <EditNameButton type="device" value={event.deviceId} label={deviceName} />
    </span>
  </div>
{/snippet}
{#snippet chainRow()}
  {#if event.chain}
    <div class="row">
      <span class="k">Chain</span>
      <button class="v link" class:nat={aside && !!natFilterKey} onclick={() => filterAndClose('chain', event.chain)}>{event.chain}</button>
    </div>
  {/if}
{/snippet}
{#snippet sourceRows()}
  {#if event.srcIp}
    <div class="row">
      <span class="k">Source</span>
      <span class="v-group">
        <button class="v link" onclick={() => filterAndClose('srcQuery', event.srcIp ?? '')}>
          {event.srcHostName || event.srcIp}
        </button>
        <CopyButton value={event.srcIp} label="source IP" />
        <EditNameButton type="host" value={event.srcIp} device={event.deviceId} label={event.srcIp} />
        {#if isPublicIp(event.srcIp)}<IpInvestigateButton ip={event.srcIp} />{/if}
      </span>
    </div>
  {/if}
  {#if event.srcPort}
    <div class="row">
      <span class="k">Src port</span>
      <span class="v-group">
        <button class="v link" onclick={() => filterAndClose('port', String(event.srcPort))}>
          {event.srcPortName || event.srcPort}
        </button>
        <CopyButton value={String(event.srcPort)} label="source port" />
        <EditNameButton type="port" value={String(event.srcPort)} label="port {event.srcPort}" />
        {#if lookupPort(event.srcPort)}<PortInvestigateButton port={event.srcPort} />{/if}
      </span>
    </div>
  {/if}
  {#if event.srcMac}
    <div class="row">
      <span class="k">Src MAC</span>
      <span class="v-group">
        <!-- Plain text, not a filter link: no Filters field takes a MAC,
             and a link that filtered to nothing would be a promise the
             bar can't keep. Here at all because #644's squared columns
             left this sheet as the one place a row's MAC surfaces. -->
        <span class="v">{event.srcMac}</span>
        <CopyButton value={event.srcMac} label="source MAC" />
      </span>
    </div>
  {/if}
{/snippet}
{#snippet destinationRows()}
  {#if event.dstIp}
    <div class="row">
      <span class="k">Destination</span>
      <span class="v-group">
        <button class="v link" onclick={() => filterAndClose('dstQuery', event.dstIp ?? '')}>
          {event.dstHostName || event.dstIp}
        </button>
        <CopyButton value={event.dstIp} label="destination IP" />
        <EditNameButton type="host" value={event.dstIp} device={event.deviceId} label={event.dstIp} />
        {#if isPublicIp(event.dstIp)}<IpInvestigateButton ip={event.dstIp} />{/if}
      </span>
    </div>
  {/if}
  {#if event.dstPort}
    <div class="row">
      <span class="k">Dst port</span>
      <span class="v-group">
        <button class="v link" onclick={() => filterAndClose('port', String(event.dstPort))}>
          {event.dstPortName || event.dstPort}
        </button>
        <CopyButton value={String(event.dstPort)} label="destination port" />
        <EditNameButton type="port" value={String(event.dstPort)} label="port {event.dstPort}" />
        {#if lookupPort(event.dstPort)}<PortInvestigateButton port={event.dstPort} />{/if}
      </span>
    </div>
  {/if}
{/snippet}
{#snippet natRows()}
  {#if event.natIp}
    <div class="row">
      <span class="k">NAT</span>
      <!-- #1151: the value and its lookup trigger ride in one .v-group,
           the way every other row with a button beside its value
           already does. Loose, they were three children under the
           row's `justify-content: space-between`, which pushed the
           value into the middle of the row while every other row's
           value sat on the right edge. -->
      <span class="v-group">
        {#if natFilterKey}
          <button
            class="v accent link"
            onclick={() => {
              if (natFilterKey) filterAndClose(natFilterKey, event.natIp ?? '')
            }}
          >→ {formatAddr(event.natIp, event.natPort)}</button>
        {:else}
          <span class="v accent">→ {formatAddr(event.natIp, event.natPort)}</span>
        {/if}
        <button
          class="natlookup"
          onclick={openNatLookup}
          aria-expanded={routerLookupState.sheetOpen}
          aria-label={event.ruleLabel
            ? `Look up the NAT rule logged as ${event.ruleLabel}`
            : 'Narrow down which NAT rule did this'}
        >i</button>
      </span>
    </div>
    {#if routerLookupState.sheetOpen}
      <div class="natsection">
        <div class="natsection-header">
          <span class="natsection-title">{natTitle(deviceName, routerLookupState.natMode)}</span>
          <span class="chip" class:logged={routerLookupState.natMode === 'logged'}>
            {natChip(routerLookupState.natMode)}
          </span>
        </div>
        <RouterNatLookup />
      </div>
    {/if}
  {/if}
{/snippet}
{#snippet protocolRow()}
  {#if event.protocol}
    <div class="row">
      <span class="k">Protocol</span>
      <button class="v link" onclick={() => filterAndClose('protocol', event.protocol ?? '')}>{event.protocol}</button>
    </div>
  {/if}
{/snippet}
{#snippet interfacesRow()}
  <div class="row">
    <span class="k">Interfaces</span>
    <span class="v-group">
      {#if event.inInterface}
        <button class="v link" onclick={() => filterAndClose('interface', event.inInterface ?? '')}>{event.inInterface}</button>
      {/if}
      {#if event.inInterface && event.outInterface}
        <span class="v arrow">→</span>
      {/if}
      {#if event.outInterface}
        <button class="v link" onclick={() => filterAndClose('interface', event.outInterface ?? '')}>{event.outInterface}</button>
      {/if}
      {#if !event.inInterface && !event.outInterface}<span class="v">—</span>{/if}
    </span>
  </div>
{/snippet}
{#snippet ruleRow()}
  {#if event.ruleLabel}
    <div class="row">
      <span class="k">Rule</span>
      <span class="v-group">
        <button class="v link" onclick={filterRule}>
          {event.ruleName || event.ruleLabel}
        </button>
        <CopyButton value={event.ruleLabel} label="rule label" />
        <EditNameButton type="rule" value={event.ruleLabel} label={event.ruleLabel} />
      </span>
    </div>
  {/if}
{/snippet}
{#snippet countryMark(code: string | undefined, glyph: string, side: 'source' | 'destination')}
  {#if glyph}
    <button
      class="flag-link"
      onclick={() => filterAndClose(side === 'source' ? 'srcCountry' : 'dstCountry', code ?? '')}
      aria-label="Filter to {side} country: {code}"
    >{glyph}</button>
  {/if}
{/snippet}

<svelte:window onkeydown={onKeydown} />

{#if aside}
  <aside {id} class="line-detail" aria-label="Line detail" use:escapeCloses>
    <div class="ld-in">
      <div class="ih">
        <span class="icap" aria-hidden={step ? 'true' : undefined}>{step ? posText : 'Line'}</span>
        {#if step}
          <button
            type="button"
            class="ib"
            aria-disabled={noEarlier ? 'true' : undefined}
            aria-describedby={noEarlier ? `${ldUid}-noearlier` : undefined}
            onclick={() => !noEarlier && step(-1)}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5" /></svg><span class="sr-only">Earlier line</span>
          </button>
          <button
            type="button"
            class="ib"
            aria-disabled={noLater ? 'true' : undefined}
            aria-describedby={noLater ? `${ldUid}-nolater` : undefined}
            onclick={() => !noLater && step(1)}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5L8 6 4.5 9.5" /></svg><span class="sr-only">Later line</span>
          </button>
          <span class="sr-only" id="{ldUid}-noearlier">{noEarlier}</span>
          <span class="sr-only" id="{ldUid}-nolater">{noLater}</span>
        {/if}
        <button type="button" class="ib" onclick={onClose} aria-label="Close" title="Close the detail">
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" /></svg>
        </button>
      </div>
      <h2 class="iact" class:refused tabindex="-1" bind:this={headingEl}>
        {#if step}<span class="sr-only">{posText}, </span>{/if}<b>{event.action}</b><span class="m">{formatTimeMs(event.time)}</span>
      </h2>
      <p class="sr-only" role="status">{status}</p>
      <div class="iwhere">
        {#if lane}<i class="ldot" data-lane={lane} aria-hidden="true"></i>{/if}{#if boundary}{boundary.label}{/if}<span
          >via {deviceName}</span
        >
      </div>
      <div class="route" class:refused data-lane={lane || undefined}>
        <div class="rend">
          <b>{@render countryMark(event.srcCountry, srcFlag, 'source')}{event.srcHostName || event.srcIp || '—'}</b>
          <small>Source</small>
          <span class="m">{end(event.srcIp, event.srcPort)}</span>
        </div>
        <div class="rmid"><ActionBadge action={event.action} />{event.protocol ?? ''}</div>
        <div class="rend dst">
          <b>{@render countryMark(event.dstCountry, dstFlag, 'destination')}{event.dstHostName || event.dstIp || '—'}</b>
          <small>Destination</small>
          <span class="m">{end(event.dstIp, event.dstPort)}{dstPortName ? ` ${dstPortName}` : ''}</span>
        </div>
      </div>
      <div class="rows">
        {@render deviceRow()}
        {@render chainRow()}
        {@render ruleRow()}
        {@render sourceRows()}
        {@render destinationRows()}
        {@render natRows()}
        {@render protocolRow()}
        {@render interfacesRow()}
      </div>
      <div class="iraw"><small>As logged</small><code>{event.raw}</code></div>
      {#if sourceFlags.length > 0}
        <div class="iflags">
          <small>Open flags on this source</small>
          {#each sourceFlags as f (f.id)}
            <a href="#flags" onclick={(e) => openFlag(e, f)}>{headlineFor(f)}</a>
          {/each}
        </div>
      {/if}
      <div class="ifoot">
        {#if action}<button type="button" class="btn pri" onclick={action.run}>{action.label}</button>{/if}
        {#if canWatch}<button type="button" class="btn" onclick={watchSource}>watch source</button>{/if}
        <span class="copy-raw"><CopyButton value={event.raw} label="the line as logged" /></span>
      </div>
    </div>
  </aside>
{:else}
  <div class="scrim" onclick={onClose} role="presentation"></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Event detail" tabindex="-1" use:trapFocus>
    <div class="handle"></div>

    <div class="header">
      <ActionBadge action={event.action} />
      <span class="time">{formatTime(event.time)}</span>
      <button class="close" onclick={onClose} aria-label="Close">✕</button>
    </div>

    <p class="title">
      {@render countryMark(event.srcCountry, srcFlag, 'source')}
      {formatAddr(event.srcIp, event.srcPort)}
      <span class="arrow">→</span>
      {@render countryMark(event.dstCountry, dstFlag, 'destination')}
      {formatAddr(event.dstIp, event.dstPort)}
    </p>

    <div class="rows">
      {@render deviceRow()}
      {@render chainRow()}
      {@render sourceRows()}
      {@render destinationRows()}
      {@render natRows()}
      {@render protocolRow()}
      {@render interfacesRow()}
      {@render ruleRow()}
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim-dialog);
    z-index: 30;
  }

  .sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    max-height: 75vh;
    overflow-y: auto;
    background: var(--bg-elevated);
    border-top: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-16) var(--radius-16) 0 0;
    padding: var(--space-10) var(--space-18) calc(22px + env(safe-area-inset-bottom));
    box-shadow: 0 -20px 50px var(--shadow-popover);
    z-index: 31;
  }

  .handle {
    width: 36px;
    height: 4px;
    border-radius: var(--radius-2);
    background: var(--border);
    margin: 0 auto var(--space-14);
  }

  .header {
    display: flex;
    align-items: center;
    gap: var(--space-10);
  }

  .time {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg-dim);
  }

  .close {
    margin-left: auto;
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    width: 28px;
    height: 28px;
    font-size: var(--text-120);
    /* 44px minimum touch target extends past the visible box via padding
       rather than growing the icon itself. */
    padding: var(--space-8);
  }

  .title {
    margin: var(--space-10) 0 var(--space-14);
    font-family: var(--font-mono);
    font-size: var(--text-150);
    font-weight: 600;
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .title .arrow {
    color: var(--fg-dim);
    margin: 0 var(--space-2);
  }

  /* #438: the country flag in the summary title is now a click-to-filter
     token like every other -- plain inline button, no border/background,
     so it still reads as part of the running text. */
  .flag-link {
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    cursor: pointer;
  }

  .flag-link:hover {
    text-decoration: underline;
  }

  .rows {
    display: flex;
    flex-direction: column;
  }

  .row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-12);
    padding: var(--space-9) 0;
    border-bottom: var(--stroke-1) solid var(--border);
    font-size: var(--text-135);
    /* 44px minimum touch target for the tappable rows below. */
    min-height: 26px;
  }

  .k {
    color: var(--fg-dim);
    flex: none;
  }

  .v {
    font-family: var(--font-mono);
    color: var(--fg);
    text-align: right;
    overflow-wrap: anywhere;
  }

  .v-group {
    display: flex;
    align-items: center;
    gap: var(--space-6);
  }

  .v.accent {
    color: var(--accent);
    font-weight: 600;
  }

  /* Mobile's NAT lookup trigger. Same glyph and same meaning as
     RouterRuleButton's on desktop, sized to a real touch target rather
     than to a hover-revealed 15px circle. */
  .natlookup {
    flex: none;
    width: 30px;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    font-family: var(--font-sans);
    font-size: var(--text-130);
    font-weight: 700;
    font-style: italic;
    line-height: 1;
    color: var(--accent);
    background: transparent;
    border: var(--stroke-1) solid var(--accent);
    border-radius: var(--radius-circle);
  }

  .natsection {
    padding: var(--space-10) 0 var(--space-12);
    border-bottom: var(--stroke-1) solid var(--border);
    font-size: var(--text-130);
  }

  .natsection-header {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    margin-bottom: var(--space-8);
  }

  .natsection-title {
    font-weight: 600;
    color: var(--fg);
  }

  /* The mode announcement, in the same words the desktop popover uses.
     Coloured in logged mode, but what it carries is the text. */
  .chip {
    flex: none;
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: var(--text-100);
    letter-spacing: var(--tracking-02);
    padding: var(--space-1) var(--space-6);
    border-radius: var(--radius-4);
    color: var(--fg-muted);
    border: var(--stroke-1) solid var(--border);
    white-space: nowrap;
  }

  .chip.logged {
    color: var(--accent);
    border-color: var(--accent);
  }

  button.v {
    background: none;
    border: none;
    padding: var(--space-6) 0;
    font-size: var(--text-135);
  }

  button.v:hover,
  button.v:active {
    text-decoration: underline;
  }

  /* ---- the aside (#1697 13c): round 76's side panel. A pane under Glass (panes.ts): its box never moves, so the pane
     is cut once on open. It snaps into the layout; only its opacity, and its contents' transform, animate. ---------- */
  .line-detail {
    flex: none;
    width: 320px;
    margin-left: var(--space-12);
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: 18px;
    animation: ld-fade var(--motion-300) var(--ease-out);
  }

  .ld-in {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
    padding: var(--space-12) var(--space-16) var(--space-16);
    animation: ld-slide 0.5s cubic-bezier(0.2, 0.9, 0.3, 1.15);
  }

  @keyframes ld-fade {
    from {
      opacity: 0;
    }
  }

  @keyframes ld-slide {
    from {
      transform: translateX(28px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .line-detail,
    .ld-in {
      animation: none;
    }
  }

  .ih {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 26px;
  }

  .icap {
    flex: 1;
    font-size: var(--text-115);
    font-weight: 600;
    color: var(--fg-dim);
  }

  .ib {
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--radius-7);
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .ib:hover {
    color: var(--fg);
  }

  .ib svg {
    width: 12px;
    height: 12px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
  }

  .iact {
    margin: 0;
    outline-offset: 4px;
  }

  .iact b {
    display: flex;
    align-items: center;
    gap: var(--space-9);
    font-size: 24px;
    line-height: 1.1;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--fg);
  }

  .iact b::before {
    content: '';
    width: 10px;
    height: 10px;
    border-radius: var(--radius-circle);
    background: var(--accent);
  }

  .iact.refused b {
    color: var(--alarm);
  }

  .iact .m {
    display: block;
    margin-top: var(--space-5);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    font-weight: 400;
    color: var(--fg-muted);
  }

  .iwhere {
    display: flex;
    align-items: center;
    gap: var(--space-7);
    margin-top: -4px;
    font-size: var(--text-125);
    font-weight: 500;
    color: var(--fg);
  }

  .iwhere span {
    color: var(--fg-muted);
    font-weight: 400;
  }

  .ldot {
    width: 9px;
    height: 9px;
    border-radius: var(--radius-circle);
    flex: none;
    background: var(--fg-dim);
  }

  .ldot[data-lane='lan'],
  .route[data-lane='lan'] {
    --lc: var(--lane-lan);
  }
  .ldot[data-lane='srv'],
  .route[data-lane='srv'] {
    --lc: var(--lane-srv);
  }
  .ldot[data-lane='guest'],
  .route[data-lane='guest'] {
    --lc: var(--lane-guest);
  }
  .ldot[data-lane='iot'],
  .route[data-lane='iot'] {
    --lc: var(--lane-iot);
  }
  .ldot[data-lane] {
    background: var(--lc);
  }

  .route {
    --lc: var(--fg-dim);
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
    padding: var(--space-12) var(--space-14) var(--space-12) 38px;
    border-radius: var(--radius-12);
    border: var(--stroke-1) solid var(--border);
  }

  .route::before,
  .route::after {
    content: '';
    position: absolute;
    left: 18px;
    width: 2px;
    background: var(--lc);
  }

  .route::before {
    top: 22px;
    bottom: 50%;
  }

  .route::after {
    top: 50%;
    bottom: 34px;
  }

  .route.refused::after {
    background: none;
    border-left: var(--stroke-2) dotted var(--fg-dim);
  }

  .rend {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: baseline;
    row-gap: var(--space-1);
  }

  .rend b {
    font-size: var(--text-140);
    font-weight: 600;
    overflow-wrap: anywhere;
    color: var(--fg);
  }

  .rend small {
    font-size: var(--text-110);
    color: var(--fg-dim);
  }

  .rend .m {
    grid-column: 1 / -1;
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .rend::before {
    content: '';
    position: absolute;
    left: -25px;
    top: 4px;
    width: 12px;
    height: 12px;
    border-radius: var(--radius-circle);
    background: var(--lc);
  }

  .route.refused .dst::before {
    background: none;
    box-shadow: inset 0 0 0 2px var(--fg-dim);
  }

  .rmid {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    height: 20px;
    font-size: var(--text-120);
    font-weight: 500;
    color: var(--fg-muted);
  }

  .line-detail .rows {
    flex: none;
    padding: 0 var(--space-12);
    border-radius: var(--radius-12);
    border: var(--stroke-1) solid var(--border);
  }

  .line-detail .row {
    align-items: center;
    min-height: 31px;
    padding: 0;
    font-size: var(--text-125);
  }

  .line-detail .row:last-child {
    border-bottom: none;
  }

  .line-detail .k {
    font-size: var(--text-125);
    color: var(--fg-muted);
  }

  .line-detail button.v,
  .line-detail .v {
    font-size: var(--text-120);
  }

  .line-detail .v.nat {
    color: var(--accent);
  }

  .iraw,
  .iflags {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .iraw small,
  .iflags small {
    font-size: var(--text-115);
    font-weight: 600;
    color: var(--fg-dim);
  }

  .iraw code {
    font-family: var(--font-mono);
    font-size: var(--text-115);
    line-height: 1.5;
    color: var(--fg-muted);
    overflow-wrap: anywhere;
  }

  .iflags a {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--alarm);
  }

  .ifoot {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: var(--space-8);
  }

  .btn {
    height: 30px;
    padding: 0 var(--space-12);
    border-radius: var(--radius-8);
    border: var(--stroke-1) solid var(--border);
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: var(--text-125);
    cursor: pointer;
  }

  .btn.pri {
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
  }

  .ib[aria-disabled='true'] {
    opacity: 0.4;
    cursor: default;
  }

  .copy-raw {
    margin-left: auto;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
</style>
