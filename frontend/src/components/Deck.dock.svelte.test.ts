// SPDX-License-Identifier: AGPL-3.0-only
//
// #1683 ruling 1: the dock on a desktop window is the deck's roll rail, restyled
// by Glass. The markup carries what the dock draws: an icon before each name
// (aria-hidden, so the accessible name is still just the name) and the card's key
// on each button. Atlas II hides the icon, so nothing about its drawing changes.
// The labels, the names' order and the roll rail itself are unchanged.

import { beforeEach, describe, expect, it, vi } from 'vitest'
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
}))


if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}
if (typeof IntersectionObserver === 'undefined') {
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } } as unknown as typeof IntersectionObserver
}

import { authState } from '../lib/auth.svelte'
import { appState } from '../lib/state.svelte'
import { deckCards } from '../lib/deckCards'
const { default: Deck } = await import('./Deck.svelte')

describe('the roll rail carries what the dock draws', () => {
  beforeEach(() => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'kai'
    appState.view = 'fall'
  })

  it('is still nav "The deck", one button.rail-name per card, same names, same order', () => {
    render(Deck)
    flushSync()
    const nav = document.querySelector('nav.roll-rail')!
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
      expect(icon!.querySelector('svg')).not.toBeNull()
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
})
