// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchFlagEpisode: vi.fn(),
  fetchDefinitions: vi.fn(),
  fetchDefinitionSchema: vi.fn(async () => ({})),
  updateDefinition: vi.fn(),
  fetchExpectations: vi.fn(async () => []),
}))

import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { forgetCustomLabels, rememberCustomLabels } from '../lib/metricsSeries'
import { flag } from '../lib/testing/fixtures'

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

// #1799 review: a type picked on the Docket stays picked when its label
// changes under it ("Custom detection" -> the name).
const ID = '1111111111111111aaaaaaaaaaaaaaaa'
const NAME = 'Printer chatter'

function rowWheres() {
  return Array.from(document.querySelectorAll('tr.frow td.k')).map((el) => el.textContent?.trim())
}
const filterBox = () => document.querySelector('input[aria-label="Filter by flag type"]') as HTMLInputElement
const chip = () => document.querySelector('.bytype .btc') as HTMLButtonElement

describe('a picked type survives its label changing (#1799)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    forgetCustomLabels()
    flagsState.list = [
      flag({ id: 'f1', type: ID as never, target: '198.51.100.1', detail: 'd', count: 1, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z', cleared: false }),
      flag({ id: 'f2', type: 'port_scan', target: '198.51.100.2', detail: 'd', count: 1, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z', cleared: false }),
    ]
  })

  it('keeps the pick and its rows, and the filter text follows the new label', async () => {
    render(Flags)
    flushSync()
    const custom = [...document.querySelectorAll('.bytype .btc')].find((b) => b.textContent?.includes('Custom detection')) as HTMLButtonElement
    await fireEvent.click(custom)
    flushSync()
    expect(filterBox().value).toBe('Custom detection')
    expect(rowWheres()).toEqual(['198.51.100.1'])

    rememberCustomLabels({ [ID]: NAME })
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(filterBox().value).toBe(NAME)
    expect(rowWheres()).toEqual(['198.51.100.1'])
    expect([...document.querySelectorAll('.bytype .btc.on')].map((b) => b.textContent)).toHaveLength(1)
  })

  it('leaves text the person typed themselves alone', async () => {
    render(Flags)
    flushSync()
    await fireEvent.input(filterBox(), { target: { value: 'chatter' } })
    flushSync()

    rememberCustomLabels({ [ID]: NAME })
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(filterBox().value).toBe('chatter')
    expect(rowWheres()).toEqual(['198.51.100.1'])
  })

  it('still unpicks when the person types over the filter', async () => {
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelectorAll('.bytype .btc')[0])
    flushSync()
    await fireEvent.input(filterBox(), { target: { value: 'zzz' } })
    flushSync()
    expect(document.querySelectorAll('.bytype .btc.on')).toHaveLength(0)
    expect(chip()).toBeTruthy()
  })
})
