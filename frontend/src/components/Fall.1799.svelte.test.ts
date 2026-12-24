// SPDX-License-Identifier: AGPL-3.0-only

// #1799 review: the Fall shows a custom detection's name, not its id, in the
// band caption, the mark beside it and the attention chips. Built-in types
// read as they always did.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/svelte'
import { fireEvent } from '@testing-library/dom'
import { flushSync } from 'svelte'
import type { ClientEvent, Flag, FlagType } from '../lib/types'

// Fall.svelte reaches the network in two ways: fallState.refresh()
// (fetchDevices/fetchRouterRules/fetchRouterNat, #695) on mount, and its
// own loadWindow() poll (fetchEventsWindow). Flags no longer come from a
// fetchFlags() call of Fall's own (#1088) -- it reads flagsState.list, the
// same store App.svelte's shared 5s poll refreshes, so tests seed that
// directly (see renderFall below) rather than mocking a fetch it no
// longer makes. AccountMenu (mounted inside the bar) needs
// fetchAuthSession/login/logout/register mocked the same way
// AccountMenu.svelte.test.ts already does, or its own mount reaches for
// the network too.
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
  // #1352: the foot's DB-IP credit reads the live source from healthz
  // through geoipState. Never answering keeps that fetch from racing the
  // source each test below sets on the store directly.
  fetchHealthz: vi.fn(() => new Promise(() => {})),
}))

import { fetchDevices, fetchEventsWindow } from '../lib/api'
import { formatHM } from '../lib/format'
import { forgetCustomLabels, rememberCustomLabels } from '../lib/metricsSeries'
import { fallState, type FallBoundary } from '../lib/fall.svelte'
import { flagsState } from '../lib/flags.svelte'
import { geoipState } from '../lib/geoip.svelte'
import { appState } from '../lib/state.svelte'
import type { WatchlistEntry } from '../lib/types'
import { clientEvent, flag } from '../lib/testing/fixtures'

// jsdom implements no ResizeObserver, and `bind:clientWidth` on `.rig`
// (#722 -- the sizing policy needs to know its own real pixel width) is
// compiled to one. A no-op stub is all this needs: jsdom reports every
// box as zero-sized regardless, so the rig falls back to its own
// DEFAULT_FRAME_W (1600, this issue's own verification width) in every
// test below.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

const { default: Fall } = await import('./Fall.svelte')

let nextId = 1

function makeEvent(overrides: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: nextId++,
    time: new Date(Date.now() - 60_000).toISOString(),
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'forward',
    raw: '',
    receivedAt: Date.now(),
    ...overrides,
  })
}

function makeFlag(type: FlagType, target: string, overrides: Partial<Flag> = {}): Flag {
  return flag({
    id: `f${nextId++}`,
    type,
    target,
    detail: '',
    count: 1,
    firstSeen: new Date(Date.now() - 60_000).toISOString(),
    lastSeen: new Date(Date.now() - 60_000).toISOString(),
    cleared: false,
    ...overrides,
  })
}

function boundary(overrides: Partial<FallBoundary> = {}): FallBoundary {
  return {
    key: 'forward|iot|bridge1',
    chain: 'forward',
    inInterface: 'iot',
    outInterface: 'bridge1',
    srcAddressList: 'iot',
    slugs: [],
    label: 'iot → bridge1',
    coverage: 'observed',
    epithet: '',
    ...overrides,
  }
}

// n distinct, uniquely-keyed boundaries -- enough to drive the band
// sizing policy (#722) at whatever count a test wants, without every
// boundary colliding on the same (chain, inInterface, outInterface).
function makeBoundaries(n: number): FallBoundary[] {
  return Array.from({ length: n }, (_, i) =>
    boundary({
      key: `forward|b${i}|x`,
      inInterface: `b${i}`,
      outInterface: 'x',
      label: `b${i} → x`,
    }),
  )
}

