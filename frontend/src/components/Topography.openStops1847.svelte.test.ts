// SPDX-License-Identifier: AGPL-3.0-only
//
// #1847: on a phone, under a theme that sets `openScaleMin` (#1808), the opening view is centred on the router's place
// at the first two stops (700, 312). At "zones" the map is the ground plan, drawn with another camera, and the router
// stands elsewhere: so there the opening view must put the drawn router in the middle of the space the plan is given
// (the pane's, else the stage's). Written from the issue's specification alone. What is read is what the reader sees:
// the map's viewBox, the router's own mark in the plan (its circle in the DOM) and the fit button's click.
// jsdom lays nothing out, so rectangles are stubbed per element: the stage, the host, the controls above the pane, the
// under-layer the pane's sides and foot come from. They differ on purpose, so a pane that is measured wrongly (say, as
// the stage) puts the router in the wrong place. The theme is made up; the addresses are documentation ones.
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
    cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
    }
    observe() {
      queueMicrotask(() => this.cb())
    }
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

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { zonesState } from '../lib/zones.svelte'
import { tunnelsState } from '../lib/tunnels.svelte'
import { altitudeStopState } from '../lib/altitudeStop.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { viewportState } from '../lib/viewport.svelte'
import { emptyFilters } from '../lib/types'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import Topography from './Topography.svelte'

type VB = { x: number; y: number; w: number; h: number }
type Rect = { left: number; top: number; right: number; bottom: number }

const CLIENTS = 0
const SERVICES = 1
const ZONES = 2
const WAIST = { x: 700, y: 312 }
const MIN = 0.6
const PANE = { zonesInset: { top: 48, right: 24, bottom: 52, left: 24 }, zonesGap: 12 }

// A phone, as the app lays it out: the host (the whole map screen) starts below the app's bar; the controls sit at its
// top (chips, dials); the stage (the map's svg) starts lower and ends above the slider; the under-layer the pane's sides
// and foot come from is narrower than the host and ends below the stage. All different, so none can stand for another.
const HOST: Rect = { left: 0, top: 56, right: 390, bottom: 816 }
const PILLS: Rect = { left: 0, top: 56, right: 390, bottom: 96 }
const DIALS: Rect = { left: 0, top: 96, right: 390, bottom: 144 }
const UNDER: Rect = { left: 6, top: 56, right: 380, bottom: 740 }
const STAGE_PHONE: Rect = { left: 0, top: 120, right: 390, bottom: 700 }
const STAGE_DESKTOP: Rect = { left: 0, top: 0, right: 1440, bottom: 720 }
// With the pane's gap under the lower of the controls (the dials: bottom 144 - host top 56 = 88, plus the 12 gap), the
// pane's top is at client y 56 + 100 = 156.
const PANE_RECT: Rect = { left: UNDER.left, top: HOST.top + (DIALS.bottom - HOST.top) + PANE.zonesGap, right: UNDER.right, bottom: UNDER.bottom }

let stage: Rect = STAGE_PHONE
const was = { mobile: viewportState.isMobile, matchMedia: window.matchMedia }

const R = (r: Rect) => ({ x: r.left, y: r.top, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect

function stubRects() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.stage > svg')) return R(stage)
    if (this.classList.contains('topo')) return R(HOST)
    if (this.matches('.topo > .pills')) return R(PILLS)
    if (this.matches('.topo > .dials')) return R(DIALS)
    if (this.classList.contains('topo-under')) return R(UNDER)
    return R(stage)
  })
}

function install(topography: Record<string, unknown> | undefined) {
  themeLoader.parts = { ...(topography ? { topography } : {}), layers: {} } as unknown as ThemeParts
  flushSync()
}

async function settle() {
  await new Promise((r) => setTimeout(r, 30))
  flushSync()
}

/** n declared lanes of the primary router, in the pushed table's order (the fourth stands north-east of the router in the plan). */
function lanes(n: number) {
  // /26s inside the three documentation blocks: four distinct subnets.
  const nets = ['192.0.2.0', '198.51.100.0', '203.0.113.0', '203.0.113.64']
  const prefix = (net: string) => net.slice(0, net.lastIndexOf('.') + 1)
  const last = (net: string) => Number(net.slice(net.lastIndexOf('.') + 1))
  zonesState.pushed = nets.slice(0, n).map((net, i) => ({ address: `${prefix(net)}${last(net) + 1}/26`, network: net, interface: `bridge${i + 1}`, comment: `Lane ${i + 1}` }))
  // No events: documentation addresses count as public, and a public inbound makes the busiest lane the WAN.
  appState.events = []
}

