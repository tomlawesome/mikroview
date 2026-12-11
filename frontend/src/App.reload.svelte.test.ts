// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import type { Stats } from './lib/types'
import { statsExtras } from './lib/testing/fixtures'

const FAKE_STATS: Stats = {
  ...statsExtras(),
  total: 0,
  byAction: {},
  topRules: [],
  timeSeries: [],
  eventsPerSecond: 0,
  capacity: 0,
  count: 0,
  windowSeconds: 0,
  oldestHeld: null,
  connectedClients: 0,
}

// App.svelte's mount effect used to gate the watchlist coverage refresh
// (both the immediate first-paint call and the interval beside it) on
// authState.role === 'admin' -- stale twice over (#756): the Watchlist
// row it feeds is canEdit-visible (navGroups.ts's edit: true), not
// admin-only, and GET /api/definitions is accessViewer (#653), not
// admin-only either. This mounts the real App with a user-tier session
// and proves watchlistState actually ends up populated, not merely that
// nothing throws.
//
// This union of stubs mirrors Deck.svelte.test.ts's own comment: App
// mounts Deck (and everything Deck mounts) for whichever card is active,
// so it needs the same coverage that test already established, plus
// fetchAuthSession/fetchEvents/fetchDevices/fetchStats for App's own
// mount effect (authState.check(), appState.loadInitial()).
vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(async () => ({
      authenticated: true,
      setupRequired: false,
      ssoAvailable: false,
      username: 'watcher',
      role: 'user',
    })),
    fetchEvents: vi.fn(async () => ({ events: [] })),
    fetchHealthz: vi.fn(async () => ({ mode: 'normal' })),
    fetchDevices: vi.fn(async () => []),
    fetchStats: vi.fn(async () => ({})),
    fetchEventsWindow: vi.fn(async () => []),
    fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
      clearAllFlags: vi.fn(),
      setFlagVerdict: vi.fn(),
    deleteFlagVerdict: vi.fn(),
    fetchFlagEpisode: vi.fn(),
        fetchWatchlistEntries: vi.fn(async () => ({
      entries: [{ id: 'e1', name: 'watch 1', enabled: true, createdAt: '2026-01-01T00:00:00Z' }],
      coverage: { e1: 'covered' },
    })),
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
  }
})

// App.svelte connects a real WebSocket on mount -- jsdom has no server
// to answer it, so the module is replaced wholesale rather than let it
// spin up doomed connection attempts during the test.
// onChange returns its own unregister function, same as the real one --
// App.svelte calls it on teardown, and a stand-in returning undefined
// turns a clean unmount into a TypeError.
vi.mock('./lib/ws', () => ({
  liveSocket: { connect: vi.fn(), disconnect: vi.fn(), onChange: vi.fn(() => vi.fn()) },
}))

// jsdom has neither matchMedia nor ResizeObserver nor
// IntersectionObserver -- Deck (mounted by App for whichever card is
// active) and several scenes' viewport-aware bits need stand-ins to
// render at all. Mirrors Deck.svelte.test.ts's own stubs.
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

if (typeof IntersectionObserver === 'undefined') {
  class FakeIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
}


const { default: App } = await import('./App.svelte')
const { authState } = await import('./lib/auth.svelte')
const { appState } = await import('./lib/state.svelte')
const { wizardJourney } = await import('./lib/wizardJourney.svelte')
const { fetchEvents, fetchAuthSession } = await import('./lib/api')

// A reload while signed in (#1573, contract part 4; round 8's reload()):
// no journey. Only the dark ground and the bar's wordmark until the
// first data is in, then the bar and strip strike on and the groups
// follow. Reduced motion: a 300 ms fade. A sign-in never plays it: the
// way in covers that.
const cls = (c: string) => document.body.classList.contains(c)

function holdFirstLoad() {
  let release!: () => void
  vi.mocked(fetchEvents).mockImplementationOnce(
    () => new Promise((resolve) => { release = () => resolve({ events: [] } as never) }),
  )
  return () => release()
}

function reduce(on: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: on, addEventListener() {}, removeEventListener() {} }) as unknown as typeof window.matchMedia
}

describe('a reload while signed in', () => {
  beforeEach(() => {
    authState.state = 'loading'
    authState.role = ''
    appState.initialLoadDone = false
    wizardJourney.end()
    reduce(false)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    document.body.className = ''
    vi.mocked(fetchAuthSession).mockClear()
  })

  it('shows only the dark stage until the first load is done, then strikes on and settles', async () => {
    const release = holdFirstLoad()
    render(App)
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
    await vi.waitFor(() => expect(cls('reload-dark')).toBe(true))
    expect(cls('ak-bar')).toBe(false)
    expect(cls('ak-strip')).toBe(false)
    expect(cls('ak-landed')).toBe(true) // the bar's wordmark stands

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    release()
    await vi.waitFor(() => expect(appState.initialLoadDone).toBe(true), { timeout: 2000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(cls('reload-dark')).toBe(false)
    expect(cls('ak-bar')).toBe(true)
    expect(cls('ak-strip')).toBe(true)
    expect(cls('ak-fb')).toBe(false)
    await vi.advanceTimersByTimeAsync(450)
    expect(cls('ak-fb')).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    for (const c of ['reload', 'journey', 'way-in', 'am', 'ak-bar', 'ak-strip', 'ak-fb', 'ak-landed']) {
      expect(cls(c), c).toBe(false)
    }
  })

  it('settles when the first load fails: never a dark screen left behind', async () => {
    vi.mocked(fetchEvents).mockRejectedValueOnce(new Error('boom'))
    render(App)
    await vi.waitFor(() => expect(appState.initialLoadDone).toBe(true))
    await vi.waitFor(() => expect(cls('reload-dark')).toBe(false))
    await vi.waitFor(() => expect(cls('reload')).toBe(false), { timeout: 3000 })
  })

  it('does not play after a sign-in', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValueOnce({ authenticated: false, setupRequired: false, ssoAvailable: false } as never)
    const release = holdFirstLoad()
    render(App)
    await vi.waitFor(() => expect(authState.state).toBe('unauthenticated'))
    wizardJourney.signingIn()
    authState.apply({ authenticated: true, setupRequired: false, ssoAvailable: false, username: 'a', role: 'user' } as never)
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
    await new Promise((r) => setTimeout(r, 30))
    expect(cls('reload')).toBe(false)
    expect(cls('reload-dark')).toBe(false)
    release()
  })

  it('fades over 300 ms under reduced motion', async () => {
    reduce(true)
    const release = holdFirstLoad()
    render(App)
    await vi.waitFor(() => expect(cls('reload-fade')).toBe(true))
    expect(cls('reload-in')).toBe(false)
    expect(cls('journey')).toBe(false)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    release()
    await vi.waitFor(() => expect(cls('reload-in')).toBe(true), { timeout: 2000 })
    await vi.advanceTimersByTimeAsync(300)
    expect(cls('reload-fade')).toBe(false)
    expect(cls('reload-in')).toBe(false)
  })
})
