// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchDefinitions: vi.fn(),
  fetchDefinitionSchema: vi.fn(async () => ({})),
}))

import { fetchDefinitions } from './api'
import { detectorSettingsState } from './detectorSettings.svelte'
import { labelFor, rememberCustomLabels } from './metricsSeries'
import type { Definition, FlagType } from './types'

// #1784 L8: the one request for a new custom detection's name. A failed
// request does not count as asked; a successful one, or one in flight, does.
// What stops a failing server being asked in a tight loop: an id is asked
// again only by a later call, and calls made while a request is in flight
// share that one request. Written before the fix.

const A = '1111111111111111aaaaaaaaaaaaaaaa'

function def(id: string, name: string): Definition {
  return {
    id,
    name,
    intent: 'detection',
    kind: 'declarative',
    enabled: true,
    scope: {},
    params: {},
    paramSchema: [],
    provenance: { origin: 'custom' },
    available: true,
  } as unknown as Definition
}

type Handle = { answer: (defs: Definition[]) => void; fail: (e?: unknown) => void }

// One fetch the test answers or fails by hand.
function hold(): Handle {
  let answer!: Handle['answer']
  let fail!: Handle['fail']
  vi.mocked(fetchDefinitions).mockReturnValueOnce(
    new Promise((resolve, reject) => {
      answer = (definitions) => resolve({ definitions, coverageEvidence: { complete: true } } as never)
      fail = (e) => reject(e ?? new Error('server down'))
    }) as never,
  )
  return { answer, fail }
}

const calls = () => vi.mocked(fetchDefinitions).mock.calls.length
const label = (id: string) => labelFor(id as FlagType)

beforeEach(() => {
  vi.resetAllMocks()
  detectorSettingsState.forgetNames()
  rememberCustomLabels({})
})

describe('a failed request for a custom detection name is asked again (#1784 L8)', () => {
  it('a later call for the same id asks again after a failure', async () => {
    hold().fail()
    await detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(1)

    const second = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(2)
    second.answer([def(A, 'Real name')])
    await p
    expect(label(A)).toBe('Real name')
  })

  it('keeps asking on each later call while the server keeps failing, one request per call', async () => {
    for (let n = 1; n <= 3; n++) {
      hold().fail()
      await detectorSettingsState.ensureNamesFor([A])
      expect(calls()).toBe(n)
    }
  })

  it('repeated calls while a request is in flight make one request, so a failing server is not looped on', async () => {
    const h = hold()
    const ps = [
      detectorSettingsState.ensureNamesFor([A]),
      detectorSettingsState.ensureNamesFor([A]),
      detectorSettingsState.ensureNamesFor([A]),
    ]
    expect(calls()).toBe(1)
    h.fail()
    await Promise.all(ps)
    expect(calls()).toBe(1)
  })

  it('a request that fails because it was superseded by a failing newer load leaves the id to be asked again', async () => {
    const older = hold()
    const newer = hold()
    const p1 = detectorSettingsState.ensureNamesFor([A])
    const p2 = detectorSettingsState.loadNames()
    newer.fail()
    await p2
    older.answer([def(A, 'Discarded as stale')])
    await p1
    // Nothing was ever applied for A: it must not be treated as asked.
    expect(label(A)).toBe('Custom detection')
    const again = hold()
    const p3 = detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(3)
    again.answer([def(A, 'Real name')])
    await p3
    expect(label(A)).toBe('Real name')
  })
})

describe('a request that succeeded, or is in flight, is not asked again (#1784 L8)', () => {
  it('after a success naming the id, a later call makes no request', async () => {
    const h = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    h.answer([def(A, 'Named')])
    await p
    await detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(1)
  })

  it('after a success that still lacks the id, a later call makes no request', async () => {
    const h = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    h.answer([])
    await p
    expect(label(A)).toBe('Deleted detection')
    await detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(1)
  })

  it('while one is in flight, a call for the same id makes no request', async () => {
    const h = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    await detectorSettingsState.ensureNamesFor([A])
    expect(calls()).toBe(1)
    h.answer([def(A, 'Named')])
    await p
  })
})
