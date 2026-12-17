<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import { trapFocus } from '../lib/focusTrap'
  import ActionBadge from './ActionBadge.svelte'
  // Full-detail bottom sheet for one event, opened by tapping a card in
  // EventCardMobile.svelte -- chosen over expanding the card in place
  // (see issue #85's locked design decision) since it scales better if
  // more detail (e.g. the reputation/evidence data desktop's Flags view
  // already shows) needs to live here later, without redesigning the
  // card again.
  import { appState } from '../lib/state.svelte'
  import { NAT_CHAIN_DST, NAT_CHAIN_SRC } from '../lib/api.gen'
  import { formatTime, formatAddr, countryFlag, isPublicIp } from '../lib/format'
  import { lookupPort } from '../lib/commonPorts'
  import type { FirewallEvent } from '../lib/types'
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

  let { event, deviceName, onClose }: { event: FirewallEvent; deviceName: string; onClose: () => void } =
    $props()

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
  // (see EventRow.svelte, Flags.svelte's target button) -- closes the
  // sheet too, since the live view behind it is about to change under
  // it anyway.
  function filterAndClose<K extends keyof typeof appState.filters>(key: K, value: (typeof appState.filters)[K]) {
    appState.setFilter(key, value)
    onClose()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') onClose()
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="scrim" onclick={onClose} role="presentation"></div>
<div class="sheet" role="dialog" aria-modal="true" aria-label="Event detail" tabindex="-1" use:trapFocus>
  <div class="handle"></div>

  <div class="header">
    <ActionBadge action={event.action} />
    <span class="time">{formatTime(event.time)}</span>
    <button class="close" onclick={onClose} aria-label="Close">✕</button>
  </div>

  <p class="title">
    {#if srcFlag}
      <button
        class="flag-link"
        onclick={() => filterAndClose('srcCountry', event.srcCountry ?? '')}
        aria-label="Filter to source country: {event.srcCountry}"
      >{srcFlag}</button>
    {/if}
    {formatAddr(event.srcIp, event.srcPort)}
    <span class="arrow">→</span>
    {#if dstFlag}
      <button
        class="flag-link"
        onclick={() => filterAndClose('dstCountry', event.dstCountry ?? '')}
        aria-label="Filter to destination country: {event.dstCountry}"
      >{dstFlag}</button>
    {/if}
    {formatAddr(event.dstIp, event.dstPort)}
  </p>

  <div class="rows">
    <div class="row">
      <span class="k">Device</span>
      <span class="v-group">
        <button class="v link" onclick={() => filterAndClose('device', event.deviceId)}>{deviceName}</button>
        <CopyButton value={event.deviceId} label="device id" />
        <EditNameButton type="device" value={event.deviceId} label={deviceName} />
      </span>
    </div>
    {#if event.chain}
      <div class="row">
        <span class="k">Chain</span>
        <button class="v link" onclick={() => filterAndClose('chain', event.chain)}>{event.chain}</button>
      </div>
    {/if}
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
    {#if event.protocol}
      <div class="row">
        <span class="k">Protocol</span>
        <button class="v link" onclick={() => filterAndClose('protocol', event.protocol ?? '')}>{event.protocol}</button>
      </div>
    {/if}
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
    {#if event.ruleLabel}
      <div class="row">
        <span class="k">Rule</span>
        <span class="v-group">
          <button
            class="v link"
            onclick={() => {
              appState.filters = { ...appState.filters, rule: event.ruleLabel, ruleRegex: false }
              onClose()
            }}
          >
            {event.ruleName || event.ruleLabel}
          </button>
          <CopyButton value={event.ruleLabel} label="rule label" />
          <EditNameButton type="rule" value={event.ruleLabel} label={event.ruleLabel} />
        </span>
      </div>
    {/if}
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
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
    border-top: 1px solid var(--border);
    border-radius: 16px 16px 0 0;
    padding: 10px 18px calc(22px + env(safe-area-inset-bottom));
    box-shadow: 0 -20px 50px rgba(0, 0, 0, 0.4);
    z-index: 31;
  }

  .handle {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--border);
    margin: 0 auto 14px;
  }

  .header {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .time {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--fg-dim);
  }

  .close {
    margin-left: auto;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--fg-muted);
    border-radius: 5px;
    width: 28px;
    height: 28px;
    font-size: 12px;
    /* 44px minimum touch target extends past the visible box via padding
       rather than growing the icon itself. */
    padding: 8px;
  }

  .title {
    margin: 10px 0 14px;
    font-family: var(--font-mono);
    font-size: 15px;
    font-weight: 600;
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .title .arrow {
    color: var(--fg-dim);
    margin: 0 2px;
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
    gap: 12px;
    padding: 9px 0;
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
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
    gap: 6px;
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
    font-size: 13px;
    font-weight: 700;
    font-style: italic;
    line-height: 1;
    color: var(--accent);
    background: transparent;
    border: 1px solid var(--accent);
    border-radius: 50%;
  }

  .natsection {
    padding: 10px 0 12px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
  }

  .natsection-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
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
    font-size: 10px;
    letter-spacing: 0.02em;
    padding: 1px 6px;
    border-radius: 4px;
    color: var(--fg-muted);
    border: 1px solid var(--border);
    white-space: nowrap;
  }

  .chip.logged {
    color: var(--accent);
    border-color: var(--accent);
  }

  button.v {
    background: none;
    border: none;
    padding: 6px 0;
    font-size: 13.5px;
  }

  button.v:hover,
  button.v:active {
    text-decoration: underline;
  }
</style>
