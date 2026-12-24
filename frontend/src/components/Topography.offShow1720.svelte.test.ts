// SPDX-License-Identifier: AGPL-3.0-only
//
// #1720: while Topography is not the scene on show (the deck keeps a neighbour mounted just off screen, so the
// component can be alive while appState.view is another scene), its drawing does not change and it asks for no
// animation frame, timer-driven change included. When it is on show again it carries on with current data.
// Written from the issue alone: what is read is the map's own markup, the frame and timer requests, and the clock.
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

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { zonesState } from '../lib/zones.svelte'
import { tunnelsState } from '../lib/tunnels.svelte'
import { altitudeStopState } from '../lib/altitudeStop.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { emptyFilters } from '../lib/types'
import Topography from './Topography.svelte'

const stats = (eventsPerSecond: number) => ({ eventsPerSecond }) as never

beforeEach(() => {
  vi.useFakeTimers()
  themeLoader.reset()
  appState.devices = []
  appState.events = []
  appState.filters = emptyFilters()
  appState.view = 'topography'
  appState.stats = stats(0)
  authState.role = 'admin'
  zonesState.pushed = []
  tunnelsState.byDevice = new Map()
  altitudeStopState.stop = 'zones'
  cityViewState.enabled = true
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  appState.stats = null as never
})

const map = (c: HTMLElement) => c.querySelector('.stage svg')!
/** The map as drawn, to compare before and after. */
const drawn = (c: HTMLElement) => new XMLSerializer().serializeToString(map(c))
const motes = (c: HTMLElement) => c.querySelectorAll('.mote').length

function mount() {
  const r = render(Topography)
  flushSync()
  return r.container as HTMLElement
}

describe('Topography off show keeps still (#1720)', () => {
  it('on show, traffic drops a mote on the map (the thing that moves)', () => {
    const c = mount()
    appState.stats = stats(5)
    flushSync()
    expect(motes(c)).toBe(1)
  })

  it('off show, traffic starting does not change the drawing', () => {
    const c = mount()
    appState.view = 'fall'
    flushSync()
    const before = drawn(c)
    appState.stats = stats(5)
    flushSync()
    expect(motes(c), 'no mote is dropped').toBe(0)
    expect(drawn(c)).toBe(before)
  })

  it('off show from the start, with traffic flowing, draws no mote', () => {
    appState.view = 'fall'
    appState.stats = stats(5)
    const c = mount()
    expect(motes(c)).toBe(0)
  })

  it('off show, it asks for no animation frame and starts no timer over a minute of changing data', () => {
    const c = mount()
    appState.view = 'fall'
    flushSync()
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    const interval = vi.spyOn(globalThis, 'setInterval')
    const before = drawn(c)
    const timers = vi.getTimerCount()
    for (let i = 1; i <= 6; i++) {
      appState.stats = stats(i % 2 ? 7 : 0)
      flushSync()
      vi.advanceTimersByTime(10_000)
      flushSync()
    }
    expect(raf).not.toHaveBeenCalled()
    expect(timeout).not.toHaveBeenCalled()
    expect(interval).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers)
    expect(drawn(c)).toBe(before)
  })

  it('back on show it carries on with current data, not the data it last drew', () => {
    const c = mount()
    appState.view = 'fall'
    flushSync()
    appState.stats = stats(5)
    flushSync()
    expect(motes(c)).toBe(0)
    appState.view = 'topography'
    flushSync()
    expect(motes(c), 'traffic is flowing now').toBe(1)
    appState.view = 'fall'
    appState.stats = stats(0)
    flushSync()
    appState.view = 'topography'
    flushSync()
    expect(motes(c), 'traffic stopped while away').toBe(0)
  })
})
