// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573, contract section 2: the way in is armed for every account that
// has just signed in, admin or not, and never by a reload or a restored
// session. State only: the canvas beats are checked by the live scenario.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthSession, SetupStatus } from './types'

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
vi.mock('./passkeys.svelte', () => ({ loginWithPasskey: vi.fn() }))

import { fetchAuthSession, fetchMyPreferences, saveMyPreferences } from './api'
import { authState } from './auth.svelte'
import { appState } from './state.svelte'
import { preferencesState } from './preferences.svelte'
import { wizardState } from './wizard.svelte'
import { wizardJourney } from './wizardJourney.svelte'

function session(overrides: Partial<AuthSession> = {}): AuthSession {
  return { setupRequired: false, authenticated: false, ssoAvailable: false, ...overrides }
}

beforeEach(() => {
  vi.resetAllMocks()
  authState.state = 'loading'
  authState.username = ''
  authState.role = ''
  authState.pendingSecondFactor = []
  sessionStorage.clear()
  preferencesState.reset()
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  wizardJourney.end()
  wizardState.close()
  wizardState.reset()
  appState.devices = []
})

describe('signedIn() arms the way in for every account (#1573)', () => {
  it.each(['admin', 'user', 'viewer'] as const)('arms for an authenticated %s', (role) => {
    authState.state = 'authenticated'
    authState.role = role

    wizardJourney.signedIn()

    expect(wizardJourney.pending).toBe(true)
    expect(wizardJourney.holdDoor).toBe(true)
  })

  it.each(['unauthenticated', 'pending-factor', 'must-change-password', 'must-enrol-factor', 'loading'] as const)(
    'does not arm while the state is %s',
    (state) => {
      authState.state = state
      authState.role = 'admin'

      wizardJourney.signedIn()

      expect(wizardJourney.pending).toBe(false)
      expect(wizardJourney.holdDoor).toBe(false)
    },
  )
})

describe('a reload or restored session never arms it (#1573)', () => {
  it('check() restoring a signed-in session leaves the way in unarmed', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValue(session({ authenticated: true, username: 'alex', role: 'admin' }))

    await authState.check()

    expect(authState.state).toBe('authenticated')
    expect(wizardJourney.pending).toBe(false)
    expect(wizardJourney.holdDoor).toBe(false)
  })

  it('check() restoring an ordinary user leaves it unarmed too', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValue(session({ authenticated: true, username: 'kai', role: 'user' }))

    await authState.check()

    expect(wizardJourney.pending).toBe(false)
    expect(wizardJourney.holdDoor).toBe(false)
  })
})

describe('when the wizard is due, the journey still plays onto it (#1573)', () => {
  it('decide() returns "play" and launches the wizard', () => {
    wizardState.status = {
      instance: { tlsEnabled: true, hosts: ['localhost'], syslogPort: ':6514', syslogEnabled: true, address: '', addressCandidates: [], backupTransport: 'sftp' },
      sources: [],
      devices: [],
      pushKinds: [],
      marks: [],
      witnesses: [],
    } as unknown as SetupStatus
    authState.state = 'authenticated'
    authState.role = 'admin'
    wizardJourney.signedIn()

    expect(wizardJourney.decide()).toBe('play')
    expect(wizardState.open).toBe(true)
    expect(wizardJourney.phase).toBe('in')
  })
})
