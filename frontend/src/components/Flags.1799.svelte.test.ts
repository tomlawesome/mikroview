// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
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

import { fetchDefinitions } from '../lib/api'
import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { detectorSettingsState } from '../lib/detectorSettings.svelte'
import { rememberCustomLabels } from '../lib/metricsSeries'
import { flag } from '../lib/testing/fixtures'
import type { Definition, Flag } from '../lib/types'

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

// #1799: a flag from an operator-written detection carries the definition
// id as its type; the Docket shows the detection's name. The ids sort the
// opposite way to the names, so sorting by id would be caught.
const ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const NAME_A = 'Zebra crossing watch'
const NAME_B = 'Apple orchard watch'

function customFlag(id: string, type: string, target: string): Flag {
  return flag({
    id,
    type: type as never,
    target,
    detail: 'fired',
    count: 1,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-01-01T00:00:00Z',
    cleared: false,
  })
}

function rowWheres() {
  return Array.from(document.querySelectorAll('tr.frow td.k')).map((el) => el.textContent?.trim())
}

function rowLabels() {
  return Array.from(document.querySelectorAll('tr.frow td.fmark')).map((el) => el.textContent ?? '')
}

describe('the Docket names a custom detection (#1799)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    rememberCustomLabels({ [ID_A]: NAME_A, [ID_B]: NAME_B })
    flagsState.list = [
      customFlag('f1', ID_A, '198.51.100.1'),
      customFlag('f2', ID_B, '198.51.100.2'),
    ]
  })
  afterEach(() => rememberCustomLabels({}))

  it('shows the name in the row, never the id', () => {
    render(Flags)
    flushSync()
    const labels = rowLabels().join('|')
    expect(labels).toContain(NAME_A)
    expect(labels).toContain(NAME_B)
    expect(labels).not.toContain(ID_A)
    expect(labels).not.toContain(ID_B)
  })

  it('shows the name in the by-type chips', () => {
    render(Flags)
    flushSync()
    const chips = document.querySelector('.bytype')?.textContent ?? ''
    expect(chips).toContain(NAME_A)
    expect(chips).not.toContain(ID_A)
  })

  it('filters by the name', async () => {
    render(Flags)
    flushSync()
    await fireEvent.input(screen.getByLabelText('Filter by flag type'), { target: { value: 'apple' } })
    flushSync()
    expect(rowWheres()).toEqual(['198.51.100.2'])
  })

  it('does not filter by the id', async () => {
    render(Flags)
    flushSync()
    await fireEvent.input(screen.getByLabelText('Filter by flag type'), { target: { value: 'aaaa' } })
    flushSync()
    expect(rowWheres()).toEqual([])
  })

  it('sorts by the name, not the id', async () => {
    render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /^flag/ }))
    flushSync()
    // ascending by name: Apple (id b) before Zebra (id a)
    expect(rowWheres()).toEqual(['198.51.100.2', '198.51.100.1'])
  })

  it('updates when the definitions arrive after the flags have rendered', async () => {
    rememberCustomLabels({})
    render(Flags)
    flushSync()
    expect(rowLabels().join('|')).not.toContain(NAME_A)

    vi.mocked(fetchDefinitions).mockResolvedValue({
      definitions: [
        { id: ID_A, name: NAME_A, intent: 'detection', kind: 'declarative', enabled: true, scope: {}, params: {}, paramSchema: [], provenance: { origin: 'custom' }, available: true },
        { id: ID_B, name: NAME_B, intent: 'detection', kind: 'declarative', enabled: true, scope: {}, params: {}, paramSchema: [], provenance: { origin: 'custom' }, available: true },
      ] as unknown as Definition[],
      coverageEvidence: { complete: true },
    } as never)
    await detectorSettingsState.refresh()
    flushSync()

    const labels = rowLabels().join('|')
    expect(labels).toContain(NAME_A)
    expect(labels).toContain(NAME_B)
    expect(labels).not.toContain(ID_A)
  })

  it('a flag whose detection was deleted reads "Deleted detection"', () => {
    rememberCustomLabels({})
    render(Flags)
    flushSync()
    expect(rowLabels().join('|')).toContain('Deleted detection')
    expect(rowLabels().join('|')).not.toContain(ID_A)
  })
})
