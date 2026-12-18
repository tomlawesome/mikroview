// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 4 (ADR-0008 M3, "Topography"): Topography's theme branches become three options and eight layers a pack
// supplies. Written from .agents/specs/1763-theme-pack-contract.md (section 3, "Topography") and the M1 inventory alone.
//   - the app names no theme: it reads `themeLoader.parts?.topography` and `themeLoader.layer(id)`;
//   - options: `pane` (insets and gap), `hostRow` (strategy), `leader: false`;
//   - layers: topography.defs / rib / boundary / lane / door / card / router / host, each a probe from
//     themes/testTheme (TestMark's job in the spec; here TopoMark, so chunk 1's files are not touched);
//   - the document is Atlas II throughout (no data-theme): a pack's parts alone switch the hooks on.
// Atlas II's own drawing is pinned by Topography.svelte.test.ts, unchanged. The pack's drawing is pinned by the pack's
// own tests, unchanged.
// Chunk 1's types (`ThemeParts.topography`, the new LayerIds, TopographyOptions) do not exist yet: parts are cast.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.hoisted(() => {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as unknown as MediaQueryList
  }
})
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchTrace: vi.fn(),
  fetchWanDoors: vi.fn(async () => ({ devices: [] })),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

import topographySource from './Topography.svelte?raw'
import type { Host, RouterIPAddress } from '../lib/api'
import type { Device } from '../lib/types'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { zonesState } from '../lib/zones.svelte'
import { hostsState } from '../lib/hosts.svelte'
import { flagsState } from '../lib/flags.svelte'
import { policyState } from '../lib/policy.svelte'
import { coverageState } from '../lib/coverage.svelte'
import { portFilterState } from '../lib/portFilter.svelte'
import { tunnelsState } from '../lib/tunnels.svelte'
import { altitudeStopState } from '../lib/altitudeStop.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import { emptyFilters } from '../lib/types'
import { clientEvent, flag } from '../lib/testing/fixtures'
import { mockupEstate } from '../lib/city/fixture'
import { themeLoader } from '../themes/loader.svelte'
import { PACKS } from '../themes/index'
import type { ThemeParts } from '../themes/parts'
import { allTopoMarks, markFor, TOPO_LAYER_IDS } from '../themes/testTheme/topoMarks'
import { resetTopoMounts, topoMounts } from '../themes/testTheme/topoCounts'
import Topography from './Topography.svelte'

// ---- fixtures ----------------------------------------------------------------------------------------------------

const estate = mockupEstate()
const zoneOf = (n: string) => estate.zones.find((z) => z.name === n)!
const lanes: RouterIPAddress[] = estate.zones
  .filter((z) => z.routerId === 'rb5009' && z.cidr)
  .map((z) => ({ address: z.cidr!.replace(/\.0\/24$/, '.1/24'), network: z.cidr!.split('/')[0], interface: z.id, comment: z.name }))
const hostIp = (zone: string, i = 0) => zoneOf(zone).hosts[i].ip
let nextId = 1
const ev = (o: Record<string, unknown>) =>
  clientEvent({ id: nextId++, time: '2026-08-08T12:00:00Z', deviceId: 'rb5009', action: 'accept', ruleLabel: 'r', chain: 'forward', raw: '', receivedAt: Date.now(), ...o } as never)
const hostRecord = (zone: string, i: number, named = true): Host => {
  const h = zoneOf(zone).hosts[i]
  return { key: `${zoneOf(zone).id}|${h.ip}`, iface: zoneOf(zone).id, ip: h.ip, ...(named ? { label: h.label } : {}), firstSeen: '2026-07-01T00:00:00Z', lastSeen: new Date(Date.now() - 60_000).toISOString(), events: 10 } as Host
}
const lanOf = (n: string): RouterIPAddress => lanes.find((l) => l.interface === zoneOf(n).id)!
const lan0 = () => zoneOf('LAN').hosts[0].label

/** The LAN busier than Servers; LAN hosts: one named and flagged, one unnamed, then `extra` more named ones. */
function seedEstate(extra = 0) {
  zonesState.pushed = lanes
  const lan = zoneOf('LAN')
  appState.events = [
    ...Array.from({ length: 12 }, () => ev({ inInterface: lan.id, srcIp: hostIp('LAN'), srcHostName: lan.hosts[0].label })),
    ev({ inInterface: zoneOf('Servers').id, srcIp: hostIp('Servers') }),
  ]
  const more = Array.from({ length: extra }, (_, i) => {
    const h = hostRecord('LAN', 2 + (i % 4), true)
    return { ...h, ip: h.ip.replace(/\.(\d+)$/, (_m, d) => `.${Number(d) + 10 * (i + 1)}`), key: `${h.key}#${i}` }
  })
  hostsState.hosts = [hostRecord('LAN', 0), hostRecord('LAN', 1, false), ...more]
  flagsState.list = [flag({ id: 'f1', type: 'port_scan', target: hostIp('LAN'), detail: '', count: 1, firstSeen: '2026-08-01T00:00:00Z', lastSeen: '2026-08-01T00:00:00Z', cleared: false })]
}

/** One zone and the WAN, both directions unlogged: two dark boundary halves. */
function seedDarkBoundary() {
  zonesState.pushed = [lanOf('IoT')]
  appState.events = [ev({ inInterface: zoneOf('IoT').id, srcIp: hostIp('IoT'), deviceId: 'router1' }), ev({ inInterface: 'wan1', srcIp: '192.0.2.8', deviceId: 'router1' })]
  policyState.anyPushed = true
  const iot = zoneOf('IoT').id
  const e = (key: string, from: string, to: string) => ({ key, from, to, accepted: true, refused: false, acceptPorts: [], refusePorts: [], comment: '', ruleCount: 1, logged: false })
  policyState.edges = [e(`${iot}|wan1`, iot, 'wan1'), e(`wan1|${iot}`, 'wan1', iot)] as never
}

