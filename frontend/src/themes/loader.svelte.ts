// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663: loads a theme's chunk when the theme is applied, and only then.
// Pattern: a lazy-loaded chunk per theme, and a slot with a default (a
// layer the theme does not supply is the scene's own). One import per
// theme per session: the promise is kept, so applying a theme again does
// not fetch again, and a chunk that failed is asked for again only when
// the theme is applied again.
//
// #1704: two-phase stage then switch. While a chunk loads, the theme
// already showing stays applied (its attribute and its parts); when the
// chunk lands, the parts and then `commit` (the attribute, root values and
// theme colour) change in the same tick. A theme's rules all sit under
// [data-theme="<id>"], so a staged chunk is inert until that switch.

import { THEMES } from './index'
import type { Component } from 'svelte'
import type { LayerId, LayerProps, ThemeParts } from './parts'

class ThemeLoader {
  /** The applied theme's parts; undefined for Atlas II, a theme with no chunk, or after a failure. */
  parts = $state.raw<ThemeParts | undefined>(undefined)
  /** True from choosing a theme whose chunk is not loaded until it lands or fails. */
  loading = $state(false)
  /** True while loading the theme the document already shows (page load with a saved
   * choice): there is no earlier theme to hold, so the deck mounts no scene. */
  holding = $state(false)
  /** Display name of a theme whose chunk failed, for as long as it is the chosen one. */
  failedName = $state<string | null>(null)

  #wanted = ''
  #loads = new Map<string, Promise<ThemeParts>>()
  #loaded = new Map<string, ThemeParts>()

  /**
   * Called by applyTheme. `id` is a registered id; `shown` the theme the
   * document shows now; `commit(id)` switches the document to `id`;
   * `onFail` runs when the wanted theme's chunk could not load. Settles
   * when this choice has switched, failed or been superseded.
   */
  select(id: string, shown: string, commit: (id: string) => void, onFail: () => void): Promise<void> {
    this.#wanted = id
    const theme = THEMES.find((t) => t.id === id)
    const load = theme?.load
    if (!theme || !load) {
      this.#switch(undefined, id, commit)
      return Promise.resolve()
    }
    const ready = this.#loaded.get(id)
    if (ready) {
      this.#switch(ready, id, commit)
      return Promise.resolve()
    }
    this.failedName = null
    let p = this.#loads.get(id)
    if (!p) {
      p = load().then((m) => m.default)
      this.#loads.set(id, p)
    }
    this.loading = true
    this.holding = id === shown
    return p.then(
      (parts) => {
        // Kept even when superseded: choosing it again switches at once.
        this.#loaded.set(id, parts)
        if (this.#wanted !== id) return
        this.#switch(parts, id, commit)
      },
      () => {
        // Not kept: a chunk that failed is asked for again the next time
        // the theme is applied, never mid-session on its own.
        if (this.#loads.get(id) === p) this.#loads.delete(id)
        if (this.#wanted !== id) return
        this.parts = undefined
        this.loading = false
        this.holding = false
        this.failedName = theme.name
        onFail()
      },
    )
  }

  /** The switch: parts first, then the document, all in one tick. */
  #switch(parts: ThemeParts | undefined, id: string, commit: (id: string) => void): void {
    this.parts = parts
    commit(id)
    this.loading = false
    this.holding = false
    this.failedName = null
  }

  /** Back to Atlas II with nothing kept: the app's theme host going away. */
  reset(): void {
    this.#wanted = ''
    this.#loads.clear()
    this.#loaded.clear()
    this.parts = undefined
    this.loading = false
    this.holding = false
    this.failedName = null
  }

  layer<K extends LayerId>(id: K): Component<LayerProps[K]> | undefined {
    return this.parts?.layers?.[id] as Component<LayerProps[K]> | undefined
  }
}

export const themeLoader = new ThemeLoader()
