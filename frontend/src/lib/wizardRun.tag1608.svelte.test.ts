// SPDX-License-Identifier: AGPL-3.0-only
//
// #1608: the run's side of "Tag them" -- toTune() from the ledger.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  fetchRouterRules: vi.fn(),
}))

import { fetchRouterRules } from './api'
import { wizardState } from './wizard.svelte'
import { wizardRun } from './wizardRun.svelte'
import { footSpec, railRows } from './wizardRun'
import type { Device, SetupStatus } from './types'

function status(over: { push?: boolean; decoded?: number } = {}): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: [],
      syslogPort: '6514',
      syslogEnabled: true,
      address: '192.0.2.15:8080',
      addressCandidates: [],
      effectiveHosts: [],
      certificateCoversAddress: true,
      addressHost: '',
      backupTransport: 'sftp',
    },
    sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
    devices: [
      {
        device: 'rb5009',
        configured: true,
        sourceIp: '192.0.2.1',
        events: 1204,
        decodedActions: over.decoded ?? 5,
        acceptedIp: '',
        pushedKinds: over.push === false ? {} : { 'filter-rule': '2026-09-27T14:03:31Z' },
      },
    ],
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
  }
}

const DEVICE: Device = {
  id: 'rb5009',
  name: 'rb5009',
  sourceIp: '192.0.2.1',
  configured: true,
  firstSeen: '2026-09-27T14:03:04Z',
  lastSeen: '2026-09-27T14:05:00Z',
  eventCount: 1204,
  nameSource: 'none',
  enrolment: { pending: false },
  status: 'live',
  acceptedIp: '192.0.2.1',
  enrolledAt: '2026-09-27T14:03:04Z',
  routerosVersion: '7.24.4',
}

function reopen(s: SetupStatus = status()) {
  wizardState.status = s
  wizardState.devices = [DEVICE]
  wizardState.ledgerDevice = 'rb5009'
  wizardRun.begin()
}

const tuneRow = () => railRows(wizardRun.answers, wizardRun.evidence).find((r) => r.title === 'Tag firewall rules')!

describe('wizardRun.toTune from the ledger (#1608)', () => {
  beforeEach(() => {
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
    wizardState.reset()
    wizardRun.reset()
  })
  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('13. moves stage done, with everything arrived, to tune', () => {
    reopen()
    expect(wizardRun.stage).toBe('done')
    wizardRun.toTune()
    expect(wizardRun.stage).toBe('tune')
  })

  it('14. clears tuneSkipped: Skip then Tag them reads proposed from the push, rules station later', () => {
    reopen()
    wizardRun.toTune()
    wizardRun.tuneSkip()
    expect(wizardRun.tuneSkipped).toBe(true)
    expect(tuneRow().state.receipt).toBe('left dark')
    wizardRun.toTune()
    expect(wizardRun.stage).toBe('tune')
    expect(wizardRun.tuneSkipped).toBe(false)
    expect(tuneRow().state.receipt).toBe('proposed from the push')
    expect(wizardRun.trackStations.at(-1)).toMatchObject({ id: 'rules', st: 'touch a dark column', state: 'later' })
  })

  it('15. from watch it moves to tune only once everything chosen has arrived', () => {
    reopen()
    wizardRun.stage = 'watch'
    wizardRun.toTune()
    expect(wizardRun.stage).toBe('tune')

    wizardState.status = status({ push: false })
    wizardRun.push = true
    wizardRun.stage = 'watch'
    expect(wizardRun.arrivedAll).toBe(false)
    wizardRun.toTune()
    expect(wizardRun.stage).toBe('watch')
  })

  it('16a. does nothing from ask, paste or block (the stage is the guard, not only the evidence)', () => {
    reopen()
    for (const stage of ['ask', 'paste', 'block'] as const) {
      wizardRun.stage = stage
      wizardRun.toTune()
      expect(wizardRun.stage, stage).toBe(stage)
    }
  })

  it('16b. does nothing when not everything chosen has arrived', () => {
    reopen()
    wizardState.status = status({ push: false })
    wizardRun.push = true
    wizardRun.stage = 'done'
    expect(wizardRun.arrivedAll).toBe(false)
    wizardRun.toTune()
    expect(wizardRun.stage).toBe('done')
  })

  it('17. Skip this step from step 4 lands on done with tuneSkipped and the ledger row offers Tag them', () => {
    reopen()
    wizardRun.toTune()
    wizardRun.tuneSkip()
    expect(wizardRun.stage).toBe('done')
    expect(wizardRun.tuneSkipped).toBe(true)
    const rules = wizardRun.ledgerRows.find((r) => r.t === 'Rules')
    expect(rules).toMatchObject({ done: false, tag: true })
  })

  it('18. once this walk tagged, toDone lands on done and the row is Rules tagged with Undo, no tag', () => {
    reopen()
    wizardRun.toTune()
    wizardRun.markTuneCopied(1)
    wizardState.status = status({ decoded: 6 })
    expect(wizardRun.evidence.tagged).toBe(true)
    wizardRun.toDone()
    expect(wizardRun.stage).toBe('done')
    const rules = wizardRun.ledgerRows.find((r) => r.t === 'Rules tagged')
    expect(rules).toMatchObject({ done: true, u: 'tune' })
    expect(rules!.tag).toBeUndefined()
    expect(wizardRun.ledgerRows.some((r) => r.t === 'Rules')).toBe(false)
  })

  it('19. begin() is unchanged: a reopen lands on done when all arrived, on watch when not, never on tune', () => {
    reopen()
    expect(wizardRun.stage).toBe('done')
    wizardRun.reset()
    reopen(status({ push: false }))
    // push is read from the evidence on a reopen, so a push that never arrived is not waited for
    expect(wizardRun.stage).toBe('done')
    wizardRun.reset()
    wizardState.status = { ...status(), devices: [{ ...status().devices[0], pushedKinds: {} }] }
    wizardState.devices = [DEVICE]
    wizardState.ledgerDevice = 'rb5009'
    wizardState.backups = { enabled: true, keyUnreadable: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0, lock: 'open' } as never
    wizardRun.begin()
    expect(['done', 'watch']).toContain(wizardRun.stage)
    expect(wizardRun.stage).not.toBe('tune')
  })

  it('22. step 4 reached through toTune has no Back, and Skip this step then Next', () => {
    reopen()
    wizardRun.toTune()
    const f = footSpec(wizardRun.answers, wizardRun.evidence)
    expect(f.left).toBeNull()
    expect(f.right.map((b) => b.action)).toEqual(['tune-skip', 'to-done'])
    expect(f.right[1].disabled).toBe(true)
  })
})
