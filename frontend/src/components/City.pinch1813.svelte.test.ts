// SPDX-License-Identifier: AGPL-3.0-only
//
// #1813: two fingers on the city zoom it. Written from the issue alone. What is read is what the reader sees:
// the camera (through onCameraChange, as City.pan1625's tests do) and whether a click stood on the building
// under the finger. Pointer events carry a pointerId and pointerType. jsdom lays nothing out, so the svg's
// rectangle is stubbed at the stage's own size (1400 x 700), where one client pixel is one stage unit.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { mockupEstate } from '../lib/city/fixture'
import { layoutGround } from '../lib/city/layout'
import { IK, VK, STOP_HEIGHT, cityFitS, clampCentre } from '../lib/city/project'
import City from './City.svelte'

type Pt = [number, number]
const ground = layoutGround(mockupEstate())
const LAN1 = ground.districts[0].buildings[0].id
const S_MIN = cityFitS(ground.townBounds)
const S_MAX = STOP_HEIGHT.street

beforeEach(() => {
  touching.clear()
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList) as typeof window.matchMedia
})
afterEach(() => {
  // @ts-expect-error jsdom has none
  delete window.matchMedia
})

function mount() {
  const cam = { S: NaN, centre: [NaN, NaN] as Pt }
  const r = render(City, { props: { stop: 'district', ground, onCameraChange: (s: number, c: Pt) => ((cam.S = s), (cam.centre = c)) } })
  flushSync()
  const svg = r.container.querySelector('svg') as SVGSVGElement
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1400, height: 700, right: 1400, bottom: 700, x: 0, y: 0 }) as DOMRect
  svg.setPointerCapture = () => {}
  svg.releasePointerCapture = () => {}
  return { ...r, svg, cam }
}

/** The ground point under a client position, for a camera. */
const groundAt = (S: number, c: Pt, x: number, y: number): Pt => [c[0] + (x - 700) / (IK * S), c[1] + (y - 350) / (VK * S)]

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
function twoDown(t: Element, mx = 700, my = 350, d = 200) {
  ptr(t, 'pointerdown', 1, mx - d / 2, my)
  ptr(t, 'pointerdown', 2, mx + d / 2, my)
}
function twoMove(svg: Element, mx: number, my: number, d: number) {
  ptr(svg, 'pointermove', 1, mx - d / 2, my)
  ptr(svg, 'pointermove', 2, mx + d / 2, my)
}
const stopOf = (c: HTMLElement) => c.querySelector('.city')?.getAttribute('data-stop')

