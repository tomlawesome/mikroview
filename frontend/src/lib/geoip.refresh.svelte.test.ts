// SPDX-License-Identifier: AGPL-3.0-only
//
// A4-F8: the GeoIP state is fetched once and cached, so the settings panel
// showed a stale answer for the rest of the session. refresh() asks the
// server again (the panel calls it when it opens); ensureLoaded() still
// makes only the one request.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { geoipState } from './geoip.svelte'

const healthz = (geoip: boolean, geoSource: string | null) => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => ({ status: 'ok', version: 'abc', geoip, geoSource }),
})

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  geoipState.reset()
})

afterEach(() => vi.unstubAllGlobals())

describe('geoipState.refresh (A4-F8)', () => {
  it('fetches again after the state was cached, and takes the new answer', async () => {
    fetchMock.mockResolvedValueOnce(healthz(false, null)).mockResolvedValue(healthz(true, 'dbip'))
    await geoipState.ensureLoaded()
    expect(geoipState.enabled).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await geoipState.refresh()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(geoipState.enabled).toBe(true)
    expect(geoipState.source).toBe('dbip')
  })

  it('leaves ensureLoaded at one request however often it is asked', async () => {
    fetchMock.mockResolvedValue(healthz(true, 'dbip'))
    await geoipState.ensureLoaded()
    await geoipState.ensureLoaded()
    await Promise.all([geoipState.ensureLoaded(), geoipState.ensureLoaded()])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not make a later ensureLoaded fetch again after a refresh', async () => {
    fetchMock.mockResolvedValue(healthz(true, 'dbip'))
    await geoipState.ensureLoaded()
    await geoipState.refresh()
    const n = fetchMock.mock.calls.length
    await geoipState.ensureLoaded()
    expect(fetchMock).toHaveBeenCalledTimes(n)
  })

  it('keeps the newer answer when an older load finishes last', async () => {
    let releaseOld!: () => void
    const old = new Promise<void>((r) => (releaseOld = r))
    fetchMock
      .mockImplementationOnce(async () => {
        await old
        return healthz(false, null)
      })
      .mockResolvedValue(healthz(true, 'dbip'))
    const first = geoipState.ensureLoaded()
    const second = geoipState.refresh()
    await second
    releaseOld()
    await first.catch(() => {})
    await new Promise((r) => setTimeout(r, 0))

    expect(geoipState.enabled).toBe(true)
    expect(geoipState.source).toBe('dbip')
  })
})
