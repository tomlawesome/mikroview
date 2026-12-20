// SPDX-License-Identifier: AGPL-3.0-only
//
// Which altitude stop the slider remembers across visits (#869): a
// standing preference kept in the shared per-user record (#1283), like
// retention -- its own small module rather than growing
// appState.
import { ALTITUDE_LABELS, type AltitudeLabel } from './altitude'
import { preferencesState } from './preferences.svelte'
import { themeState } from './theme.svelte'
import { THEMES } from '../themes/index'

// #1283: was its own localStorage key ('mikroview:topography-altitude').
const PREFS_KEY = 'altitudeStop'

/** #1748: with nothing saved, a theme whose registry entry says startAltitude 'services' (Glass: the level its
 * round 77 designed) opens there and Atlas II at city, read from the theme chosen
 * now (its chunk may still be loading), so a theme landing after the record still decides. */
function defaultStop(): AltitudeLabel {
  return THEMES.find((t) => t.id === themeState.chosen)?.startAltitude ?? 'city'
}

function sanitize(value: unknown): AltitudeLabel | null {
  return typeof value === 'string' && (ALTITUDE_LABELS as readonly string[]).includes(value) ? (value as AltitudeLabel) : null
}

class AltitudeStopState {
  /** The saved choice, or null for the theme's default. */
  #saved = $state<AltitudeLabel | null>(null)

  constructor() {
    preferencesState.register(PREFS_KEY, (value) => {
      this.#saved = sanitize(value)
    })
  }

  get stop(): AltitudeLabel {
    return this.#saved ?? defaultStop()
  }

  set stop(value: AltitudeLabel) {
    this.#saved = value
  }

  set(value: AltitudeLabel) {
    this.#saved = value
    preferencesState.set(PREFS_KEY, value)
  }
}

export const altitudeStopState = new AltitudeStopState()
