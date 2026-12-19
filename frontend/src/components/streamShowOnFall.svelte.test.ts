// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 12d, point 4 ("show on the fall" in Stream's panel; part 2 (b)), written from the spec alone:
//   "Shown only when the applied rig draws lines and the line matches a boundary. It opens the fall at 15 m with that line
//   chosen. If the fall's window does not hold the line, the panel still opens on it and the fall marks nothing."
//   "Absent, never disabled (#490)."
// Names taken as given: a button in Stream's Line detail panel named /show on the fall/i; "the applied rig draws lines"
// is read as the applied theme supplying a fall.rig layer (the test theme's; a pack's own half sits in its folder, #1764); the hand-off is behaviour: appState.view becomes
// 'fall', and a Fall mounted then holds that line in its own Line detail panel.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { emptyFilters, type ClientEvent } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'

vi.mock('../lib/api', async (orig) => ({
  ...(await orig<typeof import('../lib/api')>()),
  fetchEventsWindow: vi.fn(async () => ({ events: [], hasMore: false })),
  fetchRouterRules: vi.fn(async () => ({ available: false, rules: [] })),
  fetchRouterNat: vi.fn(async () => ({ available: false, rules: [] })),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  fetchDevices: vi.fn(async () => []),
}))
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => new Proxy({}, { get: () => () => {}, set: () => true })) as never)

const { fetchEventsWindow } = await import('../lib/api')
const { appState } = await import('../lib/state.svelte')
const { authState } = await import('../lib/auth.svelte')
const { viewportState } = await import('../lib/viewport.svelte')
const { flagsState } = await import('../lib/flags.svelte')
const { fallState } = await import('../lib/fall.svelte')
const { themeLoader } = await import('../themes/loader.svelte')
const { testParts } = await import('../themes/testTheme')
const { default: LiveTable } = await import('./LiveTable.svelte')
const { default: Fall } = await import('./Fall.svelte')

const line: ClientEvent = clientEvent({
  id: 7,
  time: new Date(Date.now() - 90_000).toISOString(),
  deviceId: 'router1',
  sourceIp: '203.0.113.10',
  srcIp: '203.0.113.10',
  action: 'drop',
  ruleLabel: 'test-rule',
  chain: 'forward',
  inInterface: 'iot',
  outInterface: 'bridge1',
  dstPort: 443,
  raw: 'the line under test',
  receivedAt: Date.now(),
})
const boundary = {
  key: 'forward|iot|bridge1',
  chain: 'forward',
  inInterface: 'iot',
  outInterface: 'bridge1',
  srcAddressList: 'iot',
  slugs: [],
  label: 'iot → bridge1',
  coverage: 'observed' as const,
  epithet: '',
}
const ASIDE_ONLY = { lineDetail: 'aside' } as unknown as NonNullable<typeof themeLoader.parts>
const RIG_AND_ASIDE = { ...testParts, lineDetail: 'aside' } as unknown as NonNullable<typeof themeLoader.parts>

beforeEach(() => {
  appState.view = 'live'
  appState.autoscroll = true
  appState.paused = false
  appState.events = [line]
  appState.filters = emptyFilters()
  appState.frozenPool = null
  appState.fetchFailed = false
  appState.initialLoadDone = true
  appState.devices = []
  authState.role = ''
  flagsState.list = []
  viewportState.isMobile = false
  fallState.boundaries = [boundary]
  fallState.entries = []
  themeLoader.parts = RIG_AND_ASIDE
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  themeLoader.reset()
})

async function openPanel() {
  const r = render(LiveTable, {})
  flushSync()
  const cell = r.container.querySelector<HTMLElement>('.row .time-btn')!
  cell.focus()
  await fireEvent.keyDown(cell, { key: 'Enter' })
  flushSync()
  const aside = document.querySelector<HTMLElement>('aside[aria-label="Line detail"]')!
  expect(aside, 'Line detail opened').toBeTruthy()
  return { ...r, aside }
}
const showOnFall = (a: HTMLElement) => [...a.querySelectorAll<HTMLElement>('button, a')].find((b) => /show on the fall/i.test(b.textContent ?? ''))

describe('"show on the fall" in Stream\'s panel', () => {
  it('is shown when the applied rig draws lines and the line matches a boundary', async () => {
    const { aside } = await openPanel()
    expect(showOnFall(aside)).toBeTruthy()
  })

  it('is absent, not disabled, under a theme with no rig layer (Atlas II shape: only the panel asked for)', async () => {
    themeLoader.parts = ASIDE_ONLY
    const { aside } = await openPanel()
    expect(showOnFall(aside)).toBeUndefined()
    expect(aside.textContent).not.toMatch(/show on the fall/i)
  })

  it('is absent where no boundary matches the line', async () => {
    fallState.boundaries = [{ ...boundary, key: 'forward|other|x', inInterface: 'other', outInterface: 'x', label: 'other → x' }]
    const { aside } = await openPanel()
    expect(showOnFall(aside)).toBeUndefined()
  })

  it('opens the fall with that line chosen, in Line detail', async () => {
    vi.mocked(fetchEventsWindow).mockResolvedValue({
      events: [line],
      hasMore: false,
      cursorEvicted: false,
      windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
      serverTime: new Date().toISOString(),
    })
    const { aside, unmount } = await openPanel()
    await fireEvent.click(showOnFall(aside)!)
    expect(appState.view).toBe('fall')
    unmount()
    const fall = render(Fall)
    await waitFor(() => expect(fall.container.querySelector('.carrier-hit[data-port="443"]')).toBeTruthy())
    const panel = fall.container.querySelector<HTMLElement>('aside[aria-label="Line detail"]')
    expect(panel, 'the fall opened with the line chosen').toBeTruthy()
    expect(panel!.textContent).toContain('the line under test')
    expect(panel!.textContent).toMatch(/Line 1 of 1 held/)
    expect(fall.container.querySelector('.rng.on')?.textContent).toMatch(/15\s*m/i)
  })

  it('a window that does not hold the line: the fall still opens on it and marks nothing', async () => {
    vi.mocked(fetchEventsWindow).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
      serverTime: new Date().toISOString(),
    })
    const { aside, unmount } = await openPanel()
    await fireEvent.click(showOnFall(aside)!)
    unmount()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fall = render(Fall)
    await waitFor(() => expect(fallState.loading).toBe(false))
    flushSync()
    const panel = fall.container.querySelector<HTMLElement>('aside[aria-label="Line detail"]')
    expect(panel, 'the panel still opens on the line').toBeTruthy()
    expect(panel!.textContent).toContain('the line under test')
    // The test rig draws no selection marks, so the mark the fall itself makes is the one to look for: the panel's place
    // ("Line n of m held"), written only when the window holds the line. Here it must be absent.
    expect(panel!.textContent).not.toMatch(/Line \d+ of \d+ held/)
    expect(panel!.textContent).toMatch(/no longer in the window/i)
    expect(err).not.toHaveBeenCalled()
  })
})
