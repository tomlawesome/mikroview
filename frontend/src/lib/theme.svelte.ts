// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: selecting and remembering a theme. The choice is the `uiTheme` key
// of the preferences record; it shows as data-theme on <html>, and a local
// copy under mikroview.theme lets public/boot.js set the attribute before
// first paint.
//
// #1780 step 6a: the attribute is always set, the default included. A missing
// one still resolves to the default, which is the state before boot.js runs.

import { DEFAULT_THEME, THEMES } from '../themes/index'
import { themeLoader } from '../themes/loader.svelte'
import { packHooks } from '../themes/packs'
import { preferencesState } from './preferences.svelte'

const PREFS_KEY = 'uiTheme'
const LOCAL_KEY = 'mikroview.theme'

/** #1663: a chunk that would not load. Atlas II shows for the session;
 * the stored choice and the local copy are left as they are. */
function showAtlas(): void {
  themeState.id = DEFAULT_THEME
  themeState.chosen = DEFAULT_THEME
  document.documentElement.setAttribute('data-theme', DEFAULT_THEME)
  const color = THEMES.find((t) => t.id === DEFAULT_THEME)?.themeColor
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
  packHooks.applied(DEFAULT_THEME)
}

// Looked up in THEMES itself, so the registry is the one list (and a test
// can add an entry to it); anything unknown is the default.
function resolve(value: unknown): string {
  return typeof value === 'string' && THEMES.some((t) => t.id === value) ? value : DEFAULT_THEME
}

const bootId = resolve(typeof document === 'undefined' ? undefined : document.documentElement.getAttribute('data-theme'))

// #1782 (F2): boot.js writes any id-shaped stored value, with no registry to check it against, and only the preferences
// answer wrote the attribute back. With no pack token falling back to :root, an id no theme has would leave the page
// with no tokens until that answer came (or for good, if it failed): name the resolved theme on <html> now. The local
// copy, themeState, the meta colour and the pack hooks are left alone.
if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') !== bootId) {
  document.documentElement.setAttribute('data-theme', bootId)
}

/** #1686: `id` is the applied theme, for what shows only under one theme.
 * #1704: `chosen` is the wanted one; it differs from `id` while the chosen
 * theme's chunk loads. */
export const themeState = $state({ id: bootId, chosen: bootId })

/** The theme the document shows now. */
function shown(): string {
  return resolve(document.documentElement.getAttribute('data-theme'))
}

/** #1704: the switch, everything applying a theme does to the document. */
function commit(id: string): void {
  themeState.id = id
  // #1780 step 6a: always set, the default included. The attribute is how a
  // theme is selected, so the default is selected by naming it rather than by
  // the absence of a name. A missing attribute still reads as the default
  // (resolve below) -- it is missing only before boot.js has run.
  document.documentElement.setAttribute('data-theme', id)

  const color = THEMES.find((t) => t.id === id)?.themeColor
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
  // #1764: the packs hear the switch (#1678: Glass sets its side, numbers and bar colour, or clears them)
  packHooks.applied(id)
}

/** Applies any stored value; anything unknown is the default.
 * #1704: two-phase stage then switch. The choice and the local copy are
 * taken at once; the document switches (commit) at once for a theme with
 * no chunk or one already loaded, else when its chunk lands (#1663).
 * The promise settles once the document has switched or the load failed. */
export function applyTheme(value: unknown): Promise<void> {
  const id = resolve(value)
  themeState.chosen = id

  try {
    if (id === DEFAULT_THEME) localStorage.removeItem(LOCAL_KEY)
    else localStorage.setItem(LOCAL_KEY, id)
  } catch {
    // storage unavailable: the attribute still applies for this page
  }
  return themeLoader.select(id, shown(), commit, showAtlas)
}

/** Saves the choice through the preferences store, then applies it. */
export async function setTheme(id: string): Promise<void> {
  preferencesState.set(PREFS_KEY, id)
  return applyTheme(id)
}

/** Sign-out: back to the default, and forget the local copy. */
export function clearTheme(): void {
  applyTheme(undefined)
  packHooks.signOut()
}

// #1704: a saved choice whose theme has a chunk (boot.js has put it on the
// document) starts that chunk now, not when the preferences record arrives,
// which the deck does not wait for; the deck holds its scenes until it lands.
if (typeof document !== 'undefined' && THEMES.find((t) => t.id === bootId)?.load) {
  void themeLoader.select(bootId, bootId, commit, showAtlas)
}

// The record loading (and any later hydration) corrects the page. A failed
// load has no record to go by: with no value of its own it changes nothing,
// so what boot.js set stays until a later attempt succeeds.
preferencesState.register(PREFS_KEY, (value) => {
  if (value === undefined && !preferencesState.hasRecord) return
  applyTheme(value)
})
