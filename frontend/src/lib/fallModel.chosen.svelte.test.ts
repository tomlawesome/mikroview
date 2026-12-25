// SPDX-License-Identifier: AGPL-3.0-only
//
// #1825: with a line chosen, its port stays among its boundary's shown ports. Written from the issue's "What it must do"
// (points 1-5) alone, on the real model with a stubbed API and fake timers.
//
// Expected until the fix lands: `chosen` is not yet in FallModelOptions, so these do not type-check; the model ignores
// it at run time, so the tests for the new behaviour fail with the chosen port missing from the band's carriers.
//
// Seeding: one boundary, 27 ports. Port 443 (the chosen line's) has one event, older than the one event of each of the
// 26 other ports, and comes last in the feed, so it ranks last at every refresh: 8 others always fill the places.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import type { ClientEvent } from './types'

const feed = vi.hoisted(() => ({ events: [] as Array<{ time: string }> }))
vi.mock('./api', async (orig) => ({
  ...(await orig<object>()),
  fetchDevices: vi.fn(async () => [{ id: 'r1' }]),
  fetchRouterRules: vi.fn(async () => ({
    available: true,
    rules: [{ ordinal: 0, chain: 'forward', action: 'drop', log: true, inInterface: 'ether1', outInterface: 'bridge1' }],
  })),
  fetchRouterNat: vi.fn(async () => ({ available: false, rules: [] })),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  fetchEventsWindow: vi.fn(async ({ since }: { since: string }) => ({
    events: feed.events.filter((e) => +new Date(e.time) >= +new Date(since) && +new Date(e.time) <= Date.now()),
    hasMore: false,
  })),
}))

import { createFallModel, UNMATCHED_KEY } from './fallModel.svelte'
import { clientEvent } from './testing/fixtures'

const N = Date.UTC(2026, 11, 14, 12, 0, 0)
let nextId = 1
// a line on the boundary (or, with chain 'input', in the lane no boundary matches), `ageMs` old at the first refresh
const ev = (port: number, ageMs: number, chain = 'forward'): ClientEvent =>
  clientEvent({
    id: nextId++,
    time: new Date(N - ageMs).toISOString(),
    deviceId: 'r1',
    chain,
    inInterface: 'ether1',
    outInterface: 'bridge1',
    action: 'drop',
    srcIp: '203.0.113.9',
    srcPort: 5000,
    dstPort: port,
    raw: '',
  })
const OTHERS = Array.from({ length: 26 }, (_, i) => 1000 + i)
const FIRST_SEVEN = OTHERS.slice(0, 7)
// 26 newer ports (one event each, in one slice), then the chosen port's older one
const crowd = (chain = 'forward') => ({
  chosen: ev(443, 16_000, chain),
  list: [] as ClientEvent[],
  others: OTHERS.map((p) => ev(p, 14_000, chain)),
})
function seed(chain = 'forward') {
  const c = crowd(chain)
  c.list = [...c.others, c.chosen]
  feed.events = c.list
  return c
}

let chosenLine = $state.raw<ClientEvent | null>(null)
let stop = () => {}
function start(opts: { withChosen: boolean } = { withChosen: true }) {
  let model!: ReturnType<typeof createFallModel>
  stop = $effect.root(() => {
    model = createFallModel({ capacity: () => 8, ...(opts.withChosen ? { chosen: () => chosenLine } : {}) } as never)
  })
  return model
}
const band = (m: ReturnType<typeof createFallModel>, key = 'forward|ether1|bridge1') => {
  flushSync()
  return m.allBands.find((b) => b.key === key || (key === UNMATCHED_KEY && b.key === UNMATCHED_KEY))!
}
const ports = (b: { carriers: Array<{ port: number }> }) => b.carriers.map((c) => c.port)
/** the model after its first refresh, and then after each of `more` further ones 5 s apart */
async function refreshes(m: ReturnType<typeof createFallModel>, more: number, each: (k: number) => void) {
  await vi.advanceTimersByTimeAsync(50)
  each(0)
  for (let k = 1; k <= more; k++) {
    await vi.advanceTimersByTimeAsync(5000)
    each(k)
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: N })
  nextId = 1
  chosenLine = null
})
afterEach(() => {
  stop()
  stop = () => {}
  vi.useRealTimers()
})

describe('#1825 the chosen line keeps its port shown (point 1)', () => {
  it('without the line chosen, the setup does crowd the port out (the premise)', async () => {
    seed()
    const m = start()
    await refreshes(m, 3, () => expect(ports(band(m))).not.toContain(443))
  })

  it('with it chosen, its port is shown on every refresh', async () => {
    const c = seed()
    chosenLine = c.chosen
    const m = start()
    const seen: number[][] = []
    await refreshes(m, 6, () => seen.push(ports(band(m))))
    expect(seen.length).toBe(7)
    for (const p of seen) expect(p).toContain(443)
  })

  it('the chosen port is shown whichever slice the edge between the ports falls in', async () => {
    const c = seed()
    chosenLine = c.chosen
    const m = start()
    // the ages 16 s and 14 s cross a 15 s edge on the first refresh and then stay apart or together by turns
    await refreshes(m, 4, () => expect(ports(band(m))).toContain(443))
  })
})

