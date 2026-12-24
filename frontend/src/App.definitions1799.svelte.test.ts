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

const A = '1111111111111111aaaaaaaaaaaaaaaa'
const B = '2222222222222222bbbbbbbbbbbbbbbb'
const C = '3333333333333333cccccccccccccccc'

describe('App loads the detection names at sign-in (#1799)', () => {
  beforeEach(() => {
    reset()
    session('user')
    serve([])
    rememberCustomLabels({})
  })
  afterEach(() => vi.useRealTimers())

  it.each<Role>(['admin', 'user', 'viewer'])('loads the definitions once for a signed-in %s, with no card opened', async (role) => {
    session(role)
    render(App)
    await settle()
    expect(authState.state).toBe('authenticated')
    expect(calls()).toBe(1)
    await settle(POLL * 3)
    expect(calls()).toBe(1)
  })

  it('puts the names in the register', async () => {
    serve([def(A, 'Printer chatter')])
    render(App)
    await settle()
    expect(labelFor(A as never)).toBe('Printer chatter')
  })

  it('does not load them while signed out', async () => {
    vi.mocked(api.fetchAuthSession).mockResolvedValue({
      authenticated: false,
      setupRequired: false,
      ssoAvailable: false,
    } as never)
    render(App)
    await settle(POLL * 2)
    expect(authState.state).not.toBe('authenticated')
    expect(calls()).toBe(0)
  })

  it('loads them again after signing out and in as someone else', async () => {
    render(App)
    await settle()
    expect(calls()).toBe(1)
    authState.state = 'unauthenticated'
    await settle()
    expect(calls()).toBe(1)
    session('viewer', 'other')
    authState.state = 'authenticated'
    authState.role = 'viewer'
    await settle()
    expect(calls()).toBe(2)
  })
})

describe('App reloads the names for an unknown detection id (#1799)', () => {
  beforeEach(() => {
    reset()
    session('user')
    serve([])
    rememberCustomLabels({})
  })
  afterEach(() => vi.useRealTimers())

  it('loads again when a flag arrives for an id the register lacks, and then knows its name', async () => {
    render(App)
    await settle()
    expect(calls()).toBe(1)
    serve([def(A, 'Created elsewhere')])
    raise(A)
    await settle(POLL)
    expect(calls()).toBe(2)
    expect(labelFor(A as never)).toBe('Created elsewhere')
  })

  it('reads "Custom detection" until that second load has answered', async () => {
    render(App)
    await settle()
    let answer!: (v: unknown) => void
    vi.mocked(api.fetchDefinitions).mockReturnValueOnce(new Promise((r) => (answer = r)) as never)
    raise(B)
    await settle(POLL)
    expect(calls()).toBe(2)
    expect(labelFor(B as never)).toBe('Custom detection')
    answer({ definitions: [def(B, 'Arrived')], coverageEvidence: { complete: true } })
    await settle()
    expect(labelFor(B as never)).toBe('Arrived')
  })

  it('reads "Custom detection" when that second load fails, and shows no error', async () => {
    render(App)
    await settle()
    vi.mocked(api.fetchDefinitions).mockRejectedValueOnce(new Error('fetchDefinitions: 500'))
    raise(B)
    await settle(POLL)
    expect(calls()).toBe(2)
    expect(labelFor(B as never)).toBe('Custom detection')
    expect(appState.refreshError).toBeNull()
  })

  it('an id still unknown afterwards reads "Deleted detection" and asks nothing more, however many flags carry it', async () => {
    render(App)
    await settle()
    raise(C, C, C)
    await settle(POLL)
    expect(calls()).toBe(2)
    expect(labelFor(C as never)).toBe('Deleted detection')
    raise(C, C)
    await settle(POLL * 4)
    expect(calls()).toBe(2)
  })

  it('asks once per unknown id', async () => {
    render(App)
    await settle()
    raise(A)
    await settle(POLL)
    expect(calls()).toBe(2)
    raise(A, B)
    await settle(POLL)
    expect(calls()).toBe(3)
    await settle(POLL * 3)
    expect(calls()).toBe(3)
  })

  it('never loads for a built-in type', async () => {
    render(App)
    await settle()
    raise('port_scan', 'critical_port', 'new_device')
    await settle(POLL * 3)
    expect(calls()).toBe(1)
  })
})
