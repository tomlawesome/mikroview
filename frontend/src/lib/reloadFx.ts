// SPDX-License-Identifier: AGPL-3.0-only
//
// A reload while signed in (#1573, contract part 4): round 8's reload().
// No journey. The page shows only the dark ground and the top bar's
// wordmark until the first data is in; then the bar and the strip strike
// on, the columns strike 100 ms later, the body arrives at 450 ms and it
// settles at 950 ms. The groups are the way in's own (journey.css reads
// `journey way-in am` the same for both); this module only sets the
// classes and the clock. Reduced motion is a 300 ms fade of the whole
// shell instead (journey.css, `reload-fade`).

import { reducedMotion, strike } from './wizardJourney'

/** the reduced-motion fade, as the way in's crossfade */
export const RELOAD_FADE_MS = 300

/** the longest the dark stage waits for the fall's columns after the first load */
export const FALL_WAIT_MS = 3000

/** the longest the dark stage waits for the app's first load at all */
export const DARK_MAX_MS = 4000

const MOTION = ['reload', 'reload-dark', 'journey', 'way-in', 'am', 'ak-landed', 'ak-bar', 'ak-strip', 'ak-fb']
const FADE = ['reload', 'reload-fade', 'reload-in']

export interface ReloadFx {
  /** the first data is in (or its load failed): play the arrival */
  dataIn(): void
  /** stop and clear everything at once */
  cancel(): void
}

export function beginReload(): ReloadFx {
  const body = document.body
  const reduced = reducedMotion()
  const timers: ReturnType<typeof setTimeout>[] = []
  const after = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms))
  let over = false

  const clear = () => {
    body.classList.remove(...MOTION, ...FADE)
    document.querySelectorAll('.strike').forEach((el) => el.classList.remove('strike'))
  }

  if (reduced) body.classList.add('reload', 'reload-fade')
  // ak-landed: the bar's own wordmark stands while the rest waits.
  else body.classList.add('reload', 'reload-dark', 'journey', 'way-in', 'am', 'ak-landed')

  const screen = () =>
    document.querySelector<HTMLElement>('.deck .card:not([aria-hidden="true"])') ??
    document.querySelector<HTMLElement>('#main-content')

  const arrive = () => {
    body.classList.remove('reload-dark')
    body.classList.add('ak-bar', 'ak-strip')
    after(100, () => strike([...(screen()?.querySelectorAll<HTMLElement>('.fall .rig g.band') ?? [])], 90))
    after(450, () => body.classList.add('ak-fb'))
    after(950, clear)
  }

  const land = (waitForFall: boolean) => {
    if (over) return
    over = true
    if (reduced) {
      body.classList.add('reload-in')
      after(RELOAD_FADE_MS, clear)
      return
    }
    if (!waitForFall) return arrive()
    // The fall loads its own rule tables and window after the app's
    // first load, so its columns may not be drawn yet: stay dark until
    // it says they are (Fall.svelte's data-ready), at most FALL_WAIT_MS.
    const waited = Date.now()
    const ready = () => !screen()?.querySelector('.fall:not([data-ready])')
    const go = () => (ready() || Date.now() - waited >= FALL_WAIT_MS ? arrive() : after(50, go))
    go()
  }

  // No request times out, so a first load that never answers would leave
  // a dark page with nothing to use, not even the menu to sign out. Past
  // DARK_MAX_MS the shell arrives anyway, onto its own loading states.
  after(DARK_MAX_MS, () => land(false))

  return {
    dataIn: () => land(true),
    cancel() {
      over = true
      timers.forEach(clearTimeout)
      clear()
    },
  }
}
