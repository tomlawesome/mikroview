// SPDX-License-Identifier: AGPL-3.0-only
// #1520: each one-shot store's documented failure behaviour, by name.
// Default (retry): version, persistence, geoip, seenValues, preferences.
// cacheFailure (silent and final): configProblems, upgrade.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { versionState } from './version.svelte'
import { persistenceState } from './persistence.svelte'
import { geoipState } from './geoip.svelte'
import { seenValuesState } from './seenValues.svelte'
import { configProblemsState } from './configProblems.svelte'
import { upgradeState } from './upgrade.svelte'
import { preferencesState } from './preferences.svelte'

const json = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
})

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const swallow = (p: Promise<unknown>) => p.catch(() => {})

type Store = { ensureLoaded(): Promise<unknown>; reset(): void }
const retrying: [string, Store, unknown][] = [
  ['version', versionState as Store, { version: 'abc', geoip: false }],
  ['persistence', persistenceState as Store, { backend: 'file' }],
  ['geoip', geoipState as Store, { version: 'abc', geoip: true }],
  ['seenValues', seenValuesState as Store, { proto: [{ value: 'tcp' }], interface: [{ value: 'ether1' }] }],
  ['preferences', preferencesState as unknown as Store, { userId: 'u', version: 1, prefs: { a: 1 } }],
]

describe.each(retrying)('%s store retries after a failed load (#1520)', (_name, store, ok) => {
  it('fetches again on the next ensureLoaded, and not again once loaded', async () => {
    store.reset()
    fetchMock.mockResolvedValueOnce(json({}, 500)).mockResolvedValue(json(ok))
    await swallow(store.ensureLoaded())
    const afterFail = fetchMock.mock.calls.length
    expect(afterFail).toBeGreaterThan(0)
    await swallow(store.ensureLoaded())
    const afterRetry = fetchMock.mock.calls.length
    expect(afterRetry).toBeGreaterThan(afterFail)
    await swallow(store.ensureLoaded())
    expect(fetchMock.mock.calls.length).toBe(afterRetry)
  })

  it('has a reset() that allows loading again', async () => {
    store.reset()
    fetchMock.mockResolvedValue(json(ok))
    await swallow(store.ensureLoaded())
    const n = fetchMock.mock.calls.length
    store.reset()
    await swallow(store.ensureLoaded())
    expect(fetchMock.mock.calls.length).toBeGreaterThan(n)
  })
})

const final: [string, Store, unknown][] = [
  ['configProblems', configProblemsState as Store, { problems: [] }],
  ['upgrade', upgradeState as Store, { previous: '', current: 'x', acknowledged: false, routers: { behind: 0, total: 0, reported: 0, staleLogging: 0 } }],
]

describe.each(final)('%s store caches a failed load silently (#1520)', (_name, store, ok) => {
  it('does not throw and does not fetch again until reset()', async () => {
    store.reset()
    fetchMock.mockResolvedValueOnce(json({}, 500)).mockResolvedValue(json(ok))
    await expect(store.ensureLoaded()).resolves.not.toThrow()
    const n = fetchMock.mock.calls.length
    expect(n).toBe(1)
    await store.ensureLoaded()
    expect(fetchMock.mock.calls.length).toBe(n)
    store.reset()
    await store.ensureLoaded()
    expect(fetchMock.mock.calls.length).toBe(n + 1)
  })

  it('swallows a network rejection', async () => {
    store.reset()
    fetchMock.mockRejectedValue(new Error('offline'))
    await expect(store.ensureLoaded()).resolves.not.toThrow()
  })
})
