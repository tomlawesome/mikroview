// SPDX-License-Identifier: AGPL-3.0-only
//
// #1747 (round 86, ruling 3): a list in one pane keeps the pane still and its rows scroll inside it, fading at an edge
// that has more to show -- the roll rail's own fades (Deck.svelte's railFades), as an action. It marks the scroller
// `data-scene-scroll` and keeps `data-fade="top|bottom|both"` on it while rows lie beyond that edge (absent when none
// do); a theme's stylesheet draws the fade (Glass: a mask-image). Attributes only, so nothing is drawn without a theme
// asking, and no style attribute (the CSP, #659).

export function scrollFades(el: HTMLElement): { destroy(): void } {
  el.setAttribute('data-scene-scroll', '')
  let was: string | null = null
  const update = () => {
    const more = el.scrollHeight > el.clientHeight + 1
    const top = more && el.scrollTop > 2
    const bottom = more && el.scrollTop + el.clientHeight < el.scrollHeight - 2
    const now = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : null
    if (now === was) return
    was = now
    if (now) el.setAttribute('data-fade', now)
    else el.removeAttribute('data-fade')
  }
  el.addEventListener('scroll', update, { passive: true })
  // the rows growing or the pane changing size moves the edges too
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
  const watch = () => {
    if (!ro) return
    ro.disconnect()
    ro.observe(el)
    for (const c of el.children) ro.observe(c)
  }
  const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => (watch(), update()))
  mo?.observe(el, { childList: true })
  watch()
  update()
  return {
    destroy() {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
      mo?.disconnect()
      el.removeAttribute('data-scene-scroll')
      el.removeAttribute('data-fade')
    },
  }
}
