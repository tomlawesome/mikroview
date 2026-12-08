// SPDX-License-Identifier: AGPL-3.0-only
// #1520: /api/upgrade goes through api.ts's fetch, so a forced-auth-gate
// 403 reaches the gate screen path (onForcedAuthGate) instead of being
// dropped silently.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onForcedAuthGate } from './api'
import { upgradeState } from './upgrade.svelte'
import { configProblemsState } from './configProblems.svelte'

afterEach(() => vi.unstubAllGlobals())

function stub() {
  const f = vi.fn(async (url: string) => {
    if (url === '/api/auth/session') {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ authenticated: true }) }
    }
    return {
      ok: false,
      status: 403,
      headers: new Headers({ 'X-Auth-Gate': 'must-change-password' }),
      json: async () => ({}),
      text: async () => '',
    }
  })
  vi.stubGlobal('fetch', f)
  return f
}

describe('forced-auth-gate 403 on previously raw-fetch routes (#1520)', () => {
  it.each([
    ['/api/upgrade', () => (upgradeState.reset(), upgradeState.ensureLoaded())],
    ['/api/upgrade/acknowledge', () => upgradeState.acknowledge()],
    ['/api/config/problems', () => (configProblemsState.reset(), configProblemsState.ensureLoaded())],
  ])('%s reaches the gate handler', async (_route, call) => {
    const handler = vi.fn()
    onForcedAuthGate(handler)
    const f = stub()
    await call()
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    expect(handler.mock.calls[0][0]).toBe('must-change-password')
    expect(f).toHaveBeenCalledWith('/api/auth/session')
  })
})
