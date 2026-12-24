// SPDX-License-Identifier: AGPL-3.0-only
//
// #1813: two fingers on the zones map zoom it. Written from the issue alone. What is read is what the reader
// sees (the map's viewBox, and whether a click reached what was under the finger), through dispatched pointer
// events carrying a pointerId and pointerType, never a function name. jsdom lays nothing out, so the svg's
// rectangle is stubbed (1400 x 720 px, the frame's own size, so one client pixel is one map unit at the start).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { zonesState } from '../lib/zones.svelte'
import { tunnelsState, type TunnelInterface } from '../lib/tunnels.svelte'
import { altitudeStopState } from '../lib/altitudeStop.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { emptyFilters } from '../lib/types'
import Topography from './Topography.svelte'

const W = 1400
const H = 720
const FRAME_W = 1400
type VB = { x: number; y: number; w: number; h: number }

beforeEach(() => {
  touching.clear()
  appState.devices = []
  appState.events = []
  appState.filters = emptyFilters()
  appState.view = 'topography'
  authState.role = 'admin'
  zonesState.pushed = []
  tunnelsState.byDevice = new Map([['router1', [{ iface: 'wg0', routerId: 'router1', kind: 'wg', apiState: 'up', peers: [], lastHeard: null } as TunnelInterface]]])
  altitudeStopState.stop = 'city'
  cityViewState.enabled = true
  // Reduced motion: nothing here waits on an animation frame.
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  // @ts-expect-error jsdom has none
  delete window.matchMedia
})

function mount() {
  const { container } = render(Topography)
  flushSync()
  const svg = container.querySelector('.stage > svg') as SVGSVGElement
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0 }) as DOMRect
  svg.setPointerCapture = () => {}
  svg.releasePointerCapture = () => {}
  return { container, svg }
}

const vbOf = (svg: SVGSVGElement): VB => {
  const [x, y, w, h] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  return { x, y, w, h }
}
/** The map point under a client position, for a viewBox that fills the rectangle. */
const mapAt = (vb: VB, cx: number, cy: number): [number, number] => [vb.x + (cx * vb.w) / W, vb.y + (cy * vb.h) / H]

/** Touch pointers down, with their isPrimary: true only for the first finger of a gesture, as a browser sets it. */
const touching = new Map<number, boolean>()
function ptr(target: Element, type: string, id: number, x: number, y: number, pointerType = 'touch', primary?: boolean) {
  let isPrimary = true // a mouse is always primary
  if (pointerType === 'touch') {
    if (type === 'pointerdown') touching.set(id, primary ?? touching.size === 0)
    isPrimary = touching.get(id) ?? false
    if (type === 'pointerup' || type === 'pointercancel') touching.delete(id)
  }
  target.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType, isPrimary, clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }))
  flushSync()
}

/** Two fingers down, `d` apart, centred on (mx, my): ids 1 and 2. */
function twoDown(svg: Element, mx = 700, my = 360, d = 200) {
  ptr(svg, 'pointerdown', 1, mx - d / 2, my)
  ptr(svg, 'pointerdown', 2, mx + d / 2, my)
}
/** Both fingers to `d` apart, centred on (mx, my). */
function twoMove(svg: SVGSVGElement, mx: number, my: number, d: number, ids: [number, number] = [1, 2]) {
  ptr(svg, 'pointermove', ids[0], mx - d / 2, my)
  ptr(svg, 'pointermove', ids[1], mx + d / 2, my)
}

