// SPDX-License-Identifier: AGPL-3.0-only
//
// #1812: the key that explains the dark area is never drawn over an edge badge or other words on the map. Written from the
// issue alone. A theme draws the key from the `topography.boundary` layer's `mid` and `label`; the layer is a probe here
// (themes/testTheme), so what is read is the point the map hands it. The key's box is the one a pack draws from that point:
// a slip from (mid.x + 2, mid.y - 14), 30 tall, 46 + max(words * 6, pair * 5.6) wide. Words on the map are measured the way
// the map keeps its own labels apart (placeBadges): a plate is a centre, a width of chars * BADGE_CH + 2 * PLATE_PAD and a
// height of PLATE_H hung 10 above its baseline, and two plates clash when they come within PLATE_CLEAR of each other.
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
import { emptyFilters } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'
import { mockupEstate } from '../lib/city/fixture'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import { markFor } from '../themes/testTheme/topoMarks'
import { resetTopoMounts } from '../themes/testTheme/topoCounts'
import Topography from './Topography.svelte'

const BADGE_CH = 5.72
const PLATE_PAD = 6
const PLATE_H = 14
const PLATE_CLEAR = 3

const estate = mockupEstate()
const zoneOf = (n: string) => estate.zones.find((z) => z.name === n)!
const lanes: RouterIPAddress[] = estate.zones
  .filter((z) => z.routerId === 'rb5009' && z.cidr)
  .map((z) => ({ address: z.cidr!.replace(/\.0\/24$/, '.1/24'), network: z.cidr!.split('/')[0], interface: z.id, comment: z.name }))
let nextId = 1
const ev = (o: Record<string, unknown>) =>
  clientEvent({ id: nextId++, time: '2026-08-08T12:00:00Z', deviceId: 'router1', action: 'accept', ruleLabel: 'r', chain: 'forward', raw: '', receivedAt: Date.now(), ...o } as never)

/** Zones talking to each other and out; `dark` chooses whether the same rules log (no dark area) or not. */
function seed(dark: boolean) {
  const names = ['IoT', 'LAN', 'Servers']
  const ids = names.map((n) => zoneOf(n).id)
  zonesState.pushed = names.map((n) => lanes.find((l) => l.interface === zoneOf(n).id)!)
  const pairs: [string, string][] = [[ids[0], 'wan1'], [ids[1], 'wan1'], [ids[1], ids[2]], [ids[0], ids[2]]]
  appState.events = pairs.flatMap(([a, b], i) => [
    ev({ inInterface: a, outInterface: b, srcIp: zoneOf(names[ids.indexOf(a)] ?? 'IoT').hosts[0].ip, dstPort: 443 + i, deviceId: 'router1' }),
    ev({ inInterface: a, outInterface: b, srcIp: zoneOf(names[ids.indexOf(a)] ?? 'IoT').hosts[0].ip, dstPort: 443 + i, deviceId: 'router1' }),
  ])
  policyState.anyPushed = true
  const e = (from: string, to: string) => ({ key: `${from}|${to}`, from, to, accepted: true, refused: false, acceptPorts: [], refusePorts: [], comment: '', ruleCount: 1, logged: !dark })
  policyState.edges = pairs.flatMap(([a, b]) => [e(a, b), e(b, a)]) as never
}

function mount(): HTMLElement {
  themeLoader.parts = { layers: { 'topography.boundary': markFor('topography.boundary') } } as unknown as ThemeParts
  flushSync()
  const r = render(Topography)
  flushSync()
  const range = r.container.querySelector<HTMLInputElement>('.alt-range')!
  range.value = '1'
  range.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  return r.container as HTMLElement
}

interface Box { x0: number; x1: number; y0: number; y1: number; what: string }
/** The map's own plate arithmetic: centre x, anchor y (the box hangs from y - 10), width, height. */
function plateBox(cx: number, y: number, w: number, h: number, what: string): Box {
  return { x0: cx - w / 2, x1: cx + w / 2, y0: y - 10, y1: y - 10 + h, what }
}
/** Two boxes clash as placeBadges says: inside the sum of half sizes plus PLATE_CLEAR on both axes. */
const clash = (a: Box, b: Box) => a.x0 < b.x1 + PLATE_CLEAR && b.x0 < a.x1 + PLATE_CLEAR && a.y0 < b.y1 + PLATE_CLEAR && b.y0 < a.y1 + PLATE_CLEAR

