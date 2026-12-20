<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #646 beat 6, "The tour", kept by #1386: deck by deck, ringing key
  // controls and info in accent hairline with a concise label each --
  // round 29's ratified shape ("58, yes but it should highlight key
  // handles/inputs/outputs and label/explain concisely"), walking "THE
  // FALL · 1 OF 6 · NEXT ▸" as the design demonstrates it. The count is
  // never hardcoded: it is tourState.cards.length, the deck's own real
  // card list (#647 grew it to seven for an admin). Started from the
  // offer after the wizard's Finish, or from the account menu's "Take
  // the tour" (lib/tour.svelte.ts has both, and where it ends).
  //
  // The deck itself (App.svelte) stays mounted underneath and does the
  // actual rolling -- tourState.nextCard() only ever sets appState.view,
  // exactly like clicking the roll rail. This overlay draws the rings and
  // the progress bar on top of it.
  //
  // #1235: the bar also carries the current card's sentences -- one per
  // ring, from each stop's own `says` in lib/tourHighlights.ts -- above
  // the progress line. The bar is the one fixed thing on screen that
  // never covers what a ring points at (the rings sit inside the
  // cards; the bar hangs below them), so the sentence lives there
  // rather than beside its ring, where a line of prose would cover the
  // very thing it names. Several rings on one card are explained
  // together, as their rings already are (#1215 item 7).
  import { tourState } from '../lib/tour.svelte'
  import { TOUR_HIGHLIGHTS, fitRing } from '../lib/tourHighlights'

  const total = $derived(tourState.cards.length)
  const card = $derived(tourState.cards[tourState.cardIndex])
  const highlights = $derived(card ? (TOUR_HIGHLIGHTS[card.key] ?? []) : [])
  const isLast = $derived(tourState.cardIndex >= total - 1)

  // A ring that names an element is measured off the live render rather
  // than drawn at a hand-placed percentage (#750). Measured every frame
  // while the tour is open, not once per card: the deck's roll runs for
  // ~700ms after the card changes, so a single reading would place the
  // ring against a card still in flight -- the same trap goTo() in the
  // live-check harness documents.
  type Box = { top: string; left: string; width: string; height: string }
  let boxes = $state<Record<string, Box>>({})

  function measure(list: typeof highlights) {
    const next: Record<string, Box> = {}
    for (const h of list) {
      if (!h.selector) continue
      const el = document.querySelector(h.selector)
      if (!el) continue
      const r = el.getBoundingClientRect()
      // A card that is mounted but not rendered has a zero box on both
      // axes; falling back to the hand-placed value beats ringing a
      // point. A rule or hairline is legitimately zero on *one* axis
      // only (a plain horizontal SVG <line>'s bounding box is exactly
      // 0 tall, not merely thin -- the live-check skill's own note on
      // Playwright and SVG geometry) -- that case is real and goes on
      // to fitRing's own padding, not to the empty-box fallback.
      if (r.width === 0 && r.height === 0) continue
      // fitRing (lib/tourHighlights.ts) applies the hairline pad (#750)
      // and, for anything that is not itself a box (#1215 items 2/3),
      // the clear margin that stands the ring off its target.
      const fitted = fitRing({ top: r.top, left: r.left, width: r.width, height: r.height }, h.box === true)
      next[h.label] = {
        top: `${(fitted.top / window.innerHeight) * 100}%`,
        left: `${(fitted.left / window.innerWidth) * 100}%`,
        width: `${(fitted.width / window.innerWidth) * 100}%`,
        height: `${(fitted.height / window.innerHeight) * 100}%`,
      }
    }
    // Only assign when something moved. This runs every frame, and a
    // fresh object each time would re-render the rings continuously.
    if (JSON.stringify(next) !== JSON.stringify(boxes)) boxes = next
  }

  $effect(() => {
    const list = highlights
    if (list.length === 0) {
      boxes = {}
      return
    }
    let raf = 0
    const tick = () => {
      measure(list)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  })

  // #1215 item 6: everything outside the current highlight(s) is
  // lightly blurred so the eye goes to what's being explained -- a
  // full-screen scrim behind the rings, cut with a hole per ring from
  // the same boxes the rings themselves draw from (percentages parsed
  // back to px, since clip-path's path() needs real coordinates).
  //
  // Item 7 (several rings sharing a card, e.g. the fall's three):
  // explained together, not stepped one at a time. The fall already
  // shows its three rings together -- round 29's own ratified shape,
  // verbatim -- and every other card in TOUR_HIGHLIGHTS carries exactly
  // one highlight. Stepping through rings one at a time would need a
  // second, sub-card "next" that does not exist today; inventing one is
  // tour-*flow* scope this issue did not ask for, on top of the ring
  // styling it did. Recorded on #1215 alongside this comment.
  //
  // Static, not animated: the hole tracks whatever the rings are
  // already tracking off the same continuously-measured boxes (moving
  // only while the deck's own ~700ms roll is still in flight, exactly
  // like the rings themselves already do, ungated). There is no blur
  // radius or opacity being animated, so nothing here needs gating
  // behind prefers-reduced-motion -- a static blur is not motion.
  const veilClip = $derived.by(() => {
    if (highlights.length === 0 || typeof window === 'undefined') return ''
    const vw = window.innerWidth
    const vh = window.innerHeight
    // A few px beyond the ring itself, so the blur's hard clip edge
    // sits clear of the bright border rather than crowding it.
    const HOLE_PAD = 6
    const holes = highlights
      .map((h) => {
        const b = boxes[h.label] ?? h
        const top = (parseFloat(b.top) / 100) * vh - HOLE_PAD
        const left = (parseFloat(b.left) / 100) * vw - HOLE_PAD
        const width = (parseFloat(b.width) / 100) * vw + HOLE_PAD * 2
        const height = (parseFloat(b.height) / 100) * vh + HOLE_PAD * 2
        return `M${left},${top} H${left + width} V${top + height} H${left} Z`
      })
      .join(' ')
    return `path(evenodd, "M0,0 H${vw} V${vh} H0 Z ${holes}")`
  })
</script>

{#if card}
  <div class="tour" role="group" aria-label="The tour: {card.name}, {tourState.cardIndex + 1} of {total}">
    {#if veilClip}
      <div class="veil" aria-hidden="true" style:clip-path={veilClip}></div>
    {/if}
    <div class="rings" aria-hidden="true">
      {#each highlights as h (h.label)}
        {@const box = boxes[h.label] ?? h}
        <div class="ring" style="--h-top: {box.top}; --h-left: {box.left}; --h-width: {box.width}; --h-height: {box.height}">
          <span class="tag">{h.label}</span>
        </div>
      {/each}
    </div>

    <div class="bar">
      {#if highlights.length > 0}
        <!-- aria-live so a screen reader hears the new card's sentences
             on next, the way a sighted operator reads them; polite, so
             it never talks over the button that was just pressed. -->
        <ul class="says" aria-live="polite">
          {#each highlights as h (h.label)}
            <li>{h.says}</li>
          {/each}
        </ul>
      {/if}
      <div class="controls">
        <span class="progress">
          {card.name.toUpperCase()} · {tourState.cardIndex + 1} OF {total}
        </span>
        <button type="button" class="next" onclick={() => tourState.nextCard()}>
          {isLast ? 'finish ▸' : 'next ▸'}
        </button>
        <button type="button" class="leave" onclick={() => tourState.leave()}>leave the tour</button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* #1215 item 6: a light, static blur over the whole screen, clipped
     with a hole (one per current ring, item 7) so only what the tour is
     naming stays sharp. Sits under the rings (z-index) and above the
     app itself, and never intercepts a click -- it is a sightline aid,
     not a modal scrim. */
  .veil {
    position: fixed;
    inset: 0;
    z-index: 44;
    pointer-events: none;
    -webkit-backdrop-filter: blur(3px);
    backdrop-filter: blur(3px);
    background: color-mix(in srgb, var(--bg) 15%, transparent);
  }

  .rings {
    position: fixed;
    inset: 0;
    z-index: 45;
    pointer-events: none;
  }

  .ring {
    position: absolute;
    top: var(--h-top);
    left: var(--h-left);
    width: var(--h-width);
    height: var(--h-height);
    /* #1215 item 1: a spotlight, not chrome -- --tour-ring is its own
       fixed cyan (app.css), never the app's ordinary --accent, at full
       opacity with a heavier border and a glow so it reads as
       unmistakable rather than blending into the chrome. */
    border: var(--stroke-2) solid var(--tour-ring);
    border-radius: var(--radius-8);
    box-shadow: 0 0 16px 2px color-mix(in srgb, var(--tour-ring) 55%, transparent);
  }

  .tag {
    position: absolute;
    top: -20px;
    left: 0;
    font: 600 var(--text-105) var(--font-mono);
    letter-spacing: var(--tracking-02);
    /* Matches the ring it labels (#1215 item 1), not the app's ordinary
       --accent -- the tag is part of the same spotlight, not chrome. */
    color: var(--tour-ring);
    white-space: nowrap;
    text-shadow:
      0 0 4px var(--bg),
      0 0 4px var(--bg),
      0 0 4px var(--bg);
  }

  /* #1235: the bar grew a row of sentences above the progress line, so
     it is a rounded panel now rather than a pill -- a 999px radius on a
     two-row box reads as a capsule, not a bar. It still fits its
     content and stays centred, so a one-sentence card gives a narrow
     panel and the fall's three give a wider one. */
  .bar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 24px;
    z-index: 46;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-10);
    margin: 0 auto;
    width: fit-content;
    max-width: min(90vw, 760px);
    padding: var(--space-12) var(--space-18);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--hair-2, var(--border));
    border-radius: 14px;
    box-shadow: 0 12px 32px -8px var(--shadow-tour);
  }

  /* One line per ring, each led by a dot in the ring's own cyan so the
     sentence reads as belonging to the spotlight, not to the chrome.
     Prose, so the app's sans face rather than the mono the tags and
     the progress line use; 12px, above the bar's own 10.5/11px floor.
     Never nowrap: on a phone a sentence wraps to a second line rather
     than pushing the bar past the viewport. */
  .says {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .says li {
    position: relative;
    padding-left: var(--space-14);
    font: 400 var(--text-120)/1.4 var(--font-sans);
    color: var(--fg);
    text-align: left;
  }

  .says li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.55em;
    width: 6px;
    height: 6px;
    border-radius: var(--radius-circle);
    background: var(--tour-ring);
  }

  /* The progress line and its two buttons, as they were: one row,
     centred. Allowed to wrap so a narrow phone folds "leave the tour"
     under the others instead of clipping it -- font sizes below do not
     shrink at any width (legibility floor). */
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-10) var(--space-16);
  }

  @media (max-width: 700px) {
    .bar {
      max-width: calc(100vw - 24px);
      padding: var(--space-10) var(--space-14);
    }
  }

  .progress {
    font: 600 var(--text-105) var(--font-mono);
    letter-spacing: var(--tracking-10);
    color: var(--fg-muted);
    white-space: nowrap;
  }

  .next {
    font: 600 var(--text-110) var(--font-mono);
    letter-spacing: var(--tracking-04);
    color: var(--accent);
    background: transparent;
    border: var(--stroke-1) solid var(--accent);
    border-radius: var(--radius-pill);
    padding: var(--space-4) var(--space-14);
    cursor: pointer;
    white-space: nowrap;
  }

  .next:hover {
    background: var(--accent-bg-hover, var(--bg-hover));
  }

  .leave {
    font-size: var(--text-110);
    color: var(--fg-dim);
    background: transparent;
    border: 0;
    padding: 0;
    cursor: pointer;
    white-space: nowrap;
  }

  .leave:hover {
    color: var(--fg-muted);
  }
</style>