function seedTunnel() {
  tunnelsState.byDevice = new Map([['router1', [{ iface: 'wg0', routerId: 'router1', kind: 'wg', apiState: 'up', peers: [], lastHeard: null }]]]) as never
}

const device = (id: string, name: string, over: Partial<Device> = {}): Device => ({
  id, name, sourceIp: '203.0.113.1', configured: true, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-09-03T00:00:00Z', eventCount: 10, acceptedIp: '', nameSource: 'none', enrolment: { pending: false }, status: 'live', ...over,
}) as Device

/** Two doors on 445/tcp: LAN to Servers accepts, IoT to Servers is refused. */
function seedDoors() {
  seedEstate()
  portFilterState.ports = [445]
  portFilterState.proto = 'tcp'
  const d = (o: object) => ({ device: 'core', label: '#12', ordinal: 12, action: 'accept', chain: 'forward', in: zoneOf('LAN').id, out: zoneOf('Servers').id, dstPort: '445', who: 'x', ...o })
  portFilterState.answer = {
    generatedAt: 1, windowSeconds: 3600, candidates: [], events: 2, accepts: 2, drops: 0, lines: 2,
    ribs: [{ in: zoneOf('LAN').id, out: zoneOf('Servers').id, events: 2, accepts: 2, drops: 0 }], hosts: [],
    doors: [d({}), d({ label: '#31', ordinal: 31, action: 'drop', in: zoneOf('IoT').id, out: zoneOf('Servers').id })],
  } as never
  portFilterState.answeredKey = portFilterState.key
}

// ---- parts and mounting ------------------------------------------------------------------------------------------

type Opts = {
  pane?: { zonesInset: { top: number; right: number; bottom: number; left: number }; zonesGap: number; clipRadius?: number }
  hostRow?: (dots: unknown[], box: { x0: number; x1: number; more: number }) => unknown[]
  leader?: false
}
const PANE: NonNullable<Opts['pane']> = { zonesInset: { top: 48, right: 24, bottom: 52, left: 24 }, zonesGap: 12 }
function install(topography?: Opts, layers: Record<string, unknown> = {}) {
  themeLoader.parts = { ...(topography ? { topography } : {}), layers } as unknown as ThemeParts
  flushSync()
}
const ALTITUDE = { services: '1', zones: '2', city: '3' } as const
function mount(at: keyof typeof ALTITUDE = 'services'): HTMLElement {
  const r = render(Topography)
  flushSync()
  const range = r.container.querySelector<HTMLInputElement>('.alt-range')!
  range.value = ALTITUDE[at]
  range.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  return r.container as HTMLElement
}
interface Seen { el: Element; props: any }
function seen(c: ParentNode, id: string): Seen[] {
  return [...c.querySelectorAll(`[data-test-layer="${id}"]`)].map((el) => ({ el, props: JSON.parse(el.getAttribute('data-props') ?? 'null') }))
}
/** The LAN's row of host dots (the estate's other zones have rows of their own). */
const lanRow = (c: ParentNode) => c.querySelector('.zone[aria-label^="LAN"] .hostrow')!
const DARK_WORDS = "dark — nothing logs this zone's boundaries"

/** A fixed, non-empty box for every element: jsdom measures nothing, and the pane is measured from the page. */
function stubRects() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON: () => ({}) }) as DOMRect,
  )
}

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeEach(() => {
  nextId = 1
  document.documentElement.removeAttribute('data-theme')
  themeLoader.reset()
  resetTopoMounts()
  appState.devices = []
  appState.events = []
  appState.filters = emptyFilters()
  appState.view = 'topography'
  authState.role = 'admin'
  zonesState.pushed = []
  tunnelsState.byDevice = new Map()
  hostsState.hosts = []
  flagsState.list = []
  policyState.edges = []
  policyState.byDevice = {}
  policyState.anyPushed = false
  coverageState.declarations = []
  coverageState.unreadable = false
  portFilterState.clear()
  preferencesState.reset()
  altitudeStopState.stop = 'city'
  cityViewState.enabled = true
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  themeLoader.reset()
  document.body.replaceChildren()
})

// ---- the app names no theme --------------------------------------------------------------------------------------

