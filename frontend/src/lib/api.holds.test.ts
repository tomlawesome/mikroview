// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445, #1446: the wire half of unlocking an account, allowing a held
// sign-in, and the answers a held sign-in gets at the door.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonResponse } from './testing/fixtures'
import { problem, stubAuthServer } from './testing/authServer'
import {
  allowNextSignIn,
  beginPasskeyProve,
  ESCAPE_EXPIRED,
  INCORRECT_PASSWORD,
  login,
  PENDING_LOGIN_EXPIRED,
  SIGN_IN_HELD,
  submitEscapeCode,
  submitLoginFactor,
  submitPasskeyProve,
  unlockUser,
} from './api'

afterEach(() => vi.unstubAllGlobals())

const UNLOCK = 'POST /api/auth/users/u%2F2/unlock'
const ALLOW = 'POST /api/auth/users/u%2F2/allow-sign-in'
const ALLOWED = { username: 'mia', allowedUntil: '2026-09-24T14:47:00Z' }

describe('unlockUser and allowNextSignIn', () => {
  it('unlockUser posts the password to the account and answers null', async () => {
    const server = stubAuthServer({ [UNLOCK]: [() => jsonResponse({ username: 'anna', wasDisabled: false, wasLockedOut: true })] })
    expect(await unlockUser('u/2', 'hunter2')).toBeNull()
    expect(server.sent).toEqual([{ method: 'POST', url: '/api/auth/users/u%2F2/unlock', body: '{"password":"hunter2"}' }])
  })

  it('allowNextSignIn posts the password to the account and answers until when', async () => {
    const server = stubAuthServer({ [ALLOW]: [() => jsonResponse(ALLOWED)] })
    expect(await allowNextSignIn('u/2', 'hunter2')).toEqual({ username: 'mia', allowedUntil: '2026-09-24T14:47:00Z' })
    expect(server.sent).toEqual([{ method: 'POST', url: '/api/auth/users/u%2F2/allow-sign-in', body: '{"password":"hunter2"}' }])
  })

  describe.each([
    ['unlockUser', UNLOCK, unlockUser],
    ['allowNextSignIn', ALLOW, allowNextSignIn],
  ] as const)('%s refused', (_, route, call) => {
    it('a wrong password is INCORRECT_PASSWORD', async () => {
      stubAuthServer({ [route]: [() => problem(401, 'invalid-credentials', 'those words may change')] })
      expect(await call('u/2', 'wrong')).toBe(INCORRECT_PASSWORD)
    })

    it.each([
      [429, 'rate-limited', 'too many attempts, try again later'],
      [409, 'conflict', 'this account has no local password'],
      [404, 'not-found', 'no such account'],
    ])('a %i gives the server’s words', async (status, cls, detail) => {
      stubAuthServer({ [route]: [() => problem(status, cls, detail)] })
      expect(await call('u/2', 'hunter2')).toBe(detail)
    })

    it('any other 401 is the session being gone, and is thrown', async () => {
      stubAuthServer({ [route]: [() => problem(401, 'unauthenticated', 'sign in first')] })
      await expect(call('u/2', 'hunter2')).rejects.toMatchObject({ status: 401 })
    })
  })
})

