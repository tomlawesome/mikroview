// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573: the reload waits for the fall's columns. The fall loads its own
// rule tables and first event window after the app's first load, so
// dataIn() holds the arrival until the visible screen's `.fall` carries
// `data-ready` (at most 3000 ms), then plays the usual sequence.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginReload, DARK_MAX_MS } from './reloadFx'

function reduce(on: boolean) {
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: on, addEventListener() {}, removeEventListener() {} }) as unknown as typeof window.matchMedia
}

function el(tag: string, cls?: string): HTMLElement {
  const e = document.createElement(tag)
  if (cls) e.setAttribute('class', cls)
  return e
}

function svgBand(): Element {
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
  g.setAttribute('class', 'band')
  return g
}

// #main-content > .fall > .rig(svg) with n columns
function buildScreen(ready: boolean, n = 3) {
  const main = el('main')
  main.id = 'main-content'
  const fall = el('div', 'fall')
  if (ready) fall.setAttribute('data-ready', '')
  const rig = el('div', 'rig')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  rig.replaceChildren(svg)
  fall.replaceChildren(rig)
  main.replaceChildren(fall)
  document.body.replaceChildren(main)
  const addBands = (k: number) => {
    for (let i = 0; i < k; i++) svg.appendChild(svgBand())
  }
  addBands(n)
  return { fall, svg, addBands, bands: () => [...svg.querySelectorAll('g.band')] }
}

const body = () => document.body.classList

beforeEach(() => {
  vi.useFakeTimers()
  reduce(false)
  document.body.className = ''
  document.body.replaceChildren()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the reload arrival waits for the fall (#1573)', () => {
  it('plays at once when there is no fall on the screen', () => {
    const main = el('main')
    main.id = 'main-content'
    document.body.replaceChildren(main)
    const fx = beginReload()
    expect(body().contains('reload-dark')).toBe(true)
    fx.dataIn()
    expect(body().contains('reload-dark')).toBe(false)
    expect(body().contains('ak-bar')).toBe(true)
    expect(body().contains('ak-strip')).toBe(true)
    vi.advanceTimersByTime(450)
    expect(body().contains('ak-fb')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('ak-bar')).toBe(false)
  })

  it('plays at once when the fall is already ready, striking its columns at +100', () => {
    const s = buildScreen(true)
    const fx = beginReload()
    fx.dataIn()
    expect(body().contains('ak-bar')).toBe(true)
    expect(body().contains('reload-dark')).toBe(false)
    vi.advanceTimersByTime(99)
    expect(s.bands().some((b) => b.classList.contains('strike'))).toBe(false)
    vi.advanceTimersByTime(1)
    expect(s.bands().every((b) => b.classList.contains('strike'))).toBe(true)
    vi.advanceTimersByTime(350)
    expect(body().contains('ak-fb')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(body().contains('reload')).toBe(false)
    expect(s.bands().some((b) => b.classList.contains('strike'))).toBe(false)
  })

  it('holds the page while the fall is not ready, then plays from data-ready', () => {
    const s = buildScreen(false, 0)
    const fx = beginReload()
    fx.dataIn()
    vi.advanceTimersByTime(1000)
    expect(body().contains('reload-dark')).toBe(true)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('ak-strip')).toBe(false)
    // the columns are drawn, then the fall reports ready
    s.addBands(3)
    s.fall.setAttribute('data-ready', '')
    // let the observer / poll the build uses notice it
    vi.advanceTimersByTime(50)
    expect(body().contains('ak-bar')).toBe(true)
    expect(body().contains('ak-strip')).toBe(true)
    expect(body().contains('reload-dark')).toBe(false)
    vi.advanceTimersByTime(150)
    const bands = s.bands()
    expect(bands.length).toBe(3)
    expect(bands.every((b) => b.classList.contains('strike'))).toBe(true)
    vi.advanceTimersByTime(400)
    expect(body().contains('ak-fb')).toBe(true)
    vi.advanceTimersByTime(600)
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('ak-bar')).toBe(false)
  })

  it('plays anyway at the 3000 ms cap when the fall never gets ready', () => {
    const s = buildScreen(false)
    const fx = beginReload()
    fx.dataIn()
    vi.advanceTimersByTime(2900)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('reload-dark')).toBe(true)
    vi.advanceTimersByTime(150)
    expect(body().contains('ak-bar')).toBe(true)
    expect(body().contains('reload-dark')).toBe(false)
    vi.advanceTimersByTime(100)
    expect(s.bands().every((b) => b.classList.contains('strike'))).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(body().contains('reload')).toBe(false)
  })

  it('cancel during the wait clears every class and nothing plays later', () => {
    const s = buildScreen(false)
    const fx = beginReload()
    fx.dataIn()
    vi.advanceTimersByTime(500)
    fx.cancel()
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('reload-dark')).toBe(false)
    expect(body().contains('journey')).toBe(false)
    s.fall.setAttribute('data-ready', '')
    vi.advanceTimersByTime(5000)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('ak-strip')).toBe(false)
    expect(body().contains('ak-fb')).toBe(false)
    expect(s.bands().some((b) => b.classList.contains('strike'))).toBe(false)
  })

  it('reduced motion fades at once, without waiting for the fall', () => {
    reduce(true)
    buildScreen(false)
    const fx = beginReload()
    expect(body().contains('reload-fade')).toBe(true)
    fx.dataIn()
    expect(body().contains('reload-in')).toBe(true)
    vi.advanceTimersByTime(300)
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('reload-fade')).toBe(false)
  })
})

