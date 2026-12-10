// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/svelte'
import { flushSync } from 'svelte'

// Flags.svelte itself makes no requests directly -- these stop the
// store it pulls in (flagsState) from reaching for the network when it
// initialises under jsdom.
vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchFlagEpisode: vi.fn(async () => ({ events: [], hasMore: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })),
  // Kept mocked so a test can assert the shelf never reaches for the
  // definitions catalogue any more (#768): its warming signal rides on
  // the flags response now.
  fetchDefinitions: vi.fn(async () => ({ definitions: [], coverageEvidence: { complete: true } })),
  updateDefinition: vi.fn(),
  // The learning shelf's honesty line (#640) reads the expectations
  // ledger directly on mount -- an empty ledger by default, same
  // "swallow a failure" grammar the shelf uses throughout.
  fetchExpectations: vi.fn(async () => []),
}))

import { fetchExpectations, fetchFlagEpisode } from '../lib/api'
import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import type { Flag } from '../lib/types'
import { flag } from '../lib/testing/fixtures'

// jsdom has no window.matchMedia -- polyfilled before the dynamic import
// below (a static import would already have run this file's top-level
// code too late to matter), the same fix LiveTable.svelte.test.ts needs.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList
}

const { default: Flags } = await import('./Flags.svelte')

function testFlag(overrides: Partial<Flag> = {}): Flag {
  return flag({
    id: 'f1',
    type: 'port_scan',
    target: '203.0.113.9',
    detail: 'd',
    count: 1,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-01-01T00:00:00Z',
    cleared: false,
    ...overrides,
  })
}

const settledFlag = () => testFlag({ id: 's1', target: '198.51.100.1' })
const provFlags = (n: number) =>
  Array.from({ length: n }, (_, i) => testFlag({ id: `p${i}`, target: `198.51.100.${20 + i}`, provisional: true }))

function notice(): HTMLElement | null {
  return (screen.queryByText(/MikroView is still learning what is normal here/)?.closest('[role="status"]') as HTMLElement | null) ?? null
}
const shelf = () => document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement | null
const flat = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ')
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

async function mount() {
  render(Flags)
  flushSync()
  await Promise.resolve()
  flushSync()
}

