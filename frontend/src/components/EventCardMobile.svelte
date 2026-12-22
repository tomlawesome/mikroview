<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import ActionBadge from './ActionBadge.svelte'
  // One event, mobile card layout (issue #85) -- the desktop LiveTable's
  // 12-column grid doesn't survive a phone-width squeeze without either
  // tiny unreadable text or horizontal scrolling per row, so below the
  // breakpoint LiveTable.svelte renders these instead. Design locked in
  // from a mockup review (see issue #85's comments): primary triage
  // info up front (time/action/NAT/rule, then the actual src->dst flow),
  // secondary detail (device/proto/interfaces) small and dim, everything
  // else pushed into EventDetailSheet.svelte on tap rather than shown
  // inline or expanded in place.
  //
  // #439 (row-token copy) deliberately adds no long-press here: tap
  // already opens EventDetailSheet, which is exactly the path #439 asks
  // for ("if the sheet already opens some other way, extend that path")
  // -- so the raw-value copy actions were added to EventDetailSheet.svelte
  // instead, and this card's own tap behavior is untouched.
  import type { FirewallEvent } from '../lib/types'
  import { formatTime, countryFlag, rawTooltip } from '../lib/format'

  // dimmed: see EventRow.svelte's own doc comment (#644's whisper fence).
  let {
    event,
    deviceName,
    dimmed = false,
    onOpen,
  }: { event: FirewallEvent; deviceName: string; dimmed?: boolean; onOpen: () => void } = $props()

  const srcFlag = $derived(countryFlag(event.srcCountry))
  const ifaces = $derived([event.inInterface, event.outInterface].filter(Boolean).join(' → ') || '—')
</script>

<button
  class="card row-{event.action}"
  class:dimmed
  onclick={onOpen}
  title={rawTooltip(event.raw, event.rawTruncated)}
>
  <div class="line1">
    <span class="time">{formatTime(event.time)}</span>
    <ActionBadge action={event.action} />
    {#if event.natIp}
      <span class="badge badge-nat">NAT</span>
    {/if}
    {#if event.ruleName || event.ruleLabel}
      <span class="rule">{event.ruleName || event.ruleLabel}</span>
    {/if}
  </div>
  <div class="line2">
    <span class="addr">
      {#if event.srcIp}{srcFlag ? `${srcFlag} ` : ''}{event.srcHostName || event.srcIp}{#if event.srcPort}<span class="port">:{event.srcPortName || event.srcPort}</span>{/if}{:else}&mdash;{/if}
    </span>
    <span class="arrow">&rarr;</span>
    <span class="addr dst">
      {#if event.dstIp}{event.dstHostName || event.dstIp}{#if event.dstPort}<span class="port">:{event.dstPortName || event.dstPort}</span>{/if}{:else}&mdash;{/if}
    </span>
  </div>
  <div class="line3">
    <span>{deviceName}</span>
    {#if event.protocol}<span>{event.protocol}</span>{/if}
    <span>{ifaces}</span>
  </div>
</button>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    width: 100%;
    padding: var(--space-9) var(--space-14);
    border: none;
    border-bottom: var(--stroke-1) solid var(--border);
    background: none;
    text-align: left;
    font-family: inherit;
    /* 44px minimum touch target (issue #85's touch-sizing pass) --
       three short text lines don't reach it on their own. */
    min-height: 44px;
  }

  .row-accept {
    background: var(--row-accept-bg);
  }
  .row-drop {
    background: var(--row-drop-bg);
  }
  .row-reject {
    background: var(--row-reject-bg);
  }
  .row-log {
    background: var(--row-log-bg);
  }
  .row-marked {
    background: var(--row-marked-bg);
  }
  .row-natted {
    background: var(--row-natted-bg);
  }
  .row-unknown {
    background: var(--row-unknown-bg);
  }

  /* #644's whisper fence -- see EventRow.svelte's matching rule. */
  .dimmed {
    opacity: 0.25;
  }

  .line1 {
    display: flex;
    align-items: center;
    gap: var(--space-8);
  }

  .time {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg-dim);
  }

  /* Only the NAT badge below uses this now -- the action badge is
     ActionBadge.svelte, which carries its own. */
  .badge {
    font-family: var(--font-mono);
    font-size: var(--text-110);
    font-weight: 700;
    letter-spacing: var(--tracking-03);
    padding: var(--space-2) var(--space-7);
    border-radius: var(--radius-4);
    line-height: 1.4;
  }

  /* Same blue as the desktop NAT text/active-chrome tokens -- see
     issue #85's locked design ("same blue colour little NAT badge"). */
  .badge-nat {
    color: var(--accent);
    background: var(--accent-bg);
  }

  .rule {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: var(--text-110);
    color: var(--fg-dim);
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .line2 {
    display: flex;
    align-items: baseline;
    gap: var(--space-6);
    font-size: 14.5px;
    font-weight: 500;
    color: var(--fg);
  }

  .addr {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .dst {
    flex: 1;
  }

  .port {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .arrow {
    color: var(--fg-dim);
    flex: none;
  }

  .line3 {
    display: flex;
    gap: var(--space-8);
    font-size: var(--text-115);
    font-family: var(--font-mono);
    color: var(--fg-dim);
  }
</style>
