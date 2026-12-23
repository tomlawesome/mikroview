// SPDX-License-Identifier: AGPL-3.0-only
//
// #1805: at the zones altitude, under a theme that draws a pane, the pane's top is the theme's gap under the lower of
// the filter buttons (`.pills`) and the dials (`.dials`). Opening or closing a trace moves those controls, and the pane
// stayed where it was until something else on the map changed. Written from the issue alone.
//
// The page is stood in for by a small layout model (the controls' rectangles) and a ResizeObserver that behaves as
// the browser's does: it reports a change of an observed element's SIZE, never of its position, and starts with one
// report on observe. So a fix that only watches sizes cannot pass the tests where the dials move without growing.
// Everything is asserted as the user sees it: the pane's top (--pane-top), the clip on the map, where the plan's cards
// sit; never which function ran. The pane theme is made up (this file names no skin).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.hoisted(() => {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as unknown as MediaQueryList
  }
})

// ---- the layout model ---------------------------------------------------------------------------------------------

const W = 1000
const STAGE_H = 800
/** Layout the test changes from outside the app, as the page would. */
const layout = { pillsH: 36, dialsH: 90, traceShift: 60 }
const GAP = 12
type Box = { top: number; left: number; width: number; height: number }

/** Where an element sits, by what it is. The trace line pushes the dials down by `traceShift` while it is up. */
function boxOf(el: Element): Box {
  const traceUp = document.querySelector('.trace-crumb') !== null
  if (el.matches('.topo')) return { top: 0, left: 0, width: W, height: STAGE_H }
  if (el.matches('.topo > .pills')) return { top: 10, left: 10, width: 300, height: layout.pillsH }
  if (el.matches('.topo > .dials')) return { top: 10 + (traceUp ? layout.traceShift : 0), left: W - 200, width: 170, height: layout.dialsH }
  if (el.matches('.topo-under')) return { top: 0, left: 0, width: W, height: STAGE_H }
  return { top: 0, left: 0, width: W, height: 700 } // the map's own svg and anything else: a plain, non-empty box
}
const rectOf = (b: Box) =>
  ({ x: b.left, y: b.top, left: b.left, top: b.top, right: b.left + b.width, bottom: b.top + b.height, width: b.width, height: b.height, toJSON: () => ({}) }) as DOMRect

/** Every measurement the app takes of the two controls. */
let measures = 0
function stubLayout() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.topo > .pills, .topo > .dials')) measures++
    return rectOf(boxOf(this))
  })
}

/** A ResizeObserver as the browser has it: one report when observing starts, then one whenever an observed element's
 * size differs from the last one reported. It reads the model directly, so its own polling is not a measurement. */
const observers = new Set<{ cb: () => void; seen: Map<Element, string> }>()
let pollTimer: ReturnType<typeof setInterval> | undefined
vi.stubGlobal(
  'ResizeObserver',
  class {
    private o: { cb: () => void; seen: Map<Element, string> }
    constructor(cb: () => void) {
      this.o = { cb, seen: new Map() }
      observers.add(this.o)
    }
    observe(el: Element) {
      const b = boxOf(el)
      this.o.seen.set(el, `${b.width}x${b.height}`)
      queueMicrotask(() => this.o.cb())
    }
    unobserve(el: Element) {
      this.o.seen.delete(el)
    }
    disconnect() {
      observers.delete(this.o)
    }
  },
)
function startObserving() {
  pollTimer = setInterval(() => {
    for (const o of [...observers]) {
      let changed = false
      for (const [el, was] of o.seen) {
        const b = boxOf(el)
        const now = `${b.width}x${b.height}`
        if (now !== was) {
          o.seen.set(el, now)
          changed = true
        }
      }
      if (changed) o.cb()
    }
  }, 16)
}

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchTrace: vi.fn(),
  fetchWanDoors: vi.fn(async () => ({ devices: [] })),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

