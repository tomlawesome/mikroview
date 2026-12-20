// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 12b (docs: /tmp notes "12b"; decision 7): `fall.rig` is the
// second drawn layer. Written from the spec alone, before the code.
//
// Names picked where the spec gives none (the build may rename, with these
// tests): the layer id 'fall.rig'; its props `bands`, `span`, `buckets`,
// `windowEvents`, `windowStart`, `windowEnd`, `laneColors` (Map of band key
// to colour), `flagMarks` (Record of band key to FlagMark[]), `chosenLine`
// and `actions` ({ openBand, openCarrier, openQuieter, chooseLine }).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import { render, waitFor } from '@testing-library/svelte'
import { fireEvent } from '@testing-library/dom'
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
import { themeLoader } from './loader.svelte'
import type { ThemeParts } from './parts'
import { testParts } from './testTheme'
const markup = (e: Element): string => new XMLSerializer().serializeToString(e);

const { default: Fall } = await import('../components/Fall.svelte')

// The key is not in LayerId until step 12b lands; a cast keeps `npm run check` green.
const RIG = 'fall.rig' as unknown as Parameters<typeof themeLoader.layer>[0]
const withRig = (c: unknown) => ({ layers: { 'fall.rig': c } }) as unknown as ThemeParts

function boundary(overrides: Partial<FallBoundary> = {}): FallBoundary {
  return {
    key: 'forward|iot|bridge1',
    chain: 'forward',
    inInterface: 'iot',
    outInterface: 'bridge1',
    srcAddressList: 'iot',
    slugs: [],
    label: 'iot → bridge1',
    coverage: 'observed',
    epithet: '',
    ...overrides,
  }
}
let nextId = 1
const ev = (dstPort: number): ClientEvent =>
  clientEvent({
    id: nextId++,
    time: new Date(Date.now() - 60_000).toISOString(),
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'forward',
    inInterface: 'iot',
    outInterface: 'bridge1',
    dstPort,
    raw: '',
    receivedAt: Date.now(),
  })

async function renderFall(events: ClientEvent[]) {
  vi.mocked(fetchEventsWindow).mockResolvedValue({
    events,
    hasMore: false,
    cursorEvicted: false,
    windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    serverTime: new Date().toISOString(),
  })
  const result = render(Fall)
  await waitFor(() => expect(fallState.loading).toBe(false))
  fallState.boundaries = [boundary()]
  flushSync()
  await waitFor(() => expect(result.container.querySelector('.rig')).toBeTruthy())
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  themeLoader.reset()
  rigProbe.props = undefined
  fallState.boundaries = []
  fallState.entries = []
  fallState.loading = true
  fallState.error = null
  flagsState.list = []
  appState.view = 'fall'
})

describe('the typed contract', () => {
  it('LayerId names fall.rig beside fall.ground', () => {
    const src = readFileSync(join(process.cwd(), 'src/themes/parts.ts'), 'utf8')
    const line = src.split('\n').find((l) => l.includes('export type LayerId')) ?? ''
    expect(line).toContain("'fall.ground'")
    expect(line).toContain("'fall.rig'")
  })

  it("the test theme's parts supply a fall.rig, beside its ground", () => {
    const layers = testParts.layers as Record<string, unknown>
    expect(layers['fall.rig']).toBeTruthy()
    expect(layers['fall.ground']).toBeTruthy()
  })
})

describe('the loader, with and without the layer', () => {
  it('a theme with the layer: layer(fall.rig) is its component', () => {
    const Stub = RigProbe
    themeLoader.parts = withRig(Stub)
    expect(themeLoader.layer(RIG)).toBe(Stub)
  })

  it('a theme without it: layer(fall.rig) is undefined, whatever else it replaces', () => {
    themeLoader.parts = { layers: { 'fall.ground': RigProbe } }
    expect(themeLoader.layer(RIG)).toBeUndefined()
    themeLoader.parts = undefined
    expect(themeLoader.layer(RIG)).toBeUndefined()
  })

  it("the test theme's own chunk answers layer(fall.rig) with a component", () => {
    themeLoader.parts = testParts
    expect(themeLoader.layer(RIG)).toBeTruthy()
  })
})

