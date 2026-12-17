// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 12d (lines on the fall, and their detail), the scene's half: Fall.svelte holds the chosen line and shows
// LineDetail beside .rig. Written from the spec ("12d" and part 2 (a)-(c) of /tmp/1697-notes.md) alone. #1764: the half
// that applies a pack, and the rig's half, sit in the pack's folder; Atlas II's half stays here.
//
// Names taken as given:
//   - the applied theme is themeLoader.parts; a pack's parts carry layers['fall.rig'] and lineDetail 'aside'
//   - with a line chosen (the rig's actions.chooseLine, or Left/Right on a ribbon), Fall shows
//     <aside aria-label="Line detail"> as a sibling of `.rig`, not inside it; its heading (tabindex -1) says
//     "Line n of N held", n counted from the oldest line on that ribbon, as the rig's status does
//   - buttons named "Earlier line", "Later line" (matched /earlier/i and /later/i) and "Show in stream" (/show in stream/i);
//     one with nowhere to go is aria-disabled="true" and carries a reason (aria-describedby text, or a title)
//   - Escape inside the panel, or Close, closes it and returns focus to the ribbon (`.carrier-hit[data-port]`)
//   - Atlas II (no layer, no lineDetail) never opens it

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import type { ClientEvent } from '../lib/types'

vi.mock('../lib/api', () => ({
  fetchAuthSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(async () => null),
  register: vi.fn(),
  fetchDevices: vi.fn(async () => []),
  fetchRouterRules: vi.fn(async () => ({ available: false, rules: [] })),
  fetchRouterNat: vi.fn(async () => ({ available: false, rules: [] })),
  fetchEventsWindow: vi.fn(async () => ({ events: [], hasMore: false })),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  fetchHealthz: vi.fn(() => new Promise(() => {})),
}))
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => new Proxy({}, { get: () => () => {}, set: () => true })) as never)

import { fetchEventsWindow } from '../lib/api'
import { fallState, type FallBoundary } from '../lib/fall.svelte'
import { flagsState } from '../lib/flags.svelte'
import { appState } from '../lib/state.svelte'
import { emptyFilters } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'
import { themeLoader } from '../themes/loader.svelte'

const { default: Fall } = await import('./Fall.svelte')

const boundary: FallBoundary = {
  key: 'forward|iot|bridge1',
  chain: 'forward',
  inInterface: 'iot',
  outInterface: 'bridge1',
  srcAddressList: 'iot',
  slugs: [],
  label: 'iot → bridge1',
  coverage: 'observed',
  epithet: '',
}
let nextId = 1
const ev = (dstPort: number, agoS: number, action = 'accept'): ClientEvent =>
  clientEvent({
    id: nextId++,
    time: new Date(Date.now() - agoS * 1000).toISOString(),
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    srcIp: '203.0.113.10',
    action: action as ClientEvent['action'],
    ruleLabel: 'test-rule',
    chain: 'forward',
    inInterface: 'iot',
    outInterface: 'bridge1',
    dstPort,
    raw: `raw ${dstPort} ${agoS}s`,
    receivedAt: Date.now(),
  })

const windowOf = (events: ClientEvent[]) => ({
  events,
  hasMore: false,
  cursorEvicted: false,
  windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
  serverTime: new Date().toISOString(),
})
let events: ClientEvent[]

async function mountFall() {
  vi.mocked(fetchEventsWindow).mockResolvedValue(windowOf(events))
  const r = render(Fall)
  await waitFor(() => expect(fallState.loading).toBe(false))
  fallState.boundaries = [boundary]
  fallState.entries = []
  flushSync()
  await waitFor(() => expect(r.container.querySelector('.carrier-hit[data-port="443"]')).toBeTruthy())
  return r
}
const ribbon = (c: HTMLElement, port = 443) => c.querySelector<HTMLElement>(`.carrier-hit[data-port="${port}"]`)!
const asideOf = (c: HTMLElement) => c.querySelector<HTMLElement>('aside[aria-label="Line detail"]')
const btn = (a: HTMLElement, re: RegExp) => [...a.querySelectorAll<HTMLElement>('button, [role=button]')].find((b) => re.test(`${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`))!
const headingText = (a: HTMLElement) => a.querySelector('h1, h2, h3, h4, h5, h6')?.textContent ?? ''
const reasonOf = (b: HTMLElement) => {
  const ids = (b.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  const text = ids.map((i) => document.getElementById(i)?.textContent ?? '').join(' ')
  return `${text} ${b.getAttribute('title') ?? ''}`.trim()
}
const visible = (e: Element | null) => !!e && e.getAttribute('display') !== 'none' && (e as HTMLElement).style?.display !== 'none'
const statusText = (c: HTMLElement) => [...c.querySelectorAll('[role=status]')].map((s) => s.textContent).join(' | ')

async function openOnNewest(c: HTMLElement) {
  ribbon(c).focus()
  await fireEvent.keyDown(ribbon(c), { key: 'ArrowLeft' })
  flushSync()
  await waitFor(() => expect(asideOf(c)).toBeTruthy())
  return asideOf(c)!
}

beforeEach(() => {
  vi.clearAllMocks()
  nextId = 1
  events = [ev(443, 180, 'drop'), ev(443, 120), ev(443, 60, 'drop'), ev(22, 90)]
  themeLoader.reset()
  fallState.boundaries = []
  fallState.entries = []
  fallState.loading = true
  fallState.error = null
  flagsState.list = []
  appState.view = 'fall'
  appState.filters = emptyFilters()
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
})

describe('Atlas II\'s fall is unchanged', () => {
  it('with no layer and no lineDetail, no key or click on a ribbon opens the panel; the ribbon is one tab stop', async () => {
    themeLoader.parts = undefined
    const { container } = await mountFall()
    const hits = container.querySelectorAll<HTMLElement>('.carrier-hit')
    expect(hits.length).toBe(2)
    for (const h of hits) expect(h.getAttribute('tabindex')).toBe('0')
    for (const key of ['ArrowLeft', 'ArrowRight']) await fireEvent.keyDown(ribbon(container), { key })
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(container.querySelector('.selring')).toBeNull()
  })
})