import type { RouterIPAddress } from '../lib/api'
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
import { mapTraceState } from '../lib/mapTrace.svelte'
import { emptyFilters } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'
import { mockupEstate } from '../lib/city/fixture'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import Topography from './Topography.svelte'

// ---- fixtures ---------------------------------------------------------------------------------------------------

const estate = mockupEstate()
const lanes: RouterIPAddress[] = estate.zones
  .filter((z) => z.routerId === 'rb5009' && z.cidr)
  .map((z) => ({ address: z.cidr!.replace(/\.0\/24$/, '.1/24'), network: z.cidr!.split('/')[0], interface: z.id, comment: z.name }))

/** A made-up pane theme: insets and a gap. */
const PANE = { zonesInset: { top: 48, right: 24, bottom: 52, left: 24 }, zonesGap: GAP }
function install(withPane: boolean) {
  themeLoader.parts = { ...(withPane ? { topography: { pane: PANE } } : {}), layers: {} } as unknown as ThemeParts
  flushSync()
}

/** Rules pushed, none logging a lane's boundary: every lane reads dark, so the zones plan has cards. */
function seed() {
  zonesState.pushed = lanes
  policyState.anyPushed = true
  policyState.edges = []
}

function openTrace() {
  mapTraceState.request = { event: 7 }
  mapTraceState.result = {
    found: true, verdict: 'refused', like: 0, srcSeen: 1, dstReached: 0, sameLine: [], sameMinute: [], sameMinuteTotal: 0,
    event: clientEvent({ id: 7, time: '2026-08-08T12:00:00Z', deviceId: 'rb5009', action: 'drop', ruleLabel: '#17 default drop', chain: 'forward', raw: '', receivedAt: Date.now(), inInterface: 'ether4', srcIp: '192.0.2.14', dstIp: '192.0.2.21', dstPort: 445, protocol: 'tcp' } as never),
  } as never
  flushSync()
}
function closeTrace() {
  mapTraceState.clear()
  flushSync()
}