// #1598: while the server says baselines are warming, one learning
// notice leads the Flags panel. The trigger is `baselinesWarming` only.
describe('the learning notice leads while baselines warm (#1598)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    // An empty (thin) ledger by default: the notice must not depend on it.
    vi.mocked(fetchExpectations).mockResolvedValue([])
    authState.state = 'authenticated'
    authState.role = 'user'
    authState.username = 'kai'
    flagsState.list = []
    flagsState.baselinesWarming = true
  })

  it('shows the notice with the ruled words while warming', async () => {
    flagsState.list = [settledFlag()]
    await mount()

    const n = notice()
    expect(n).toBeTruthy()
    expect(n!.textContent).toContain('MikroView is still learning what is normal here.')
    expect(n!.textContent).toContain('Flags will be noisy until it has.')
    expect(n!.textContent).toContain('Judge each flag and the inbox settles.')
  })

  it('draws the first sentence as a headline apart from the rest (two-line block)', async () => {
    flagsState.list = [settledFlag()]
    await mount()

    const n = notice()!
    const head = within(n).getByText('MikroView is still learning what is normal here.')
    expect(head.textContent?.trim()).toBe('MikroView is still learning what is normal here.')
    const rest = within(n).getByText(/Flags will be noisy until it has/)
    expect(rest).not.toBe(head)
    expect(rest.contains(head)).toBe(false)
    expect(head.contains(rest)).toBe(false)
  })

  it('leads the panel: before the by-type strip and the settled table', async () => {
    flagsState.list = [settledFlag()]
    await mount()

    const n = notice()!
    const strip = document.querySelector('[aria-label^="Open flags by type"]')!
    const table = document.querySelector('section[aria-label^="Active flags"]')!
    expect(strip).toBeTruthy()
    expect(before(n, strip)).toBe(true)
    expect(before(n, table)).toBe(true)
  })

  it('leads "Nothing open" too', async () => {
    flagsState.list = []
    await mount()

    const n = notice()!
    expect(n).toBeTruthy()
    expect(before(n, screen.getByText('Nothing open.'))).toBe(true)
  })

  it('is one notice, not one per surface', async () => {
    flagsState.list = [settledFlag(), ...provFlags(2)]
    await mount()

    expect(screen.getAllByText(/MikroView is still learning what is normal here/)).toHaveLength(1)
  })

  it('has no dismiss button', async () => {
    flagsState.list = [settledFlag(), ...provFlags(1)]
    await mount()

    const n = notice()!
    expect(n).toBeTruthy()
    expect(within(n).queryByRole('button', { name: /dismiss|close|hide|got it|ok/i })).toBeNull()
    expect(within(n).queryByText(/[×✕]/)).toBeNull()
  })

  it('with provisional flags it adds their count and a jump link to the shelf', async () => {
    flagsState.list = [settledFlag(), ...provFlags(2)]
    await mount()

    const n = notice()!
    const jump = within(n).getByRole('link', { name: /provisional flags on the learning shelf/ })
    expect(jump.textContent).toContain('2 provisional flags on the learning shelf')
    const target = (jump.getAttribute('href') ?? '').replace(/^#/, '')
    expect(target).not.toBe('')
    expect(document.getElementById(target)).toBe(shelf())
  })

  it('counts a single provisional flag in the singular', async () => {
    flagsState.list = [settledFlag(), ...provFlags(1)]
    await mount()

    expect(within(notice()!).getByRole('link', { name: /1 provisional flag on the learning shelf/ })).toBeTruthy()
  })

  it('with no provisional flags the notice carries no jump', async () => {
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeTruthy()
    expect(within(notice()!).queryByRole('link')).toBeNull()
    expect(screen.queryByText(/on the learning shelf/)).toBeNull()
  })

  it('with no provisional rows the shelf is absent, even on a thin ledger', async () => {
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeTruthy()
    expect(shelf()).toBeNull()
  })

  it('provisional rows stay on the shelf, below the settled table', async () => {
    flagsState.list = [settledFlag(), ...provFlags(2)]
    await mount()

    const s = shelf()!
    expect(s).toBeTruthy()
    expect(s.querySelectorAll('tr.frow')).toHaveLength(2)
    const settled = document.querySelector('section[aria-label^="Active flags"]')!
    expect(settled.querySelectorAll('tr.frow')).toHaveLength(1)
    expect(before(settled, s)).toBe(true)
  })

  it('the shelf drops its two explanatory paragraphs while the notice shows', async () => {
    flagsState.list = [settledFlag(), ...provFlags(1)]
    await mount()

    const s = shelf()!
    expect(s).toBeTruthy()
    // the thin-ledger line (#640)
    expect(flat(s)).not.toContain('Flags will be noisy')
    expect(flat(s)).not.toContain('expectations recorded so far')
    expect(flat(s)).not.toContain('Judge each flag')
    // the warming paragraph (#768)
    expect(flat(s)).not.toContain('Baselines are still warming')
    expect(flat(s)).not.toContain('not thrown away')
    expect(s.querySelector('p')).toBeNull()
  })

  it('a viewer sees the notice too', async () => {
    authState.role = 'viewer'
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeTruthy()
  })

  it('a well-stocked ledger changes nothing: the server signal alone triggers it', async () => {
    vi.mocked(fetchExpectations).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, type: 'port_scan', target: `198.51.100.${i}` })) as never,
    )
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeTruthy()
  })
})

describe('no learning notice once baselines have warmed, or without a signal (#1598)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    vi.mocked(fetchExpectations).mockResolvedValue([])
    authState.state = 'authenticated'
    authState.role = 'user'
    authState.username = 'kai'
    flagsState.list = []
  })

  // Guard: passes today; it must keep passing once the notice exists.
  it('warmed: no notice, even on a thin ledger with provisional flags', async () => {
    flagsState.baselinesWarming = false
    flagsState.list = [settledFlag(), ...provFlags(2)]
    await mount()

    expect(notice()).toBeNull()
    expect(screen.queryByText(/MikroView is still learning/)).toBeNull()
    expect(screen.queryByRole('link', { name: /on the learning shelf/ })).toBeNull()
  })

  // Guard: passes today.
  it('no signal from the server: no notice (a thin ledger alone is not a trigger)', async () => {
    flagsState.baselinesWarming = undefined
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeNull()
    expect(screen.queryByText(/MikroView is still learning/)).toBeNull()
  })

  // Guard: passes today.
  it('warmed: the shelf is as today, thin-ledger line included', async () => {
    flagsState.baselinesWarming = false
    flagsState.list = [settledFlag(), ...provFlags(1)]
    await mount()

    const s = shelf()!
    expect(s).toBeTruthy()
    expect(flat(s)).toContain('Flags will be noisy until MikroView has learned what is normal here')
    expect(flat(s)).toContain('Judge each flag and the inbox settles')
  })

  // Guard: passes today.
  it('warmed with a well-stocked ledger and nothing provisional: no shelf, no notice', async () => {
    flagsState.baselinesWarming = false
    vi.mocked(fetchExpectations).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, type: 'port_scan', target: `198.51.100.${i}` })) as never,
    )
    flagsState.list = [settledFlag()]
    await mount()

    expect(notice()).toBeNull()
    expect(shelf()).toBeNull()
  })
})