describe('two fingers zoom the city (#1813)', () => {
  it('sanity: the fixture leaves room to pinch both ways', () => {
    expect(S_MIN).toBeLessThan(STOP_HEIGHT.district)
    expect(S_MAX).toBeGreaterThan(STOP_HEIGHT.district)
  })

  it('fingers moving apart zoom in by the ratio of the distances', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    twoDown(svg, 700, 350, 200)
    twoMove(svg, 700, 350, 300)
    expect(cam.S).toBeCloseTo(s0 * 1.5, 3)
  })

  it('fingers moving together zoom out by the ratio of the distances', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    twoDown(svg, 700, 350, 300)
    twoMove(svg, 700, 350, 200)
    expect(cam.S).toBeCloseTo(s0 / 1.5, 3)
  })

  it('keeps the ground under the middle of the fingers under it, off the centre too', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    const c0: Pt = [...cam.centre] as Pt
    twoDown(svg, 600, 300, 200)
    const under = groundAt(s0, c0, 600, 300)
    twoMove(svg, 600, 300, 260)
    expect(cam.S).toBeCloseTo(s0 * 1.3, 3)
    // Where the middle's point would leave the centre, the pan limits hold it: ask for what they allow.
    const want = clampCentre([under[0] - (600 - 700) / (IK * cam.S), under[1] - (300 - 350) / (VK * cam.S)], ground.bounds)
    expect(cam.centre[0]).toBeCloseTo(want[0], 3)
    expect(cam.centre[1]).toBeCloseTo(want[1], 3)
  })

  it('keeps it under the middle while both fingers travel the same way', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    const c0: Pt = [...cam.centre] as Pt
    twoDown(svg, 700, 350, 200)
    const under = groundAt(s0, c0, 700, 350)
    twoMove(svg, 760, 380, 200) // the middle travels, the distance does not
    expect(cam.S).toBeCloseTo(s0, 6)
    const want = clampCentre([under[0] - (760 - 700) / (IK * s0), under[1] - (380 - 350) / (VK * s0)], ground.bounds)
    expect(cam.centre[0]).toBeCloseTo(want[0], 3)
    expect(cam.centre[1]).toBeCloseTo(want[1], 3)
  })

  it('stays within the stops the slider spans, and at a limit pinching further neither zooms nor pans', () => {
    const { svg, cam } = mount()
    twoDown(svg, 700, 350, 100)
    twoMove(svg, 700, 350, 5000)
    expect(cam.S).toBeCloseTo(S_MAX, 6)
    const closest = { S: cam.S, centre: [...cam.centre] }
    twoMove(svg, 700, 350, 6000)
    twoMove(svg, 740, 360, 6400)
    expect(cam.S).toBeCloseTo(closest.S, 6)
    expect(cam.centre).toEqual(closest.centre)
    ptr(svg, 'pointerup', 1, 0, 0)
    ptr(svg, 'pointerup', 2, 0, 0)

    twoDown(svg, 700, 350, 5000)
    twoMove(svg, 700, 350, 50)
    expect(cam.S).toBeCloseTo(S_MIN, 6)
    const widest = { S: cam.S, centre: [...cam.centre] }
    twoMove(svg, 700, 350, 20)
    twoMove(svg, 660, 340, 10)
    expect(cam.S).toBeCloseTo(widest.S, 6)
    expect(cam.centre).toEqual(widest.centre)
  })

  it('does not jump when the second finger lands, and the first keeps panning from where it was', () => {
    const { svg, cam } = mount()
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(svg, 'pointermove', 1, 400, 300)
    const panned = { S: cam.S, centre: [...cam.centre] }
    ptr(svg, 'pointerdown', 2, 900, 300)
    expect(cam.S).toBe(panned.S)
    expect(cam.centre).toEqual(panned.centre)
  })

  it('does not jump when one finger lifts, and the other goes on panning from where it is', () => {
    const { svg, cam } = mount()
    twoDown(svg, 700, 350, 200)
    twoMove(svg, 700, 350, 300)
    const zoomed = { S: cam.S, centre: [...cam.centre] as Pt }
    expect(zoomed.S).toBeGreaterThan(STOP_HEIGHT.district)
    ptr(svg, 'pointerup', 2, 850, 350)
    expect(cam.S).toBe(zoomed.S)
    expect(cam.centre).toEqual(zoomed.centre)
    // Finger 1 is at x 550 and moves 40 px right: the map follows it.
    ptr(svg, 'pointermove', 1, 590, 350)
    const want = clampCentre([zoomed.centre[0] - 40 / (IK * zoomed.S), zoomed.centre[1]], ground.bounds)
    expect(cam.S).toBeCloseTo(zoomed.S, 6)
    expect(cam.centre[0]).toBeCloseTo(want[0], 4)
    expect(cam.centre[1]).toBeCloseTo(want[1], 4)
  })

  it('a third finger is ignored', () => {
    const { svg, cam } = mount()
    const c0 = [...cam.centre]
    twoDown(svg, 700, 350, 200)
    ptr(svg, 'pointerdown', 3, 100, 100)
    ptr(svg, 'pointermove', 3, 50, 600)
    expect(cam.centre).toEqual(c0)
    twoMove(svg, 700, 350, 300)
    const zoomed = { S: cam.S, centre: [...cam.centre] }
    expect(zoomed.S).toBeCloseTo(STOP_HEIGHT.district * 1.5, 3)
    ptr(svg, 'pointermove', 3, 10, 10)
    ptr(svg, 'pointerup', 3, 10, 10)
    expect(cam.S).toBe(zoomed.S)
    expect(cam.centre).toEqual(zoomed.centre)
  })

  it('pointercancel on either finger ends the pinch without a jump, and a later pinch works', () => {
    const { svg, cam } = mount()
    twoDown(svg, 700, 350, 200)
    twoMove(svg, 700, 350, 240)
    const zoomed = { S: cam.S, centre: [...cam.centre] }
    expect(zoomed.S).toBeCloseTo(STOP_HEIGHT.district * 1.2, 3)
    ptr(svg, 'pointercancel', 1, 580, 350)
    expect(cam.S).toBe(zoomed.S)
    expect(cam.centre).toEqual(zoomed.centre)
    ptr(svg, 'pointermove', 1, 100, 100)
    expect(cam.S).toBe(zoomed.S)
    expect(cam.centre).toEqual(zoomed.centre)
    ptr(svg, 'pointercancel', 2, 820, 350)
    // Inside the limits: 13.2 x 1.25 = 16.5, under the largest scale of 17.
    ptr(svg, 'pointerdown', 3, 600, 350)
    ptr(svg, 'pointerdown', 4, 800, 350)
    ptr(svg, 'pointermove', 3, 575, 350)
    ptr(svg, 'pointermove', 4, 825, 350)
    expect(cam.S).toBeCloseTo(zoomed.S * 1.25, 3)
  })

  it('a pinch is never a click: nothing under either finger is stood on', async () => {
    const { svg, container, cam } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    twoDown(building, 700, 350, 200)
    twoMove(svg, 700, 350, 300)
    expect(cam.S).toBeGreaterThan(STOP_HEIGHT.district) // it really was a pinch
    ptr(svg, 'pointerup', 1, 550, 350)
    await fireEvent.click(building)
    ptr(svg, 'pointerup', 2, 850, 350)
    await fireEvent.click(building)
    flushSync()
    expect(stopOf(container)).toBe('district')
  })

  it('a pinch that never moved is not a click either', async () => {
    const { container } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    twoDown(building, 700, 350, 200)
    ptr(building, 'pointerup', 1, 600, 350)
    ptr(building, 'pointerup', 2, 800, 350)
    await fireEvent.click(building)
    flushSync()
    expect(stopOf(container)).toBe('district')
  })
})

