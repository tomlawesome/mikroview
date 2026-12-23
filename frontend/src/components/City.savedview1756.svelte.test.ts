// SPDX-License-Identifier: AGPL-3.0-only
//
// #1756: Enter (or a click) on a surface stands on it and saves the view;
// Escape brings the saved view back. If Enter comes while a 620 ms camera
// move is still running, the saved view must be the one the camera was
// heading to -- zoom and pan both -- so Escape ends exactly there.
// The camera is read through onCameraChange. Time is driven by hand:
// requestAnimationFrame, cancelAnimationFrame and performance.now are
// replaced so each frame is stepped, never waited for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync, tick } from 'svelte'
import { mockupEstate } from '../lib/city/fixture'
import { layoutGround } from '../lib/city/layout'
import City from './City.svelte'

vi.setConfig({ testTimeout: 20000 })

const ground = layoutGround(mockupEstate())
const SECOND = ground.districts[0].buildings[1].id
type Pt = [number, number]
type View = { S: number; centre: Pt }

function matchMedia(matches: boolean) {
  window.matchMedia = ((query: string) =>
    ({ matches, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList) as typeof window.matchMedia
}

const key = (el: Element, k: string) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
  flushSync()
}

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

function mount(stop: 'district' | 'street' = 'district') {
  const cam: View = { S: NaN, centre: [NaN, NaN] }
  const onCameraChange = (s: number, c: Pt) => ((cam.S = s), (cam.centre = c))
  const r = render(City, { props: { stop, ground, onCameraChange } })
  flushSync()
  const view = (): View => ({ S: cam.S, centre: [...cam.centre] as Pt })
  const setStop = async (s: 'district' | 'street') => {
    await r.rerender({ stop: s, ground, onCameraChange })
    flushSync()
  }
  return { ...r, view, setStop }
}
type Rig = ReturnType<typeof mount>

const plate = (r: Rig) => r.container.querySelector('[data-cid][tabindex="0"]') as Element
const arrow = async (r: Rig) => {
  key(plate(r), 'ArrowRight')
  await tick()
  flushSync()
}
const enter = (r: Rig) => key(plate(r), 'Enter')
const escape = () => key(document.body, 'Escape')
const standing = (r: Rig) => r.container.querySelector('.city')?.getAttribute('data-stop') === 'street'

function expectView(got: View, want: View) {
  expect(got.S).toBeCloseTo(want.S, 6)
  expect(got.centre[0]).toBeCloseTo(want.centre[0], 6)
  expect(got.centre[1]).toBeCloseTo(want.centre[1], 6)
}

/** Stand (Enter) at a fixed moment, settle, Escape, settle; returns the view. */
function standAndSurface(r: Rig): View {
  enter(r)
  drain()
  escape()
  drain()
  return r.view()
}

describe('Enter during a running move saves where the move was heading (#1756)', () => {
  it('arrow walk still moving: Escape ends where the walk would have ended', async () => {
    const ref = mount()
    await arrow(ref)
    drain()
    const want = ref.view()
    ref.unmount()

    const r = mount()
    const start = r.view()
    await arrow(r)
    runFrame(300)
    const mid = r.view()
    expect(mid.centre).not.toEqual(start.centre)
    expect(mid.centre).not.toEqual(want.centre)
    const got = standAndSurface(r)
    expectView(got, want)
  })

  it('stop zoom still running: Escape ends at the zoom target, zoom and pan both', async () => {
    const ref = mount()
    await arrow(ref)
    drain()
    await arrow(ref)
    await ref.setStop('street')
    drain()
    const want = ref.view()
    ref.unmount()

    const r = mount()
    await arrow(r)
    drain()
    const before = r.view()
    // A second walk step and the stop change together: zoom and pan both
    // still moving when Enter comes.
    await arrow(r)
    await r.setStop('street')
    runFrame(300)
    const mid = r.view()
    expect(mid.S).toBeGreaterThan(before.S)
    expect(mid.S).toBeLessThan(want.S)
    expect(mid.centre).not.toEqual(want.centre)
    const got = standAndSurface(r)
    expectView(got, want)
  })
})

describe('guards: saved views that already hold', () => {
  it('Enter at rest, then Escape, returns to the exact starting view', async () => {
    const r = mount()
    await arrow(r)
    drain()
    const start = r.view()
    enter(r)
    drain()
    expect(standing(r)).toBe(true)
    escape()
    drain()
    expect(standing(r)).toBe(false)
    expectView(r.view(), start)
  })

  it('a drag that interrupts a move, then Enter and Escape, returns to where the drag left the view', async () => {
    const r = mount()
    await arrow(r)
    runFrame(300)
    const svg = r.container.querySelector('svg') as unknown as EventTarget
    ;(svg as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {}
    svg.dispatchEvent(new PointerEvent('pointerdown', { clientX: 0, clientY: 0, button: 0, pointerId: 1, bubbles: true }))
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 80, clientY: 50, pointerId: 1, bubbles: true }))
    svg.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }))
    flushSync()
    expect(frames.size).toBe(0)
    const dragged = r.view()
    const got = standAndSurface(r)
    expectView(got, dragged)
  })

  it('standing on a second surface from within the first keeps the first saved view', async () => {
    const r = mount()
    await arrow(r)
    drain()
    const start = r.view()
    enter(r)
    drain()
    await fireEvent.click(r.container.querySelector('[data-cid="' + SECOND + '"]') as Element)
    flushSync()
    drain()
    expect(standing(r)).toBe(true)
    escape()
    drain()
    expect(standing(r)).toBe(false)
    expectView(r.view(), start)
  })
})
