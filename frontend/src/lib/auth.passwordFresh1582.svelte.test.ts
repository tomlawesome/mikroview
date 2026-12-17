// SPDX-License-Identifier: AGPL-3.0-only
//
// #1582: AuthState reads `passwordFresh` from the session body. Gauntlet
// sends it only while mustEnrolSecondFactor is true; at any other time it is
// absent, and the state must read false (never a stale true).
//
// The state field is expected to be named `passwordFresh`, mirroring the
// session body; the specification does not name it.

import { describe, expect, it, vi, beforeEach } from 'vitest'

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
  // #1446: the held sign-in answers.
  SIGN_IN_HELD: 'sign-in held',
  ESCAPE_EXPIRED: 'escape code expired',
  submitEscapeCode: vi.fn(),
}))

vi.mock('./passkeys.svelte', () => ({
  loginWithPasskey: vi.fn(),
}))

import { fetchMyPreferences } from './api'
import { authState } from './auth.svelte'
import type { AuthSession } from './types'

function body(extra: Record<string, unknown>): AuthSession {
  return {
    setupRequired: false,
    authenticated: true,
    username: 'meredith',
    role: 'viewer',
    mustEnrolSecondFactor: true,
    mustEnrolPasskey: false,
    ssoAvailable: false,
    ...extra,
  } as AuthSession
}

const fresh = () => (authState as unknown as { passwordFresh: unknown }).passwordFresh

beforeEach(() => {
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  authState.apply(body({ mustEnrolSecondFactor: false }))
})

describe('AuthState.passwordFresh (#1582)', () => {
  it('is true when the session body says so while a first factor is owed', () => {
    authState.apply(body({ passwordFresh: true }))
    expect(authState.state).toBe('must-enrol-factor')
    expect(fresh()).toBe(true)
  })

  it('is false when the session body says false', () => {
    authState.apply(body({ passwordFresh: false }))
    expect(fresh()).toBe(false)
  })

  it('is false when the field is absent', () => {
    authState.apply(body({}))
    expect(fresh()).toBe(false)
  })

  it('is cleared when the session no longer must enrol', () => {
    authState.apply(body({ passwordFresh: true }))
    expect(fresh()).toBe(true)
    authState.apply(body({ mustEnrolSecondFactor: false }))
    expect(authState.state).toBe('authenticated')
    expect(fresh()).toBe(false)
  })

  it('is cleared when the session is signed out', () => {
    authState.apply(body({ passwordFresh: true }))
    authState.apply({ setupRequired: false, authenticated: false, ssoAvailable: false } as AuthSession)
    expect(authState.state).toBe('unauthenticated')
    expect(fresh()).toBe(false)
  })

  it('does not trust a stray true once mustEnrolSecondFactor is false', () => {
    authState.apply(body({ mustEnrolSecondFactor: false, passwordFresh: true }))
    expect(fresh()).toBe(false)
  })
})
