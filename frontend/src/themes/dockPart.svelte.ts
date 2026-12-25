// SPDX-License-Identifier: AGPL-3.0-only
//
// ai/mikroview#1802: the theme's dock part, or undefined. One place decides, for ThemeDock, the Deck's rail and the
// bottom bar: a skin that still carries the old dock (a controller object, not a component) counts as no dock at all, so
// the app's own rail and bar stay and nothing calls an object as a component.
import { themeLoader } from './loader.svelte'
import type { DockPartProps } from './pack'
import type { Component } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'

// #1828: a dock component that threw while drawn counts as no dock, for everything that asks. Remembered per component,
// so a theme with a good dock chosen later is not affected.
const failed = new SvelteSet<unknown>()

export function dockFailed(dock: unknown, error: unknown): void {
  if (failed.has(dock)) return
  failed.add(dock)
  console.error('theme dock failed; using the app\'s own rail and bar', error)
}

export function themeDockPart(): Component<DockPartProps> | undefined {
  const dock: unknown = themeLoader.parts?.dock
  return typeof dock === 'function' && !failed.has(dock) ? (dock as Component<DockPartProps>) : undefined
}
