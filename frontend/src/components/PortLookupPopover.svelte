<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Single instance mounted once at the app root (see App.svelte) -- same
  // fixed-position-from-trigger-coordinates approach as IpLookupPopover.svelte,
  // driven by lib/portLookup.svelte.ts's shared singleton.
  import { restoreFocus } from '../lib/focusTrap'
  import { portLookupState } from '../lib/portLookup.svelte'

  const POPOVER_WIDTH = 260

  let popoverEl: HTMLDivElement | undefined = $state()

  function onDocClick(e: MouseEvent) {
    if (popoverEl && !popoverEl.contains(e.target as Node)) portLookupState.close()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') portLookupState.close()
  }

  $effect(() => {
    if (!portLookupState.anchor) return
    // Deferred past the current click's bubble phase, same reasoning as
    // IpLookupPopover.svelte -- the opening click would otherwise still be
    // bubbling up to `document` when this listener attaches.
    const timer = setTimeout(() => document.addEventListener('click', onDocClick))
    return () => {
      clearTimeout(timer)
      document.removeEventListener('click', onDocClick)
    }
  })

  const style = $derived.by(() => {
    const a = portLookupState.anchor
    if (!a) return ''
    const x = Math.min(a.x, window.innerWidth - POPOVER_WIDTH - 12)
    const y = Math.min(a.y + 6, window.innerHeight - 60)
    return `left: ${Math.max(8, x)}px; top: ${y}px`
  })
</script>

<svelte:window onkeydown={onKeydown} />

{#if portLookupState.anchor}
  <div
    bind:this={popoverEl}
    class="popover"
    {style}
    role="dialog"
    aria-label="Port lookup: {portLookupState.anchor.port}"
    use:restoreFocus
  >
    <div class="header">
      <span class="port">Port {portLookupState.anchor.port}</span>
      <button class="close" onclick={() => portLookupState.close()} aria-label="Close">✕</button>
    </div>

    {#if portLookupState.results.length === 0}
      <div class="status">No known common use for this port</div>
    {:else}
      <div class="entries">
        {#each portLookupState.results as r (r.name)}
          <div class="entry">
            <div class="entry-header">
              <span class="name">{r.name}</span>
              <span class="badge cat-{r.category}">{r.category}</span>
            </div>
            <div class="proto">{r.protocol}</div>
            <div class="desc">{r.description}</div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .popover {
    position: fixed;
    width: 260px;
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-7);
    padding: var(--space-10) var(--space-12);
    box-shadow: 0 12px 32px -8px var(--shadow-popover);
    z-index: 40;
    font-size: var(--text-130);
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    margin-bottom: var(--space-8);
  }

  .port {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--fg);
  }

  .close {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    width: 20px;
    height: 20px;
    font-size: var(--text-110);
    line-height: 1;
  }

  .close:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .status {
    color: var(--fg-dim);
    padding: var(--space-4) 0;
  }

  .entries {
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
  }

  .entry + .entry {
    border-top: var(--stroke-1) solid var(--border);
    padding-top: var(--space-8);
  }

  .entry-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-8);
  }

  .name {
    color: var(--fg);
    font-weight: 600;
  }

  .badge {
    flex: none;
    font-size: var(--text-100);
    text-transform: uppercase;
    letter-spacing: var(--tracking-02);
    padding: var(--space-1) var(--space-6);
    border-radius: var(--radius-4);
    color: var(--fg-muted);
    border: var(--stroke-1) solid var(--border);
  }

  .badge.cat-suspicious {
    color: var(--reject);
    border-color: var(--reject);
  }

  .proto {
    font-family: var(--font-mono);
    color: var(--fg-dim);
    font-size: var(--text-110);
    margin-top: var(--space-2);
  }

  .desc {
    color: var(--fg-muted);
    margin-top: var(--space-4);
    overflow-wrap: anywhere;
  }
</style>
