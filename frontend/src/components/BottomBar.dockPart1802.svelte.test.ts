// SPDX-License-Identifier: AGPL-3.0-only
//
// #1802 review: a dock that is not a component (the old controller object a pinned skin still carries) counts as no dock,
// so the app's own bar stays and ThemeDock calls nothing; and the half-sheet goes with the bar and at sign-out.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearFlag: vi.fn(),
  clearAllFlags: vi.fn(),
  clearFlagPermanent: vi.fn(),
  logout: vi.fn(),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { navSheet } from '../lib/navSheet.svelte'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
// after the matchMedia stand-in above: the viewport store reads it when first imported
const { default: ThemeDock } = await import('../themes/ThemeDock.svelte')
const { default: BottomBar } = await import('./BottomBar.svelte')

const oldDock = { place: { name: 'Theme', pane: 'theme', icon: 'drop' }, attach: () => () => {}, fit() {}, paneOpen: false, togglePane() {} }
const bar = () => document.querySelector('nav.bottom-bar')
const sheet = () => document.querySelector('[role="dialog"]')

beforeEach(() => {
  themeLoader.reset()
  appState.view = 'live'
  authState.state = 'authenticated'
  authState.role = 'admin'
  window.history.replaceState(null, '', '/')
  navSheet.open = null
})
afterEach(() => {
  navSheet.open = null
  themeLoader.reset()
  window.history.replaceState(null, '', '/')
})

describe('a dock that is not a component', () => {
  it('leaves the app bar in place, and ThemeDock draws nothing and does not throw', () => {
    themeLoader.parts = { dock: oldDock as unknown as ThemeParts['dock'] }
    render(BottomBar)
    expect(() => {
      render(ThemeDock)
      flushSync()
    }).not.toThrow()
    expect(bar()).not.toBeNull()
  })
})

describe('the half-sheet', () => {
  it('goes when the bar goes', () => {
    const r = render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    expect(sheet()).not.toBeNull()
    r.unmount()
    expect(navSheet.open).toBeNull()
  })

  it('goes at sign-out', () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    authState.state = 'unauthenticated'
    flushSync()
    expect(navSheet.open).toBeNull()
    authState.state = 'authenticated'
    flushSync()
    expect(sheet()).toBeNull()
  })
})
