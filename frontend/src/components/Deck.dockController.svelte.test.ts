// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 2 (contract 1763 section 3, "Deck and BottomBar"): the rail above 700 px is the dock when the applied
// theme's parts carry a dock controller. Deck imports no dock module: it hands the controller the nav and the blob,
// tells it when the place changes, and shows the controller's place. Written from the contract alone. The theme is a
// controller of spies set straight on the loader's parts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/svelte'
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
import { spyDock, type SpyDock } from '../themes/testTheme/dockSpies.svelte'
import TestDockTucked from '../themes/testTheme/TestDockTucked.svelte'
import { flag as flagFixture } from '../lib/testing/fixtures'
const { default: Deck } = await import('./Deck.svelte')
const { viewportState } = await import('../lib/viewport.svelte')

let dock: SpyDock
const give = (extra: Partial<ThemeParts> = {}, withTucked = false) => {
  themeLoader.parts = {
    dock: dock as unknown as ThemeParts['dock'],
    scenes: 'one',
    ...(withTucked ? { layers: { 'dock.tucked': TestDockTucked } } : {}),
    ...extra,
  } as ThemeParts
}
const nav = () => document.querySelector<HTMLElement>('nav.roll-rail')!
const blob = () => document.querySelector<HTMLElement>('[data-dock-blob]')
const placeBtn = () => [...nav().querySelectorAll<HTMLElement>(':scope > button')].at(-1)!
const tucked = () => document.querySelectorAll('[data-test-layer="dock.tucked"]')
const svg = (e: Element | null | undefined) => (e?.querySelector('svg') ? new XMLSerializer().serializeToString(e.querySelector('svg')!) : '')

