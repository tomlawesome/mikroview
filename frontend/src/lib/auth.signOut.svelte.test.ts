// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573, contract section 3: authState.logout() plays the exit alongside
// the sign-out request and reloads once, when both are done. The exit
// module is replaced here by a controllable stub; its own behaviour is in
// signOutFx.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest'

// The stub is reached only through this hoisted holder, so this file does
// not import ./signOutFx itself and its neighbouring cases load even
// before that module exists.
const fx = vi.hoisted(() => ({ playSignOut: vi.fn() }))
vi.mock('./signOutFx', () => ({ playSignOut: fx.playSignOut, EXIT_MS: 4000 }))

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

import { logout } from './api'
import { authState, pageReload } from './auth.svelte'
import { fetchMyPreferences, saveMyPreferences } from './api'
import { preferencesState } from './preferences.svelte'
import { wizardRun } from './wizardRun.svelte'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// A few real macrotask turns: long enough for every already-resolved
// promise chain in logout() to run to its end.
const settle = () => new Promise<void>((r) => setTimeout(r, 25))

let exit: { done: Deferred<void>; cancel: ReturnType<typeof vi.fn> }

beforeEach(() => {
  vi.resetAllMocks()
  authState.state = 'authenticated'
  authState.username = 'alex'
  authState.role = 'admin'
  authState.justSignedOut = false
  authState.pendingSecondFactor = []
  sessionStorage.clear()
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  preferencesState.reset()
  wizardRun.reset()
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  const done = deferred<void>()
  // As the real module does: cancelling resolves `done`.
  exit = { done, cancel: vi.fn(() => done.resolve()) }
  fx.playSignOut.mockImplementation(() => ({ done: exit.done.promise, cancel: exit.cancel }))
})

describe('authState.logout() plays the exit alongside the request (#1573)', () => {
  it('starts the exit at the call, while the request is still pending', async () => {
    const request = deferred<string | null>()
    vi.mocked(logout).mockReturnValue(request.promise)

    const out = authState.logout()
    await settle()

    expect(fx.playSignOut).toHaveBeenCalledTimes(1)
    expect(pageReload.now).not.toHaveBeenCalled()

    request.resolve(null)
    exit.done.resolve()
    await out
  })

  it('does not reload while the request has succeeded but the exit is still playing', async () => {
    vi.mocked(logout).mockResolvedValue(null)

    const out = authState.logout()
    await settle()

    expect(logout).toHaveBeenCalledTimes(1)
    expect(pageReload.now).not.toHaveBeenCalled()

    exit.done.resolve()
    await out
  })

  it('does not reload while the exit has finished but the request is still pending', async () => {
    const request = deferred<string | null>()
    vi.mocked(logout).mockReturnValue(request.promise)

    const out = authState.logout()
    exit.done.resolve()
    await settle()

    expect(fx.playSignOut).toHaveBeenCalledTimes(1)
    expect(pageReload.now).not.toHaveBeenCalled()

    request.resolve(null)
    await out
    expect(pageReload.now).toHaveBeenCalledTimes(1)
  })

  it('reloads exactly once when both are done, and returns no error', async () => {
    vi.mocked(logout).mockResolvedValue(null)

    const out = authState.logout()
    exit.done.resolve()
    const err = await out
    await settle()

    expect(err).toBeNull()
    expect(fx.playSignOut).toHaveBeenCalledTimes(1)
    expect(pageReload.now).toHaveBeenCalledTimes(1)
    expect(exit.cancel).not.toHaveBeenCalled()
  })

  it('on a failed request cancels the exit, does not reload and returns the error', async () => {
    vi.mocked(logout).mockResolvedValue('network down')

    const err = await authState.logout()
    // The exit finishing late must still not bring a reload with it.
    exit.done.resolve()
    await settle()

    expect(err).toBe('network down')
    expect(exit.cancel).toHaveBeenCalled()
    expect(pageReload.now).not.toHaveBeenCalled()
  })

  it('two calls at once send one request, start one exit and reload once', async () => {
    const request = deferred<string | null>()
    vi.mocked(logout).mockReturnValue(request.promise)

    const first = authState.logout()
    const second = authState.logout()
    await settle()
    request.resolve(null)
    exit.done.resolve()
    await Promise.all([first, second])
    await settle()

    expect(logout).toHaveBeenCalledTimes(1)
    expect(fx.playSignOut).toHaveBeenCalledTimes(1)
    expect(pageReload.now).toHaveBeenCalledTimes(1)
  })

  // The just-signed-out flag still survives the reload for the sign-in
  // screen's entrance, as before.
  it('still marks the sign-out for the next page, once', async () => {
    vi.mocked(logout).mockResolvedValue(null)

    const out = authState.logout()
    exit.done.resolve()
    await out

    expect(authState.consumeJustSignedOut()).toBe(true)
    expect(authState.consumeJustSignedOut()).toBe(true)
    expect(authState.consumeJustSignedOut()).toBe(false)
  })
})

// Not drawn, not changed: the caller's own session is already gone on the
// server, so there is nothing to play and nothing to wait for.
describe('signOutAfterFactorRemoved() is unchanged (#1573)', () => {
  it('reloads at once without starting the exit', async () => {
    authState.hasTOTP = true

    await authState.signOutAfterFactorRemoved()

    expect(fx.playSignOut).not.toHaveBeenCalled()
    expect(logout).not.toHaveBeenCalled()
    expect(pageReload.now).toHaveBeenCalledTimes(1)
    expect(authState.justSignedOut).toBe(true)
  })
})