describe('Topography names no theme (#1764 chunk 4)', () => {
  // script and markup only: comments are chunk 5's to reword, the stylesheet's Atlas II rules stay
  const code = topographySource
    .replace(/<style[\s\S]*<\/style>/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('does not key anything on the applied theme: no themeState, no theme id', () => {
    expect(code).not.toMatch(/themeState/)
  })

  it('reads the pack through the loader: themeLoader.parts?.topography and themeLoader.layer(...)', () => {
    expect(code).toMatch(/themeLoader\.parts\??\.topography/)
    expect(code).toMatch(/themeLoader\.layer\(/)
  })

  it('draws none of the pack\'s pictures itself: their elements and ids are not in the markup', () => {
    for (const cls of ['slip', 'case', 'router-lens', 'router-glyph', 'router-cap', 'slab-tint', 'lane-link', 'lane-flow', 'door-gap', 'door-tunnel', 'door-bar', 'dark-key', 'bead', 'bead-name', 'pennant', 'pennant-pill', 'gf-hatch'])
      expect(code, `class "${cls}"`).not.toMatch(new RegExp(`class(:[a-z]+)?=["{][^"}]*\\b${cls}\\b`))
  })

  it('the bead and link geometry has moved out: no beadRow, BEAD_*, beadEnd, laneLinkWidth or ZONES_PANE_GAP left', () => {
    for (const name of ['beadRow', 'BEAD_', 'beadEnd', 'laneLinkWidth', 'ZONES_PANE_GAP', 'ZONES_INSETS'])
      expect(code, name).not.toContain(name)
  })
})

// ---- the three options -------------------------------------------------------------------------------------------

describe('option pane: one pane behind the router, with the pack\'s insets', () => {
  it('with no parts there is none of it: no .topo-under, .topo-pane, .zones-key or --pane-top', () => {
    seedEstate()
    stubRects()
    const c = mount()
    expect(c.querySelector('.topo-under')).toBeNull()
    expect(c.querySelector('.topo-pane')).toBeNull()
    expect(c.querySelector('.zones-key')).toBeNull()
    expect((c.querySelector('.topo') as HTMLElement).style.getPropertyValue('--pane-top')).toBe('')
    expect(c.querySelector('.alt-range'), 'the altitude bar is still there, where it was').not.toBeNull()
  })

  it('options without `pane` give none either (hostRow and leader are separate)', () => {
    seedEstate()
    stubRects()
    install({ leader: false, hostRow: () => [] })
    const c = mount()
    expect(c.querySelector('.topo-under')).toBeNull()
    expect(c.querySelector('.topo-pane')).toBeNull()
  })

  it('off a city stop, .topo-under is .topo-pane and wraps the fit chip and the altitude bar; --pane-top is set on .topo', () => {
    seedEstate()
    stubRects()
    install({ pane: PANE })
    const c = mount('services')
    const under = c.querySelectorAll('.topo-under')
    expect(under.length).toBe(1)
    expect(under[0].classList.contains('topo-pane')).toBe(true)
    expect(under[0].querySelector('.fitchip')).not.toBeNull()
    expect(under[0].querySelector('.alt-range')).not.toBeNull()
    expect((c.querySelector('.topo') as HTMLElement).style.getPropertyValue('--pane-top')).toMatch(/^-?\d+(\.\d+)?px$/)
  })

  it('on a city stop, .topo-under holds the altitude bar but is not .topo-pane and holds no fit chip', () => {
    seedEstate()
    stubRects()
    install({ pane: PANE })
    const c = mount('city')
    const under = c.querySelector('.topo-under')!
    expect(under).not.toBeNull()
    expect(under.classList.contains('topo-pane')).toBe(false)
    expect(under.querySelector('.alt-range')).not.toBeNull()
    expect(under.querySelector('.fitchip')).toBeNull()
    expect(c.querySelector('.topo-pane')).toBeNull()
  })

  function atZones(pane: Opts['pane']): HTMLElement {
    zonesState.pushed = lanes
    policyState.anyPushed = true // rules pushed, none logging a lane's boundary: every lane reads dark
    policyState.edges = []
    stubRects()
    install(pane ? { pane } : undefined)
    return mount('zones')
  }
  const paneTop = (c: HTMLElement) => Number.parseFloat((c.querySelector('.topo') as HTMLElement).style.getPropertyValue('--pane-top'))
  const cardXs = (c: HTMLElement) =>
    [...c.querySelectorAll('.gf-card')].map((g) => Number(/translate\(([-\d.]+)/.exec(g.getAttribute('transform') ?? '')?.[1] ?? NaN))

  it('at zones the pane rises to `zonesGap` under the controls: a gap 28 px larger puts --pane-top 28 px lower', () => {
    const a = paneTop(atZones({ ...PANE, zonesGap: 12 }))
    cleanup()
    const b = paneTop(atZones({ ...PANE, zonesGap: 40 }))
    expect(Number.isFinite(a) && Number.isFinite(b)).toBe(true)
    expect(b - a).toBeCloseTo(28, 1)
  })

  it('at zones the plan is fitted into the pane less `zonesInset`: a bigger inset packs the cards closer together', () => {
    const none = { top: 0, right: 0, bottom: 0, left: 0 }
    const wide = { top: 200, right: 450, bottom: 200, left: 450 } // a box of 100 px: narrower than the first spread
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs)
    const a = cardXs(atZones({ zonesInset: none, zonesGap: 12 }))
    cleanup()
    const b = cardXs(atZones({ zonesInset: wide, zonesGap: 12 }))
    expect(a.length).toBeGreaterThan(1)
    expect(a.every(Number.isFinite) && b.every(Number.isFinite)).toBe(true)
    expect(spread(b)).toBeLessThan(spread(a))
  })

  it('clipRadius sets the radius of the zones clip; absent, the clip is square', () => {
    const clipOf = (c: HTMLElement) => [...c.querySelectorAll('svg')].map((v) => v.getAttribute('style') ?? '').join(' ')
    const a = atZones({ ...PANE, clipRadius: 40 })
    expect(clipOf(a)).toMatch(/clip-path:[^;]*round 40px/)
    cleanup()
    const b = atZones(PANE)
    expect(clipOf(b)).toMatch(/clip-path:\s*inset\(/)
    expect(clipOf(b)).not.toMatch(/round [1-9]/)
  })

  it('at zones one key stands for the dark cards, in the pane, in the app\'s words with an empty swatch; each dark card\'s <title> says the same', () => {
    const c = atZones(PANE)
    const dark = c.querySelectorAll('.gf-card.dark')
    expect(dark.length, 'this estate draws dark cards').toBeGreaterThan(0)
    for (const card of dark) expect(card.querySelector(':scope > title')?.textContent?.trim()).toBe(DARK_WORDS)
    const keys = c.querySelectorAll('.topo-pane .zones-key')
    expect(keys.length).toBe(1)
    expect(keys[0].textContent?.trim()).toBe(DARK_WORDS)
    const swatch = keys[0].firstElementChild
    expect(swatch?.matches('i.zones-key-swatch'), 'i.zones-key-swatch is the first child').toBe(true)
    expect(swatch!.getAttribute('aria-hidden')).toBe('true')
    expect(swatch!.textContent).toBe('')
  })

  it('at zones with no `pane`: dark cards carry no <title> and there is no key', () => {
    const c = atZones(undefined)
    expect(c.querySelectorAll('.gf-card.dark').length).toBeGreaterThan(0)
    expect(c.querySelector('.gf-card.dark > title')).toBeNull()
    expect(c.querySelector('.zones-key')).toBeNull()
  })

  it('the key is not drawn below zones, and not with nothing dark', () => {
    zonesState.pushed = lanes
    policyState.anyPushed = true
    stubRects()
    install({ pane: PANE })
    expect(mount('services').querySelector('.zones-key')).toBeNull()
    cleanup()
    policyState.anyPushed = false
    expect(mount('zones').querySelector('.zones-key')).toBeNull()
  })
})

describe('option hostRow: the pack places the host dots', () => {
  const FIXED = (n: number) => Array.from({ length: n }, (_, i) => ({ cx: 31 + i * 17, cy: 77 + (i % 2) * 5, end: 40 + i * 17, mark: { n: i } }))

  it('is called with each host as a HostRowDot ({ key, ip, label, named, flag }) and a box ({ x0, x1, more })', () => {
    seedEstate()
    const calls: { dots: any[]; box: any }[] = []
    install({ hostRow: (dots, box) => (calls.push({ dots: dots as any[], box }), FIXED(dots.length)) })
    mount()
    const call = calls.find((k) => k.dots.some((d) => d.ip === hostIp('LAN')))!
    expect(call, 'a call for the LAN\'s row').toBeDefined()
    expect(call.dots.length).toBe(2)
    for (const d of call.dots) expect(Object.keys(d).sort()).toEqual(['flag', 'ip', 'key', 'label', 'named'].sort())
    const named = call.dots.find((d) => d.ip === hostIp('LAN'))
    expect(named.named).toBe(true)
    expect(named.label).toBe(lan0())
    expect(typeof named.flag, 'a flagged host carries the flag\'s words').toBe('string')
    expect(named.flag).not.toBe('')
    const bare = call.dots.find((d) => d.ip !== hostIp('LAN'))
    expect(bare.named).toBe(false)
    expect(bare.flag).toBeNull()
    expect(call.box.x0).toBeLessThan(call.box.x1)
    expect(call.box.more).toBe(0)
  })

  it('the dots go where it says: each .h-dot at the returned cx, cy', () => {
    seedEstate()
    install({ hostRow: (dots) => FIXED(dots.length) })
    const c = mount()
    const dots = [...lanRow(c).querySelectorAll('.hot .h-dot')]
    expect(dots.length).toBe(2)
    dots.forEach((d, i) => {
      expect(Number(d.getAttribute('cx'))).toBe(31 + i * 17)
      expect(Number(d.getAttribute('cy'))).toBe(77 + (i % 2) * 5)
    })
  })

  it('the +N sits at the last place\'s `end`, and the box says how many are over', () => {
    seedEstate(14)
    const boxes: { more: number }[] = []
    install({ hostRow: (dots, box) => (boxes.push(box), FIXED(dots.length)) })
    const c = mount()
    const more = lanRow(c).querySelector('text.more')!
    expect(more, 'more hosts than dots: a +N').not.toBeNull()
    const n = Number(/\+(\d+)/.exec(more.textContent ?? '')![1])
    expect(n).toBeGreaterThan(0)
    expect(boxes.some((b) => b.more === n)).toBe(true)
    const last = FIXED(10)[9]
    const x = Number(more.getAttribute('x'))
    expect(x, 'the +N is at the last place\'s end + 4').toBe(last.end + 4)
  })

  it('a pack may wrap a crowded row: places on two rows put dots on two cy values', () => {
    seedEstate(14)
    install({ hostRow: (dots) => dots.map((_, i) => ({ cx: 20 + (i % 5) * 14, cy: 40 + Math.floor(i / 5) * 21, end: 30 + (i % 5) * 14 })) })
    const c = mount()
    const ys = new Set([...lanRow(c).querySelectorAll('.h-dot')].map((d) => d.getAttribute('cy')))
    expect(ys.size).toBeGreaterThanOrEqual(2)
  })

  it('absent: the app\'s own row of dots, none of the pack\'s beads, no call', () => {
    seedEstate()
    const c = mount()
    const dots = [...lanRow(c).querySelectorAll('.h-dot')]
    expect(dots.length).toBe(2)
    expect(new Set(dots.map((d) => d.getAttribute('cx'))).size, 'dots side by side').toBe(dots.length)
    expect(c.querySelector('.bead')).toBeNull()
  })
})

describe('option leader: false: the host\'s card has no leader line', () => {
  /** Open the first host's card and give the card a place. */
  function openCard(c: HTMLElement) {
    c.querySelector('.hostrow .hot')!.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }))
    flushSync()
    return c.querySelector('.card[aria-label^="The host"]')
  }

  it('with no parts the card keeps its leader line, and carries .host-card on every theme', () => {
    seedEstate()
    stubRects()
    const c = mount()
    const card = openCard(c)
    expect(card).not.toBeNull()
    expect(card!.classList.contains('host-card'), 'class host-card on every theme').toBe(true)
    expect(c.querySelector('svg.leader'), 'control: Atlas II draws the leader').not.toBeNull()
  })

  it('leader: false drops the leader line and keeps the card', () => {
    seedEstate()
    stubRects()
    install({ leader: false })
    const c = mount()
    const card = openCard(c)
    expect(card).not.toBeNull()
    expect(card!.classList.contains('host-card')).toBe(true)
    expect(c.querySelector('svg.leader')).toBeNull()
  })

  it('a pack without the option keeps the leader (the option is not implied by any other)', () => {
    seedEstate()
    stubRects()
    install({ pane: PANE })
    const c = mount()
    openCard(c)
    expect(c.querySelector('svg.leader')).not.toBeNull()
  })
})

