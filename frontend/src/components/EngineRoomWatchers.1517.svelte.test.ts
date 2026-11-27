// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517: a definition whose window is `500ms` reads as half a second
// everywhere the bench shows or uses the window -- not as the caller's
// fallback of 60. Mounted the way EngineRoomWatchers.svelte.test.ts mounts
// it (same api mock shape, same store refresh); only the definitions
// differ.
//
// The three places a window is read (EngineRoomWatchers.svelte):
//   1. the tuning field in a declarative row's panel (the Window spinner);
//   2. the counting line in a custom detector's drawer (windowValue());
//   3. the draft a Go-matched detector's Clone opens (draftWindow).
// A fourth, the replay decline's "needs a ... window" (asDuration), is not
// tested here: it goes through formatDurationShort, which rounds to whole
// seconds by design, so it never says 0.5.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

const SCHEMA = [
  { name: 'threshold', type: 'int', description: 'How many before it fires.', min: 2, max: 1000 },
  { name: 'window', type: 'duration', description: 'How long it counts over.', min: 1e6, max: 3600e9 },
]

vi.mock('../lib/api', () => ({
  fetchDefinitions: vi.fn(async () => ({
    definitions: [
      {
        id: 'port_scan',
        name: 'Port scan',
        intent: 'detection',
        kind: 'declarative',
        enabled: true,
        scope: {},
        params: { threshold: 15, window: '500ms' },
        provenance: { origin: 'shipped' },
        structure: {
          conditions: [{ field: 'destinationPort', operator: 'inRange', values: ['1', '1024'] }],
          key: 'perSource',
          counting: 'distinct',
          distinctField: 'destinationPort',
          detailTemplate: '{Count} distinct destination ports from {SourceAddress}',
        },
        available: true,
        replay: { known: true, capable: true },
      },
      {
        id: 'rule_spike',
        name: 'Rule hit-rate spike',
        intent: 'detection',
        kind: 'declarative',
        enabled: false,
        scope: {},
        params: { threshold: 3, window: '500ms' },
        provenance: { origin: 'shipped' },
        available: true,
        replay: { known: true, capable: true },
      },
      {
        id: 'ssh_hammering',
        name: 'SSH hammering',
        intent: 'detection',
        kind: 'declarative',
        enabled: false,
        scope: {},
        params: { threshold: 5, window: '500ms' },
        provenance: { origin: 'custom' },
        detection: {
          conditions: [{ field: 'destinationPort', operator: 'equals', values: ['22'] }],
          key: 'perSource',
          counting: 'total',
          detailTemplate: '{Count} attempts against port 22 from {SourceAddress}',
        },
        available: true,
        replay: { known: true, capable: true },
      },
    ],
    coverageEvidence: { complete: true },
  })),
  fetchDefinitionSchema: vi.fn(async () => ({
    port_scan: SCHEMA,
    ssh_hammering: SCHEMA,
  })),
  updateDefinition: vi.fn(async () => ({ id: 'port_scan' })),
  replayDefinition: vi.fn(async () => ({})),
  resetDefinition: vi.fn(async () => ({ id: 'port_scan' })),
  cloneDefinition: vi.fn(async () => ({ id: 'copy-1' })),
  createCustomDetection: vi.fn(async () => ({ id: 'made-1' })),
  deleteDefinition: vi.fn(async () => null),
  fetchEntities: vi.fn(async () => []),
  fetchRouterRules: vi.fn(async () => ({ available: true, rules: [] })),
  fetchExpectations: vi.fn(async () => []),
  forgetExpectation: vi.fn(async () => null),
}))

import EngineRoomWatchers from './EngineRoomWatchers.svelte'
import { detectorSettingsState } from '../lib/detectorSettings.svelte'
import { scopeSuggestionsState } from '../lib/scopeSuggestions.svelte'

const settle = () => new Promise((r) => setTimeout(r, 0))

async function open(name: string) {
  await fireEvent.click(screen.getByRole('button', { expanded: false, name: new RegExp(name) }))
  await settle()
}

beforeEach(async () => {
  vi.clearAllMocks()
  detectorSettingsState.schema = {}
  scopeSuggestionsState.hosts = []
  scopeSuggestionsState.rules = []
  await detectorSettingsState.refresh()
})

describe('a 500ms window on the bench', () => {
  it('fills the tuning field with half a second, not the fallback', async () => {
    render(EngineRoomWatchers, { canEdit: true })
    await open('Port scan')
    const field = screen.getByRole('spinbutton', { name: /Window/ }) as HTMLInputElement
    expect(Number(field.value)).toBe(0.5)
  })

  it('counts over half a second in a custom detector’s counting line', async () => {
    render(EngineRoomWatchers, { canEdit: true })
    await open('SSH hammering')
    const line = document.querySelector('p.stat')
    expect(line).not.toBeNull()
    expect((line?.textContent ?? '').replace(/\s+/g, ' ')).toMatch(/within\s*0\.5\s*s\b/)
  })

  it('opens a copy of a Go-matched detector with half a second in its window', async () => {
    render(EngineRoomWatchers, { canEdit: true })
    await open('Rule hit-rate spike')
    await fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    await settle()
    const field = screen.getByRole('spinbutton', {
      name: 'the window it counts over, in seconds',
    }) as HTMLInputElement
    expect(Number(field.value)).toBe(0.5)
  })
})