function plates(c: HTMLElement): Box[] {
  return [...c.querySelectorAll('.edge-plate')].map((r) => {
    const w = Number(r.getAttribute('width'))
    return plateBox(Number(r.getAttribute('x')) + w / 2, Number(r.getAttribute('y')) + 10, w, PLATE_H, `plate ${r.nextElementSibling?.textContent?.trim()}`)
  })
}
/** Every other word on the map with a point: its text, centred or started at (x, y), a character BADGE_CH wide. */
function words(c: HTMLElement): Box[] {
  return [...c.querySelectorAll('.stage svg text')]
    .filter((t) => t.getAttribute('x') !== null && t.getAttribute('y') !== null && (t.textContent ?? '').trim() !== '' && !t.classList.contains('edge-badge'))
    .map((t) => {
      const w = (t.textContent ?? '').trim().length * BADGE_CH
      const x = Number(t.getAttribute('x'))
      const mid = t.getAttribute('text-anchor') === 'middle' ? x : t.getAttribute('text-anchor') === 'end' ? x - w / 2 : x + w / 2
      return plateBox(mid, Number(t.getAttribute('y')), w, 12, `text ${(t.textContent ?? '').trim()}`)
    })
}
function keys(c: HTMLElement) {
  return [...c.querySelectorAll('[data-test-layer="topography.boundary"]')].map((el) => JSON.parse(el.getAttribute('data-props') ?? 'null') as { mid: { x: number; y: number }; label: { words: string; pair: string } | null })
}
/** The slip a pack draws for a key whose point is `mid`. */
function keyBox(k: { mid: { x: number; y: number }; label: { words: string; pair: string } }): Box {
  const w = 46 + Math.max(k.label.words.length * 6, k.label.pair.length * 5.6)
  return { x0: k.mid.x + 2, x1: k.mid.x + 2 + w, y0: k.mid.y - 14, y1: k.mid.y + 16, what: 'the dark key' }
}

beforeEach(() => {
  nextId = 1
  document.documentElement.removeAttribute('data-theme')
  themeLoader.reset()
  resetTopoMounts()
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
  altitudeStopState.stop = 'city'
  cityViewState.enabled = true
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  themeLoader.reset()
  document.body.replaceChildren()
})

describe('the dark key stays clear of the words on the map (#1812)', () => {
  it('has something to be clear of: dark boundaries and edge badges are both on the map', () => {
    seed(true)
    const c = mount()
    expect(c.querySelectorAll('.cedge.dark').length).toBeGreaterThan(0)
    expect(plates(c).length).toBeGreaterThan(1)
    expect(keys(c).some((k) => k.label !== null)).toBe(true)
  })

  it('is not drawn over an edge badge', () => {
    seed(true)
    const c = mount()
    const key = keys(c).find((k) => k.label)
    expect(key, 'the key keeps its words').toBeTruthy()
    const box = keyBox(key as never)
    const hit = plates(c).filter((p) => clash(box, p))
    expect(hit.map((p) => p.what), `key ${JSON.stringify(box)}`).toEqual([])
  })

  it('is not drawn over any other words on the map', () => {
    seed(true)
    const c = mount()
    const key = keys(c).find((k) => k.label)
    expect(key, 'the key keeps its words').toBeTruthy()
    const box = keyBox(key as never)
    const hit = words(c).filter((t) => clash(box, t))
    expect(hit.map((t) => t.what)).toEqual([])
  })

  it('keeps its words: the key is still carried by one dark half', () => {
    seed(true)
    const labelled = keys(mount()).filter((k) => k.label)
    expect(labelled.length).toBe(1)
    expect(labelled[0].label!.words).toBe('dark — no rule on this boundary-direction logs')
  })

  it('does not move an edge badge: the plates stand where they stand without the dark area', () => {
    seed(false)
    const without = plates(mount()).map((p) => `${p.what} ${p.x0.toFixed(1)},${p.y0.toFixed(1)},${p.x1.toFixed(1)}`)
    cleanup()
    themeLoader.reset()
    seed(true)
    const withDark = plates(mount()).map((p) => `${p.what} ${p.x0.toFixed(1)},${p.y0.toFixed(1)},${p.x1.toFixed(1)}`)
    expect(without.length).toBeGreaterThan(0)
    expect(withDark.length).toBeGreaterThan(0)
    // a dark boundary may replace the line a badge sat on, but a badge that stays has not moved
    for (const p of withDark) expect(without).toContain(p)
  })
})
