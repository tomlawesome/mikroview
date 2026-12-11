// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: Flags' age cell (formatFlagAge) keeps its own wording
// ("N s" / "N m" / "N h" / "N d", never "now", #688) over the shared
// s/m/h/d step. Pins today's cells at every rung boundary.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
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

import { fetchFlagEpisode } from '../lib/api'
import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { appState } from '../lib/state.svelte'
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

describe('the flags age cell over the shared ladder (#1517 part 2)', () => {
  const now = Date.parse('2026-01-01T14:00:00Z')

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.now = now
    flagsState.clearPins()
  })

  // One flag per source address, so none folds into a campaign.
  function ageOf(secondsAgo: number): string | undefined {
    flagsState.list = [
      testFlag({
        id: 'a',
        target: '198.51.100.7',
        firstSeen: new Date(now - secondsAgo * 1000).toISOString(),
        lastSeen: new Date(now - secondsAgo * 1000).toISOString(),
      }),
    ]
    const { unmount } = render(Flags)
    flushSync()
    const text = document.querySelector('tr.frow td.t')?.textContent?.trim()
    unmount()
    return text
  }

  it.each([
    [0, '0 s'],
    [3, '3 s'],
    [59, '59 s'],
    [60, '1 m'],
    [3599, '59 m'],
    [3600, '1 h'],
    [86_399, '23 h'],
    [86_400, '1 d'],
    [172_800, '2 d'],
  ])('a flag last seen %s s ago reads %s, never "now"', (secondsAgo, expected) => {
    expect(ageOf(secondsAgo)).toBe(expected)
  })

  it('reads a flag last seen in the future as 0 s, not a negative age', () => {
    expect(ageOf(-30)).toBe('0 s')
  })
})
