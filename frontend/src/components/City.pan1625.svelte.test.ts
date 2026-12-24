// SPDX-License-Identifier: AGPL-3.0-only
//
// #1625: a pan that starts while the 620 ms stop-to-stop zoom is still
// running must keep the zoom's target height. The camera is read through
// onCameraChange (the same hook #869 uses), and the animation is driven
// by hand: requestAnimationFrame and performance.now are replaced so each
// frame is stepped deterministically, never waited for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync, tick } from 'svelte'
import { mockupEstate } from '../lib/city/fixture'
import { layoutGround } from '../lib/city/layout'
import { STOP_HEIGHT, cityFitS } from '../lib/city/project'
import City from './City.svelte'

const ground = layoutGround(mockupEstate())
// The first district's first building, found rather than named.
const LAN1 = ground.districts[0].buildings[0].id
type Pt = [number, number]

function matchMedia(matches: boolean) {
  window.matchMedia = ((query: string) =>
    ({ matches, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList) as typeof window.matchMedia
}

const key = (el: Element, k: string, shift = false) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true }))
  flushSync()
}

// A hand-driven clock and frame queue.
let now = 1000
let frames = new Map<number, FrameRequestCallback>()
let nextId = 1
const origRaf = window.requestAnimationFrame
const origCaf = window.cancelAnimationFrame

function runFrame(dtMs: number) {
  now += dtMs
  const due = [...frames.values()]
  frames = new Map()
  for (const cb of due) cb(now)
  flushSync()
}
/** Steps well past the 620 ms move until nothing is left to animate. */
function drain() {
  for (let i = 0; i < 40 && frames.size > 0; i++) runFrame(100)
  expect(frames.size).toBe(0)
}

beforeEach(() => {
  now = 1000
  frames = new Map()
  nextId = 1
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++
    frames.set(id, cb)
    return id
  }) as typeof window.requestAnimationFrame
  window.cancelAnimationFrame = ((id: number) => {
    frames.delete(id)
  }) as typeof window.cancelAnimationFrame
  matchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  window.requestAnimationFrame = origRaf
  window.cancelAnimationFrame = origCaf
  // @ts-expect-error jsdom has none; tests that set one put it back
  delete window.matchMedia
})

function camera() {
  const cam = { S: NaN, centre: [NaN, NaN] as Pt }
  return { cam, onCameraChange: (s: number, c: Pt) => ((cam.S = s), (cam.centre = c)) }
}

/** Mounts at the district stop (S=11), then moves the slider to the
 * street stop (target 17) and steps the zoom to part-way. */
async function midZoom() {
  const c = camera()
  const r = render(City, { props: { stop: 'district', ground, onCameraChange: c.onCameraChange } })
  flushSync()
  expect(c.cam.S).toBe(STOP_HEIGHT.district)
  const zoomTarget = STOP_HEIGHT.street
  await r.rerender({ stop: 'street', ground, onCameraChange: c.onCameraChange })
  flushSync()
  runFrame(300)
  // Sanity: really part-way, so a pan lands in the middle of a zoom.
  expect(c.cam.S).toBeGreaterThan(STOP_HEIGHT.district)
  expect(c.cam.S).toBeLessThan(zoomTarget)
  return { ...r, cam: c.cam, zoomTarget }
}

/** The centre a click/focus lands on with no zoom involved: the same
 * action under reduced motion, where it lands at once. */
async function referenceCentre(act: (container: HTMLElement) => Promise<void> | void): Promise<Pt> {
  matchMedia(true)
  const c = camera()
  const r = render(City, { props: { stop: 'district', ground, onCameraChange: c.onCameraChange } })
  flushSync()
  await act(r.container)
  const out = [...c.cam.centre] as Pt
  r.unmount()
  matchMedia(false)
  return out
}

const minimapClick = async (container: HTMLElement) => {
  await fireEvent.click(container.querySelector('.mini button.look') as Element, { clientX: 40, clientY: 30 })
  flushSync()
}
const focusMove = async (container: HTMLElement) => {
  key(container.querySelector('.plate[tabindex="0"]') as Element, 'ArrowRight')
  await tick()
  flushSync()
}

