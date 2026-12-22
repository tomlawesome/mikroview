// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663 points 3, 5 and 6, seen through the deck: while a theme's chunk
// loads the deck draws its frame and mounts no scene; changing theme
// keeps the scenes' state (filters, selection, scroll) and Atlas II is
// unchanged; the fall's ground is the first replaceable layer
// ('fall.ground' in ThemeParts.layers), replaced by the theme's own and
// restored when the theme goes. The test theme "tt" exists only here.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

const chunk = vi.hoisted(() => ({ load: vi.fn() }))

vi.mock('../themes/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../themes/index')>()
  return {
    ...actual,
    THEMES: [...actual.THEMES, { id: 'tt', name: 'Testy', ready: true, themeColor: '#123456', load: chunk.load }],
  }
})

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

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { suggestState } from '../lib/suggest.svelte'
import { matchesState } from '../lib/matches.svelte'
import { auditState } from '../lib/audit.svelte'
import { applyTheme } from '../lib/theme.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { testParts } from '../themes/testTheme'
import { resetCounts } from '../themes/testTheme/counts'

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
class FakeIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

const { default: Deck } = await import('./Deck.svelte')

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    flushSync()
  }
}
const body = (card: string) => document.querySelector(`[data-card="${card}"]`)?.querySelector('.card-body')
const ground = () => document.querySelectorAll('[data-testid="tt-ground"]').length

beforeEach(() => {
  vi.clearAllMocks()
  chunk.load.mockResolvedValue({ default: testParts })
  resetCounts()
  themeLoader.reset()
  applyTheme(undefined)
  authState.state = 'authenticated'
  authState.role = 'viewer'
  authState.username = 'kai'
  appState.view = 'topography'
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  suggestState.candidates = []
  matchesState.reset()
  auditState.list = []
  auditState.hasMore = false
})

describe('while a theme chunk loads (#1663 point 3)', () => {
  it('mid-session: the scene already on screen stays the same node, and the old theme stays applied until the chunk lands (#1704)', async () => {
    let release!: (v: { default: typeof testParts }) => void
    chunk.load.mockReturnValue(new Promise((r) => (release = r)))
    render(Deck)
    await settle()
    const b = body('topography')
    expect(b).not.toBeNull()

    applyTheme('tt')
    await settle()
    expect(body('topography')).toBe(b)
    // The old theme is Atlas, applied by the beforeEach above, and #1780 step
    // 6a names it on the document rather than leaving no attribute. So this
    // now says what the test's own title says: the OLD theme is still the one
    // applied while the new theme's chunk is in flight.
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
    expect(ground()).toBe(0)

    release({ default: testParts })
    await settle()
    expect(body('topography')).toBe(b)
    expect(document.documentElement.getAttribute('data-theme')).toBe('tt')
  })

  it('page load with a saved choice: the frame shows and no scene mounts until the chunk lands (#1704)', async () => {
    let release!: (v: { default: typeof testParts }) => void
    chunk.load.mockReturnValue(new Promise((r) => (release = r)))
    document.documentElement.setAttribute('data-theme', 'tt') // as boot.js would
    applyTheme('tt')
    render(Deck)
    await settle()
    expect(document.querySelector('[data-card="topography"]')).not.toBeNull()
    expect(document.querySelector('.roll-rail')).not.toBeNull()
    expect(body('topography')).toBeNull()

    release({ default: testParts })
    await settle()
    expect(body('topography')).not.toBeNull()
  })

  it('Atlas II with no theme stored: the scene is mounted at once and nothing is fetched', async () => {
    render(Deck)
    await settle()
    expect(body('topography')).not.toBeNull()
    expect(chunk.load).not.toHaveBeenCalled()
  })

  it('a chunk that fails to load leaves the scenes mounted under Atlas II', async () => {
    chunk.load.mockRejectedValue(new Error('offline'))
    render(Deck)
    await settle()
    const b = body('topography')
    applyTheme('tt')
    await settle()
    expect(body('topography')).not.toBeNull()
    expect(body('topography')).toBe(b) // mid-session: the same node (#1704)
  })
})

describe('changing theme keeps each scene\'s state (#1663 point 5)', () => {
  it('filters and the visited card survive a change to the theme and back', async () => {
    render(Deck)
    await settle()
    appState.filters = { ...appState.filters, text: 'ssh' } as typeof appState.filters
    appState.view = 'metrics'
    await settle()

    applyTheme('tt')
    await settle()
    applyTheme('atlas')
    await settle()

    expect(appState.view).toBe('metrics')
    expect((appState.filters as { text?: string }).text).toBe('ssh')
  })

  it('the deck\'s scroll position survives: the same scroller, at the same place', async () => {
    render(Deck)
    await settle()
    const deck = document.querySelector('.deck') as HTMLElement
    deck.scrollTop = 600
    applyTheme('tt')
    await settle()
    applyTheme('atlas')
    await settle()
    expect(document.querySelector('.deck')).toBe(deck)
    expect(deck.scrollTop).toBe(600)
  })
})

describe('the fall offers its ground as the first replaceable layer (#1663 point 6)', () => {
  beforeEach(() => {
    appState.view = 'fall'
  })

  it('with no theme the fall draws its own ground and none of the theme\'s', async () => {
    render(Deck)
    await settle()
    expect(document.querySelector('[data-card="fall"]')?.children.length).toBeGreaterThan(0)
    expect(ground()).toBe(0)
  })

  it('the theme\'s ground is drawn inside the fall, then removed when the theme goes', async () => {
    render(Deck)
    await settle()
    const ownChildren = document.querySelector('[data-card="fall"]')!.querySelectorAll('*').length

    applyTheme('tt')
    await settle()
    expect(document.querySelector('[data-card="fall"]')?.querySelectorAll('[data-testid="tt-ground"]').length).toBe(1)

    applyTheme('atlas')
    await settle()
    expect(ground()).toBe(0)
    expect(document.querySelector('[data-card="fall"]')!.querySelectorAll('*').length).toBe(ownChildren)
  })
})