describe('a held sign-in', () => {
  it.each([
    ['login', 'POST /api/auth/login', () => login('mia', 'hunter2')],
    ['submitLoginFactor', 'POST /api/auth/login/factor', () => submitLoginFactor('123456')],
  ] as const)('%s answers SIGN_IN_HELD by the problem type', async (_, route, call) => {
    stubAuthServer({ [route]: [() => problem(403, 'sign-in-refused', 'those words may change')] })
    expect(await call()).toBe(SIGN_IN_HELD)
  })

  it.each([
    ['login', 'POST /api/auth/login', () => login('mia', 'hunter2')],
    ['submitLoginFactor', 'POST /api/auth/login/factor', () => submitLoginFactor('123456')],
  ] as const)('%s leaves any other 403 as the server’s words', async (_, route, call) => {
    stubAuthServer({ [route]: [() => problem(403, 'forbidden', 'not from here')] })
    expect(await call()).toBe('not from here')
  })

  it('submitLoginFactor hands on a passkey proof that is owed', async () => {
    stubAuthServer({
      'POST /api/auth/login/factor': [() => jsonResponse({ prove: 'passkey', passkeyOrigin: 'https://mikroview.example' })],
    })
    expect(await submitLoginFactor('123456')).toEqual({ prove: 'passkey', passkeyOrigin: 'https://mikroview.example' })
  })

  it('submitLoginFactor still answers null for a finished sign-in, with or without a body', async () => {
    stubAuthServer({
      'POST /api/auth/login/factor': [() => jsonResponse({ username: 'mia', role: 'viewer' }), () => new Response(null, { status: 200 })],
    })
    expect(await submitLoginFactor('123456')).toBeNull()
    expect(await submitLoginFactor('123456')).toBeNull()
  })
})

describe('submitEscapeCode', () => {
  const ESCAPE = 'POST /api/auth/login/escape'

  it('sends the code as typed and nothing else', async () => {
    const server = stubAuthServer({ [ESCAPE]: [() => jsonResponse({ username: 'alex', role: 'admin' })] })
    expect(await submitEscapeCode(' ABCD-efgh-jkmn-pqrs')).toBeNull()
    expect(server.sent).toEqual([
      { method: 'POST', url: '/api/auth/login/escape', body: '{"code":" ABCD-efgh-jkmn-pqrs"}' },
    ])
  })

  it('tells a code that ran out from a wrong one', async () => {
    stubAuthServer({
      [ESCAPE]: [
        () => problem(401, 'step-expired', 'sign in again'),
        () => problem(401, 'invalid-credentials', 'invalid escape code'),
        () => problem(429, 'rate-limited', 'too many attempts, try again later'),
      ],
    })
    expect(await submitEscapeCode('abcd')).toBe(ESCAPE_EXPIRED)
    expect(await submitEscapeCode('abcd')).toBe('invalid escape code')
    expect(await submitEscapeCode('abcd')).toBe('too many attempts, try again later')
  })

  it('uses values nothing else answers with', () => {
    expect(new Set([SIGN_IN_HELD, ESCAPE_EXPIRED, PENDING_LOGIN_EXPIRED, INCORRECT_PASSWORD, 'invalid escape code']).size).toBe(5)
    expect(SIGN_IN_HELD).toBeTruthy()
    expect(ESCAPE_EXPIRED).toBeTruthy()
  })
})

describe('proving with a passkey', () => {
  it('begin asks for the prompt and sends nothing in it', async () => {
    const server = stubAuthServer({ 'POST /api/auth/login/prove/begin': [() => jsonResponse({ publicKey: { challenge: 'abc' } })] })
    expect(await beginPasskeyProve()).toEqual({ publicKey: { challenge: 'abc' } })
    expect(server.sent).toHaveLength(1)
    expect(JSON.parse(server.sent[0].body ?? '{}')).toEqual({})
  })

  it('submit sends the assertion and answers null', async () => {
    const server = stubAuthServer({ 'POST /api/auth/login/prove': [() => jsonResponse({ username: 'mia', role: 'viewer' })] })
    expect(await submitPasskeyProve({ id: 'cred-1' })).toBeNull()
    expect(server.sent).toEqual([{ method: 'POST', url: '/api/auth/login/prove', body: '{"assertion":{"id":"cred-1"}}' }])
  })

  it('both give the server’s words for an ordinary refusal', async () => {
    stubAuthServer({
      'POST /api/auth/login/prove/begin': [() => problem(409, 'conflict', 'passkeys are off')],
      'POST /api/auth/login/prove': [() => problem(429, 'rate-limited', 'too many attempts, try again later')],
    })
    expect(await beginPasskeyProve()).toBe('passkeys are off')
    expect(await submitPasskeyProve({ id: 'cred-1' })).toBe('too many attempts, try again later')
  })
})
