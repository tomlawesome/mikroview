// SPDX-License-Identifier: AGPL-3.0-only
//
// ai/mikroview#1802: the theme's dock part, or undefined. One place decides, for ThemeDock, the Deck's rail and the
// bottom bar: a skin that still carries the old dock (a controller object, not a component) counts as no dock at all, so
// the app's own rail and bar stay and nothing calls an object as a component.
import { themeLoader } from './loader.svelte'
import type { DockPartProps } from './pack'
import type { Component } from 'svelte'

export function themeDockPart(): Component<DockPartProps> | undefined {
  const dock: unknown = themeLoader.parts?.dock
  return typeof dock === 'function' ? (dock as Component<DockPartProps>) : undefined
}
