// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchDefinitions: vi.fn(),
  fetchDefinitionSchema: vi.fn(async () => ({})),
}))

import { fetchDefinitions } from './api'
import { detectorSettingsState } from './detectorSettings.svelte'
import { forgetCustomLabels, labelFor, rememberCustomLabels } from './metricsSeries'
import type { Definition, FlagType } from './types'

// #1799 review findings: the latest request wins, a sign-out in flight
// leaves nothing behind, and ids that arrive together share one load.

const A = '1111111111111111aaaaaaaaaaaaaaaa'
const B = '2222222222222222bbbbbbbbbbbbbbbb'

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

type Answer = (defs: Definition[]) => void

// One fetch the test answers by hand.
function hold(): Answer {
  let answer!: Answer
  vi.mocked(fetchDefinitions).mockReturnValueOnce(
    new Promise((r) => {
      answer = (definitions) => r({ definitions, coverageEvidence: { complete: true } } as never)
    }) as never,
  )
  return answer
}

const settle = () => new Promise((r) => setTimeout(r, 0))
const label = (id: string) => labelFor(id as FlagType)

beforeEach(() => {
  vi.resetAllMocks()
  detectorSettingsState.forgetNames()
  rememberCustomLabels({})
})

describe('the latest definitions request wins (#1799)', () => {
  it('an older answer landing last changes neither the list nor the names', async () => {
    const older = hold()
    const newer = hold()
    const p1 = detectorSettingsState.refresh()
    const p2 = detectorSettingsState.refresh()
    newer([def(A, 'Fresh name')])
    await p2
    older([def(A, 'Stale name'), def(B, 'Stale only')])
    await p1
    expect(label(A)).toBe('Fresh name')
    expect(label(B)).toBe('Deleted detection')
    expect(detectorSettingsState.list.map((d) => d.label)).toEqual(['Fresh name'])
  })

  it('an older answer does not settle an id waiting for the newer load', async () => {
    const older = hold()
    const newer = hold()
    const p1 = detectorSettingsState.loadNames()
    const p2 = detectorSettingsState.ensureNamesFor([A])
    expect(label(A)).toBe('Custom detection')
    older([])
    await p1
    expect(label(A)).toBe('Custom detection')
    newer([def(A, 'Just created')])
    await p2
    expect(label(A)).toBe('Just created')
  })

  it('the same holds when the newer answer lands first', async () => {
    const older = hold()
    const newer = hold()
    const p1 = detectorSettingsState.loadNames()
    const p2 = detectorSettingsState.ensureNamesFor([A])
    newer([def(A, 'Just created')])
    await p2
    older([])
    await p1
    expect(label(A)).toBe('Just created')
    expect(detectorSettingsState.list.map((d) => d.label)).toEqual(['Just created'])
  })
})

describe('a sign-out while a load is in flight (#1799)', () => {
  it('leaves no list and no names when the answer lands after it', async () => {
    forgetCustomLabels()
    const answer = hold()
    const p = detectorSettingsState.loadNames()
    detectorSettingsState.forgetNames()
    answer([def(A, 'Previous person\'s detection')])
    await p
    expect(detectorSettingsState.list).toEqual([])
    expect(label(A)).toBe('Custom detection')
  })

  it('does the same for the reload of an unknown id', async () => {
    const answer = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    detectorSettingsState.forgetNames()
    answer([def(A, 'Previous person\'s detection')])
    await p
    expect(detectorSettingsState.list).toEqual([])
    expect(label(A)).toBe('Custom detection')
  })
})

describe('two unknown ids arriving together share one load (#1799)', () => {
  it('asks once for both, and both read "Custom detection" until it answers', async () => {
    vi.mocked(fetchDefinitions).mockClear()
    const answer = hold()
    const p = detectorSettingsState.ensureNamesFor([A, B, A])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
    expect(label(A)).toBe('Custom detection')
    expect(label(B)).toBe('Custom detection')
    answer([def(A, 'First')])
    await p
    await settle()
    expect(label(A)).toBe('First')
    expect(label(B)).toBe('Deleted detection')
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
  })
})

// Asking "once" means one load that succeeded: a failed load may be asked
// again, and a failure arriving after a sign-out disturbs nothing asked since.
function hold2(): { answer: Answer; fail: () => void } {
  let answer!: Answer
  let fail!: () => void
  vi.mocked(fetchDefinitions).mockReturnValueOnce(
    new Promise((resolve, reject) => {
      answer = (definitions) => resolve({ definitions, coverageEvidence: { complete: true } } as never)
      fail = () => reject(new Error('network down'))
    }) as never,
  )
  return { answer, fail }
}

describe('an id is asked about once per successful load', () => {
  it('a failed load is asked again, and the real name shows when that one succeeds', async () => {
    vi.mocked(fetchDefinitions).mockRejectedValueOnce(new Error('network down'))
    await expect(detectorSettingsState.ensureNamesFor([A])).resolves.toBeUndefined()
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
    expect(label(A)).toBe('Custom detection')

    const answer = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(2)
    answer([def(A, 'Real name')])
    await p
    expect(label(A)).toBe('Real name')
  })

  it('a load that succeeds with the id still unknown is not repeated', async () => {
    const answer = hold()
    const p = detectorSettingsState.ensureNamesFor([A])
    answer([])
    await p
    expect(label(A)).toBe('Deleted detection')
    await detectorSettingsState.ensureNamesFor([A])
    await settle()
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
  })

  it('two calls with the same id while one load is in flight make one request', async () => {
    const answer = hold()
    const p1 = detectorSettingsState.ensureNamesFor([A])
    const p2 = detectorSettingsState.ensureNamesFor([A])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
    answer([def(A, 'Named')])
    await Promise.all([p1, p2])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(1)
  })

  it('a failure landing after a sign-out leaves an id asked since, in flight, unasked again', async () => {
    const first = hold2()
    const p1 = detectorSettingsState.ensureNamesFor([A])
    detectorSettingsState.forgetNames()
    rememberCustomLabels({}) // the next sign-in has loaded its names
    const second = hold2()
    const p2 = detectorSettingsState.ensureNamesFor([A])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(2)
    first.fail()
    await p1
    await detectorSettingsState.ensureNamesFor([A])
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(2)
    second.answer([def(A, 'After sign-out')])
    await p2
    expect(label(A)).toBe('After sign-out')
  })

  it('a failure landing after a sign-out leaves an id asked since, succeeded, unasked again', async () => {
    const first = hold2()
    const p1 = detectorSettingsState.ensureNamesFor([A])
    detectorSettingsState.forgetNames()
    rememberCustomLabels({}) // the next sign-in has loaded its names
    const second = hold2()
    const p2 = detectorSettingsState.ensureNamesFor([A])
    second.answer([])
    await p2
    first.fail()
    await p1
    await detectorSettingsState.ensureNamesFor([A])
    await settle()
    expect(vi.mocked(fetchDefinitions)).toHaveBeenCalledTimes(2)
  })
})
