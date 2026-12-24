// SPDX-License-Identifier: AGPL-3.0-only
//
// #1825, the component's half: Fall.svelte hands the line a rig has chosen to its model, so the chosen line's port stays
// among the band's carriers the rig is given. Seeded as the model's tests are: 27 ports on one boundary, the chosen
// line's port older than 26 others. The rig is the probe rig, which keeps the props it is given.
// Expected until the fix lands: the chosen port is missing from the band's carriers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import type { ClientEvent } from '../lib/types'

vi.mock('../lib/api', () => ({
  fetchAuthSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(async () => null),
  register: vi.fn(),
  fetchDevices: vi.fn(async () => []),
  fetchRouterRules: vi.fn(async () => ({ available: false, rules: [] })),
  fetchRouterNat: vi.fn(async () => ({ available: false, rules: [] })),
  fetchEventsWindow: vi.fn(async () => ({ events: [], hasMore: false })),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  fetchHealthz: vi.fn(() => new Promise(() => {})),
}))
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

import { fetchEventsWindow } from '../lib/api'
import { fallState, type FallBoundary } from '../lib/fall.svelte'
import { flagsState } from '../lib/flags.svelte'
import { appState } from '../lib/state.svelte'
import { clientEvent } from '../lib/testing/fixtures'
import RigProbe from '../lib/testing/RigProbe.svelte'
import { rigProbe } from '../lib/testing/rigProbe'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'

const { default: Fall } = await import('./Fall.svelte')

const boundary: FallBoundary = {
  key: 'forward|iot|bridge1',
  chain: 'forward',
  inInterface: 'iot',
  outInterface: 'bridge1',
  srcAddressList: 'iot',
  slugs: [],
  label: 'iot → bridge1',
  coverage: 'observed',
  epithet: '',
}
let nextId = 1
const ev = (dstPort: number, agoMs: number): ClientEvent =>
  clientEvent({
    id: nextId++,
    time: new Date(Date.now() - agoMs).toISOString(),
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    srcIp: '203.0.113.10',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'forward',
    inInterface: 'iot',
    outInterface: 'bridge1',
    dstPort,
    raw: '',
    receivedAt: Date.now(),
  })

type Carrier = { port: number }
type Band = { key: string; carriers: Carrier[]; quieterCount: number }
const bandsNow = () => (rigProbe.props?.bands ?? []) as Band[]
const shown = () => bandsNow()[0]?.carriers.map((c) => c.port) ?? []

beforeEach(() => {
  vi.clearAllMocks()
  nextId = 1
  themeLoader.reset()
  rigProbe.props = undefined
  fallState.boundaries = []
  fallState.entries = []
  fallState.loading = true
  fallState.error = null
  flagsState.list = []
  appState.view = 'fall'
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
})

describe('#1825 Fall.svelte hands its chosen line to its model', () => {
  it('a line chosen through the rig keeps its port among the band\'s carriers; closing it lets it go', async () => {
    themeLoader.parts = { layers: { 'fall.rig': RigProbe } } as unknown as ThemeParts
    const others = Array.from({ length: 26 }, (_, i) => ev(1000 + i, 14_000))
    const chosen = ev(443, 16_000)
    vi.mocked(fetchEventsWindow).mockResolvedValue({
      events: [...others, chosen],
      hasMore: false,
      cursorEvicted: false,
      windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
      serverTime: new Date().toISOString(),
    })
    render(Fall)
    await waitFor(() => expect(fallState.loading).toBe(false))
    fallState.boundaries = [boundary]
    flushSync()
    await waitFor(() => expect(shown().length).toBe(8))
    expect(shown()).not.toContain(443) // nothing chosen: eight newer ports fill the places

    const actions = rigProbe.props!.actions as { chooseLine: (l: ClientEvent | null) => void }
    actions.chooseLine(chosen)
    flushSync()
    expect(rigProbe.props!.chosenLine).toMatchObject({ id: chosen.id })
    await waitFor(() => expect(shown()).toContain(443))
    expect(shown().length).toBe(8)
    expect(bandsNow()[0].quieterCount).toBe(27 - 8)

    actions.chooseLine(null)
    flushSync()
    await waitFor(() => expect(shown()).not.toContain(443))
    expect(bandsNow()[0].quieterCount).toBe(27 - 8)
  })
})
