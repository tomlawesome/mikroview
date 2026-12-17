// SPDX-License-Identifier: AGPL-3.0-only
//
// #1623: the city view is opt-in. With it off (the default) the altitude
// slider has three stops and the map cannot open the city; with it on the
// slider is the seven-stop one it was. Set-up follows
// Topography.svelte.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { flushSync } from 'svelte'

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
import { topologyNavState } from '../lib/topologyNav.svelte'
import { altitudeStopState } from '../lib/altitudeStop.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import { portFilterState } from '../lib/portFilter.svelte'
import { servingState } from '../lib/serving.svelte'
import { mapTraceState } from '../lib/mapTrace.svelte'
import { emptyFilters } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'
import Topography from './Topography.svelte'

// The preferences saved for a person, as the server would hand them over.
function savedPrefs(prefs: Record<string, unknown>) {
  preferencesState.seedForTest(prefs)
}

function range(container: HTMLElement) {
  return container.querySelector<HTMLInputElement>('.alt-range')!
}

function move(container: HTMLElement, value: string) {
  const r = range(container)
  r.value = value
  r.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}

function ends(container: HTMLElement) {
  return [...container.querySelectorAll('.alt-end')].map((n) => n.textContent?.trim())
}

function mountedOneLane() {
  zonesState.pushed = [{ address: '192.0.2.1/24', network: '192.0.2.0', interface: 'bridge1', comment: 'LAN' }]
  appState.events = [
    clientEvent({
      id: 1,
      time: '2026-08-08T12:00:00Z',
      deviceId: 'router1',
      sourceIp: '192.0.2.20',
      inInterface: 'bridge1',
      srcIp: '192.0.2.20',
      srcHostName: 'desk',
      action: 'accept',
      ruleLabel: 'test-rule',
      chain: 'forward',
      raw: '',
      receivedAt: Date.now(),
    }),
  ]
}

function reset() {
  appState.devices = []
  appState.events = []
  appState.filters = emptyFilters()
  appState.view = 'topography'
  authState.role = 'admin'
  zonesState.pushed = []
  topologyNavState.pendingFlagId = null
  topologyNavState.pendingWatchId = null
  topologyNavState.pendingDescend = null
  topologyNavState.pendingTrace = null
  portFilterState.clear()
  mapTraceState.clear()
  servingState.clear()
  // Nothing saved: no stop chosen yet, city view never switched on.
  preferencesState.reset()
  savedPrefs({})
  altitudeStopState.stop = 'city'
  cityViewState.enabled = false
}

beforeEach(reset)
afterEach(() => {
  cleanup()
  reset()
})

describe('city view off, the default (#1623)', () => {
  it('has three stops, the right end reads zones, and the city is not drawn', () => {
    const { container } = render(Topography)
    flushSync()

    expect(range(container).min).toBe('0')
    expect(range(container).max).toBe('2')
    expect(ends(container)).toEqual(['clients', 'zones'])
    expect(container.querySelectorAll('.tick').length).toBe(3)
    expect(container.querySelector('.tick.diamond')).toBeNull()
    expect(container.querySelector('.city')).toBeNull()
  })

  it('names only the three stops to a screen reader', () => {
    const { container } = render(Topography)
    flushSync()

    const name = range(container).getAttribute('aria-label') ?? ''
    for (const stop of ['clients', 'services', 'zones']) expect(name).toContain(stop)
    for (const stop of ['city', 'borough', 'district', 'street']) expect(name).not.toContain(stop)
  })

  it('opens on zones when nothing was ever chosen', () => {
    const { container } = render(Topography)
    flushSync()

    expect(range(container).value).toBe('2')
    expect(container.querySelector('.city')).toBeNull()
  })

  it('opens on the saved stop when it is one of the three', () => {
    savedPrefs({ altitudeStop: 'clients' })
    const { container } = render(Topography)
    flushSync()

    expect(range(container).value).toBe('0')
  })

  it.each(['city', 'borough', 'district', 'street'])('opens on zones when the saved stop is %s, and leaves the saved value alone', (saved) => {
    savedPrefs({ altitudeStop: saved })
    const { container } = render(Topography)
    flushSync()

    expect(range(container).value).toBe('2')
    expect(container.querySelector('.city')).toBeNull()
    expect(preferencesState.get('altitudeStop')).toBe(saved)
    expect(altitudeStopState.stop).toBe(saved)
  })

  it('cannot be moved past zones by the slider', () => {
    const { container } = render(Topography)
    flushSync()

    move(container, '6')
    expect(range(container).value).toBe('2')
    expect(container.querySelector('.city')).toBeNull()
    expect(preferencesState.get('altitudeStop')).not.toBe('street')
  })

  it('lands a jump to a host on the 2D map, not the city', () => {
    mountedOneLane()
    savedPrefs({ altitudeStop: 'city' })
    const { container } = render(Topography)
    flushSync()

    topologyNavState.pendingDescend = { zoneId: 'bridge1', host: 'desk', ip: '192.0.2.20' }
    flushSync()

    expect(container.querySelector('.city')).toBeNull()
    expect(container.querySelector('.membrane-layer')).not.toBeNull()
  })
})

