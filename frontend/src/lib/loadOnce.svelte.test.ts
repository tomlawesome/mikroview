// SPDX-License-Identifier: AGPL-3.0-only
// #1520: ASSUMED API -- `loadOnce(load, opts?)` from './loadOnce.svelte'
// returns { ensureLoaded(): Promise<void>, reset(): void }. `load` is an
// async function; a rejection propagates to the caller of ensureLoaded.
// opts.cacheFailure (default false) makes a failure final until reset().
import { describe, expect, it, vi } from 'vitest'
import { loadOnce } from './loadOnce.svelte'

const swallow = (p: Promise<unknown>) => p.catch(() => {})

describe('loadOnce (#1520)', () => {
  it('loads once and caches success', async () => {
    const load = vi.fn().mockResolvedValue(undefined)
    const l = loadOnce(load)
    await l.ensureLoaded()
    await l.ensureLoaded()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('retries after a failure by default', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined)
    const l = loadOnce(load)
    await swallow(l.ensureLoaded())
    await l.ensureLoaded()
    expect(load).toHaveBeenCalledTimes(2)
    await l.ensureLoaded()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('with cacheFailure a failure is final', async () => {
    const load = vi.fn().mockRejectedValue(new Error('down'))
    const l = loadOnce(load, { cacheFailure: true })
    await swallow(l.ensureLoaded())
    await swallow(l.ensureLoaded())
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('concurrent callers share one in-flight load', async () => {
    let resolve!: () => void
    const load = vi.fn(() => new Promise<void>((r) => (resolve = r)))
    const l = loadOnce(load)
    const a = l.ensureLoaded()
    const b = l.ensureLoaded()
    resolve()
    await Promise.all([a, b])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reset() allows loading again, including after a cached failure', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined)
    const l = loadOnce(load, { cacheFailure: true })
    await swallow(l.ensureLoaded())
    l.reset()
    await l.ensureLoaded()
    expect(load).toHaveBeenCalledTimes(2)
    l.reset()
    await l.ensureLoaded()
    expect(load).toHaveBeenCalledTimes(3)
  })
})