describe('the scene with a fall.rig layer supplied', () => {
  it('draws the theme rig inside .rig, once, in place of its own drawing', async () => {
    themeLoader.parts = withRig(RigProbe)
    const { container } = await renderFall([ev(443)])
    expect(container.querySelectorAll('.rig [data-testid="probe-rig"]').length).toBe(1)
    expect(container.querySelector('.rig .band-head')).toBeNull()
    expect(container.querySelector('.rig .carrier-hit')).toBeNull()
  })

  it('keeps the pane, bar, range buttons, attention line and foot', async () => {
    themeLoader.parts = withRig(RigProbe)
    const { container } = await renderFall([ev(443)])
    expect(container.querySelector('.rig')).not.toBeNull()
    expect(container.querySelector('.bar')).not.toBeNull()
    expect(container.querySelectorAll('.rng').length).toBe(4)
    expect(container.querySelector('.attention')).not.toBeNull()
  })

  it('gives the rig the model and the actions as typed props', async () => {
    themeLoader.parts = withRig(RigProbe)
    const events = [ev(443), ev(22)]
    await renderFall(events)
    await waitFor(() => expect((rigProbe.props?.bands as unknown[] | undefined)?.length).toBe(1))
    const p = rigProbe.props!
    const band = (p.bands as { key: string; label: string; carriers: { port: number }[] }[])[0]
    expect(band.label).toBe('iot → bridge1')
    expect(band.carriers.map((c) => c.port).sort()).toEqual([22, 443])
    expect(p.span).toBe('15m')
    expect(p.buckets).toBe(60)
    expect((p.windowEvents as unknown[]).length).toBe(2)
    expect(typeof p.windowStart).toBe('number')
    expect(typeof p.windowEnd).toBe('number')
    expect((p.windowEnd as number) - (p.windowStart as number)).toBeGreaterThan(0)
    expect(p.laneColors).toBeInstanceOf(Map)
    expect((p.laneColors as Map<string, string>).has(band.key)).toBe(true)
    expect(p.flagMarks).toBeTypeOf('object')
    expect(p.chosenLine ?? null).toBeNull()
    const a = p.actions as Record<string, unknown>
    for (const k of ['openBand', 'openCarrier', 'openQuieter', 'chooseLine']) expect(a[k], k).toBeTypeOf('function')
  })

  it('the span change reaches the rig: the range buttons still drive it', async () => {
    themeLoader.parts = withRig(RigProbe)
    const { container } = await renderFall([ev(443)])
    await waitFor(() => expect(rigProbe.props?.span).toBe('15m'))
    await fireEvent.click(container.querySelectorAll('.rng')[1])
    flushSync()
    await waitFor(() => expect(rigProbe.props?.span).toBe('1h'))
  })

  it('openBand and openCarrier open Stream filtered as the app\'s own heads do', async () => {
    themeLoader.parts = withRig(RigProbe)
    await renderFall([ev(443)])
    await waitFor(() => expect(rigProbe.props?.bands).toBeTruthy())
    const a = rigProbe.props!.actions as {
      openBand: (b: unknown) => void
      openCarrier: (b: unknown, port: number) => void
    }
    const band = (rigProbe.props!.bands as unknown[])[0]
    a.openBand(band)
    expect(appState.view).toBe('live')
    expect(appState.filters.interface).toBe('iot')
    expect(appState.filters.chain).toBe('forward')

    appState.view = 'fall'
    appState.setFilter('port', '')
    a.openCarrier(band, 443)
    expect(appState.view).toBe('live')
    expect(appState.filters.port).toBe('443')
  })

  it('openQuieter opens the whole boundary, with no port', async () => {
    themeLoader.parts = withRig(RigProbe)
    await renderFall([ev(443)])
    await waitFor(() => expect(rigProbe.props?.bands).toBeTruthy())
    appState.setFilter('port', '')
    const a = rigProbe.props!.actions as { openQuieter: (b: unknown) => void }
    a.openQuieter((rigProbe.props!.bands as unknown[])[0])
    expect(appState.view).toBe('live')
    expect(appState.filters.interface).toBe('iot')
    expect(appState.filters.port).toBe('')
  })

  it('chooseLine sets the chosen line the rig is given, and null clears it', async () => {
    themeLoader.parts = withRig(RigProbe)
    const events = [ev(443)]
    await renderFall(events)
    await waitFor(() => expect((rigProbe.props?.windowEvents as unknown[] | undefined)?.length).toBe(1))
    const line = (rigProbe.props!.windowEvents as ClientEvent[])[0]
    const choose = (rigProbe.props!.actions as { chooseLine: (e: ClientEvent | null) => void }).chooseLine
    choose(line)
    flushSync()
    await waitFor(() => expect((rigProbe.props!.chosenLine as ClientEvent | null)?.id).toBe(line.id))
    choose(null)
    flushSync()
    await waitFor(() => expect(rigProbe.props!.chosenLine ?? null).toBeNull())
  })
})

