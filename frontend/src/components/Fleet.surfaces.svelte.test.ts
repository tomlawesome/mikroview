// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), from .agents/specs/1763-theme-pack-contract.md section 3 alone. Fleet names no
// theme: `surfaces: 'separate'` in the applied theme's parts gives `ostage` and `panel`; `fgrid` is emitted under every
// theme; with a `device.rate` layer a live card shows the rate figure (the app's words) and the layer at its edge.
// Neither without. No option set: Atlas II's DOM, as today.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { themeState } from '../lib/theme.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { rateParts, surfaceParts } from '../themes/testTheme/slots'
import Fleet from './Fleet.svelte'

vi.mock('../lib/api', () => ({}))

const NOW = Date.now()

function fixture() {
  appState.now = NOW
  appState.initialLoadDone = true
  appState.devices = [
    { id: 'edge-live', name: 'edge-live', configured: true, status: 'live', lastSeen: new Date(NOW).toISOString(), sourceIp: '192.0.2.1', eventCount: 600, routerosVersion: '7.20.1' },
    { id: 'edge-quiet', name: 'edge-quiet', configured: true, status: 'stale', lastSeen: new Date(NOW - 3 * 86_400_000).toISOString(), sourceIp: '192.0.2.2', eventCount: 3, routerosVersion: '7.19.4' },
  ] as unknown as (typeof appState)['devices']
  appState.events = Array.from({ length: 600 }, (_, i) => ({ deviceId: 'edge-live', receivedAt: NOW - i })) as unknown as (typeof appState)['events']
}

const settle = () => {
  for (let i = 0; i < 3; i++) flushSync()
}

beforeEach(() => {
  authState.role = 'user'
  flagsState.list = []
  themeLoader.reset()
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

describe("Fleet with surfaces: 'separate' (#1764)", () => {
  it('a bare stage, no shared .opanel, and every card a .panel', () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Fleet)
    settle()
    expect(container.querySelector('.opanel')).toBeNull()
    expect(container.querySelector('.ostage')).not.toBeNull()
    const cards = container.querySelectorAll('.fcard')
    expect(cards).toHaveLength(2)
    for (const c of cards) expect(c.classList.contains('panel')).toBe(true)
  })
})

describe('Fleet with no option set is Atlas II (#1764)', () => {
  it('one .opanel, no .ostage, no .panel; .fgrid is there under every theme', () => {
    fixture()
    const { container } = render(Fleet)
    settle()
    expect(container.querySelector('.opanel')).not.toBeNull()
    expect(container.querySelector('.ostage')).toBeNull()
    expect(container.querySelector('.panel')).toBeNull()
    expect(container.querySelector('.fcards.fgrid')).not.toBeNull()
  })

  it('a live card keeps its one line of rate words, and no big figure', () => {
    fixture()
    const { container } = render(Fleet)
    settle()
    const live = container.querySelector('.fcard.live')!
    expect(live.textContent).toMatch(/2\.0 events\/s now · 600 events ever/)
    expect(live.querySelector('.fnum')).toBeNull()
    expect(container.querySelector('[data-test-layer]')).toBeNull()
    expect(container.querySelector('.emeter')).toBeNull()
  })

  it('parts that set no option render exactly what no parts render', () => {
    fixture()
    const none = render(Fleet)
    settle()
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeLoader.parts = {}
    const empty = render(Fleet)
    settle()
    expect(new XMLSerializer().serializeToString(empty.container)).toBe(a)
  })

  it('a theme id, whatever it is, changes nothing without the option', () => {
    fixture()
    const none = render(Fleet)
    settle()
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const named = render(Fleet)
    settle()
    expect(new XMLSerializer().serializeToString(named.container)).toBe(a)
  })
})

describe('Fleet with a device.rate layer (#1764)', () => {
  it('a live card shows the rate figure in the app\'s words and the layer at its edge, once', () => {
    themeLoader.parts = rateParts
    fixture()
    const { container } = render(Fleet)
    settle()
    const live = container.querySelector('.fcard.live')!
    const fig = live.querySelector('.fnum')
    expect(fig, 'no rate figure').not.toBeNull()
    expect(fig!.textContent).toContain('2.0')
    expect(fig!.textContent).toContain('events/s now')
    const marks = live.querySelectorAll('[data-test-layer="device.rate"]')
    expect(marks).toHaveLength(1)
    expect(Number(marks[0].getAttribute('data-rate'))).toBeCloseTo(2, 1)
  })

  it('a card that is not live has the layer with a null rate, and no rate figure', () => {
    themeLoader.parts = rateParts
    fixture()
    const { container } = render(Fleet)
    settle()
    const quiet = [...container.querySelectorAll('.fcard')].find((c) => c.textContent?.includes('edge-quiet'))!
    expect(quiet.querySelector('.fnum')).toBeNull()
    const marks = quiet.querySelectorAll('[data-test-layer="device.rate"]')
    expect(marks).toHaveLength(1)
    expect(marks[0].getAttribute('data-rate')).toBe('null')
  })

  it('surfaces alone brings neither the figure nor the layer', () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Fleet)
    settle()
    expect(container.querySelector('.fnum')).toBeNull()
    expect(container.querySelector('[data-test-layer]')).toBeNull()
    expect(container.querySelector('.emeter')).toBeNull()
  })
})
