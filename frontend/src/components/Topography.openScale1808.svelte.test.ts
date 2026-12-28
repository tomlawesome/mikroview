// SPDX-License-Identifier: AGPL-3.0-only
//
// #1808: on a phone the whole map is drawn tiny, so a theme may ask for a larger opening scale (`openScaleMin`, screen
// pixels per map unit) and the zoom figure and fit button tell the truth about scale. Written from the issue alone.
// What is read is what the reader sees: the map's viewBox, the figure's text, the fit button's click, and (under a
// pane) where the pane's top sits against the router's rim. jsdom lays nothing out, so every element's rectangle is
// stubbed to the stage's size (390 x 700 a phone, 1440 x 720 a desktop). The theme is made up; the document is Atlas II.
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

const FRAME = { w: 1400, h: 720 }
const ROUTER_X = 700
const ROUTER_RIM_Y = 268
const PHONE = { w: 390, h: 700 }
const DESKTOP = { w: 1440, h: 720 }
const PANE = { zonesInset: { top: 48, right: 24, bottom: 52, left: 24 }, zonesGap: 12 }
type VB = { x: number; y: number; w: number; h: number }

let stage = PHONE
const was = { mobile: viewportState.isMobile, matchMedia: window.matchMedia }

/** Every element measures as the stage does: jsdom lays nothing out. */
function stubStage() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ x: 0, y: 0, left: 0, top: 0, right: stage.w, bottom: stage.h, width: stage.w, height: stage.h, toJSON: () => ({}) }) as DOMRect,
  )
}

/** The theme's scene options; anything not given is left out, so `{}` is a theme with none. */
function install(topography: Record<string, unknown> | undefined) {
  themeLoader.parts = { ...(topography ? { topography } : {}), layers: {} } as unknown as ThemeParts
  flushSync()
}

async function settle() {
  await new Promise((r) => setTimeout(r, 30))
  flushSync()
}

async function mount(size: { w: number; h: number }, mobile: boolean): Promise<HTMLElement> {
  stage = size
  viewportState.isMobile = mobile
  stubStage()
  const r = render(Topography)
  flushSync()
  const range = r.container.querySelector<HTMLInputElement>('.alt-range')!
  range.value = '1' // services: the map at its plain altitude
  range.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  await settle()
  return r.container as HTMLElement
}

const svgOf = (c: HTMLElement) => c.querySelector('.stage > svg') as SVGSVGElement
const vbOf = (c: HTMLElement): VB => {
  const [x, y, w, h] = (svgOf(c).getAttribute('viewBox') ?? '').split(' ').map(Number)
  return { x, y, w, h }
}
/** Screen pixels per map unit, as `meet` draws the view in the stage. */
const scaleOf = (vb: VB) => Math.min(stage.w / vb.w, stage.h / vb.h)
const figure = (c: HTMLElement) => c.querySelector('.fitchip .z')?.textContent?.trim()
const WHOLE: VB = { x: 0, y: 0, w: FRAME.w, h: FRAME.h }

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
/** Where the pane's top is, and where the router's rim is on screen under the current view, in stage pixels. */
function paneAndRim(c: HTMLElement) {
  const pane = Number.parseFloat((c.querySelector('.topo') as HTMLElement).style.getPropertyValue('--pane-top'))
  const vb = vbOf(c)
  const k = Math.max(vb.w / stage.w, vb.h / stage.h)
  const oy = (stage.h - vb.h / k) / 2
  return { pane, rim: Math.max(0, oy + (ROUTER_RIM_Y - vb.y) / k) }
}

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
  viewportState.isMobile = was.mobile
  window.matchMedia = was.matchMedia
  document.body.replaceChildren()
})

describe('the map opens at openScaleMin on a phone (#1808, points 1 and 2)', () => {
  it('opens at that scale, centred across on the router, when the whole map would be smaller', async () => {
    install({ openScaleMin: 0.6 })
    const c = await mount(PHONE, true)
    const vb = vbOf(c)
    expect(scaleOf(vb)).toBeCloseTo(0.6, 2)
    expect(vb.w).toBeCloseTo(PHONE.w / 0.6, 0)
    expect(vb.x + vb.w / 2).toBeCloseTo(ROUTER_X, 0)
    expect(figure(c)).toBe('60%')
  })

  it('opens fitted when the whole map is already as large as that', async () => {
    install({ openScaleMin: 0.2 }) // the whole map on a phone is about 0.28
    const c = await mount(PHONE, true)
    expect(vbOf(c)).toEqual(WHOLE)
    expect(figure(c)).toBe('28%')
  })

  it('treats an absent, zero, negative or non-finite number as no option', async () => {
    for (const bad of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '0.6']) {
      install({ openScaleMin: bad })
      const c = await mount(PHONE, true)
      expect(vbOf(c), String(bad)).toEqual(WHOLE)
      cleanup()
    }
  })

  it('does not apply above phone width, even to a stage as narrow as a phone', async () => {
    install({ openScaleMin: 0.6 })
    const c = await mount(PHONE, false)
    expect(vbOf(c)).toEqual(WHOLE)
  })

  it('does not apply on a desktop', async () => {
    install({ openScaleMin: 2 })
    const c = await mount(DESKTOP, false)
    expect(vbOf(c)).toEqual(WHOLE)
  })

  it('without the option a phone opens on the whole map, as today', async () => {
    install({ pane: PANE })
    const c = await mount(PHONE, true)
    expect(vbOf(c)).toEqual(WHOLE)
  })

  it('a theme with no scene options at all opens on the whole map', async () => {
    install(undefined)
    const c = await mount(PHONE, true)
    expect(vbOf(c)).toEqual(WHOLE)
  })
})