describe('city view on (#1623)', () => {
  beforeEach(() => {
    savedPrefs({ cityView: true })
  })

  it('has seven stops, the right end reads street, and the diamond is back', () => {
    const { container } = render(Topography)
    flushSync()

    expect(range(container).max).toBe('6')
    expect(ends(container)).toEqual(['clients', 'street'])
    expect(container.querySelectorAll('.tick').length).toBe(7)
    expect(container.querySelector('.tick.diamond')).not.toBeNull()
    const name = range(container).getAttribute('aria-label') ?? ''
    for (const stop of ['clients', 'services', 'zones', 'city', 'borough', 'district', 'street']) expect(name).toContain(stop)
  })

  it('opens on the city when no stop was ever chosen', () => {
    const { container } = render(Topography)
    flushSync()

    expect(range(container).value).toBe('3')
    expect(container.querySelector('.city[data-stop="city"]')).not.toBeNull()
  })

  it('reaches the street stop', () => {
    const { container } = render(Topography)
    flushSync()

    move(container, '6')
    expect(range(container).value).toBe('6')
    expect(container.querySelector('.city[data-stop="street"]')).not.toBeNull()
  })
})

describe('changing the choice while the map is open (#1623)', () => {
  it('turning it on adds the four stops without remounting the slider', () => {
    const { container } = render(Topography)
    flushSync()
    const before = range(container)
    expect(before.max).toBe('2')

    cityViewState.set(true)
    flushSync()

    expect(range(container)).toBe(before)
    expect(range(container).max).toBe('6')
    expect(ends(container)).toEqual(['clients', 'street'])
    expect(container.querySelectorAll('.tick').length).toBe(7)
  })

  it('turning it off while on a city stop moves the map to zones and removes the city', () => {
    savedPrefs({ cityView: true })
    const { container } = render(Topography)
    flushSync()
    move(container, '5') // district
    expect(container.querySelector('.city')).not.toBeNull()

    cityViewState.set(false)
    flushSync()

    expect(range(container).value).toBe('2')
    expect(range(container).max).toBe('2')
    expect(container.querySelector('.city')).toBeNull()
    expect(container.querySelectorAll('.tick').length).toBe(3)
    expect(ends(container)).toEqual(['clients', 'zones'])
  })

  it('turning it off while on a 2D stop leaves the stop where it was', () => {
    savedPrefs({ cityView: true })
    const { container } = render(Topography)
    flushSync()
    move(container, '1')

    cityViewState.set(false)
    flushSync()

    expect(range(container).value).toBe('1')
  })
})

describe('preferences that arrive after the map has opened (#1623)', () => {
  it('moves to the saved city stop once the switch is known to be on', () => {
    const { container } = render(Topography)
    flushSync()
    expect(range(container).value).toBe('2')

    savedPrefs({ cityView: true, altitudeStop: 'street' })
    flushSync()

    expect(range(container).max).toBe('6')
    expect(range(container).value).toBe('6')
    expect(container.querySelector('.city')?.getAttribute('data-stop')).toBe('street')
  })

  it('moves to the saved 2D stop', () => {
    const { container } = render(Topography)
    flushSync()

    savedPrefs({ altitudeStop: 'clients' })
    flushSync()

    expect(range(container).value).toBe('0')
  })
})