describe('a pan during the stop zoom keeps the zoom target (#1625)', () => {
  it('arrow-key pan (Shift+arrow) mid-zoom ends at the stop height, moved off the zoom centre', async () => {
    const { container, cam, zoomTarget } = await midZoom()
    const before: Pt = [...cam.centre] as Pt
    key(container.querySelector('.plate[tabindex="0"]') as Element, 'ArrowLeft', true)
    drain()
    expect(cam.S).toBeCloseTo(zoomTarget, 6)
    expect(cam.centre).not.toEqual(before)
  })

  it('mini-map click mid-zoom ends at the stop height, centred where it was clicked', async () => {
    const want = await referenceCentre(minimapClick)
    const { container, cam, zoomTarget } = await midZoom()
    await minimapClick(container)
    drain()
    expect(cam.S).toBeCloseTo(zoomTarget, 6)
    expect(cam.centre[0]).toBeCloseTo(want[0], 6)
    expect(cam.centre[1]).toBeCloseTo(want[1], 6)
  })

  it('keyboard focus move mid-zoom ends at the stop height, centred on the focused building', async () => {
    const want = await referenceCentre(focusMove)
    const { container, cam, zoomTarget } = await midZoom()
    await focusMove(container)
    drain()
    expect(cam.S).toBeCloseTo(zoomTarget, 6)
    expect(cam.centre[0]).toBeCloseTo(want[0], 6)
    expect(cam.centre[1]).toBeCloseTo(want[1], 6)
  })

  it('a drag mid-zoom ends at the stop height', async () => {
    const { container, cam, zoomTarget } = await midZoom()
    const before: Pt = [...cam.centre] as Pt
    const svg = container.querySelector('svg') as unknown as EventTarget
    // jsdom has no pointer capture; a confirmed drag asks for it.
    ;(svg as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {}
    svg.dispatchEvent(new PointerEvent('pointerdown', { clientX: 0, clientY: 0, button: 0, pointerId: 1, bubbles: true }))
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 80, clientY: 50, pointerId: 1, bubbles: true }))
    svg.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }))
    flushSync()
    drain()
    expect(cam.S).toBeCloseTo(zoomTarget, 6)
    expect(cam.centre).not.toEqual(before)
  })

  it('guard: a pan with no zoom in progress keeps the height it has and moves the centre', () => {
    const c = camera()
    const { container } = render(City, { props: { stop: 'district', ground, onCameraChange: c.onCameraChange } })
    flushSync()
    const s0 = c.cam.S
    const before: Pt = [...c.cam.centre] as Pt
    key(container.querySelector('.plate[tabindex="0"]') as Element, 'ArrowLeft', true)
    drain()
    expect(c.cam.S).toBe(s0)
    expect(s0).toBe(STOP_HEIGHT.district)
    expect(c.cam.centre).not.toEqual(before)
  })

  it('standing on a building mid-zoom saves the zoom target, so Escape returns to the stop height', async () => {
    const c = camera()
    const r = render(City, { props: { stop: 'city', ground, onCameraChange: c.onCameraChange } })
    flushSync()
    const cityS = cityFitS(ground.townBounds)
    expect(c.cam.S).toBeCloseTo(cityS, 6)
    await r.rerender({ stop: 'district', ground, onCameraChange: c.onCameraChange })
    flushSync()
    runFrame(300)
    expect(c.cam.S).toBeGreaterThan(cityS)
    expect(c.cam.S).toBeLessThan(STOP_HEIGHT.district)

    await fireEvent.click(r.container.querySelector('[data-cid="' + LAN1 + '"]') as Element)
    flushSync()
    drain()
    expect(r.container.querySelector('.city')?.getAttribute('data-stop')).toBe('street')
    expect(c.cam.S).toBeCloseTo(STOP_HEIGHT.street, 6)

    key(document.body, 'Escape')
    drain()
    expect(r.container.querySelector('.city')?.getAttribute('data-stop')).toBe('district')
    expect(c.cam.S).toBeCloseTo(STOP_HEIGHT.district, 6)
  })
})

// #1547: the .city element says whether the camera is moving, for anything
// that waits on it. Frames are stepped by hand, never waited for.
describe('data-camera says whether the camera is moving (#1547)', () => {
  const cameraOf = (c: HTMLElement) => c.querySelector('.city')?.getAttribute('data-camera')

  it('is still at rest, moving from the moment a move is asked for, still on the frame that draws its end', async () => {
    const c = camera()
    const r = render(City, { props: { stop: 'district', ground, onCameraChange: c.onCameraChange } })
    flushSync()
    expect(cameraOf(r.container)).toBe('still')
    await r.rerender({ stop: 'street', ground, onCameraChange: c.onCameraChange })
    flushSync()
    expect(cameraOf(r.container)).toBe('moving') // before any frame has run
    runFrame(300)
    expect(cameraOf(r.container)).toBe('moving')
    runFrame(100)
    expect(c.cam.S).toBeLessThan(STOP_HEIGHT.street) // 400 ms of 620: not yet the end
    expect(cameraOf(r.container)).toBe('moving')
    runFrame(300) // past the end: this frame draws it
    expect(c.cam.S).toBeCloseTo(STOP_HEIGHT.street, 6)
    expect(cameraOf(r.container)).toBe('still')
  })

  it('is still straight away under reduced motion', async () => {
    matchMedia(true)
    const c = camera()
    const r = render(City, { props: { stop: 'district', ground, onCameraChange: c.onCameraChange } })
    flushSync()
    await r.rerender({ stop: 'street', ground, onCameraChange: c.onCameraChange })
    flushSync()
    expect(c.cam.S).toBeCloseTo(STOP_HEIGHT.street, 6)
    expect(cameraOf(r.container)).toBe('still')
  })

  it('a drag that interrupts a move makes it still', async () => {
    const { container } = await midZoom()
    expect(cameraOf(container)).toBe('moving')
    const svg = container.querySelector('svg') as unknown as EventTarget
    ;(svg as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {}
    svg.dispatchEvent(new PointerEvent('pointerdown', { clientX: 0, clientY: 0, button: 0, pointerId: 1, bubbles: true }))
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 80, clientY: 50, pointerId: 1, bubbles: true }))
    flushSync()
    expect(cameraOf(container)).toBe('still')
  })

  it('a pinch that interrupts a move makes it still', async () => {
    const { container } = await midZoom()
    expect(cameraOf(container)).toBe('moving')
    const svg = container.querySelector('svg') as SVGSVGElement
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1400, height: 700, right: 1400, bottom: 700, x: 0, y: 0 }) as DOMRect
    svg.setPointerCapture = () => {}
    svg.releasePointerCapture = () => {}
    const ptr = (type: string, id: number, x: number, primary: boolean) => {
      svg.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: primary, clientX: x, clientY: 350, button: 0, bubbles: true, cancelable: true }))
      flushSync()
    }
    ptr('pointerdown', 1, 600, true)
    ptr('pointerdown', 2, 800, false)
    ptr('pointermove', 1, 550, true)
    ptr('pointermove', 2, 850, false)
    expect(cameraOf(container)).toBe('still')
  })
})
