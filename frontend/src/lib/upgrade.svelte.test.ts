// SPDX-License-Identifier: AGPL-3.0-only
//
// upgradeState.line's wording, direct: #1240's design ruling is read
// out of these two branches in UpgradeNotice.svelte's own test, but
// neither pins the fallback string against the rest of the file's rule
// (2026-09-18 audit, stage 5 finding 26a) -- that what to paste is named,
// never spelled out as a step number, because the walking order moved once
// already (#1284) and broke a "step 2" sentence just like this one. It is
// the whole block: no single step brings a router up to date.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SETUP_BLOCK, TITLES } from './setupsteps'
import { upgradeState, type Upgrade } from './upgrade.svelte'

function upgrade(over: Partial<Upgrade> = {}): Upgrade {
  return {
    previous: 'v0.4.0',
    current: 'v0.5.0',
    acknowledged: false,
    routers: { behind: 0, total: 0, reported: 0, staleLogging: 0 },
    ...over,
  }
}

beforeEach(() => {
  upgradeState.upgrade = null
})

describe('upgradeState.line', () => {
  it('names the setup block, not one step or a number, once routers are counted', () => {
    upgradeState.upgrade = upgrade({ routers: { behind: 2, total: 3, reported: 3, staleLogging: 0 } })
    expect(upgradeState.line).toContain(SETUP_BLOCK)
    expect(upgradeState.line).not.toContain(TITLES.ca)
    expect(upgradeState.line).not.toMatch(/step \d/)
  })

  // The fallback -- no routers declared to count yet -- is `ad6323fd`'s
  // bug a third time: this branch still names the step by number
  // instead of the block's name, as its sibling two lines above does.
  it('names the same block when there is nothing yet to count', () => {
    upgradeState.upgrade = upgrade()
    expect(upgradeState.line).toContain(SETUP_BLOCK)
    expect(upgradeState.line).not.toContain(TITLES.ca)
    expect(upgradeState.line).not.toMatch(/step \d/)
  })

  // #1846 (behaviour 1, 2): the line names the button that gives the
  // block, Re-enrol…, word for word; it never sends anyone to Run setup….
  it('reads exactly as ruled when 2 of 3 routers are behind', () => {
    upgradeState.upgrade = upgrade({
      previous: 'v0.10.0',
      routers: { behind: 2, total: 3, reported: 3, staleLogging: 0 },
    })
    expect(upgradeState.line).toBe(
      'upgraded from v0.10.0 · 2 of 3 routers still on the old setup · Re-enrol… on each gives the setup block to paste again',
    )
  })

  it('reads exactly as ruled when there is nothing to count', () => {
    upgradeState.upgrade = upgrade({
      previous: 'v0.10.0',
      routers: { behind: 0, total: 0, reported: 0, staleLogging: 0 },
    })
    expect(upgradeState.line).toBe(
      'upgraded from v0.10.0 · routers set up before it need the setup block pasted again · Re-enrol… on each gives it',
    )
  })

  it('keeps the stale-logging tail unchanged after the new words', () => {
    upgradeState.upgrade = upgrade({
      previous: 'v0.10.0',
      routers: { behind: 2, total: 3, reported: 3, staleLogging: 2 },
    })
    expect(upgradeState.line).toBe(
      'upgraded from v0.10.0 · 2 of 3 routers still on the old setup · Re-enrol… on each gives the setup block to paste again · 2 routers have an old logging setup · show the fix on its card',
    )
  })

  it('never says "open setup" or "Run setup", counted or not', () => {
    for (const routers of [
      { behind: 2, total: 3, reported: 3, staleLogging: 0 },
      { behind: 0, total: 0, reported: 0, staleLogging: 0 },
    ]) {
      upgradeState.upgrade = upgrade({ routers })
      expect(upgradeState.line).not.toContain('open setup')
      expect(upgradeState.line).not.toContain('Run setup')
    }
  })

  // #1373: named beside the crossing, singular and plural.
  it('names a router with an old logging setup, singular', () => {
    upgradeState.upgrade = upgrade({ routers: { behind: 0, total: 1, reported: 1, staleLogging: 1 } })
    expect(upgradeState.line).toContain('1 router has an old logging setup')
  })

  it('names routers with an old logging setup, plural', () => {
    upgradeState.upgrade = upgrade({ routers: { behind: 0, total: 3, reported: 3, staleLogging: 2 } })
    expect(upgradeState.line).toContain('2 routers have an old logging setup')
  })

  it('says nothing about logging leftovers when there are none', () => {
    upgradeState.upgrade = upgrade({ routers: { behind: 0, total: 1, reported: 1, staleLogging: 0 } })
    expect(upgradeState.line).not.toContain('logging setup')
  })
})

