// SPDX-License-Identifier: AGPL-3.0-only

import type { Component } from 'svelte'

// A deck page imported the first time it is needed (#1033 the map, #1414
// Settings), so its weight stays out of what the app loads at start-up.
// That only holds while nothing reachable from main.ts imports the page
// statically.
export class LazyPage {
  component = $state.raw<Component | undefined>(undefined)
  failed = $state(false)
  #loading = false
  readonly #import: () => Promise<{ default: Component }>

  constructor(importPage: () => Promise<{ default: Component }>) {
    this.#import = importPage
  }

  load = async () => {
    if (this.component || this.#loading) return
    this.#loading = true
    this.failed = false
    try {
      this.component = (await this.#import()).default
    } catch {
      // A chunk that never arrives -- offline, or a service worker
      // holding a precache that no longer matches the deployed build --
      // must say so and offer another go, not leave the card blank.
      this.failed = true
    } finally {
      this.#loading = false
    }
  }
}