// ---- the eight layers --------------------------------------------------------------------------------------------

describe('with no parts none of the layers exist, and options alone draw none of the pack\'s pictures', () => {
  it('no parts: no data-test-layer, no pack picture, on a map with a tunnel, a router, doors, dark boundary and a flagged host', () => {
    seedDoors()
    seedTunnel()
    appState.devices = [device('router1', 'core'), device('r2', 'second')]
    const c = mount()
    expect(c.querySelectorAll('[data-test-layer]').length).toBe(0)
    for (const sel of ['.slip', 'path.case', '.router-lens', '.router-cap', '.slab-tint', '.lane-link', '.door-gap', '.door-tunnel', '.door-bar', '.dark-key', '.bead', '.pennant'])
      expect(c.querySelector(sel), sel).toBeNull()
    expect(c.querySelector('.rib')).not.toBeNull()
    expect(c.querySelector('.door')).not.toBeNull()
  })

  it('the three options with no layers: still none of the pack\'s pictures', () => {
    seedDoors()
    install({ pane: PANE, hostRow: (dots) => dots.map(() => ({ cx: 20, cy: 40, end: 30 })), leader: false })
    const c = mount()
    for (const sel of ['.slip', 'path.case', '.router-lens', '.slab-tint', '.lane-link', '.door-gap', '.door-bar', '.bead', '.pennant'])
      expect(c.querySelector(sel), sel).toBeNull()
  })

  it('a pack with layers and no options: the layers mount, no pane, no leader change', () => {
    seedEstate()
    install(undefined, allTopoMarks())
    const c = mount()
    expect(seen(c, 'topography.lane').length).toBeGreaterThan(0)
    expect(c.querySelector('.topo-under')).toBeNull()
  })
})

