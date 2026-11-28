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

  return {
    dataIn() {
      if (over) return
      over = true
      if (reduced) {
        body.classList.add('reload-in')
        after(RELOAD_FADE_MS, clear)
        return
      }
      body.classList.remove('reload-dark')
      body.classList.add('ak-bar', 'ak-strip')
      after(100, () => {
        const screen =
          document.querySelector<HTMLElement>('.deck .card:not([aria-hidden="true"])') ??
          document.querySelector<HTMLElement>('#main-content')
        strike([...(screen?.querySelectorAll<HTMLElement>('.fall .rig g.band') ?? [])], 90)
      })
      after(450, () => body.classList.add('ak-fb'))
      after(950, clear)
    },
    cancel() {
      over = true
      timers.forEach(clearTimeout)
      clear()
    },
  }
}