// #1846 decision 6: the top line re-reads itself. reload() fetches again
// and keeps the old answer when the fetch fails, so a wrong-but-true line
// is never replaced by nothing.
describe('upgradeState.reload', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    upgradeState.reset()
    upgradeState.upgrade = upgrade({ routers: { behind: 2, total: 3, reported: 3, staleLogging: 0 } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches /api/upgrade again and takes the new answer', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => upgrade({ routers: { behind: 1, total: 3, reported: 3, staleLogging: 0 } }),
    })
    await upgradeState.reload()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/upgrade')
    expect(upgradeState.upgrade?.routers.behind).toBe(1)
    expect(upgradeState.line).toContain('1 of 3 routers still on the old setup')
  })

  it('reloads every time it is asked, not once per process', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => upgrade() })
    await upgradeState.reload()
    await upgradeState.reload()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the old line when the re-read is rejected', async () => {
    const before = upgradeState.line
    fetchMock.mockRejectedValue(new Error('network down'))
    await upgradeState.reload()
    expect(upgradeState.line).toBe(before)
    expect(upgradeState.upgrade?.routers.behind).toBe(2)
  })

  it('keeps the old line when the server answers with an error', async () => {
    const before = upgradeState.line
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    await upgradeState.reload()
    expect(upgradeState.line).toBe(before)
  })

  it('keeps the old line while a slow re-read is still out, and when it then fails', async () => {
    const before = upgradeState.line
    let fail: (e: unknown) => void = () => {}
    fetchMock.mockReturnValue(new Promise((_, rej) => (fail = rej)))
    const pending = upgradeState.reload()
    expect(upgradeState.line).toBe(before)
    fail(new Error('timed out'))
    await pending
    expect(upgradeState.line).toBe(before)
  })

  // Answers that cross on the way back.
  const answer = (behind: number, over: Partial<Upgrade> = {}) => ({
    ok: true,
    json: async () => upgrade({ routers: { behind, total: 3, reported: 3, staleLogging: 0 }, ...over }),
  })
  function held() {
    const sent: { answer: (v: unknown) => void; fail: (e: unknown) => void }[] = []
    fetchMock.mockImplementation(() => new Promise((res, rej) => sent.push({ answer: res, fail: rej })))
    return sent
  }

  it('drops an older read that answers after a newer one', async () => {
    const sent = held()
    const older = upgradeState.reload()
    const newer = upgradeState.reload()
    sent[1].answer(answer(1))
    await newer
    sent[0].answer(answer(3))
    await older
    expect(upgradeState.upgrade?.routers.behind).toBe(1)
  })

  it('keeps the older answer when the newer read fails', async () => {
    const sent = held()
    const older = upgradeState.reload()
    const newer = upgradeState.reload()
    sent[0].answer(answer(1))
    await older
    sent[1].fail(new Error('network down'))
    await newer
    expect(upgradeState.upgrade?.routers.behind).toBe(1)
  })

  it('a read that was out when done was pressed does not bring the line back', async () => {
    const sent = held()
    const read = upgradeState.reload()
    const done = upgradeState.acknowledge()
    sent[1].answer(answer(2, { acknowledged: true }))
    await done
    expect(upgradeState.show).toBe(false)
    sent[0].answer(answer(2))
    await read
    expect(upgradeState.show).toBe(false)
  })
})