type Scene = { name: string; set: () => void }
/** Two estates that put the plan's router well south of the waist, one with a zone north of it. */
const SCENES: Scene[] = [
  { name: 'one router, one lane', set: () => lanes(1) },
  { name: 'one router, four lanes (one north of it)', set: () => lanes(4) },
]

async function mount(size: Rect, mobile: boolean, stop: number): Promise<HTMLElement> {
  stage = size
  viewportState.isMobile = mobile
  stubRects()
  const r = render(Topography)
  flushSync()
  await goTo(r.container as HTMLElement, stop)
  return r.container as HTMLElement
}

async function goTo(c: HTMLElement, stop: number) {
  const range = c.querySelector<HTMLInputElement>('.alt-range')!
  range.value = String(stop)
  range.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  await settle()
}

const svgOf = (c: HTMLElement) => c.querySelector('.stage > svg') as SVGSVGElement
const vbOf = (c: HTMLElement): VB => {
  const [x, y, w, h] = (svgOf(c).getAttribute('viewBox') ?? '').split(' ').map(Number)
  return { x, y, w, h }
}
const sizeOf = (r: Rect) => ({ w: r.right - r.left, h: r.bottom - r.top })
/** Screen pixels per map unit, as `meet` draws the view in the stage. */
const scaleOf = (vb: VB) => Math.min(sizeOf(stage).w / vb.w, sizeOf(stage).h / vb.h)
/** Where a map point is on screen (client pixels) under the current view, `meet` in the stage. */
function screenOf(c: HTMLElement, p: { x: number; y: number }) {
  const vb = vbOf(c)
  const s = sizeOf(stage)
  const k = Math.max(vb.w / s.w, vb.h / s.h)
  return { x: stage.left + (s.w - vb.w / k) / 2 + (p.x - vb.x) / k, y: stage.top + (s.h - vb.h / k) / 2 + (p.y - vb.y) / k }
}
/** The router's own mark in the ground plan, in map units, read from the DOM. */
function planRouter(c: HTMLElement) {
  const mark = c.querySelector('.ground-flat [data-router] .gf-node')
  expect(mark, 'the plan draws the router').not.toBeNull()
  return { x: Number(mark!.getAttribute('cx')), y: Number(mark!.getAttribute('cy')) }
}
/** Where the plan is given its room: the pane's middle under a theme with a pane, else the stage's. */
const middleOf = (r: Rect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
const targetOf = (pane: boolean) => middleOf(pane ? PANE_RECT : stage)

async function fit(c: HTMLElement) {
  c.querySelector('.fitchip')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  flushSync()
  await settle()
}
async function panRight(c: HTMLElement) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  flushSync()
  await settle()
}
function zoomIn(c: HTMLElement) {
  const s = sizeOf(stage)
  svgOf(c).dispatchEvent(new WheelEvent('wheel', { deltaY: -460, clientX: stage.left + s.w / 2, clientY: stage.top + s.h / 2, bubbles: true, cancelable: true }))
  flushSync()
}

/** The whole map's box: what a phone without the option opens on, at any stop. */
async function wholeMap(scene: Scene, theme: Record<string, unknown> | undefined): Promise<VB> {
  install(theme)
  scene.set()
  const c = await mount(STAGE_PHONE, true, SERVICES)
  const vb = vbOf(c)
  cleanup()
  return vb
}
/** The opening box of the first two stops as #1808 draws it: MIN scale, centred across on the waist, the frame's height. */
function waistOpening(whole: VB): VB {
  const s = sizeOf(STAGE_PHONE)
  const w = s.w / MIN
  const h = s.h / MIN
  return { x: WAIST.x - w / 2, y: whole.y + (whole.h - h) / 2, w, h }
}
function expectBox(got: VB, want: VB) {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(got[k], k).toBeCloseTo(want[k], 1)
}
function expectEqual(got: VB, want: VB) {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(got[k], k).toBeCloseTo(want[k], 3)
}

const THEMES: { name: string; theme: Record<string, unknown>; pane: boolean }[] = [
  { name: 'a theme without a pane', theme: { openScaleMin: MIN }, pane: false },
  { name: 'a theme with a pane', theme: { openScaleMin: MIN, pane: PANE }, pane: true },
]

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme')
  themeLoader.reset()
  appState.devices = []
  appState.events = []
  appState.filters = emptyFilters()
  appState.view = 'topography'
  authState.role = 'admin'
  zonesState.pushed = []
  tunnelsState.byDevice = new Map()
  altitudeStopState.stop = 'city'
  cityViewState.enabled = true
  // Reduced motion: the fit button answers at once.
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  themeLoader.reset()
  appState.devices = []
  appState.events = []
  zonesState.pushed = []
  viewportState.isMobile = was.mobile
  window.matchMedia = was.matchMedia
  document.body.replaceChildren()
  stage = STAGE_PHONE
})