describe('#1825 never more than 8; the chosen port takes the last place (point 2)', () => {
  it('shows exactly 8, the 7 best of the ordinary order and then the chosen port', async () => {
    const c = seed()
    chosenLine = c.chosen
    const m = start()
    await refreshes(m, 2, () => {
      const b = band(m)
      expect(b.carriers.length).toBe(8)
      expect(ports(b)).toEqual([...FIRST_SEVEN, 443])
    })
  })

  it('counts the quieter ports as the total minus those shown', async () => {
    const c = seed()
    chosenLine = c.chosen
    const m = start()
    await refreshes(m, 2, () => expect(band(m).quieterCount).toBe(27 - 8))
  })

  it('a chosen port that already ranks in the first 8 changes neither the order nor the content', async () => {
    const c = seed()
    const plain = start({ withChosen: false })
    await vi.advanceTimersByTimeAsync(50)
    const before = JSON.parse(JSON.stringify(band(plain)))
    stop()
    chosenLine = c.others[2] // port 1002 ranks third
    const m = start()
    await vi.advanceTimersByTimeAsync(50)
    const after = JSON.parse(JSON.stringify(band(m)))
    expect(ports(after)).toEqual(OTHERS.slice(0, 8))
    expect(after).toEqual(before)
  })
})

describe('#1825 with no line chosen, nothing changes (point 3)', () => {
  it('the first 8 in the ordinary order, 19 quieter, with the option absent, null, or unused', async () => {
    seed()
    const plain = start({ withChosen: false })
    await vi.advanceTimersByTimeAsync(50)
    const a = JSON.parse(JSON.stringify(band(plain)))
    stop()
    const asked = start() // option given, chosenLine null
    await vi.advanceTimersByTimeAsync(50)
    const b = JSON.parse(JSON.stringify(band(asked)))
    expect(ports(a)).toEqual(OTHERS.slice(0, 8))
    expect(a.quieterCount).toBe(19)
    expect(b).toEqual(a)
  })
})

describe('#1825 the lane of events no boundary matches (point 4)', () => {
  it('shows the chosen port there too, at most 8, quieter = total - shown', async () => {
    const c = seed('input')
    chosenLine = c.chosen
    const m = start()
    await refreshes(m, 3, () => {
      const b = band(m, UNMATCHED_KEY)
      expect(b.carriers.length).toBe(8)
      expect(ports(b)).toEqual([...FIRST_SEVEN, 443])
      expect(b.quieterCount).toBe(27 - 8)
    })
  })

  it('without a chosen line the lane shows the first 8 as before', async () => {
    seed('input')
    const m = start()
    await vi.advanceTimersByTimeAsync(50)
    expect(ports(band(m, UNMATCHED_KEY))).toEqual(OTHERS.slice(0, 8))
  })
})

describe('#1825 once the event leaves the window, its port has no special place (point 5)', () => {
  it('shown while the event is in the window, crowded out by the others after it has left', async () => {
    // the chosen line is 890 s old and falls out of the 15 min window after the 3rd refresh;
    // a second, unchosen line on the same port stays 870 s old, so the port is still in the window, ranking last
    const chosen = ev(443, 890_000)
    const sibling = ev(443, 870_000)
    feed.events = [...OTHERS.map((p) => ev(p, 14_000)), chosen, sibling]
    chosenLine = chosen
    const m = start()
    await vi.advanceTimersByTimeAsync(50)
    expect(ports(band(m))).toContain(443) // age 890 s
    await vi.advanceTimersByTimeAsync(5000)
    expect(ports(band(m))).toContain(443) // 895 s
    await vi.advanceTimersByTimeAsync(5000)
    expect(ports(band(m))).toContain(443) // 900 s, the edge still holds it
    await vi.advanceTimersByTimeAsync(5000) // 905 s: gone
    expect(m.windowEvents.some((e) => e.id === chosen.id)).toBe(false)
    expect(m.windowEvents.some((e) => e.id === sibling.id)).toBe(true)
    expect(ports(band(m))).toEqual(OTHERS.slice(0, 8))
    expect(band(m).quieterCount).toBe(27 - 8)
  })
})

describe('#1825 a change of the chosen line takes effect at once', () => {
  it('choosing another line, then closing it, changes the shown ports without a refresh', async () => {
    const c = seed()
    chosenLine = c.chosen
    const m = start()
    await vi.advanceTimersByTimeAsync(50)
    expect(ports(band(m))).toContain(443)
    const other = c.others[20] // port 1020, not shown by default
    chosenLine = other
    expect(ports(band(m))).toContain(1020)
    expect(ports(band(m))).not.toContain(443)
    expect(band(m).carriers.length).toBe(8)
    chosenLine = null
    expect(ports(band(m))).toEqual(OTHERS.slice(0, 8))
    expect(band(m).quieterCount).toBe(19)
  })
})