// Step 12b's open interface, chosen at build: the rig calls onCapacity with
// how many bands it can show; the scene pages by it.
describe('the scene pages by what the rig says it can show', () => {
  const three = () => [
    boundary(),
    boundary({ key: 'forward|lan|wan', inInterface: 'lan', outInterface: 'wan', label: 'lan → wan' }),
    boundary({ key: 'forward|dmz|wan', inInterface: 'dmz', outInterface: 'wan', label: 'dmz → wan' }),
  ]

  it('a rig that shows two is handed two of three bands, and the overview strip appears', async () => {
    themeLoader.parts = testParts
    const { container } = await renderFall([ev(443)])
    fallState.boundaries = three()
    flushSync()
    await waitFor(() => expect(container.querySelectorAll('[data-testid="tt-rig"] .band-head').length).toBe(2))
    expect(container.querySelector('.ovstrip')).not.toBeNull()
  })

  it('a rig that never says is paged as the app\'s own rig would be: all three, no strip', async () => {
    themeLoader.parts = withRig(RigProbe)
    await renderFall([ev(443)])
    fallState.boundaries = three()
    flushSync()
    await waitFor(() => expect((rigProbe.props?.bands as unknown[] | undefined)?.length).toBe(3))
    expect(document.querySelector('.ovstrip')).toBeNull()
  })

  it('the width the scene measured reaches the rig, with the callback', async () => {
    themeLoader.parts = withRig(RigProbe)
    await renderFall([ev(443)])
    await waitFor(() => expect(rigProbe.props).toBeTruthy())
    expect(typeof rigProbe.props!.width).toBe('number')
    expect(rigProbe.props!.onCapacity).toBeTypeOf('function')
  })
})

// 12b review, point (b): a report from a rig that is no longer mounted is ignored.
describe('a report from a rig that is gone', () => {
  it('is ignored: swap the rig, fire the old rig\'s onCapacity, and paging is unchanged', async () => {
    const three = [
      boundary(),
      boundary({ key: 'forward|lan|wan', inInterface: 'lan', outInterface: 'wan', label: 'lan → wan' }),
      boundary({ key: 'forward|dmz|wan', inInterface: 'dmz', outInterface: 'wan', label: 'dmz → wan' }),
    ]
    themeLoader.parts = withRig(RigProbe)
    const { container } = await renderFall([ev(443)])
    fallState.boundaries = three
    flushSync()
    await waitFor(() => expect((rigProbe.props?.bands as unknown[] | undefined)?.length).toBe(3))
    const oldReport = rigProbe.props!.onCapacity as (n: number) => void
    // swap to a rig that shows two
    themeLoader.parts = testParts
    flushSync()
    await waitFor(() => expect(container.querySelectorAll('[data-testid="tt-rig"] .band-head').length).toBe(2))
    oldReport(1)
    flushSync()
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelectorAll('[data-testid="tt-rig"] .band-head').length).toBe(2)
    oldReport(50)
    flushSync()
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelectorAll('[data-testid="tt-rig"] .band-head').length).toBe(2)
  })
})

describe('the fall with no layer supplied is unchanged', () => {
  it('draws its own rig: the same heads, carriers and quieter button, none of the theme\'s', async () => {
    const events = Array.from({ length: 9 }, (_, i) => ev(20000 + i))
    const { container } = await renderFall(events)
    expect(container.querySelectorAll('.rig .band-head').length).toBe(1)
    expect(container.querySelectorAll('.rig .carrier-hit').length).toBe(8)
    expect(container.querySelector('.rig .quieter')?.textContent?.trim()).toBe('+1 quieter ▸')
    expect(container.querySelector('[data-testid="probe-rig"]')).toBeNull()
  })

  it('a theme that has only fall.ground leaves the own rig in place', async () => {
    themeLoader.parts = { layers: { 'fall.ground': RigProbe } }
    const { container } = await renderFall([ev(443)])
    expect(container.querySelectorAll('.rig .band-head').length).toBe(1)
    expect(container.querySelectorAll('.rig .carrier-hit').length).toBe(1)
  })

  it('goes back to its own drawing, markup for markup, when the layer goes', async () => {
    const { container } = await renderFall([ev(443)])
    const own = markup(container.querySelector('.rig')!)
    themeLoader.parts = withRig(RigProbe)
    flushSync()
    await waitFor(() => expect(container.querySelector('[data-testid="probe-rig"]')).not.toBeNull())
    themeLoader.parts = undefined
    flushSync()
    await waitFor(() => expect(container.querySelector('[data-testid="probe-rig"]')).toBeNull())
    expect(markup(container.querySelector('.rig')!)).toBe(own)
  })
})
