// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flag } from './lib/testing/fixtures'
import type { Definition } from './lib/types'

// #1799: the detection names are loaded by the app itself once a session
// is authenticated (App.svelte, beside the other shared state it loads at
// sign-in), not only when Settings or the audit tab opens. Same stubs as
// App.svelte.test.ts, plus fetchDefinitions and a movable session.
vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(),
    fetchDefinitions: vi.fn(),
    fetchEvents: vi.fn(async () => ({ events: [] })),
    fetchDevices: vi.fn(async () => []),
    fetchStats: vi.fn(async () => ({})),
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
  }
})

vi.mock('./lib/ws', () => ({
  liveSocket: { connect: vi.fn(), disconnect: vi.fn(), onChange: vi.fn(() => vi.fn()) },
}))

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
const { flagsState } = await import('./lib/flags.svelte')
const { labelFor, rememberCustomLabels } = await import('./lib/metricsSeries')
const api = await import('./lib/api')

type Role = 'admin' | 'user' | 'viewer'

function session(role: Role, username = 'watcher') {
  vi.mocked(api.fetchAuthSession).mockResolvedValue({
    authenticated: true,
    setupRequired: false,
    ssoAvailable: false,
    username,
    role,
  } as never)
}

function def(id: string, name: string): Definition {
  return {
    id,
    name,
    intent: 'detection',
    kind: 'declarative',
    enabled: true,
    scope: {},
    params: {},
    paramSchema: [],
    provenance: { origin: 'custom' },
    available: true,
  } as unknown as Definition
}

function serve(defs: Definition[]) {
  vi.mocked(api.fetchDefinitions).mockResolvedValue({
    definitions: defs,
    coverageEvidence: { complete: true },
  } as never)
}

function raise(...types: string[]) {
  vi.mocked(api.fetchFlags).mockResolvedValue({
    flags: types.map((type, i) => flag({ id: `f${i}-${type.slice(0, 6)}`, type: type as never, target: `198.51.100.${i + 1}` })),
    timeSeries: [],
  } as never)
}

// Lets the mount effects and one poll interval (STATS_REFRESH_MS, 5 s) run.
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const POLL = 5000
const calls = () => vi.mocked(api.fetchDefinitions).mock.calls.length

function reset() {
  vi.mocked(api.fetchDefinitions).mockReset()
  vi.mocked(api.fetchFlags).mockReset().mockResolvedValue({ flags: [], timeSeries: [] })
  authState.state = 'loading'
  authState.role = ''
  appState.refreshError = null
  flagsState.list = []
  vi.useFakeTimers()
}

// A file of its own: the register remembers that the definitions have
// loaded once they have, and this one needs a start where they never did.
const A = '1111111111111111aaaaaaaaaaaaaaaa'

describe('a failed first load of the detection names (#1799)', () => {
  beforeEach(() => {
    reset()
    session('user')
    vi.mocked(api.fetchDefinitions).mockRejectedValue(new Error('fetchDefinitions: 500'))
  })
  afterEach(() => vi.useRealTimers())

  it('is not shown as an error and leaves a custom flag reading "Custom detection"', async () => {
    raise(A)
    render(App)
    await settle()
    expect(calls()).toBeGreaterThanOrEqual(1)
    await settle(POLL * 2)
    expect(authState.state).toBe('authenticated')
    expect(appState.refreshError).toBeNull()
    expect(labelFor(A as never)).toBe('Custom detection')
  })

  it('does not hunt for the id while the names have never loaded', async () => {
    raise(A)
    render(App)
    await settle()
    const first = calls()
    await settle(POLL * 3)
    expect(calls()).toBe(first)
  })
})
