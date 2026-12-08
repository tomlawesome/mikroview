// SPDX-License-Identifier: AGPL-3.0-only

import { preferencesState } from './preferences.svelte'

// A personal on/off choice kept in the shared per-user preferences record
// (#1283). Off until the person turns it on: anything saved other than a
// literal `true` reads as off.
export class SwitchPreference {
  enabled = $state(false)
  readonly #key: string

  constructor(key: string) {
    this.#key = key
    preferencesState.register(key, (value) => {
      this.enabled = value === true
    })
  }

  toggle() {
    this.set(!this.enabled)
  }

  set(value: boolean) {
    this.enabled = value
    preferencesState.set(this.#key, value)
  }
}