describe('two fingers zoom the zones map (#1813)', () => {
  it('fingers moving apart zoom in by the ratio of the distances', () => {
    const { svg } = mount()
    const before = vbOf(svg)
    twoDown(svg, 700, 360, 200)
    twoMove(svg, 700, 360, 400)
    const after = vbOf(svg)
    expect(after.w).toBeCloseTo(before.w / 2, 0)
    expect(after.h).toBeCloseTo(before.h / 2, 0)
  })

  it('fingers moving together zoom out by the ratio of the distances', () => {
    const { svg } = mount()
    const before = vbOf(svg)
    twoDown(svg, 700, 360, 400)
    twoMove(svg, 700, 360, 200)
    expect(vbOf(svg).w).toBeCloseTo(before.w * 2, 0)
  })

  it('keeps the map point under the middle of the fingers under it, off the centre too', () => {
    const { svg } = mount()
    twoDown(svg, 400, 200, 200)
    const start = vbOf(svg)
    const under = mapAt(start, 400, 200)
    twoMove(svg, 400, 200, 300)
    const after = vbOf(svg)
    expect(after.w).toBeLessThan(start.w)
    const now = mapAt(after, 400, 200)
    expect(now[0]).toBeCloseTo(under[0], 0)
    expect(now[1]).toBeCloseTo(under[1], 0)
  })

  it('keeps it under the middle while both fingers travel the same way', () => {
    const { svg } = mount()
    twoDown(svg, 500, 300, 200)
    const start = vbOf(svg)
    const under = mapAt(start, 500, 300)
    // Same distance, middle moved: the map follows, scale does not change.
    twoMove(svg, 600, 340, 200)
    const moved = vbOf(svg)
    expect(moved.w).toBeCloseTo(start.w, 3)
    const mid = mapAt(moved, 600, 340)
    expect(mid[0]).toBeCloseTo(under[0], 0)
    expect(mid[1]).toBeCloseTo(under[1], 0)
    // Then apart while still travelling.
    twoMove(svg, 650, 360, 300)
    const both = vbOf(svg)
    expect(both.w).toBeLessThan(start.w)
    const mid2 = mapAt(both, 650, 360)
    expect(mid2[0]).toBeCloseTo(under[0], 0)
    expect(mid2[1]).toBeCloseTo(under[1], 0)
  })

  it('stays within the zoom limits, and at a limit pinching further neither zooms nor pans', () => {
    const { svg } = mount()
    twoDown(svg, 500, 300, 100)
    twoMove(svg, 500, 300, 5000) // far past the closest scale
    const closest = vbOf(svg)
    expect(closest.w).toBeGreaterThanOrEqual(FRAME_W * 0.25 - 0.5)
    expect(closest.w).toBeLessThanOrEqual(FRAME_W * 0.25 + 0.5)
    twoMove(svg, 500, 300, 6000)
    expect(vbOf(svg)).toEqual(closest)
    // Fingers off the middle, still pushing at the limit: nothing moves sideways.
    twoMove(svg, 520, 310, 6400)
    expect(vbOf(svg)).toEqual(closest)
    ptr(svg, 'pointerup', 1, 0, 0)
    ptr(svg, 'pointerup', 2, 0, 0)

    twoDown(svg, 500, 300, 5000)
    twoMove(svg, 500, 300, 50) // far past the widest scale
    const widest = vbOf(svg)
    expect(widest.w).toBeGreaterThanOrEqual(FRAME_W * 3 - 0.5)
    expect(widest.w).toBeLessThanOrEqual(FRAME_W * 3 + 0.5)
    twoMove(svg, 500, 300, 20)
    expect(vbOf(svg)).toEqual(widest)
  })

  it('does not jump when the second finger lands, and the first keeps panning from where it was', () => {
    const { svg } = mount()
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(svg, 'pointermove', 1, 400, 300) // a pan of 100
    const panned = vbOf(svg)
    expect(panned.x).toBeCloseTo(-100, 0)
    ptr(svg, 'pointerdown', 2, 900, 300)
    expect(vbOf(svg)).toEqual(panned)
  })

  it('does not jump when one finger lifts, and the other goes on panning from where it is', () => {
    const { svg } = mount()
    twoDown(svg, 700, 360, 200)
    twoMove(svg, 700, 360, 400)
    const zoomed = vbOf(svg)
    expect(zoomed.w).toBeCloseTo(FRAME_W / 2, 0)
    ptr(svg, 'pointerup', 2, 900, 360)
    expect(vbOf(svg)).toEqual(zoomed)
    // Finger 1 is at x 500: it moves 40 px right, so the map follows by 40 px of its own scale.
    ptr(svg, 'pointermove', 1, 540, 360)
    const after = vbOf(svg)
    expect(after.w).toBeCloseTo(zoomed.w, 3)
    expect(after.x).toBeCloseTo(zoomed.x - (40 * zoomed.w) / W, 1)
    expect(after.y).toBeCloseTo(zoomed.y, 1)
  })

  it('a third finger is ignored', () => {
    const { svg } = mount()
    twoDown(svg, 700, 360, 200)
    ptr(svg, 'pointerdown', 3, 100, 100)
    ptr(svg, 'pointermove', 3, 50, 600)
    expect(vbOf(svg)).toEqual({ x: 0, y: 0, w: FRAME_W, h: H })
    twoMove(svg, 700, 360, 400)
    const zoomed = vbOf(svg)
    expect(zoomed.w).toBeCloseTo(FRAME_W / 2, 0)
    ptr(svg, 'pointermove', 3, 10, 10)
    ptr(svg, 'pointerup', 3, 10, 10)
    expect(vbOf(svg)).toEqual(zoomed)
  })

  it('pointercancel on either finger ends the pinch without a jump, and a later pinch works', () => {
    const { svg } = mount()
    twoDown(svg, 700, 360, 200)
    twoMove(svg, 700, 360, 400)
    const zoomed = vbOf(svg)
    ptr(svg, 'pointercancel', 1, 500, 360)
    expect(vbOf(svg)).toEqual(zoomed)
    // The cancelled finger's later events do nothing.
    ptr(svg, 'pointermove', 1, 100, 100)
    expect(vbOf(svg)).toEqual(zoomed)
    ptr(svg, 'pointercancel', 2, 900, 360)
    ptr(svg, 'pointerdown', 3, 600, 360)
    ptr(svg, 'pointerdown', 4, 800, 360)
    ptr(svg, 'pointermove', 3, 500, 360)
    ptr(svg, 'pointermove', 4, 900, 360)
    expect(vbOf(svg).w).toBeCloseTo(zoomed.w / 2, 0)
  })

  it('a pinch is never a click: nothing under either finger opens', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    twoDown(under, 700, 360, 200)
    twoMove(svg, 700, 360, 400)
    ptr(svg, 'pointerup', 1, 500, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    ptr(svg, 'pointerup', 2, 900, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(opened).not.toHaveBeenCalled()
  })

  it('a pinch that never moved is not a click either', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    twoDown(under, 700, 360, 200)
    ptr(svg, 'pointerup', 1, 600, 360)
    ptr(svg, 'pointerup', 2, 800, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(opened).not.toHaveBeenCalled()
  })
})

describe('what does not change (#1813)', () => {
  it('a plain tap still reaches what is under the finger', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    ptr(under, 'pointerdown', 1, 700, 360)
    ptr(under, 'pointerup', 1, 700, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('a tap after a pinch has finished still opens what it opens', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    twoDown(svg, 700, 360, 200)
    twoMove(svg, 700, 360, 400)
    ptr(svg, 'pointerup', 1, 500, 360)
    ptr(svg, 'pointerup', 2, 900, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    opened.mockClear()
    ptr(under, 'pointerdown', 5, 700, 360)
    ptr(under, 'pointerup', 5, 700, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('one finger pans', () => {
    const { svg } = mount()
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(svg, 'pointermove', 1, 360, 330)
    const vb = vbOf(svg)
    expect(vb.x).toBeCloseTo(-60, 0)
    expect(vb.y).toBeCloseTo(-30, 0)
    expect(vb.w).toBeCloseTo(FRAME_W, 3)
  })

  it('a mouse drag pans, and the click that ends it is swallowed', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    ptr(under, 'pointerdown', 1, 300, 300, 'mouse')
    ptr(svg, 'pointermove', 1, 360, 330, 'mouse')
    ptr(svg, 'pointerup', 1, 360, 330, 'mouse')
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const vb = vbOf(svg)
    expect(vb.x).toBeCloseTo(-60, 0)
    expect(opened).not.toHaveBeenCalled()
  })

  it('the wheel zooms about the pointer', () => {
    const { svg } = mount()
    svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, clientX: 700, clientY: 360, bubbles: true, cancelable: true }))
    flushSync()
    expect(vbOf(svg).w).toBeLessThan(FRAME_W)
  })
})

describe('a touch whose end never arrived leaves no ghost finger (#1813)', () => {
  it('a new primary touch is one finger: it pans by its travel and does not zoom', () => {
    const { svg } = mount()
    ptr(svg, 'pointerdown', 1, 300, 300) // its pointerup never reaches the map
    ptr(svg, 'pointerdown', 2, 600, 300, 'touch', true)
    ptr(svg, 'pointermove', 2, 660, 330)
    const vb = vbOf(svg)
    expect(vb.w).toBeCloseTo(FRAME_W, 3)
    expect(vb.x).toBeCloseTo(-60, 0)
    expect(vb.y).toBeCloseTo(-30, 0)
  })

  it('a plain tap done the same way still reaches what is under the finger', () => {
    const { svg } = mount()
    const under = svg.querySelector('.camera') as Element
    const opened = vi.fn()
    under.addEventListener('click', opened)
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(under, 'pointerdown', 2, 700, 360, 'touch', true)
    ptr(under, 'pointerup', 2, 700, 360)
    under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(opened).toHaveBeenCalledTimes(1)
  })
})
