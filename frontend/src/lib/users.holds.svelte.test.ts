// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445, #1446: usersState.unlock and usersState.allowNextSignIn read the
// list again once the server has done it, and only then.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonResponse } from './testing/fixtures'
import { problem, stubAuthServer } from './testing/authServer'
import { usersState } from './users.svelte'

const row = { id: 'u2', username: 'anna', role: 'user', createdAt: '2026-08-01T00:00:00Z', hasLocalPassword: true, sso: false }
const ALLOWED = { username: 'anna', allowedUntil: '2026-09-24T14:47:00Z' }

beforeEach(() => usersState.reset())
afterEach(() => vi.unstubAllGlobals())

describe.each([
  {
    name: 'unlock',
    route: 'POST /api/auth/users/u2/unlock',
    call: () => usersState.unlock('u2', 'hunter2'),
    answer: { username: 'anna', wasDisabled: false, wasLockedOut: true },
    want: null,
  },
  {
    name: 'allowNextSignIn',
    route: 'POST /api/auth/users/u2/allow-sign-in',
    call: () => usersState.allowNextSignIn('u2', 'hunter2'),
    answer: ALLOWED,
    want: ALLOWED,
  },
])('usersState.$name', ({ route, call, answer, want }) => {
  it('sends the password, then reads the list again', async () => {
    const server = stubAuthServer({ [route]: [() => jsonResponse(answer)], 'GET /api/auth/users': [() => jsonResponse([row])] })
    expect(await call()).toEqual(want)
    expect(server.sent.map((s) => `${s.method} ${s.url}`)).toEqual([route, 'GET /api/auth/users'])
    expect(server.sent[0].body).toBe('{"password":"hunter2"}')
    expect(usersState.list.map((u) => u.username)).toEqual(['anna'])
  })

  it('hands a refusal back and reads nothing', async () => {
    const server = stubAuthServer({ [route]: [() => problem(429, 'rate-limited', 'too many attempts, try again later')] })
    expect(await call()).toBe('too many attempts, try again later')
    expect(server.to('GET', '/api/auth/users')).toHaveLength(0)
  })
})
