// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchFlagEpisode: vi.fn(async () => ({ events: [], hasMore: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })),
  fetchDefinitions: vi.fn(),
  fetchDefinitionSchema: vi.fn(async () => ({})),
  updateDefinition: vi.fn(),
  fetchExpectations: vi.fn(async () => []),
}))

import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { flag } from '../lib/testing/fixtures'

// jsdom has no matchMedia: a stub that answers the phone query from `phone`.
let phone = false
window.matchMedia = ((query: string) =>
  ({
    matches: phone && query.includes('700'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList) as typeof window.matchMedia

const { default: Flags } = await import('./Flags.svelte')
const { viewportState } = await import('../lib/viewport.svelte')

function setPhone(on: boolean) {
  phone = on
  viewportState.isMobile = on
}

// the five filter boxes, by accessible name -> placeholder
function boxes(): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const el of document.querySelectorAll<HTMLInputElement>('input[aria-label^="Filter by "]')) {
    out[el.getAttribute('aria-label') ?? ''] = el.getAttribute('placeholder')
  }
  return out
}

const NAMES = ['Filter by flag type', 'Filter by where', 'Filter by evidence', 'Filter by count', 'Filter by age']

describe('docket filter boxes say what they filter on a phone (#1818)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [
      flag({ id: 'f1', type: 'new_device' as never, target: '198.51.100.1', detail: 'seen', count: 1, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z', cleared: false }),
    ]
  })
  afterEach(() => setPhone(false))

  it('at 700 px and under each box shows its own word, lower case, from its accessible name', () => {
    setPhone(true)
    render(Flags)
    flushSync()
    const b = boxes()
    expect(Object.keys(b).sort()).toEqual([...NAMES].sort())
    for (const name of NAMES) expect(b[name]).toBe(name.replace('Filter by ', '').toLowerCase())
    expect(b['Filter by where']).toBe('where')
  })

  it('above 700 px all five still say "filter"', () => {
    setPhone(false)
    render(Flags)
    flushSync()
    const b = boxes()
    expect(Object.keys(b)).toHaveLength(5)
    for (const name of NAMES) expect(b[name]).toBe('filter')
  })

  it('the accessible names are the same at both widths', () => {
    setPhone(true)
    const wide = render(Flags)
    flushSync()
    const onPhone = Object.keys(boxes()).sort()
    wide.unmount()
    setPhone(false)
    render(Flags)
    flushSync()
    expect(Object.keys(boxes()).sort()).toEqual(onPhone)
    expect(onPhone).toEqual([...NAMES].sort())
  })
})