const ALTITUDE = { services: '1', zones: '2', city: '3' } as const
function mount(at: keyof typeof ALTITUDE): HTMLElement {
  const r = render(Topography)
  flushSync()
  const range = r.container.querySelector<HTMLInputElement>('.alt-range')!
  range.value = ALTITUDE[at]
  range.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  return r.container as HTMLElement
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** What the page shows half a second after a change: long enough for any watcher, short of the issue's "up to 4 s". */
async function afterHalfSecond() {
  await sleep(480)
  flushSync()
}
async function settle() {
  await sleep(150)
  flushSync()
}

const topEl = (c: HTMLElement) => c.querySelector('.topo') as HTMLElement
const paneTop = (c: HTMLElement) => Number.parseFloat(topEl(c).style.getPropertyValue('--pane-top'))
/** The clip on the map's svg, as the user sees where it is cut: its top inset in pixels. */
const clipTop = (c: HTMLElement) => {
  const styles = [...c.querySelectorAll('svg')].map((v) => v.getAttribute('style') ?? '').join(' ')
  const m = /clip-path:\s*inset\(\s*(-?[\d.]+)px/.exec(styles)
  return m ? Number(m[1]) : NaN
}
/** Where the plan's cards sit, as drawn. */
const cardPlaces = (c: HTMLElement) => [...c.querySelectorAll('.gf-card')].map((g) => g.getAttribute('transform') ?? '')
const cardScale = (c: HTMLElement) => [...c.querySelectorAll('.gf-card')].map((g) => new XMLSerializer().serializeToString(g).length)

const DIALS_CLOSED = 10 + 90 // the dials' lower edge with no trace
const DIALS_OPEN = 10 + 60 + 90 // and with the trace line up

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeEach(() => {
  layout.pillsH = 36
  layout.dialsH = 90
  layout.traceShift = 60
  measures = 0
  observers.clear()
  document.documentElement.removeAttribute('data-theme')
  themeLoader.reset()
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
  mapTraceState.clear()
  altitudeStopState.stop = 'city'
  cityViewState.enabled = true
  stubLayout()
  startObserving()
})
afterEach(() => {
  clearInterval(pollTimer)
  cleanup()
  vi.restoreAllMocks()
  themeLoader.reset()
  mapTraceState.clear()
  document.body.replaceChildren()
})

// ---- the pane follows the controls --------------------------------------------------------------------------------

describe('#1805 at zones, under a pane: the pane\'s top follows the controls', () => {
  it('opening a trace moves the pane\'s top down to the gap under the dials within half a second, and nothing else on the map changes', async () => {
    // Fails today: the pane's top is set when the stage changes size, not when a trace opens, so it stays at the
    // closed-trace value (dials' edge 100 + 12) instead of 170 + 12. The dials do not change size, only place.
    seed()
    install(true)
    const c = mount('zones')
    await settle()
    expect(paneTop(c), 'before: the gap under the dials').toBe(DIALS_CLOSED + GAP)
    const cardsBefore = c.querySelectorAll('.gf-card').length
    expect(cardsBefore, 'the plan has cards').toBeGreaterThan(0)

    openTrace()
    expect(c.querySelector('.trace-crumb'), 'the trace line is up').not.toBeNull()
    await afterHalfSecond()

    expect(paneTop(c)).toBe(DIALS_OPEN + GAP)
    expect(c.querySelectorAll('.gf-card').length, 'the same cards').toBe(cardsBefore)
    expect((c.querySelector('.alt-range') as HTMLInputElement).value, 'still at zones').toBe('2')
  })

  it('closing a trace moves the pane\'s top back up within half a second', async () => {
    // Fails today: after the close the pane stays at the open-trace value (170 + 12) -- the issue's "too low" pane.
    seed()
    install(true)
    openTrace()
    const c = mount('zones')
    await settle()
    expect(c.querySelector('.trace-crumb')).not.toBeNull()
    expect(paneTop(c), 'before: under the dials with the trace up').toBe(DIALS_OPEN + GAP)

    closeTrace()
    expect(c.querySelector('.trace-crumb')).toBeNull()
    await afterHalfSecond()

    expect(paneTop(c)).toBe(DIALS_CLOSED + GAP)
  })

  it('the clip and the fitted plan follow the pane: after a close they are what a fresh map with the trace closed draws', async () => {
    // Fails today: the clip's top stays at 182 (and the plan fitted to it) after the close, where a fresh map has 112.
    seed()
    install(true)
    const fresh = mount('zones')
    await settle()
    const wantClip = clipTop(fresh)
    const wantCards = cardPlaces(fresh)
    const wantScale = cardScale(fresh)
    expect(wantClip, 'the clip has a top').toBe(DIALS_CLOSED + GAP)
    expect(wantCards.length).toBeGreaterThan(0)
    cleanup()

    openTrace()
    const c = mount('zones')
    await settle()
    expect(clipTop(c), 'with the trace up the clip starts lower').toBe(DIALS_OPEN + GAP)
    expect(cardPlaces(c), 'and the plan is fitted lower and smaller').not.toEqual(wantCards)

    closeTrace()
    await afterHalfSecond()
    expect(clipTop(c)).toBe(wantClip)
    expect(cardPlaces(c)).toEqual(wantCards)
    expect(cardScale(c)).toEqual(wantScale)
  })

  it('the filter buttons growing taller (a second row) moves the pane under them, and shrinking back restores it', async () => {
    // Fails today: nothing watches the buttons, so the pane stays 12 under the dials (112) while the taller buttons
    // reach 10 + 130 = 140.
    seed()
    install(true)
    const c = mount('zones')
    await settle()
    expect(paneTop(c)).toBe(DIALS_CLOSED + GAP)

    layout.pillsH = 130
    await afterHalfSecond()
    expect(paneTop(c), 'the gap under the lower of the two: the buttons').toBe(10 + 130 + GAP)

    layout.pillsH = 36
    await afterHalfSecond()
    expect(paneTop(c)).toBe(DIALS_CLOSED + GAP)
  })

  it('the dials growing taller moves the pane under them', async () => {
    // Fails today: same cause as the buttons -- the dials are not watched.
    seed()
    install(true)
    const c = mount('zones')
    await settle()
    layout.dialsH = 150
    await afterHalfSecond()
    expect(paneTop(c)).toBe(10 + 150 + GAP)
  })

  it('the lower of the two decides: the buttons below the dials stay the reference when a trace moves the dials but not past them', async () => {
    // Passes today (nothing moves): a trace shift that leaves the dials above the tall buttons changes nothing.
    layout.pillsH = 200 // lower edge 210, past the dials either way (100 / 160)
    seed()
    install(true)
    const c = mount('zones')
    await settle()
    expect(paneTop(c)).toBe(10 + 200 + GAP)
    openTrace()
    await afterHalfSecond()
    expect(paneTop(c)).toBe(10 + 200 + GAP)
  })
})

describe('#1805 what must not change', () => {
  it('at services, a trace opening or closing leaves the pane\'s top exactly where it was', async () => {
    // Passes today. Guards a fix that re-measures at every altitude and moves the services pane with the controls.
    seed()
    install(true)
    const c = mount('services')
    await settle()
    const was = paneTop(c)
    expect(Number.isFinite(was), 'the services pane has a top').toBe(true)
    expect(c.querySelector('.topo-pane'), 'a pane is drawn at services').not.toBeNull()
    openTrace()
    await afterHalfSecond()
    expect(paneTop(c)).toBe(was)
    closeTrace()
    await afterHalfSecond()
    expect(paneTop(c)).toBe(was)
    expect(clipTop(c), 'no zones clip at services').toBeNaN()
  })

  it('at the city stop there is no pane, and a trace changes none', async () => {
    // Passes today.
    seed()
    install(true)
    const c = mount('city')
    await settle()
    expect(c.querySelector('.topo-pane')).toBeNull()
    const was = topEl(c).style.getPropertyValue('--pane-top')
    openTrace()
    await afterHalfSecond()
    expect(c.querySelector('.topo-pane')).toBeNull()
    expect(topEl(c).style.getPropertyValue('--pane-top')).toBe(was)
    expect(clipTop(c)).toBeNaN()
  })

  it('with no pane theme, a trace opening or closing at zones sets no pane top and no clip', async () => {
    // Passes today. Guards a fix that starts measuring and drawing a pane for every theme.
    seed()
    install(false)
    const c = mount('zones')
    await settle()
    expect(topEl(c).style.getPropertyValue('--pane-top')).toBe('')
    expect(clipTop(c)).toBeNaN()
    openTrace()
    await afterHalfSecond()
    expect(topEl(c).style.getPropertyValue('--pane-top')).toBe('')
    expect(clipTop(c)).toBeNaN()
    closeTrace()
    await afterHalfSecond()
    expect(topEl(c).style.getPropertyValue('--pane-top')).toBe('')
    expect(clipTop(c)).toBeNaN()
    expect(c.querySelector('.topo-pane')).toBeNull()
  })

  it('no endless measuring: once things settle the controls are not measured again, at zones or at services', async () => {
    // Passes today (it measures only on a change). Guards a fix that polls on a timer or frame loop to find the controls.
    for (const at of ['zones', 'services'] as const) {
      measures = 0
      seed()
      install(true)
      const c = mount(at)
      openTrace()
      await sleep(400)
      flushSync()
      const settled = measures
      await sleep(700)
      flushSync()
      expect(measures, `${at}: measurements in the 700 ms after settling`).toBe(settled)
      expect(c.querySelector('.trace-crumb')).not.toBeNull()
      cleanup()
      closeTrace()
    }
  })

  it('a change takes a bounded number of measurements: one trace opening is not measured dozens of times', async () => {
    // Passes today (it takes none). Guards a watcher that feeds back into itself.
    seed()
    install(true)
    mount('zones')
    await settle()
    const before = measures
    openTrace()
    await afterHalfSecond()
    expect(measures - before).toBeLessThanOrEqual(20)
  })
})
