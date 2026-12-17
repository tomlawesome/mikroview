// SPDX-License-Identifier: AGPL-3.0-only

// #1661: script that needs a token's value itself (canvas drawing, colour
// mixing) reads it here: the computed value of the custom property on the
// document root, trimmed, read at call time so a change of theme is picked
// up. '' when the token is not set; there is no fallback colour.
//
// #1662: script that draws on a surface which is always the void (the
// sign-out effect, the setup wizard's journey canvas) passes that surface as
// `surface`, so the value is the void's whatever theme the root carries.
export function cssToken(name: string, surface: Element = document.documentElement): string {
  return getComputedStyle(surface).getPropertyValue(name).trim()
}

let probe: HTMLElement | null = null

/** An element that carries the void's tokens whatever theme is stored: the
 * same [data-void] mark the sign-in door wears, on a hidden element that
 * paints nothing. Made on first use and kept. */
export function voidSurface(): HTMLElement {
  if (!probe || !probe.isConnected) {
    probe = document.createElement('div')
    probe.hidden = true
    probe.setAttribute('data-void', '')
    probe.setAttribute('aria-hidden', 'true')
    document.body.appendChild(probe)
  }
  return probe
}
