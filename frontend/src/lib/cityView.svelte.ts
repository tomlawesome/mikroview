// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether this person has turned the unfinished city view on (#1623).
// Off unless they chose it in Settings; kept in the shared per-user
// record (#1283), like groupMode.
import { preferencesState } from './preferences.svelte'

const PREFS_KEY = 'cityView'

class CityViewState {
  enabled = $state(false)

  constructor() {
    preferencesState.register(PREFS_KEY, (value) => {
      this.enabled = value === true
    })
  }

  toggle() {
    this.set(!this.enabled)
  }

  set(value: boolean) {
    this.enabled = value
    preferencesState.set(PREFS_KEY, value)
  }
}

export const cityViewState = new CityViewState()
