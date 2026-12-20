<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Single instance mounted once at the app root (see App.svelte), driven
  // entirely by lib/ipLookup.svelte.ts's shared singleton -- fixed-
  // positioned from the trigger's own screen coordinates so it always
  // renders above LiveTable's scrolling body instead of getting clipped
  // by that container's overflow, which an absolutely-positioned popover
  // anchored inside the table would be.
  import { restoreFocus } from '../lib/focusTrap'
  import { ipLookupState } from '../lib/ipLookup.svelte'
  import { dossierState } from '../lib/dossier.svelte'
  import ReputationDetails from './ReputationDetails.svelte'
  import FailureLine from './FailureLine.svelte'

  const POPOVER_WIDTH = 260

  let popoverEl: HTMLDivElement | undefined = $state()

  function onDocClick(e: MouseEvent) {
    if (popoverEl && !popoverEl.contains(e.target as Node)) ipLookupState.close()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') ipLookupState.close()
  }

  $effect(() => {
    if (!ipLookupState.anchor) return
    // Deferred past the current click's bubble phase -- the click that
    // opened this (on IpInvestigateButton, a totally separate DOM subtree
    // from this popover) would otherwise still be bubbling up to
    // `document` when this listener attaches, immediately closing what it
    // just opened.
    const timer = setTimeout(() => document.addEventListener('click', onDocClick))
    return () => {
      clearTimeout(timer)
      document.removeEventListener('click', onDocClick)
    }
  })

  // Placement (#1600): the standard anchored-popover pattern -- below the
  // (i) if it fits, else above if there is more room there, else the larger
  // side with the height capped and the content scrolling -- re-computed
  // from the live button on every scroll (capture, so the list's own scroll
  // counts), resize and per-frame movement of the (i) (layout shifts).
  const GAP = 6
  const MARGIN = 8
  const FALLBACK_HEIGHT = 300 // before the box has been measured

  let rect: { left: number; top: number; bottom: number } | null = $state(null)
  let contentHeight = $state(0)

  // Is any part of the (i) still visible, within the window and within every
  // scrolling ancestor that would clip it (the live list's body)?
  function isVisible(el: HTMLElement): boolean {
    const r = el.getBoundingClientRect()
    // No layout (zero-size rect, as in jsdom): nothing to judge, so not "out of view".
    if (r.width === 0 && r.height === 0) return true
    let top = 0
    let bottom = window.innerHeight
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY
      if (o === 'visible') continue
      const pr = p.getBoundingClientRect()
      if (pr.width === 0 && pr.height === 0) continue
      top = Math.max(top, pr.top)
      bottom = Math.min(bottom, pr.bottom)
    }
    return r.bottom > top && r.top < bottom
  }

  function measure() {
    if (popoverEl) {
      contentHeight = popoverEl.scrollHeight + (popoverEl.offsetHeight - popoverEl.clientHeight)
    }
  }

  function replace() {
    const a = ipLookupState.anchor
    if (!a) return
    const btn = ipLookupState.trigger
    if (btn) {
      if (!btn.isConnected || !isVisible(btn)) {
        ipLookupState.close()
        return
      }
      const r = btn.getBoundingClientRect()
      rect = { left: r.left, top: r.top, bottom: r.bottom }
    } else {
      rect = { left: a.rect.left, top: a.rect.top, bottom: a.rect.bottom }
    }
    measure()
  }

  $effect(() => {
    if (!ipLookupState.anchor) {
      // Forget the last box's height too, so the next one is placed from
      // the fallback until measured, not from a stale height.
      rect = null
      contentHeight = 0
      return
    }
    replace()
    window.addEventListener('scroll', replace, true)
    window.addEventListener('resize', replace)
    // #1611: a layout shift moves the (i) with no scroll or resize event
    // (the filter strip collapsing as the click lands). Same as floating-ui's
    // autoUpdate({ animationFrame: true }): while open, check the trigger's
    // rect once per frame and re-place only when it has moved.
    let frame = 0
    let last = ''
    const watch = () => {
      const btn = ipLookupState.trigger
      if (btn) {
        const r = btn.getBoundingClientRect()
        const key = `${r.left}|${r.top}|${r.bottom}`
        if (key !== last) {
          last = key
          replace()
        }
      }
      frame = requestAnimationFrame(watch)
    }
    frame = requestAnimationFrame(watch)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', replace, true)
      window.removeEventListener('resize', replace)
    }
  })

  // Content arrives after open (lookup result, owner line): re-measure.
  $effect(() => {
    void ipLookupState.loading
    void ipLookupState.result
    void ipLookupState.error
    void ipLookupState.owner
    if (popoverEl) queueMicrotask(measure)
  })

  const style = $derived.by(() => {
    const a = ipLookupState.anchor
    if (!a) return ''
    const r = rect ?? a.rect
    const h = contentHeight || FALLBACK_HEIGHT
    const x = Math.min(r.left, window.innerWidth - POPOVER_WIDTH - 12)
    const left = `left: ${Math.max(MARGIN, x)}px; overflow-y: auto`
    const below = window.innerHeight - r.bottom - GAP - MARGIN
    const above = r.top - GAP - MARGIN
    if (h <= below) return `${left}; top: ${r.bottom + GAP}px; max-height: ${below}px`
    if (h <= above || above > below) {
      return `${left}; bottom: ${window.innerHeight - r.top + GAP}px; max-height: ${Math.max(0, above)}px`
    }
    return `${left}; top: ${r.bottom + GAP}px; max-height: ${Math.max(0, below)}px`
  })
</script>

<svelte:window onkeydown={onKeydown} />

{#if ipLookupState.anchor}
  <div
    bind:this={popoverEl}
    class="popover"
    {style}
    role="dialog"
    aria-label="IP investigation: {ipLookupState.anchor.ip}"
    use:restoreFocus
  >
    <div class="header">
      <span class="ip">{ipLookupState.anchor.ip}</span>
      <button class="close" onclick={() => ipLookupState.close()} aria-label="Close">✕</button>
    </div>

    <!-- Dossier first (#410): "what is this device" is the question
         that comes before "what is this address known for", and the
         investigate control is the per-IP menu the card's design names
         as its route. Opening it closes this popover and hands the
         card the same trigger, so Esc returns focus to the button the
         operator actually pressed. -->
    <button
      type="button"
      class="item"
      data-testid="ip-lookup-dossier"
      onclick={() => {
        const ip = ipLookupState.anchor?.ip
        const trigger = ipLookupState.trigger
        ipLookupState.close()
        if (ip) dossierState.open(ip, trigger)
      }}>Dossier</button
    >

    {#if ipLookupState.loading}
      <div class="status">Looking up…</div>
    {:else if ipLookupState.error}
      <FailureLine verb="look up" thing="this address" said={ipLookupState.error} />
    {:else if ipLookupState.result}
      <ReputationDetails result={ipLookupState.result} owner={ipLookupState.owner} />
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
    box-sizing: border-box;
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    margin-bottom: var(--space-8);
  }

  .ip {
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

  .item {
    display: block;
    width: 100%;
    margin-bottom: var(--space-8);
    padding: var(--space-5) var(--space-8);
    text-align: left;
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-5);
    color: var(--fg);
    font-size: var(--text-130);
    cursor: pointer;
  }

  .item:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  .status {
    color: var(--fg-dim);
    padding: var(--space-4) 0;
  }
</style>