describe('layer topography.defs: inside <defs>, no props', () => {
  it('mounts once, inside a <defs>, with no props', () => {
    seedEstate()
    install(undefined, { 'topography.defs': markFor('topography.defs') })
    const c = mount()
    const defs = seen(c, 'topography.defs')
    expect(defs.length).toBe(1)
    expect(defs[0].el.closest('defs')).not.toBeNull()
    expect(defs[0].props).toEqual({})
    expect(topoMounts['topography.defs']).toBe(1)
  })
})

describe('layer topography.rib: { d, of: trunk | tunnel }, drawn under each rib', () => {
  it('the trunk\'s rib has one, with its own d, immediately before it', () => {
    seedEstate()
    install(undefined, { 'topography.rib': markFor('topography.rib') })
    const c = mount()
    const trunk = seen(c, 'topography.rib').filter((s) => s.props.of === 'trunk')
    expect(trunk.length).toBe(1)
    expect(trunk[0].props.d).toBe('M700 104 V 232')
    const next = trunk[0].el.nextElementSibling
    expect(next?.matches('path.rib')).toBe(true)
    expect(next?.getAttribute('d')).toBe(trunk[0].props.d)
  })

  it('a tunnel\'s rib has one of `tunnel`, same d as the rib after it; with no tunnel there is none', () => {
    install(undefined, { 'topography.rib': markFor('topography.rib') })
    seedEstate()
    expect(seen(mount(), 'topography.rib').filter((s) => s.props.of === 'tunnel').length).toBe(0)
    cleanup()
    seedTunnel()
    const c = mount()
    const t = seen(c, 'topography.rib').filter((s) => s.props.of === 'tunnel')
    expect(t.length).toBe(1)
    expect(typeof t[0].props.d).toBe('string')
    const next = t[0].el.nextElementSibling
    expect(next?.matches('path.rib')).toBe(true)
    expect(next?.getAttribute('d')).toBe(t[0].props.d)
  })
})

