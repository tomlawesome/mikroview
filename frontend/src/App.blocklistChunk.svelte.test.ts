// SPDX-License-Identifier: AGPL-3.0-only
//
// A5-R1: the blocklist builder is a lazily loaded chunk. When that chunk
// fails to load (offline, a stale precache), the user is told and offered
// "Try again", which loads it again -- never a silent blank.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'

const chunk = vi.hoisted(() => ({ fails: true, loads: 0 }))

vi.mock('./components/blocklist/lazy', () => {
  chunk.loads++
  if (chunk.fails) throw new Error('Failed to fetch dynamically imported module')
  return { Builder: () => {}, BuilderBody: () => {} }
})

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
    fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
    fetchRecentMatches: vi.fn(async () => []),
    fetchSuggestions: vi.fn(async () => []),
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
const { blocklistState } = await import('./lib/blocklist.svelte')

afterEach(() => {
  cleanup()
  blocklistState.reset()
})

describe('the blocklist builder chunk fails to load (A5-R1)', () => {
  // Runs first: a chunk that has loaded once stays loaded for the file.
  it('Close dismisses the message, and opening the builder again tries afresh', async () => {
    chunk.fails = true
    render(App)
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
    blocklistState.open = true
    await screen.findByRole('button', { name: /try again/i })
    const before = chunk.loads

    await fireEvent.click(screen.getByRole('button', { name: /close/i }))
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()
    expect(blocklistState.open).toBe(false)

    blocklistState.open = true
    await vi.waitFor(() => expect(chunk.loads).toBeGreaterThan(before))
  })

  it('says so and offers Try again, which loads the chunk again', async () => {
    render(App)
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()

    blocklistState.open = true
    const retry = await screen.findByRole('button', { name: /try again/i })
    expect(chunk.loads).toBeGreaterThanOrEqual(1)
    const before = chunk.loads

    chunk.fails = false
    await fireEvent.click(retry)

    await vi.waitFor(() => expect(chunk.loads).toBeGreaterThan(before))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /try again/i })).toBeNull())
  })
})