describe('the test set-up itself', () => {
  it('stubs the pane\'s space differently from the stage\'s', () => {
    const p = targetOf(true)
    const s = targetOf(false)
    expect(Math.abs(p.y - s.y)).toBeGreaterThan(20)
    expect(p.x).not.toBe(s.x)
    expect(PANE_RECT).toEqual({ left: 6, top: 156, right: 380, bottom: 740 })
  })

  for (const scene of SCENES) {
    for (const t of THEMES) {
      it(`the plan's router stands far from the waist at zones: ${scene.name}, ${t.name}`, async () => {
        install(t.theme)
        scene.set()
        const c = await mount(STAGE_PHONE, true, ZONES)
        const r = planRouter(c)
        // Far from (700, 312) in map units (100 of them are 60 screen px at the opening scale, thirty times the
        // tolerance), so centring on the waist cannot pass by luck.
        expect(Math.hypot(r.x - WAIST.x, r.y - WAIST.y), `router at ${r.x}, ${r.y}`).toBeGreaterThan(100)
      })
    }
  }

  it('has a zone north of the router in the plan, in the four-lane estate', async () => {
    install({ openScaleMin: MIN, pane: PANE })
    lanes(4)
    const c = await mount(STAGE_PHONE, true, ZONES)
    const router = planRouter(c)
    const cards = [...c.querySelectorAll('.ground-flat .gf-card')].map((g) => {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '')
      return { x: Number(m?.[1]), y: Number(m?.[2]) }
    })
    expect(cards.length).toBe(4)
    expect(cards.some((k) => k.y < router.y)).toBe(true)
  })
})

describe('clients and services keep their opening box (#1847, point 1)', () => {
  for (const scene of SCENES) {
    for (const t of THEMES) {
      for (const stop of [CLIENTS, SERVICES]) {
        it(`${scene.name}, ${t.name}, stop ${stop}: centred across on the waist, to the number`, async () => {
          const whole = await wholeMap(scene, undefined)
          install(t.theme)
          scene.set()
          const c = await mount(STAGE_PHONE, true, stop)
          expectBox(vbOf(c), waistOpening(whole))
        })
      }
    }
  }
})

describe('at zones the router opens in the middle of the room the plan is given (#1847, point 2)', () => {
  for (const scene of SCENES) {
    for (const t of THEMES) {
      it(`${scene.name}, ${t.name}: same scale as today, router within 2 px of the middle`, async () => {
        const whole = await wholeMap(scene, undefined)
        install(t.theme)
        scene.set()
        const c = await mount(STAGE_PHONE, true, ZONES)
        const vb = vbOf(c)
        expect(scaleOf(vb)).toBeCloseTo(MIN, 2)
        expect(vb.w).toBeCloseTo(sizeOf(STAGE_PHONE).w / MIN, 0)
        expect(vb.w, 'really an opening view').toBeLessThan(whole.w)
        const at = screenOf(c, planRouter(c))
        const want = targetOf(t.pane)
        expect(Math.abs(at.x - want.x), `across: at ${at.x}, want ${want.x}`).toBeLessThanOrEqual(2)
        expect(Math.abs(at.y - want.y), `down: at ${at.y}, want ${want.y}`).toBeLessThanOrEqual(2)
      })
    }
  }

  it('also on arriving from services by the slider', async () => {
    install({ openScaleMin: MIN, pane: PANE })
    lanes(4)
    const c = await mount(STAGE_PHONE, true, SERVICES)
    await goTo(c, ZONES)
    const at = screenOf(c, planRouter(c))
    const want = targetOf(true)
    expect(Math.abs(at.x - want.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(at.y - want.y)).toBeLessThanOrEqual(2)
  })
})

describe('the opening view follows the stop (#1847, point 3)', () => {
  for (const t of THEMES) {
    it(`services, zones, services, untouched: each stop's own opening view, under ${t.name}`, async () => {
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, SERVICES)
      const services = vbOf(c)
      await goTo(c, ZONES)
      const zones = vbOf(c)
      expect(Math.abs(zones.x - services.x) + Math.abs(zones.y - services.y), 'the two stops open differently').toBeGreaterThan(50)
      await goTo(c, SERVICES)
      expectEqual(vbOf(c), services)
      await goTo(c, ZONES)
      expectEqual(vbOf(c), zones)
      await goTo(c, CLIENTS)
      expectEqual(vbOf(c), services)
    })
  }
})

