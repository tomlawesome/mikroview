// SPDX-License-Identifier: AGPL-3.0-only
//
// #1446: an SSO sign-in that was held, or that a passkey must prove, lands
// back on the page with a code in the address. App reads it at start and
// shows the door for it, and the session check that follows leaves it there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(async () => ({
      authenticated: false,
      setupRequired: false,
      ssoAvailable: false,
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
    fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  }
})

vi.mock('./lib/ws', () => ({
  liveSocket: { connect: vi.fn(), disconnect: vi.fn(), onChange: vi.fn(() => vi.fn()) },
}))

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {},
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
const { wizardJourney } = await import('./lib/wizardJourney.svelte')
const { fetchAuthSession } = await import('./lib/api')

const door = () => (document.querySelector('.door-rest .held')?.textContent ?? '').replace(/\s+/g, ' ').trim()

beforeEach(() => {
  authState.state = 'loading'
  authState.held = ''
  authState.prove = null
  authState.ssoError = null
  wizardJourney.end()
  vi.mocked(fetchAuthSession).mockClear()
})
afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
})

// The session check has answered, and what it changed is on the page.
async function started() {
  await vi.waitFor(() => expect(fetchAuthSession).toHaveBeenCalled())
  await vi.waitFor(() => expect(authState.state).not.toBe('loading'))
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('coming back from SSO', () => {
  it('?prove=1 opens the prove door and it stays', async () => {
    history.replaceState(null, '', '/?prove=1')
    render(App)
    await started()
    expect(door()).toMatch(/^Prove it's you\. Your SSO sign-in went through/)
    expect(authState.state).toBe('pending-prove')
    expect(screen.queryByLabelText('password')).toBeNull()
    expect(location.search).toBe('')
    expect(document.querySelector('.door-hold')).toBeNull()
  })

  it('?ssoError=refused opens the held door and it stays', async () => {
    history.replaceState(null, '', '/?ssoError=refused')
    render(App)
    await started()
    expect(door()).toMatch(/^Your sign-in was held\./)
    expect(screen.getByLabelText('password')).toBeTruthy()
    expect(document.querySelector('.door-rest .error')).toBeNull()
    expect(location.search).toBe('')
  })

  it('a plain address opens the plain door', async () => {
    render(App)
    await started()
    expect(screen.getByLabelText('password')).toBeTruthy()
    expect(door()).toBe('')
  })
})
