// SPDX-License-Identifier: AGPL-3.0-only
//
// PROP-P4-S1: a 401 is swallowed only while the stale-version banner is
// showing for an upgrade the session predates (the server still runs a
// different build from this bundle). Any other 401 -- one where healthz
// reports this bundle's own build -- reaches the normal sign-out handling
// even though a banner is up.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { authState, onUnauthorizedClaim } from './auth.svelte'
import * as authModule from './auth.svelte'
import { freshnessState } from './freshness.svelte'

function serveHealthz(version: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        status: 'ok',
        time: '2026-09-30T00:00:00Z',
        uptime: '1h',
        uptimeSeconds: 3600,
        version,
        geoip: false,
        geoSource: null,
      }),
    }),
  )
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(authModule.pageReload, 'now').mockImplementation(() => {})
  sessionStorage.clear()
  const f = freshnessState as unknown as { banner: boolean; erroredCheckSpent: boolean; inflight: unknown }
  f.banner = true
  f.erroredCheckSpent = false
  f.inflight = null
  freshnessState.setRegistration(undefined)
  onUnauthorizedClaim(() => freshnessState.claimUnauthorized())
  authState.state = 'authenticated'
  authState.username = 'alex'
})

afterEach(() => {
  onUnauthorizedClaim(null)
  authState.state = 'unauthenticated'
  authState.username = ''
  ;(freshnessState as unknown as { banner: boolean }).banner = false
})

describe('a 401 while the stale-version banner is up (PROP-P4-S1)', () => {
  it('is still swallowed when the server runs a different build from this bundle', async () => {
    serveHealthz('v0.6.1')

    authState.handleUnauthorized()
    await settle()

    expect(authState.state).toBe('authenticated')
    expect(authState.username).toBe('alex')
    expect(authModule.pageReload.now).not.toHaveBeenCalled()
  })

  it('reaches the normal sign-out when healthz reports this bundle\'s own build', async () => {
    serveHealthz('dev:local')

    authState.handleUnauthorized()
    await settle()

    expect(authState.state).toBe('unauthenticated')
    expect(authState.username).toBe('')
    expect(authModule.pageReload.now).toHaveBeenCalledOnce()
  })

  it('reaches the normal sign-out when healthz fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))

    authState.handleUnauthorized()
    await settle()

    expect(authState.state).toBe('unauthenticated')
    expect(authModule.pageReload.now).toHaveBeenCalledOnce()
  })

  it('reaches the normal sign-out when healthz takes more than 5 seconds', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))

      authState.handleUnauthorized()
      await vi.advanceTimersByTimeAsync(5100)

      expect(authState.state).toBe('unauthenticated')
      expect(authModule.pageReload.now).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})
