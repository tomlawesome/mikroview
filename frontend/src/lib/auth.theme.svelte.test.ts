// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660, "Signing out": signing out removes the data-theme attribute and
// the local copy, so the sign-in door and the next person on this browser
// start from the default. Real auth and theme modules; only the network
// and the exit animation are faked (same shape as auth.signOut.svelte.test.ts).

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./signOutFx', () => ({
  playSignOut: vi.fn(() => ({ done: Promise.resolve(), cancel: vi.fn() })),
  EXIT_MS: 4000,
}))

vi.mock('./api', () => ({
  fetchAuthSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  onForcedAuthGate: vi.fn(),
  register: vi.fn(),
  setNewPasswordAfterReset: vi.fn(),
  signOutEverywhere: vi.fn(),
  submitLoginFactor: vi.fn(),
  PENDING_LOGIN_EXPIRED: 'sign in again',
  fetchPersistence: vi.fn(),
  fetchMyPreferences: vi.fn(),
  saveMyPreferences: vi.fn(),
  SIGN_IN_HELD: 'sign-in held',
  ESCAPE_EXPIRED: 'escape code expired',
  submitEscapeCode: vi.fn(),
}))
vi.mock('./passkeys.svelte', () => ({ loginWithPasskey: vi.fn() }))

import { fetchAuthSession, fetchMyPreferences, logout, saveMyPreferences } from './api'
import { authState, pageReload } from './auth.svelte'
import { preferencesState } from './preferences.svelte'
import { applyTheme } from './theme.svelte'

beforeEach(() => {
  vi.resetAllMocks()
  authState.state = 'authenticated'
  authState.username = 'alex'
  authState.role = 'admin'
  authState.justSignedOut = false
  authState.pendingSecondFactor = []
  sessionStorage.clear()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  preferencesState.reset()
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: { uiTheme: 'water' } })
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  vi.mocked(logout).mockResolvedValue(null)
})

describe('authState.logout() and the theme (#1660)', () => {
  // #1780 6a: sign-out leaves data-theme="atlas" (it was: no attribute); the stored local copy is still removed.
  it('leaves data-theme="atlas" and removes the mikroview.theme entry', async () => {
    await preferencesState.ensureLoaded()
    applyTheme('water')
    expect(document.documentElement.getAttribute('data-theme')).toBe('water')
    expect(localStorage.getItem('mikroview.theme')).toBe('water')

    const err = await authState.logout()

    expect(err).toBeNull()
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
    expect(localStorage.getItem('mikroview.theme')).toBeNull()
  })
})

// #1660, point 7: no session at start. boot.js may have left the attribute
// and the local copy; the door must never show them.
describe('authState.check() with no session and the theme (#1660)', () => {
  const meta = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content')

  beforeEach(() => {
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove())
    const m = document.createElement('meta')
    m.setAttribute('name', 'theme-color')
    m.setAttribute('content', '#2f6fe0')
    document.head.appendChild(m)
    authState.state = 'loading'
    document.documentElement.setAttribute('data-theme', 'water')
    localStorage.setItem('mikroview.theme', 'water')
    // As if the theme-color had followed the attribute.
    m.setAttribute('content', '#123456')
    vi.mocked(fetchAuthSession).mockResolvedValue({ setupRequired: false, authenticated: false, ssoAvailable: false })
  })

  // #1780 6a: the door shows data-theme="atlas", not no attribute; the local copy is still removed.
  it('sets data-theme="atlas" and removes the mikroview.theme entry', async () => {
    await authState.check()

    expect(authState.state).toBe('unauthenticated')
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
    expect(localStorage.getItem('mikroview.theme')).toBeNull()
  })

  it('puts the theme-color meta back to #2f6fe0', async () => {
    await authState.check()

    expect(meta()).toBe('#2f6fe0')
  })
})
