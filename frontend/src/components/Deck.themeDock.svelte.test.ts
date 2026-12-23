// SPDX-License-Identifier: AGPL-3.0-only
//
// #1802, from the specification alone: while the applied theme supplies a dock (`parts.dock`), the deck draws no
// `nav.roll-rail`, at either width; with no dock part, or once it goes, the rail is the app's own again. Carried over from
// the tests of the removed controller seam and the dock-ready rail: what the rail draws without a dock, which stays true.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchEventsWindow: vi.fn(async () => []),
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  fetchFlagEpisode: vi.fn(),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  createWatchlistEntry: vi.fn(),
  updateWatchlistEntry: vi.fn(),
  deleteWatchlistEntry: vi.fn(),
  fetchWatchlistMatches: vi.fn(),
  fetchRecentMatches: vi.fn(async () => []),
  promoteWatchlistDestinations: vi.fn(),
  setWatchlistObserving: vi.fn(),
  fetchSuggestions: vi.fn(async () => []),
  acceptSuggestion: vi.fn(),
  hideSuggestion: vi.fn(),
  unhideSuggestion: vi.fn(),
  resetSuggestions: vi.fn(),
  fetchAuditLog: vi.fn(async () => ({ entries: [], hasMore: false })),
  fetchStatsTops: vi.fn(async () => []),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import TestDock from '../themes/testTheme/TestDock.svelte'
import { deckCards } from '../lib/deckCards'
const { default: Deck } = await import('./Deck.svelte')
const { viewportState } = await import('../lib/viewport.svelte')

const give = (extra: Partial<ThemeParts> = {}) => {
  themeLoader.parts = { dock: TestDock as unknown as ThemeParts['dock'], ...extra }
}
const rail = () => document.querySelector('nav.roll-rail')
const svg = (e: Element | null | undefined) => (e?.querySelector('svg') ? new XMLSerializer().serializeToString(e.querySelector('svg')!) : '')

beforeEach(() => {
  themeLoader.reset()
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  appState.view = 'fall'
  flagsState.list = []
  viewportState.isMobile = false
  document.documentElement.removeAttribute('data-dock-state')
})
afterEach(() => {
  themeLoader.reset()
  viewportState.isMobile = false
})

describe('the rail while the theme supplies a dock', () => {
  it('is not drawn above 700 px', () => {
    give()
    render(Deck)
    flushSync()
    expect(rail()).toBeNull()
    expect(document.querySelector('.rail-name')).toBeNull()
    expect(document.querySelector('[data-card="fall"]')).not.toBeNull() // the scenes are still the deck's
  })

  it('is not drawn at 700 px and under', () => {
    viewportState.isMobile = true
    give()
    render(Deck)
    flushSync()
    expect(rail()).toBeNull()
  })

  it('is not drawn for a theme of one scene at a time either, and brings no dock status cluster of its own', () => {
    give({ scenes: 'one' })
    render(Deck)
    flushSync()
    expect(rail()).toBeNull()
    expect(document.querySelector('[data-dock-status]')).toBeNull()
    expect(document.querySelector('.top-dock')).toBeNull()
    expect(document.querySelector('[data-dock-blob]')).toBeNull()
  })

  it('stays when the dock is an old controller object, not a component (#1802 review)', () => {
    themeLoader.parts = { dock: { place: { name: 'Glass' }, attach: () => () => {} } as unknown as ThemeParts['dock'] }
    render(Deck)
    flushSync()
    expect(rail()).not.toBeNull()
  })

  it('is back when the dock goes, and gone again when it returns', () => {
    give()
    render(Deck)
    flushSync()
    expect(rail()).toBeNull()
    themeLoader.parts = undefined
    flushSync()
    expect(rail()!.getAttribute('aria-label')).toBe('The deck')
    expect(rail()!.querySelectorAll('button.rail-name')).toHaveLength(deckCards(true, true).length)
    give()
    flushSync()
    expect(rail()).toBeNull()
  })

  it('is back at either width when the theme is switched to one with no dock part', () => {
    give()
    render(Deck)
    flushSync()
    themeLoader.parts = { scenes: 'one' }
    flushSync()
    expect(rail()).not.toBeNull()
    viewportState.isMobile = true
    flushSync()
    expect(rail()).not.toBeNull()
  })

  it('touches no dock state of its own', () => {
    give()
    render(Deck)
    flushSync()
    expect(document.documentElement.hasAttribute('data-dock-state')).toBe(false)
  })
})

describe('the rail with no dock part: the app\'s own, as before', () => {
  for (const [name, setup] of [
    ['no parts at all (not loaded)', () => (themeLoader.parts = undefined)],
    ['parts with no dock part', () => (themeLoader.parts = { scenes: 'one' })],
  ] as const) {
    it(`is drawn with ${name}`, () => {
      setup()
      render(Deck)
      flushSync()
      expect(rail()).not.toBeNull()
    })
  }

  it('has no blob, place or lozenge in it', () => {
    themeLoader.parts = { scenes: 'one' }
    render(Deck)
    flushSync()
    expect(document.querySelector('[data-dock-blob]')).toBeNull()
    expect(rail()!.querySelector('.dock-place')).toBeNull()
    expect(rail()!.querySelector('[data-dock-loz]')).toBeNull()
  })

  it('is still nav "The deck", one button.rail-name per card, same names, same order', () => {
    render(Deck)
    flushSync()
    const nav = rail()!
    expect(nav.getAttribute('aria-label')).toBe('The deck')
    const names = [...nav.querySelectorAll('button.rail-name')].map((b) => b.textContent!.trim())
    expect(names).toEqual(deckCards(true).map((c) => c.name))
  })

  it('every button has data-card, the card\'s key, and an aria-hidden icon span before its name', () => {
    render(Deck)
    flushSync()
    const buttons = [...document.querySelectorAll('nav.roll-rail button.rail-name')]
    expect(buttons.map((b) => b.getAttribute('data-card'))).toEqual(deckCards(true).map((c) => c.key))
    for (const b of buttons) {
      const icon = b.querySelector(':scope > span.rail-icon')
      expect(icon, `${b.textContent} has an icon`).not.toBeNull()
      expect(icon!.getAttribute('aria-hidden')).toBe('true')
      expect(svg(icon)).not.toBe('')
      expect(b.firstElementChild).toBe(icon)
      expect(b.textContent!.trim(), 'the icon adds no text to the name').toBe(deckCards(true)[buttons.indexOf(b)].name)
    }
  })

  it('every card has its own icon name, from the nav icons', () => {
    const icons = deckCards(true).map((c) => (c as unknown as { icon?: string }).icon)
    expect(icons).toEqual(['fall', 'map', 'metrics', 'stream', 'flags', 'entities', 'engineroom', 'setup'])
    expect((deckCards(false, false).at(-1) as unknown as { icon?: string }).icon).toBe('fleet')
  })

  it('no inline style attribute on the rail', () => {
    render(Deck)
    flushSync()
    expect(document.querySelectorAll('nav.roll-rail [style]')).toHaveLength(0)
  })

  it('touches no dock state of its own', () => {
    render(Deck)
    flushSync()
    expect(document.documentElement.hasAttribute('data-dock-state')).toBe(false)
  })
})
