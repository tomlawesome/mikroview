// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: the registry of themes the app knows. A theme is selected by
// data-theme="<id>" on <html>, the default included (#1780 step 6a: boot.js
// always sets one). A missing attribute still resolves to the default, which
// is the state before boot.js has run. `ready` only governs what a picker
// offers, not whether a stored theme is applied.
// #1764: the built-in themes, then the theme packs `virtual:theme-packs`
// lists (contract section 1); a build with none has the built-in ones only,
// and a stored id of a pack that is not there resolves to the default.

import type { ThemeParts } from './parts'
import type { ThemePack } from './pack'
import { packs } from 'virtual:theme-packs'

export interface Theme {
  id: string
  name: string
  ready: boolean
  /** content of <meta name="theme-color"> while this theme is applied */
  themeColor: string
  /** #1663: the theme's lazy chunk; fetched only when the theme is applied. */
  load?: () => Promise<{ default: ThemeParts }>
  /** #1752 item 1: how the fall's attention chips write a flag's type; capitals unless a theme says otherwise. Kept here,
   * not in the chunk's parts, so the words are right from the first paint. */
  chipCase?: 'sentence'
  /** #1764: Topography's level when nothing is saved; the city unless a theme says otherwise. */
  startAltitude?: 'services'
}

const BUILT_IN: readonly Theme[] = [
  { id: 'atlas', name: 'Atlas II', ready: true, themeColor: '#2f6fe0' },
  { id: 'water', name: 'Water', ready: false, themeColor: '#eaf1f6' },
]

const ID = /^[a-z][a-z0-9-]{0,31}$/

/** #1764 (contract section 7 rule 1): the packs kept, in order; one whose id is not id-shaped, clashes with a built-in
 * theme or repeats an earlier pack's is dropped, with one console.error. */
function accept(listed: readonly ThemePack[]): ThemePack[] {
  const kept: ThemePack[] = []
  const taken = new Set(BUILT_IN.map((t) => t.id))
  for (const p of listed) {
    const why = typeof p.id !== 'string' || !ID.test(p.id) ? 'is not a theme id' : taken.has(p.id) ? 'is already taken' : null
    if (why) {
      console.error(`theme pack ${JSON.stringify(p.id)} dropped: its id ${why}`)
      continue
    }
    taken.add(p.id)
    kept.push(p)
  }
  return kept
}

/** The packs the registry lists, the ones themes/packs.ts installs. */
export const PACKS: readonly ThemePack[] = accept(packs)

export const THEMES: readonly Theme[] = [
  ...BUILT_IN,
  ...PACKS.map(
    (p): Theme => ({
      id: p.id,
      name: p.name,
      ready: true,
      themeColor: p.themeColor,
      load: p.load,
      ...(p.chipCase ? { chipCase: p.chipCase } : {}),
      ...(p.startAltitude ? { startAltitude: p.startAltitude } : {}),
    }),
  ),
]

export const DEFAULT_THEME = 'atlas'

/** The themes a picker may offer: the ready ones. */
export function pickableThemes(): Theme[] {
  return THEMES.filter((t) => t.ready)
}

/** Any value in, a registered id out; the default for anything unknown. */
export function resolveTheme(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_THEME
  return THEMES.some((t) => t.id === value) ? value : DEFAULT_THEME
}

/** #1752 item 1: the theme the document shows (its data-theme), resolved against the registry. */
export function shownTheme(): Theme {
  const id = resolveTheme(typeof document === 'undefined' ? undefined : document.documentElement.getAttribute('data-theme'))
  return THEMES.find((t) => t.id === id)!
}