describe('layer topography.boundary: { key, mid, label }, one per dark boundary, label on the one that carries the words', () => {
  it('one per dark half; exactly one carries a label { words, pair }; mid is a point', () => {
    seedDarkBoundary()
    install(undefined, { 'topography.boundary': markFor('topography.boundary') })
    const c = mount()
    const dark = c.querySelectorAll('.cedge.dark').length
    expect(dark, [...c.querySelectorAll('.cedge')].map((e) => e.getAttribute('class')).join('|') + ' / ' + c.querySelectorAll('.zone').length).toBe(2)
    const b = seen(c, 'topography.boundary')
    expect(b.length).toBe(dark)
    expect(new Set(b.map((s) => s.props.key)).size).toBe(dark)
    for (const s of b) {
      expect(typeof s.props.key).toBe('string')
      expect(Number.isFinite(s.props.mid.x) && Number.isFinite(s.props.mid.y)).toBe(true)
    }
    const labelled = b.filter((s) => s.props.label !== null)
    expect(labelled.length).toBe(1)
    expect(labelled[0].props.label.words).toBe('dark — no rule on this boundary-direction logs')
    expect(typeof labelled[0].props.label.pair).toBe('string')
    expect(labelled[0].props.label.pair.length).toBeGreaterThan(0)
  })

  it('none when the boundary is not dark; kept while an answer is pending; none once ports are chosen and answered', () => {
    install(undefined, { 'topography.boundary': markFor('topography.boundary') })
    seedEstate()
    expect(seen(mount(), 'topography.boundary').length).toBe(0)
    cleanup()
    seedDarkBoundary()
    portFilterState.ports = [445]
    portFilterState.proto = 'tcp'
    expect(seen(mount(), 'topography.boundary').length, 'ports chosen, answer pending: the pack keeps the key today').toBe(2)
    cleanup()
    portFilterState.answer = { generatedAt: 1, windowSeconds: 3600, candidates: [], events: 0, accepts: 0, drops: 0, lines: 0, ribs: [], hosts: [], doors: [] } as never
    portFilterState.answeredKey = portFilterState.key
    expect(seen(mount(), 'topography.boundary').length, 'ports chosen and answered: the answer is read against the whole map, no key').toBe(0)
  })
})

describe('layer topography.lane: { zone, d, ink, events }, one per lane, before the ghost\'s rib', () => {
  it('one per lane with its zone id, a path, an ink and its event count', () => {
    seedEstate()
    install(undefined, { 'topography.lane': markFor('topography.lane') })
    const c = mount()
    const l = seen(c, 'topography.lane')
    const ids = c.querySelectorAll('.zone').length
    expect(l.length).toBe(ids)
    expect(new Set(l.map((s) => s.props.zone))).toEqual(new Set([...c.querySelectorAll('.zone')].map((z) => (z as HTMLElement).dataset.zone)))
    for (const s of l) {
      expect(typeof s.props.d).toBe('string')
      expect(s.props.d.length).toBeGreaterThan(0)
      expect(typeof s.props.ink).toBe('string')
      expect(s.props.ink, 'the lane\'s own rib stroke').toBe(c.querySelector(`path.rib[d="${s.props.d}"][stroke]`)?.getAttribute('stroke'))
      expect(typeof s.props.events).toBe('number')
    }
    const lan = l.find((s) => s.props.zone === (c.querySelector('.zone[aria-label^="LAN"]') as HTMLElement).dataset.zone)!
    const servers = l.find((s) => s.props.zone === (c.querySelector('.zone[aria-label^="Servers"]') as HTMLElement).dataset.zone)!
    expect(lan.props.events).toBeGreaterThan(servers.props.events)
    expect(lan.props.ink).not.toEqual(servers.props.ink)
  })

  it('is a layer, not a button: nothing focusable of the app\'s own is added', () => {
    seedEstate()
    install(undefined, { 'topography.lane': markFor('topography.lane') })
    const c = mount()
    const l = seen(c, 'topography.lane')[0].el
    expect(l.matches('[tabindex], a, button')).toBe(false)
  })
})