// #806: a scoped, enabled, ring-broken watchlist entry -- overrides
// build a specific band's claim; boundary/ring absent by default so a
// bare watchEntry() makes no claim on any band.
function watchEntry(overrides: Partial<WatchlistEntry> = {}): WatchlistEntry {
  return {
    id: `w${nextId++}`,
    name: 'cam-porch quiet hours',
    enabled: true,
    createdAt: '',
    ...overrides,
  }
}

// Renders Fall with the given boundaries/events/flags/entries already
// resolved, bypassing fallState's own fetchDevices/fetchRouterRules
// pipeline (mocked to resolve empty) the same way LiveTable.svelte.test.ts
// seeds fallState.boundaries directly -- the reactive read is what these
// tests are about, not the rule-table fetch.
async function renderFall(opts: {
  boundaries: FallBoundary[]
  events?: ClientEvent[]
  flags?: Flag[]
  entries?: WatchlistEntry[]
}) {
  vi.mocked(fetchEventsWindow).mockResolvedValue({
    events: opts.events ?? [],
    hasMore: false,
    cursorEvicted: false,
    windowStart: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    serverTime: new Date().toISOString(),
  })
  // #1088: Fall reads flagsState.list (App.svelte's shared 5s poll) now,
  // not its own fetchFlags() call -- seed the store directly rather than
  // the network mock.
  flagsState.list = opts.flags ?? []
  const result = render(Fall)
  await waitFor(() => expect(fallState.loading).toBe(false))
  fallState.boundaries = opts.boundaries
  fallState.entries = opts.entries ?? []
  flushSync()
  await waitFor(() => {
    expect(result.container.querySelector('.rig svg')).toBeTruthy()
  })
  return result
}

// The caption of the band that fired (the unmatched lane has captions of its own).
const captionOf = (c: HTMLElement) => [...c.querySelectorAll('.band-caption')].map((n) => n.textContent ?? '').find((t) => t.startsWith('✱')) ?? ''

const ID = '1111111111111111aaaaaaaaaaaaaaaa'
const NAME = 'Printer chatter'

async function renderWith(type: string) {
  const target = '198.51.100.60'
  const events = [makeEvent({ chain: 'forward', inInterface: 'iot', outInterface: 'bridge1', srcIp: target, dstPort: 443 })]
  return renderFall({ boundaries: [boundary()], events, flags: [makeFlag(type as FlagType, target)] })
}

describe('the Fall names a custom detection (#1799)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fallState.boundaries = []
    fallState.entries = []
    fallState.loading = true
    fallState.error = null
    flagsState.list = []
    rememberCustomLabels({ [ID]: NAME })
  })
  afterEach(() => forgetCustomLabels())

  it('the band caption reads the name, not the id', async () => {
    const { container } = await renderWith(ID)
    const caption = captionOf(container)
    expect(caption.toLowerCase()).toContain(NAME.toLowerCase())
    expect(caption.toLowerCase()).not.toContain(ID)
  })

  it('the mark beside it reads the name, not the id', async () => {
    const { container } = await renderWith(ID)
    const mark = container.querySelector('.flag-mark')?.textContent ?? ''
    expect(mark).toContain(NAME)
    expect(mark).not.toContain(ID)
  })

  it('the attention chip reads the name, not the id (guard, already so)', async () => {
    const { container } = await renderWith(ID)
    const chip = container.querySelector('.attention .att')?.textContent ?? ''
    expect(chip.toLowerCase()).toContain(NAME.toLowerCase())
    expect(chip.toLowerCase()).not.toContain(ID)
  })

  it('a built-in type reads exactly as before (guard)', async () => {
    const { container } = await renderWith('critical_port')
    expect(captionOf(container).trim()).toBe('✱ CRITICAL PORT')
    expect(container.querySelector('.flag-mark')?.textContent).toContain('◉ critical_port')
    expect(container.querySelector('.attention .att')?.textContent?.toLowerCase()).toContain('critical port')
  })

  it('a deleted detection reads "Deleted detection" on the caption', async () => {
    rememberCustomLabels({})
    const { container } = await renderWith(ID)
    expect(captionOf(container).toUpperCase()).toContain('DELETED DETECTION')
  })
})
