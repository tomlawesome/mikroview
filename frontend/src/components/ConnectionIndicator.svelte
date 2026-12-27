<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // "LIVE · 34/s" is ratified as one thing (#683, round 29): live state
  // and the arriving rate together, not a separate "17/s" reading
  // elsewhere on the bar -- on six of the seven scenes. The stream's own
  // bar (#s5) draws bare "LIVE", no rate: the whisper line right below
  // it already carries "34/s now", so `showRate` lets SceneBar suppress
  // the duplicate there without a second component. Non-open states
  // (still real -- see ws.ts's reconnect handling) keep their own words
  // rather than pretending to be live.
  import { appState } from '../lib/state.svelte'
  import { formatEps } from '../lib/format'

  let { showRate = true }: { showRate?: boolean } = $props()

  const labels = {
    connecting: 'Connecting…',
    open: 'LIVE',
    closed: 'Disconnected',
  }

  const rate = $derived(
    showRate && appState.connState === 'open' && appState.stats
      ? `${formatEps(appState.stats.eventsPerSecond)}/s`
      : '',
  )
</script>

<span class="conn conn-{appState.connState}" title={rate ? `Live -- ${rate} arriving` : undefined}>
  <span class="dot"></span>
  {labels[appState.connState]}{rate ? ` · ${rate}` : ''}
</span>

<style>
  .conn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-6);
    font-size: var(--text-110);
    font-weight: 400;
    color: var(--fg-muted);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: var(--radius-circle);
  }

  .conn-open .dot {
    background: var(--accept-tinted);
  }

  .conn-connecting .dot {
    background: var(--drop-tinted);
    animation: pulse 1s var(--ease-in-out) infinite;
  }

  .conn-closed .dot {
    background: var(--reject-tinted);
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.3;
    }
  }
</style>
