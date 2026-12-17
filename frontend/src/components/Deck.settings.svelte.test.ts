// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #1414: Settings (EngineRoom) is fetched the first time its card is
// opened, the way the map is (#1033), so it leaves the start-up bundle.
// EngineRoom is replaced by a stub whose import the test controls, so
// the real Settings page and its API calls are not needed; what is
// checked is what the operator sees in the card.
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
  constructor(
    public callback: unknown,
    public options?: IntersectionObserverInit,
  ) {}
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

type Outcome = 'pending' | 'works' | 'fails'

// What the next import of Settings does. `imports` counts how many times
// the module was actually requested.
const settings = {
  outcome: 'pending' as Outcome,
  imports: 0,
  release: () => {},
}

let unmount = () => {}

async function freshDeck() {
  vi.resetModules()
  // Reset modules bring a fresh Svelte runtime; the helpers must come
  // from the same one as the deck they render.
  const { flushSync } = await import('svelte')
  const { render, fireEvent, cleanup } = await import('@testing-library/svelte/pure')
  unmount = cleanup
  settings.imports = 0
  settings.release = () => {}
  let sayRequested = () => {}
  const requested = new Promise<void>((resolve) => {
    sayRequested = resolve
  })
  vi.doMock('./EngineRoom.svelte', async () => {
    settings.imports++
    sayRequested()
    if (settings.outcome === 'fails') throw new Error('Failed to fetch dynamically imported module')
    if (settings.outcome === 'pending') {
      await new Promise<void>((resolve) => {
        settings.release = resolve
      })
    }
    return await import('../lib/testing/SettingsStub.svelte')
  })
  const { appState } = await import('../lib/state.svelte')
  const { authState } = await import('../lib/auth.svelte')
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'

  // The deck must load without asking for Settings: a static import
  // would request it before the deck itself finished loading.
  const winner = await Promise.race([import('./Deck.svelte'), requested.then(() => 'stuck' as const)])
  if (winner === 'stuck') {
    throw new Error('the deck asked for Settings while it was still loading (it should not need it at start-up)')
  }
  return { Deck: winner.default, appState, render, fireEvent, flushSync }
}

const body = () => document.querySelector('[data-card="engineroom"]')?.querySelector('.card-body')

beforeEach(() => {
  settings.outcome = 'pending'
})

afterEach(() => {
  settings.release()
  unmount()
})

// Each test loads the whole deck afresh, which is slow on a busy host.
const SLOW = { timeout: 20_000 }

describe('Settings loads on demand (#1414)', { timeout: 60_000 }, () => {
  it('shows the loading placeholder in the Settings card, then Settings replaces it', async () => {
    const { Deck, appState, render, flushSync } = await freshDeck()
    appState.view = 'engineroom'
    render(Deck)
    flushSync()

    await vi.waitFor(() => {
      flushSync()
      expect(body()?.querySelector('.ghost-rows')).not.toBeNull()
    }, SLOW)
    expect(body()?.textContent).toContain('Loading Settings…')
    expect(body()?.querySelector('[data-testid="settings-stub"]')).toBeNull()

    settings.outcome = 'works'
    settings.release()

    await vi.waitFor(() => {
      flushSync()
      expect(body()?.querySelector('[data-testid="settings-stub"]')).not.toBeNull()
    }, SLOW)
    expect(body()?.querySelector('.ghost-rows')).toBeNull()
  })

  it('does not fetch Settings while another card is open', async () => {
    const { Deck, appState, render, flushSync } = await freshDeck()
    appState.view = 'metrics'
    render(Deck)
    flushSync()
    await new Promise((r) => setTimeout(r, 200))
    flushSync()

    expect(settings.imports).toBe(0)
    expect(document.querySelector('[data-testid="settings-stub"]')).toBeNull()
  })

  it('says Settings could not be loaded and offers Try again, which shows Settings once it arrives', async () => {
    settings.outcome = 'fails'
    const { Deck, appState, render, fireEvent, flushSync } = await freshDeck()
    appState.view = 'engineroom'
    render(Deck)
    flushSync()

    await vi.waitFor(() => {
      flushSync()
      expect(body()?.querySelector('[role="alert"]')?.textContent).toMatch(/Could not load .*Settings/i)
    }, SLOW)
    const retry = [...(body()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Try again')
    expect(retry).toBeDefined()
    expect(body()?.querySelector('[data-testid="settings-stub"]')).toBeNull()

    settings.outcome = 'works'
    await fireEvent.click(retry as HTMLElement)

    await vi.waitFor(() => {
      flushSync()
      expect(body()?.querySelector('[data-testid="settings-stub"]')).not.toBeNull()
    }, SLOW)
    expect(body()?.querySelector('[role="alert"]')).toBeNull()
  })
})
