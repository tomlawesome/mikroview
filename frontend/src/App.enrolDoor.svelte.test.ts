// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'

// Where the held screen is rendered (#1573, owner's 14a, points 2 and
// 3): the forced authenticator setup is drawn once, above the state
// switch, like AuthLogin -- at rest while the state is
// 'must-enrol-factor'/'must-enrol-passkey', and, when it armed the way
// in, the very same instance held over the loading app. A sign-in
// through AuthLogin still holds AuthLogin.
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

vi.mock('./lib/qrcode', () => ({ qrCode: () => {} }))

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
const { appState } = await import('./lib/state.svelte')
const { serverModeState } = await import('./lib/serverMode.svelte')
const { wizardJourney } = await import('./lib/wizardJourney.svelte')
const { fetchEvents, fetchAuthSession } = await import('./lib/api')

function holdFirstLoad() {
  let release!: () => void
  vi.mocked(fetchEvents).mockImplementation(
    () => new Promise((resolve) => { release = () => resolve({ events: [] } as never) }),
  )
  return () => release()
}

const SESSION = { authenticated: true, setupRequired: false, ssoAvailable: false, username: 'meredith', role: 'user' }

// The setup screen's own step thread; the sign-in form's own field.
const thread = (c: ParentNode = document) => c.querySelector('.thread')
const hasLogin = (c: ParentNode = document) => !!c.querySelector('input[type="password"]')

// jsdom may not reflect the property to an attribute; accept either.
const isInert = (el: Element) => el.hasAttribute('inert') || (el as HTMLElement & { inert?: boolean }).inert === true

async function mountAt(session: Record<string, unknown>) {
  vi.mocked(fetchAuthSession).mockResolvedValue(session as never)
  render(App)
  await vi.waitFor(() => expect(authState.state).toBe(session.authenticated ? (session.mustEnrolPasskey ? 'must-enrol-passkey' : 'must-enrol-factor') : 'unauthenticated'))
  serverModeState.loaded = true
  serverModeState.setupOnly = false
}

describe('where the held screen is drawn', () => {
  beforeEach(() => {
    authState.state = 'loading'
    authState.role = ''
    appState.initialLoadDone = false
    wizardJourney.end()
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as typeof window.matchMedia
  })
  afterEach(() => {
    cleanup()
    document.body.className = ''
    vi.mocked(fetchEvents).mockReset()
    vi.mocked(fetchEvents).mockResolvedValue({ events: [] } as never)
  })

  it('draws the setup screen at rest, in .door-rest and not held, in must-enrol-factor', async () => {
    await mountAt({ ...SESSION, mustEnrolSecondFactor: true })
    await vi.waitFor(() => expect(thread()).not.toBeNull())
    const rest = document.querySelector('.door-rest')
    expect(rest).not.toBeNull()
    expect(rest!.contains(thread())).toBe(true)
    expect(document.querySelector('.door-hold')).toBeNull()
    expect(hasLogin()).toBe(false)
  })

  it('draws the setup screen at rest, in .door-rest, in must-enrol-passkey', async () => {
    await mountAt({ ...SESSION, role: 'admin', mustEnrolPasskey: true })
    await vi.waitFor(() => expect(thread()).not.toBeNull())
    expect(document.querySelector('.door-rest')!.contains(thread())).toBe(true)
    expect(document.querySelector('.door-hold')).toBeNull()
  })

  it('holds the very same setup screen over the app once it has armed the way in', async () => {
    const release = holdFirstLoad()
    await mountAt({ ...SESSION, mustEnrolSecondFactor: true })
    await vi.waitFor(() => expect(thread()).not.toBeNull())
    const before = thread()!

    // What AuthEnrolFactor's exits do (spec point 1): arm, then the state flips.
    wizardJourney.signingIn()
    authState.apply({ ...SESSION } as never)
    wizardJourney.signedIn()
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))

    await vi.waitFor(() => expect(document.querySelector('.door-hold')).not.toBeNull())
    const hold = document.querySelector('.door-hold')!
    expect(isInert(hold)).toBe(true)
    expect(hold.contains(thread())).toBe(true)
    expect(thread()).toBe(before) // the same node: not remounted
    expect(document.querySelector('.door-rest')).toBeNull()
    expect(hasLogin(hold)).toBe(false) // not the sign-in form
    release()
  })

  it('holds the setup screen, not AuthLogin, only when the setup armed it: no hold without signingIn', async () => {
    const release = holdFirstLoad()
    await mountAt({ ...SESSION, mustEnrolSecondFactor: true })
    await vi.waitFor(() => expect(thread()).not.toBeNull())
    authState.apply({ ...SESSION } as never)
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
    expect(document.querySelector('.door-hold')).toBeNull()
    expect(thread()).toBeNull()
    release()
  })

  it('still holds AuthLogin (not the setup screen) for a sign-in through AuthLogin', async () => {
    const release = holdFirstLoad()
    await mountAt({ authenticated: false, setupRequired: false, ssoAvailable: false })
    await vi.waitFor(() => expect(hasLogin()).toBe(true))
    expect(document.querySelector('.door-rest')).not.toBeNull()
    expect(thread()).toBeNull()

    wizardJourney.signingIn()
    authState.apply({ ...SESSION } as never)
    wizardJourney.signedIn()
    await vi.waitFor(() => expect(authState.state).toBe('authenticated'))

    await vi.waitFor(() => expect(document.querySelector('.door-hold')).not.toBeNull())
    const hold = document.querySelector('.door-hold')!
    expect(isInert(hold)).toBe(true)
    expect(hasLogin(hold)).toBe(true)
    expect(thread()).toBeNull()
    release()
  })
})