describe('layer topography.door: { accepts, gap, tunnel }, between the guide and the posts', () => {
  it('one per door, inside its .door: open accepts, shut does not; gap and tunnel are strings either way', () => {
    seedDoors()
    install(undefined, { 'topography.door': markFor('topography.door') })
    const c = mount()
    const doors = [...c.querySelectorAll('.door')]
    expect(doors.length).toBe(2)
    const l = seen(c, 'topography.door')
    expect(l.length).toBe(2)
    const open = l.find((s) => s.el.closest('.door:not(.shut)'))!
    const shut = l.find((s) => s.el.closest('.door.shut'))!
    expect(open.props.accepts).toBe(true)
    expect(shut.props.accepts).toBe(false)
    for (const s of l) {
      expect(typeof s.props.gap).toBe('string')
      expect(s.props.gap.length).toBeGreaterThan(0)
      expect(typeof s.props.tunnel).toBe('string')
      expect(s.props.tunnel.length).toBeGreaterThan(0)
      const door = s.el.closest('.door')!
      const post = door.querySelector('.door-post')!
      expect(s.el.compareDocumentPosition(post) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the posts').toBeTruthy()
      const guide = door.querySelector('.door-guide')
      if (guide) expect(guide.compareDocumentPosition(s.el) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the guide').toBeTruthy()
    }
  })

  it('no filter, no doors, no layers', () => {
    seedEstate()
    install(undefined, { 'topography.door': markFor('topography.door') })
    expect(seen(mount(), 'topography.door').length).toBe(0)
  })
})

describe('layer topography.card: { of, x, y, w, h, ink?, dark? }, over a card\'s plate, under its content', () => {
  /** The card a layer sits in: the nearest ancestor with a name text of its own. */
  function cardOf(el: Element): Element {
    let g: Element | null = el.parentElement
    while (g && !g.querySelector(':scope > text.n-name')) g = g.parentElement
    return g!
  }
  function checkOrder(s: Seen) {
    const card = cardOf(s.el)
    expect(card, 'inside a card').not.toBeNull()
    const plate = card.querySelector('rect')!
    const name = card.querySelector(':scope > text.n-name')!
    expect(plate.compareDocumentPosition(s.el) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the plate').toBeTruthy()
    expect(s.el.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the content').toBeTruthy()
  }
  const sizes = (s: Seen) => {
    for (const k of ['x', 'y', 'w', 'h']) expect(Number.isFinite(s.props[k]), k).toBe(true)
    expect(s.props.w).toBeGreaterThan(0)
    expect(s.props.h).toBeGreaterThan(0)
  }

  it('services: one for the Internet, one for the tunnel, one for each zone — of, a box, and plate-then-layer-then-content', () => {
    seedEstate()
    seedTunnel()
    install(undefined, { 'topography.card': markFor('topography.card') })
    const c = mount()
    const l = seen(c, 'topography.card')
    const of = (k: string) => l.filter((s) => s.props.of === k)
    expect(of('internet').length).toBe(1)
    expect(of('tunnel').length).toBe(1)
    expect(of('zone').length).toBe(c.querySelectorAll('.zone').length)
    expect(of('plan').length).toBe(0)
    for (const s of l) {
      sizes(s)
      checkOrder(s)
    }
    expect(cardOf(of('internet')[0].el).querySelector(':scope > text.n-name')?.textContent?.trim()).toBe('Internet')
    expect(cardOf(of('tunnel')[0].el).querySelector(':scope > text.n-name')?.textContent?.trim()).toBe('WireGuard')
    for (const s of of('zone')) {
      const plate = cardOf(s.el).querySelector('rect')!
      expect(typeof s.props.ink).toBe('string')
      expect(s.props.ink, 'the plate\'s stroke').toBe(plate.getAttribute('stroke'))
    }
    for (const s of [...of('internet'), ...of('tunnel')]) expect('ink' in s.props, 'no ink on a card that is no lane\'s').toBe(false)
  })

  it('zones: one `plan` card for each zone, `dark` on the dark ones (the outgoing stop\'s cards may linger through the fade)', () => {
    zonesState.pushed = lanes
    policyState.anyPushed = true
    policyState.edges = []
    install(undefined, { 'topography.card': markFor('topography.card') })
    const c = mount('zones')
    const l = seen(c, 'topography.card')
    // the pack's fade today: the outgoing stop's cards keep their layer until the 0.55 s fade ends, so only `plan` is counted
    const plan = l.filter((s) => s.props.of === 'plan')
    expect(plan.length).toBe(c.querySelectorAll('.gf-card').length)
    expect(plan.length).toBeGreaterThan(0)
    for (const s of plan) {
      expect(s.props.of).toBe('plan')
      expect(s.props.dark).toBe(true)
      expect(typeof s.props.ink).toBe('string')
      expect(s.props.ink, 'the plate\'s stroke').toBe(cardOf(s.el).querySelector('rect.gf-plate')!.getAttribute('stroke'))
      sizes(s)
      checkOrder(s)
    }
  })

  it('zones with nothing dark: `plan` cards, none dark', () => {
    zonesState.pushed = lanes
    install(undefined, { 'topography.card': markFor('topography.card') })
    const l = seen(mount('zones'), 'topography.card').filter((s) => s.props.of === 'plan')
    expect(l.length).toBeGreaterThan(0)
    for (const s of l) expect(s.props.dark === undefined || s.props.dark === false).toBe(true)
  })
})

describe('layer topography.router: { others, more }, in the waist\'s group after its plate', () => {
  it('with five routers: three others by { id, name, full } and 1 more; the layer follows the waist plate', () => {
    seedEstate()
    appState.devices = [device('r0', 'core', { lastSeen: '2026-09-09T00:00:00Z' }), ...['alpha', 'bravo', 'charlie', 'delta'].map((n, i) => device(`r${i + 1}`, n))]
    install(undefined, { 'topography.router': markFor('topography.router') })
    const c = mount()
    const l = seen(c, 'topography.router')
    expect(l.length).toBe(1)
    expect(l[0].props.others.length).toBe(3)
    expect(l[0].props.more).toBe(1)
    for (const o of l[0].props.others) {
      expect(Object.keys(o).sort()).toEqual(['full', 'id', 'name'])
      expect(o.id).not.toBe('r0')
    }
    const waist = c.querySelector('.isl.waist')!
    expect(waist.parentElement!.contains(l[0].el)).toBe(true)
    expect(waist.compareDocumentPosition(l[0].el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('with one router: no others, none more; the layer still mounts (the pack draws the lens)', () => {
    seedEstate()
    appState.devices = [device('r0', 'core')]
    install(undefined, { 'topography.router': markFor('topography.router') })
    const l = seen(mount(), 'topography.router')
    expect(l.length).toBe(1)
    expect(l[0].props.others).toEqual([])
    expect(l[0].props.more).toBe(0)
  })
})

describe('layer topography.host: { dot, place }, inside the host\'s button before its dot', () => {
  it('one per host dot, inside the .hot before .h-dot; `dot` is the host, `place` the hostRow\'s', () => {
    seedEstate()
    install(
      { hostRow: (dots) => dots.map((_, i) => ({ cx: 31 + i * 17, cy: 77, end: 40 + i * 17, mark: { n: i } })) },
      { 'topography.host': markFor('topography.host') },
    )
    const c = mount()
    const hots = [...c.querySelectorAll('.zone .hostrow .hot')]
    const l = seen(c, 'topography.host')
    expect(l.length).toBe(hots.length)
    expect(l.length).toBeGreaterThan(2)
    for (const s of l) {
      const hot = s.el.closest('.hot')!
      expect(hot).not.toBeNull()
      expect(s.el.compareDocumentPosition(hot.querySelector('.h-dot')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'before its dot').toBeTruthy()
    }
    const named = l.find((s) => s.props.dot.ip === hostIp('LAN'))!
    expect(named.props.dot.label).toBe(lan0())
    const i = [...lanRow(c).querySelectorAll('.hot')].indexOf(named.el.closest('.hot')!)
    expect(named.props.place).toEqual({ cx: 31 + i * 17, cy: 77, end: 40 + i * 17, mark: { n: i } })
  })

  it('with no hostRow the place is the app\'s own row: numbers, dot for dot where the .h-dot is drawn', () => {
    seedEstate()
    install(undefined, { 'topography.host': markFor('topography.host') })
    const c = mount()
    const l = seen(c, 'topography.host')
    expect(l.length).toBe(c.querySelectorAll('.zone .hostrow .hot').length)
    expect(l.length).toBeGreaterThan(2)
    for (const s of l) {
      const dot = s.el.closest('.hot')!.querySelector('.h-dot')!
      expect(s.props.place.cx).toBe(Number(dot.getAttribute('cx')))
      expect(s.props.place.cy).toBe(Number(dot.getAttribute('cy')))
      expect(Number.isFinite(s.props.place.end)).toBe(true)
    }
  })
})

describe('every layer together: each mounts with its props, once per place, and the map still works', () => {
  it('a map with a dark boundary, a tunnel, a second router, doors and a flagged host mounts all eight', () => {
    seedDoors()
    seedTunnel()
    // the dark boundary needs the WAN: a second zone on the guest side
    zonesState.pushed = lanes
    appState.events = [...appState.events, ev({ inInterface: zoneOf('IoT').id, srcIp: hostIp('IoT') }), ev({ inInterface: 'wan1', srcIp: '192.0.2.8' })]
    policyState.anyPushed = true
    policyState.edges = [{ key: `${zoneOf('IoT').id}|wan1`, from: zoneOf('IoT').id, to: 'wan1', accepted: true, refused: false, acceptPorts: [], refusePorts: [], comment: '', ruleCount: 1, logged: false }] as never
    appState.devices = [device('router1', 'core'), device('r2', 'second')]
    install(undefined, allTopoMarks())
    // doors need an answered port filter, and the boundary key is off once ports are chosen and answered: two mounts
    const c = mount()
    for (const id of TOPO_LAYER_IDS.filter((i) => i !== 'topography.boundary')) expect(topoMounts[id] ?? 0, id).toBeGreaterThan(0)
    expect(topoMounts['topography.boundary'] ?? 0, 'off while the answer is shown').toBe(0)
    cleanup()
    portFilterState.clear()
    const c2 = mount()
    expect(topoMounts['topography.boundary'] ?? 0).toBeGreaterThan(0)
    // the same map, to the pixel of the hooks the live checks use
    for (const sel of ['.zone', '.hostrow .hot', '.isl.waist', '.dials .dial', '.altitude .alt-range', '.fitchip', '.rib']) expect(c2.querySelector(sel), sel).not.toBeNull()
  })

  it('layers add nothing focusable and no words: a probe\'s element has no tabindex and no text', () => {
    seedEstate()
    install(undefined, allTopoMarks())
    const c = mount()
    expect(c.querySelectorAll('[data-test-layer]').length).toBeGreaterThan(0)
    for (const el of c.querySelectorAll('[data-test-layer]')) {
      expect(el.getAttribute('tabindex')).toBeNull()
      expect(el.textContent).toBe('')
    }
  })

  it('a layer unmounts with the parts: reset the loader and none is left', () => {
    seedEstate()
    install(undefined, allTopoMarks())
    const c = mount()
    expect(c.querySelectorAll('[data-test-layer]').length).toBeGreaterThan(0)
    themeLoader.reset()
    flushSync()
    expect(c.querySelectorAll('[data-test-layer]').length).toBe(0)
  })
})

// ---- the pack's side: the installed pack supplies them (skipped where none is) -----------------------------------

describe.skipIf(PACKS.length !== 1)('the installed pack supplies Topography\'s options and layers', () => {
  const load = async (): Promise<any> => (await PACKS[0].load()).default

  it('its parts carry the three options: a pane with insets and gap, a hostRow, leader: false', async () => {
    const t = (await load()).topography
    expect(t, 'ThemeParts.topography').toBeDefined()
    expect(t.leader).toBe(false)
    expect(typeof t.hostRow).toBe('function')
    for (const k of ['top', 'right', 'bottom', 'left']) expect(Number.isFinite(t.pane.zonesInset[k]), k).toBe(true)
    expect(Number.isFinite(t.pane.zonesGap)).toBe(true)
  })

  it('its parts carry all eight layers', async () => {
    const layers = (await load()).layers
    for (const id of TOPO_LAYER_IDS) expect(typeof layers[id], id).toBe('function')
  })

  it('its hostRow places every dot, within the box, and wraps a crowded row onto a second line', async () => {
    const { hostRow } = (await load()).topography
    const box = { x0: 20, x1: 220, more: 0 }
    const dots = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, ip: `192.0.2.${i + 1}`, label: `host-${i}-name`, named: true, flag: null }))
    const few = hostRow(dots(2), box)
    expect(few.length).toBe(2)
    for (const p of few) {
      expect(Number.isFinite(p.cx) && Number.isFinite(p.cy) && Number.isFinite(p.end)).toBe(true)
      expect(p.cx).toBeGreaterThanOrEqual(box.x0)
      expect(p.cx).toBeLessThanOrEqual(box.x1)
    }
    const many = hostRow(dots(10), box)
    expect(many.length).toBe(10)
    expect(new Set(many.map((p: any) => p.cy)).size).toBeGreaterThanOrEqual(2)
    const bare = hostRow([{ key: 'b', ip: '192.0.2.99', label: '', named: false, flag: null }], box)
    expect(bare.length).toBe(1)
  })
})