describe('the reload gives up waiting for the first data (#1573)', () => {
  const noFall = () => {
    const main = el('main')
    main.id = 'main-content'
    document.body.replaceChildren(main)
  }

  it('exports the deadline as 4000 ms', () => {
    expect(DARK_MAX_MS).toBe(4000)
  })

  it('stays dark until the deadline, then plays by itself', () => {
    noFall()
    beginReload()
    vi.advanceTimersByTime(DARK_MAX_MS - 1)
    expect(body().contains('reload-dark')).toBe(true)
    expect(body().contains('ak-bar')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(body().contains('reload-dark')).toBe(false)
    expect(body().contains('ak-bar')).toBe(true)
    expect(body().contains('ak-strip')).toBe(true)
    vi.advanceTimersByTime(450)
    expect(body().contains('ak-fb')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(body().contains('reload')).toBe(false)
  })

  it('a later dataIn() after the deadline plays nothing more', () => {
    noFall()
    const fx = beginReload()
    vi.advanceTimersByTime(DARK_MAX_MS + 1000)
    expect(body().contains('reload')).toBe(false)
    fx.dataIn()
    expect(body().contains('reload-dark')).toBe(false)
    expect(body().contains('ak-bar')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('reload')).toBe(false)
  })

  it('dataIn() mid-arrival after the deadline does not restart it', () => {
    noFall()
    const fx = beginReload()
    vi.advanceTimersByTime(DARK_MAX_MS + 100)
    expect(body().contains('ak-bar')).toBe(true)
    fx.dataIn()
    vi.advanceTimersByTime(900)
    expect(body().contains('reload')).toBe(false)
  })

  it('cancel() before the deadline: nothing plays at 4000 ms', () => {
    noFall()
    const fx = beginReload()
    vi.advanceTimersByTime(1000)
    fx.cancel()
    vi.advanceTimersByTime(DARK_MAX_MS * 2)
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('ak-strip')).toBe(false)
  })

  it('dataIn() first: nothing extra at 4000 ms', () => {
    noFall()
    const fx = beginReload()
    vi.advanceTimersByTime(100)
    fx.dataIn()
    vi.advanceTimersByTime(1000)
    expect(body().contains('reload')).toBe(false)
    vi.advanceTimersByTime(DARK_MAX_MS)
    expect(body().contains('reload')).toBe(false)
    expect(body().contains('ak-bar')).toBe(false)
    expect(body().contains('ak-strip')).toBe(false)
  })

  it('reduced motion: reload-in goes on at the deadline, then clears', () => {
    reduce(true)
    noFall()
    beginReload()
    vi.advanceTimersByTime(DARK_MAX_MS - 1)
    expect(body().contains('reload-in')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(body().contains('reload-in')).toBe(true)
    vi.advanceTimersByTime(300)
    expect(body().contains('reload')).toBe(false)
  })

  it('reduced motion: a later dataIn() adds no second arrival', () => {
    reduce(true)
    noFall()
    const fx = beginReload()
    vi.advanceTimersByTime(DARK_MAX_MS + 300)
    expect(body().contains('reload')).toBe(false)
    fx.dataIn()
    expect(body().contains('reload-in')).toBe(false)
  })
})