describe('a view moved by hand stays as it is when the stop changes (#1847, point 4)', () => {
  for (const t of THEMES) {
    it(`panned at services, to zones and back, under ${t.name}`, async () => {
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, SERVICES)
      const opening = vbOf(c)
      await panRight(c)
      const moved = vbOf(c)
      expect(moved.x).toBeGreaterThan(opening.x)
      await goTo(c, ZONES)
      expect(vbOf(c)).toEqual(moved)
      await goTo(c, SERVICES)
      expect(vbOf(c)).toEqual(moved)
    })

    it(`zoomed at zones, to services, under ${t.name}`, async () => {
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, ZONES)
      const opening = vbOf(c)
      zoomIn(c)
      await settle()
      const moved = vbOf(c)
      expect(moved.w).toBeLessThan(opening.w)
      await goTo(c, SERVICES)
      expect(vbOf(c)).toEqual(moved)
    })
  }
})

describe('the fit button at zones (#1847, point 5)', () => {
  for (const t of THEMES) {
    it(`goes from the opening view to the whole map and back to zones' own opening view, under ${t.name}`, async () => {
      const whole = await wholeMap({ name: '', set: () => lanes(4) }, undefined)
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, ZONES)
      const opening = vbOf(c)
      expect(opening.w, 'really an opening view').toBeLessThan(whole.w)
      await fit(c)
      expectEqual(vbOf(c), whole)
      await fit(c)
      expectEqual(vbOf(c), opening)
      const at = screenOf(c, planRouter(c))
      const want = targetOf(t.pane)
      expect(Math.abs(at.x - want.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(at.y - want.y)).toBeLessThanOrEqual(2)
    })

    it(`from a moved view it goes to the whole map first, under ${t.name}`, async () => {
      const whole = await wholeMap({ name: '', set: () => lanes(4) }, undefined)
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, ZONES)
      const opening = vbOf(c)
      await panRight(c)
      expect(vbOf(c).x).toBeGreaterThan(opening.x)
      await fit(c)
      expectEqual(vbOf(c), whole)
      await fit(c)
      expectEqual(vbOf(c), opening)
    })
  }
})

describe('where the option does not apply the whole map opens at every stop (#1847, point 6)', () => {
  const cases: { name: string; theme: Record<string, unknown> | undefined; size: Rect; mobile: boolean }[] = [
    { name: 'no option', theme: undefined, size: STAGE_PHONE, mobile: true },
    { name: 'no option, with a pane', theme: { pane: PANE }, size: STAGE_PHONE, mobile: true },
    { name: 'the whole map already as large as the option', theme: { openScaleMin: 0.2, pane: PANE }, size: STAGE_PHONE, mobile: true },
    { name: 'above phone width', theme: { openScaleMin: MIN, pane: PANE }, size: STAGE_PHONE, mobile: false },
    { name: 'a desktop', theme: { openScaleMin: 2 }, size: STAGE_DESKTOP, mobile: false },
  ]
  for (const k of cases) {
    it(`${k.name}: the whole map at clients, services and zones`, async () => {
      const whole = await wholeMap({ name: '', set: () => lanes(4) }, undefined)
      install(k.theme)
      lanes(4)
      const c = await mount(k.size, k.mobile, SERVICES)
      const here = vbOf(c)
      if (k.size === STAGE_PHONE) expectEqual(here, whole)
      for (const stop of [ZONES, CLIENTS, SERVICES]) {
        await goTo(c, stop)
        expect(vbOf(c), `stop ${stop}`).toEqual(here)
      }
    })
  }
})

describe('the change settles (#1847, point 7)', () => {
  for (const t of THEMES) {
    it(`the viewBox is the same after further ticks, under ${t.name}`, async () => {
      install(t.theme)
      lanes(4)
      const c = await mount(STAGE_PHONE, true, ZONES)
      const first = vbOf(c)
      for (let i = 0; i < 3; i++) await settle()
      window.dispatchEvent(new Event('resize'))
      await settle()
      expect(vbOf(c)).toEqual(first)
      const at = screenOf(c, planRouter(c))
      const want = targetOf(t.pane)
      expect(Math.abs(at.x - want.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(at.y - want.y)).toBeLessThanOrEqual(2)
    })
  }
})
