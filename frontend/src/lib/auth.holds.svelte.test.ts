// SPDX-License-Identifier: AGPL-3.0-only
//
// #1446: what a held sign-in leaves in authState, and the two codes the SSO
// callback puts in the address bar. The screens are in
// components/AuthLogin.holds.svelte.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonResponse } from './testing/fixtures'
import { problem, stubAuthServer } from './testing/authServer'
import { authState } from './auth.svelte'

const LOGIN = 'POST /api/auth/login'
const FACTOR = 'POST /api/auth/login/factor'
const SESSION = 'GET /api/auth/session'
const refused = () => problem(403, 'sign-in-refused', 'sign-in refused')
const signedIn = () => jsonResponse({ setupRequired: false, authenticated: true, username: 'mia', role: 'viewer', ssoAvailable: false })

beforeEach(() => {
  authState.state = 'unauthenticated'
  authState.held = ''
  authState.prove = null
  authState.ssoError = null
  authState.signInTimedOut = false
  authState.pendingSecondFactor = []
  authState.pendingPasskeyOrigin = undefined
})
afterEach(() => {
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

describe('a hold from a password sign-in', () => {
  it('at the password: held, still at the door, no session asked for', async () => {
    const server = stubAuthServer({ [LOGIN]: [refused] })
    await authState.login('mia', 'hunter2')
    expect(authState.held).toBe('password')
    expect(authState.state).toBe('unauthenticated')
    expect(server.to('GET', '/api/auth/session')).toHaveLength(0)
  })

  it('at the code: back at the password form, held', async () => {
    authState.state = 'pending-factor'
    authState.pendingSecondFactor = ['totp']
    stubAuthServer({ [FACTOR]: [refused] })
    await authState.submitFactor('123456')
    expect(authState.held).toBe('password')
    expect(authState.state).toBe('unauthenticated')
    expect(authState.signInTimedOut).toBe(false)
  })

  it('goes when the next sign-in reaches the code step', async () => {
    authState.held = 'password'
    stubAuthServer({ [LOGIN]: [() => jsonResponse({ secondFactor: ['totp'] })] })
    await authState.login('mia', 'hunter2')
    expect(authState.state).toBe('pending-factor')
    expect(authState.held).toBe('')
  })

  it('goes when the next sign-in succeeds', async () => {
    authState.held = 'sso'
    stubAuthServer({ [LOGIN]: [() => jsonResponse({ username: 'mia', role: 'viewer' })], [SESSION]: [signedIn] })
    await authState.login('mia', 'hunter2')
    expect(authState.state).toBe('authenticated')
    expect(authState.held).toBe('')
  })

  it('stays after a wrong password, which is an ordinary refusal', async () => {
    authState.held = 'password'
    stubAuthServer({ [LOGIN]: [() => problem(401, 'invalid-credentials', 'invalid username or password')] })
    expect(await authState.login('mia', 'wrong')).toBe('invalid username or password')
    expect(authState.held).toBe('password')
  })
})

describe('a passkey proof owed after the code', () => {
  it('waits at pending-prove with the address the passkeys work at', async () => {
    authState.state = 'pending-factor'
    authState.pendingSecondFactor = ['totp']
    const server = stubAuthServer({ [FACTOR]: [() => jsonResponse({ prove: 'passkey', passkeyOrigin: 'https://mikroview.example' })] })
    await authState.submitFactor('123456')
    expect(authState.state).toBe('pending-prove')
    expect(authState.prove).toEqual({ via: 'password', origin: 'https://mikroview.example' })
    expect(authState.held).toBe('')
    // Nothing starts by itself.
    expect(server.sent.map((s) => s.url)).toEqual(['/api/auth/login/factor'])
  })
})

describe('what the SSO callback puts in the address bar', () => {
  it('ssoError=refused is a hold, not an error, and only it is removed', () => {
    history.replaceState(null, '', '/?ssoError=refused&action=drop')
    authState.consumeSSOErrorFromURL()
    expect(authState.held).toBe('sso')
    expect(authState.ssoError).toBeNull()
    expect(location.search).toBe('?action=drop')
  })

  it('prove=1 waits for the passkey, and only it is removed', () => {
    history.replaceState(null, '', '/?prove=1&action=drop')
    authState.consumeProveFromURL()
    expect(authState.prove?.via).toBe('sso')
    expect(authState.prove?.origin).toBeUndefined()
    expect(location.search).toBe('?action=drop')
  })

  it('no prove in the address leaves everything alone', () => {
    history.replaceState(null, '', '/?action=drop')
    authState.consumeProveFromURL()
    expect(authState.prove).toBeNull()
    expect(authState.state).toBe('unauthenticated')
    expect(location.search).toBe('?action=drop')
  })

  it.each([
    ['not_permitted', 'Your account signed in successfully but is not permitted to use this MikroView. Contact whoever administers it.'],
    ['link_identity_taken', "That SSO identity is already connected to a different account, so it can't be connected to this one. Nothing was changed."],
    ['link_session_changed', 'Your sign-in ended or changed before SSO came back. Sign in again and check whether SSO is connected before you retry.'],
    ['link_failed', 'Connecting SSO to your account failed. Nothing was changed.'],
    ['anything_else', 'SSO sign-in failed — try again, or sign in with your password below.'],
  ])('ssoError=%s keeps its error line and is no hold', (code, line) => {
    history.replaceState(null, '', `/?ssoError=${code}`)
    authState.consumeSSOErrorFromURL()
    expect(authState.ssoError).toBe(line)
    expect(authState.held).toBe('')
    expect(location.search).toBe('')
  })
})
