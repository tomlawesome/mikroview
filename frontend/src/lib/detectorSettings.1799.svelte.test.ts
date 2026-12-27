// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchDefinitions: vi.fn(),
  fetchDefinitionSchema: vi.fn(async () => ({})),
}))

import { fetchDefinitions } from './api'
import { detectorSettingsState } from './detectorSettings.svelte'
import { labelFor, rememberCustomLabels } from './metricsSeries'
import type { Definition, FlagType } from './types'

// #1799: the one fetch that reads every definition also fills the label
// register, beside rememberCustomFamilies, from the same list.

const ID = '0123456789abcdef0123456789abcdef'
const BLANK = 'fedcba9876543210fedcba9876543210'

function def(over: Record<string, unknown>): Definition {
  return {
    name: 'x',
    intent: 'detection',
    kind: 'declarative',
    enabled: true,
    scope: {},
    params: {},
    paramSchema: [],
    provenance: { origin: 'custom' },
    available: true,
    ...over,
  } as unknown as Definition
}

function serve(definitions: Definition[]) {
  vi.mocked(fetchDefinitions).mockResolvedValue({
    definitions,
    coverageEvidence: { complete: true },
  } as never)
}

describe('detectorSettings load fills the label register (#1799)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    rememberCustomLabels({})
  })
  afterEach(() => rememberCustomLabels({}))

  it('a loaded custom detection is read by name, an unnamed one is not', async () => {
    serve([def({ id: ID, name: 'Printer chatter' }), def({ id: BLANK, name: '' })])
    await detectorSettingsState.refresh()
    expect(labelFor(ID as FlagType)).toBe('Printer chatter')
    expect(labelFor(BLANK as FlagType)).toBe('Deleted detection')
  })

  it('a later load replaces the register wholesale', async () => {
    serve([def({ id: ID, name: 'Printer chatter' })])
    await detectorSettingsState.refresh()
    serve([])
    await detectorSettingsState.refresh()
    expect(labelFor(ID as FlagType)).toBe('Deleted detection')
  })

  it('a shipped detection keeps its built-in label', async () => {
    serve([def({ id: 'port_scan', name: 'Renamed', provenance: { origin: 'shipped' } })])
    await detectorSettingsState.refresh()
    expect(labelFor('port_scan')).toBe('Port scan')
  })
})
