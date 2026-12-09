// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445: Settings re-reads the people every minute, so a read can be out
// while something else changes the list. An older answer never replaces it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonResponse } from './testing/fixtures'
import { stubAuthServer } from './testing/authServer'
import { usersState } from './users.svelte'

const row = (over = {}) => ({ id: 'u2', username: 'anna', role: 'user', createdAt: '2026-08-01T00:00:00Z', hasLocalPassword: true, sso: false, ...over })
const LOCKED = row({ lockedUntil: '2026-09-24T14:46:00Z' })

beforeEach(() => usersState.reset())
afterEach(() => vi.unstubAllGlobals())

describe('a read of the people still out', () => {
  // The first read is held back until `late` is called.
  function slowFirstRead(routes: Parameters<typeof stubAuthServer>[0] = {}) {
    let late!: () => void
    const first = new Promise<Response>((resolve) => (late = () => resolve(jsonResponse([LOCKED]))))
    stubAuthServer({ 'GET /api/auth/users': [() => first, () => jsonResponse([row()])], ...routes })
    const poll = usersState.refresh()
    return async () => {
      late()
      await poll
    }
  }

  it('does not bring back a lockout that was lifted', async () => {
    const late = slowFirstRead()
    expect(await usersState.unlock('u2', 'hunter2')).toBeNull()
    await late()
    expect(usersState.list).toEqual([row()])
  })

  it('does not bring back a person who was removed', async () => {
    const late = slowFirstRead()
    expect(await usersState.remove('u2', 'hunter2')).toBeNull()
    await late()
    expect(usersState.list).toEqual([])
  })

  it('does not fill the list after a sign-out', async () => {
    const late = slowFirstRead()
    usersState.reset()
    await late()
    expect(usersState.list).toEqual([])
  })
})