describe('the zoom figure is the real scale, for every theme (#1808, point 3)', () => {
  it('reads 100% at one screen pixel to a map unit', async () => {
    install(undefined)
    const c = await mount(DESKTOP, false) // 1440 x 720: the 1400 x 720 frame is drawn one to one
    expect(figure(c)).toBe('100%')
  })

  it('reads the whole map\'s real scale on a phone, about 28%, not 100%', async () => {
    install(undefined)
    const c = await mount(PHONE, true)
    expect(figure(c)).toBe('28%')
  })

  it('reads the real scale on a desktop stage that is not the frame\'s size', async () => {
    install(undefined)
    const c = await mount({ w: 1000, h: 500 }, false)
    expect(figure(c)).toBe('69%')
  })

  it('is the same under a theme with a pane and under one with the option', async () => {
    install({ pane: PANE })
    const a = await mount(PHONE, true)
    expect(figure(a)).toBe('28%')
    cleanup()
    install({ pane: PANE, openScaleMin: 0.6 })
    const b = await mount(PHONE, true)
    expect(figure(b)).toBe('60%')
  })

  it('follows the view when it is zoomed by hand', async () => {
    install(undefined)
    const c = await mount(PHONE, true)
    svgOf(c).dispatchEvent(new WheelEvent('wheel', { deltaY: -460, clientX: 195, clientY: 350, bubbles: true, cancelable: true }))
    flushSync()
    const vb = vbOf(c)
    expect(vb.w).toBeLessThan(FRAME.w)
    expect(figure(c)).toBe(`${Math.round(scaleOf(vb) * 100)}%`)
  })
})

describe('the fit button switches between the whole map and the opening view (#1808, point 4)', () => {
  it('goes from the opening view to the whole map, and back to the opening view', async () => {
    install({ openScaleMin: 0.6 })
    const c = await mount(PHONE, true)
    const opening = vbOf(c)
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
    expect(figure(c)).toBe('28%')
    await fit(c)
    expect(vbOf(c)).toEqual(opening)
    expect(figure(c)).toBe('60%')
  })

  it('from a panned view it goes to the whole map first', async () => {
    install({ openScaleMin: 0.6 })
    const c = await mount(PHONE, true)
    const opening = vbOf(c)
    expect(opening.w).toBeLessThan(FRAME.w) // really the opening view
    await panRight(c)
    expect(vbOf(c).x).toBeGreaterThan(opening.x)
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
    await fit(c)
    expect(vbOf(c)).toEqual(opening)
  })

  it('where the opening view is the whole map it stays there', async () => {
    install({ openScaleMin: 0.2 })
    const c = await mount(PHONE, true)
    await panRight(c)
    expect(vbOf(c)).not.toEqual(WHOLE)
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
  })

  it('does the same under a theme with no option, at every width', async () => {
    for (const [size, mobile] of [[PHONE, true], [DESKTOP, false]] as const) {
      install(undefined)
      const c = await mount(size, mobile)
      await panRight(c)
      await fit(c)
      expect(vbOf(c)).toEqual(WHOLE)
      await fit(c)
      expect(vbOf(c)).toEqual(WHOLE)
      cleanup()
    }
  })

  it('does the same under a pane theme', async () => {
    install({ pane: PANE, openScaleMin: 0.6 })
    const c = await mount(PHONE, true)
    const opening = vbOf(c)
    expect(opening.w).toBeLessThan(FRAME.w) // really the opening view
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
    await fit(c)
    expect(vbOf(c)).toEqual(opening)
  })
})

describe('a pane\'s top rim stays at the router\'s rim in both views (#1808, point 5)', () => {
  it('in the opening view and in the whole map', async () => {
    install({ pane: PANE, openScaleMin: 0.6 })
    const c = await mount(PHONE, true)
    expect(vbOf(c).w).toBeLessThan(FRAME.w) // really the opening view
    let { pane, rim } = paneAndRim(c)
    expect(Math.abs(pane - rim)).toBeLessThanOrEqual(2)
    await fit(c)
    expect(vbOf(c)).toEqual(WHOLE)
    ;({ pane, rim } = paneAndRim(c))
    expect(Math.abs(pane - rim)).toBeLessThanOrEqual(2)
    await fit(c)
    ;({ pane, rim } = paneAndRim(c))
    expect(Math.abs(pane - rim)).toBeLessThanOrEqual(2)
  })
})

describe('what does not change (#1808, point 6)', () => {
  it('the pane sits at the rim on the whole map too, without the option', async () => {
    install({ pane: PANE })
    const c = await mount(PHONE, true)
    const { pane, rim } = paneAndRim(c)
    expect(Math.abs(pane - rim)).toBeLessThanOrEqual(2)
  })
})