beforeEach(() => {
  dock = spyDock('map')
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

describe('attach: the rail is the dock', () => {
  it('gives the controller the nav and the blob, once', () => {
    give()
    render(Deck)
    flushSync()
    expect(dock.attach).toHaveBeenCalledTimes(1)
    const [n, b] = dock.attach.mock.calls[0]
    expect(n).toBe(nav())
    expect(b).toBe(blob())
    expect(n.matches('nav.roll-rail')).toBe(true)
  })

  it('runs the release on unmount', () => {
    give()
    const { unmount } = render(Deck)
    flushSync()
    expect(dock.release).not.toHaveBeenCalled()
    unmount()
    expect(dock.release).toHaveBeenCalledTimes(1)
  })

  it('lets go when the dock changes side at 700 px, and attaches again on the way back', () => {
    give()
    render(Deck)
    flushSync()
    viewportState.isMobile = true
    flushSync()
    expect(dock.release).toHaveBeenCalledTimes(1)
    expect(blob()).toBeNull()
    viewportState.isMobile = false
    flushSync()
    expect(dock.attach).toHaveBeenCalledTimes(2)
    expect(dock.attach.mock.calls[1][0]).toBe(nav())
  })

  it('without scenes: \'one\' the blob is a sibling after the rail, and attach runs with it', () => {
    give({ scenes: undefined })
    render(Deck)
    flushSync()
    expect(dock.attach).toHaveBeenCalledTimes(1)
    const [n, b] = dock.attach.mock.calls[0]
    expect(n).toBe(nav())
    expect(b).toBe(blob())
    expect(nav().contains(b)).toBe(false)
    expect(nav().nextElementSibling).toBe(b)
  })

  it('at the top dock the blob is inside the nav; a change of form releases and attaches again', () => {
    give({ scenes: undefined })
    render(Deck)
    flushSync()
    expect(nav().contains(blob())).toBe(false)
    themeLoader.parts = { ...themeLoader.parts, scenes: 'one' } as ThemeParts
    flushSync()
    expect(nav().contains(blob())).toBe(true)
    expect(dock.release).toHaveBeenCalledTimes(1)
    expect(dock.attach).toHaveBeenCalledTimes(2)
    expect(dock.attach.mock.calls[1][1]).toBe(blob())
  })

  it('attaches nothing, shows no blob and no place with no dock in the parts', () => {
    themeLoader.parts = { scenes: 'one' }
    render(Deck)
    flushSync()
    expect(dock.attach).not.toHaveBeenCalled()
    expect(blob()).toBeNull()
    expect(nav().querySelector('.dock-place')).toBeNull()
    expect(nav().querySelector('[data-dock-loz]')).toBeNull()
  })

  it('touches no dock state of its own: hover, tuck and pin are the controller\'s', () => {
    give()
    render(Deck)
    flushSync()
    expect(document.documentElement.hasAttribute('data-dock-state')).toBe(false)
  })
})

describe('fit: after the current place or the layout changes', () => {
  it('runs on a change of place', () => {
    give()
    render(Deck)
    flushSync()
    const before = dock.fit.mock.calls.length
    appState.view = 'metrics'
    flushSync()
    expect(dock.fit.mock.calls.length).toBeGreaterThan(before)
  })

  it('does not run without a dock', () => {
    // The spy is wired in first, so a Deck that kept calling a dock after the theme dropped it would be seen.
    give()
    render(Deck)
    flushSync()
    expect(dock.fit.mock.calls.length).toBeGreaterThan(0)
    themeLoader.parts = { scenes: 'one' } as ThemeParts
    flushSync()
    dock.fit.mockClear()
    appState.view = 'metrics'
    flushSync()
    expect(dock.fit).not.toHaveBeenCalled()
  })
})

describe('the controller\'s place', () => {
  it('is the last place in the rail, named place.name, aria-controls place.pane', () => {
    give()
    render(Deck)
    flushSync()
    const b = placeBtn()
    expect(b.textContent!.trim()).toBe('Test pane')
    expect(b.getAttribute('aria-controls')).toBe('tt-pane')
    expect(b.classList.contains('dock-place')).toBe(true)
    expect(b.getAttribute('data-card')).toBeNull()
  })

  it('draws place.icon, as the rail draws that icon for a card', () => {
    give() // 'map' is the Topography card's icon
    render(Deck)
    flushSync()
    const card = nav().querySelector('[data-card="topography"]')!
    expect(svg(placeBtn().querySelector('.rail-icon'))).not.toBe('')
    expect(svg(placeBtn().querySelector('.rail-icon'))).toBe(svg(card.querySelector('.rail-icon')))
  })

  it('a click calls togglePane, once, and aria-expanded follows paneOpen', async () => {
    give()
    render(Deck)
    flushSync()
    expect(placeBtn().getAttribute('aria-expanded')).toBe('false')
    await fireEvent.click(placeBtn())
    flushSync()
    expect(dock.togglePane).toHaveBeenCalledTimes(1)
    expect(placeBtn().getAttribute('aria-expanded')).toBe('true')
    dock.setOpen(false) // the controller closes it on its own
    flushSync()
    expect(placeBtn().getAttribute('aria-expanded')).toBe('false')
  })

  it('shows on a dock without scenes: \'one\' too, with no tucked layer', () => {
    give({ scenes: undefined }, true)
    render(Deck)
    flushSync()
    expect(placeBtn().getAttribute('aria-controls')).toBe('tt-pane')
    expect(tucked().length).toBe(0)
  })
})

describe('layer dock.tucked: the top dock\'s mark', () => {
  it('mounts once, inside the blob, when the top dock is tucked', () => {
    give({}, true)
    render(Deck)
    flushSync()
    expect(tucked().length).toBe(1)
    expect(blob()!.contains(tucked()[0])).toBe(true)
  })

  it('absent: the blob shows the current place\'s icon, as the other two blobs do', () => {
    give()
    appState.view = 'metrics'
    render(Deck)
    flushSync()
    const here = nav().querySelector('button.rail-name.on')!
    expect(here.getAttribute('data-card')).toBe('metrics')
    expect(svg(blob())).not.toBe('')
    expect(svg(blob())).toBe(svg(here.querySelector('.rail-icon')))
    expect(tucked().length).toBe(0)
  })

  it('is gone with the theme\'s parts', () => {
    give({}, true)
    render(Deck)
    flushSync()
    themeLoader.parts = undefined
    flushSync()
    expect(tucked().length).toBe(0)
  })
})

describe('structure the controller needs stays in the Deck', () => {
  it('blob, count, badge, lozenge, separator and status cluster', () => {
    give()
    flagsState.list = [flagFixture({ id: '1', cleared: false }), flagFixture({ id: '2', cleared: false })] as typeof flagsState.list
    appState.view = 'metrics'
    render(Deck)
    flushSync()
    expect(blob()!.getAttribute('aria-hidden')).toBe('true')
    expect(blob()!.querySelector('[data-dock-count]')!.textContent).toBe(String(flagsState.activeCount))
    const docket = nav().querySelector('[data-card="docket"]')!
    expect(docket.querySelector('[data-dock-badge]')!.textContent).toBe(String(flagsState.activeCount))
    const loz = nav().querySelectorAll('[data-dock-loz]')
    expect(loz.length).toBe(1)
    expect(loz[0].getAttribute('data-at')).toBe(String([...nav().querySelectorAll('button.rail-name:not(.dock-place)')].findIndex((b) => b.classList.contains('on'))))
    expect(nav().querySelector('.dock-sep')).not.toBeNull()
    expect(nav().querySelector('[data-dock-status]')).not.toBeNull()
  })

  it('without scenes: \'one\' there is no top dock: no separator, no status cluster', () => {
    give({ scenes: undefined })
    render(Deck)
    flushSync()
    expect(nav().querySelector('.dock-sep')).toBeNull()
    expect(nav().querySelector('[data-dock-status]')).toBeNull()
    expect(nav().classList.contains('top-dock')).toBe(false)
  })
})