describe('what does not change (#1813)', () => {
  it('a plain tap on a building still stands on it', async () => {
    const { container } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    ptr(building, 'pointerdown', 1, 700, 350)
    ptr(building, 'pointerup', 1, 700, 350)
    await fireEvent.click(building)
    flushSync()
    expect(stopOf(container)).toBe('street')
  })

  it('a tap after a pinch has finished still stands on what it taps', async () => {
    const { svg, container } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    twoDown(svg, 700, 350, 200)
    twoMove(svg, 700, 350, 300)
    ptr(svg, 'pointerup', 1, 550, 350)
    ptr(svg, 'pointerup', 2, 850, 350)
    ptr(building, 'pointerdown', 5, 700, 350)
    ptr(building, 'pointerup', 5, 700, 350)
    await fireEvent.click(building)
    flushSync()
    expect(stopOf(container)).toBe('street')
  })

  it('one finger pans', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    const c0: Pt = [...cam.centre] as Pt
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(svg, 'pointermove', 1, 360, 300)
    expect(cam.S).toBe(s0)
    const want = clampCentre([c0[0] - 60 / (IK * s0), c0[1]], ground.bounds)
    expect(cam.centre[0]).toBeCloseTo(want[0], 4)
    expect(cam.centre).not.toEqual(c0)
  })

  it('a mouse drag pans and does not stand on what it ends over', async () => {
    const { svg, container, cam } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    const c0 = [...cam.centre]
    ptr(building, 'pointerdown', 1, 300, 300, 'mouse')
    ptr(svg, 'pointermove', 1, 400, 330, 'mouse')
    ptr(svg, 'pointerup', 1, 400, 330, 'mouse')
    await fireEvent.click(building)
    flushSync()
    expect(cam.centre).not.toEqual(c0)
    expect(stopOf(container)).toBe('district')
  })
})

describe('a touch whose end never arrived leaves no ghost finger (#1813)', () => {
  it('a new primary touch is one finger: it pans by its travel and does not zoom', () => {
    const { svg, cam } = mount()
    const s0 = cam.S
    const c0: Pt = [...cam.centre] as Pt
    ptr(svg, 'pointerdown', 1, 300, 300) // its pointerup never reaches the map
    ptr(svg, 'pointerdown', 2, 600, 300, 'touch', true)
    ptr(svg, 'pointermove', 2, 660, 300)
    expect(cam.S).toBe(s0)
    const want = clampCentre([c0[0] - 60 / (IK * s0), c0[1]], ground.bounds)
    expect(cam.centre[0]).toBeCloseTo(want[0], 4)
    expect(cam.centre[1]).toBeCloseTo(want[1], 4)
    expect(cam.centre).not.toEqual(c0)
  })

  it('a plain tap done the same way still stands on what it taps', async () => {
    const { svg, container } = mount()
    const building = container.querySelector('[data-cid="' + LAN1 + '"]') as Element
    ptr(svg, 'pointerdown', 1, 300, 300)
    ptr(building, 'pointerdown', 2, 700, 350, 'touch', true)
    ptr(building, 'pointerup', 2, 700, 350)
    await fireEvent.click(building)
    flushSync()
    expect(stopOf(container)).toBe('street')
  })
})
