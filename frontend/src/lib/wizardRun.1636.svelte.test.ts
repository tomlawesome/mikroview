// SPDX-License-Identifier: AGPL-3.0-only
//
// #1636: a re-enrol whose ingest-token request fails has already had its
// enrolment token replaced on the server, so the block on screen is dead.
// No setup block may be left to show or copy.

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
  mintEnrolment: vi.fn(),
  createToken: vi.fn(),
  fetchSetupCommands: vi.fn(),
}))

import { createToken, fetchSetupCommands, mintEnrolment } from './api'
import { wizardState } from './wizard.svelte'
import { wizardRun } from './wizardRun.svelte'
import type { SetupCommandsResponse, SetupStatus } from './types'

function commands(line: string): SetupCommandsResponse {
  const step = (c: string) => ({ commands: c, note: '', blocked: [] })
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: step('CA-LINE'),
      syslog: step(line),
      ruleTagging: step(''),
      push: step(''),
      schedule: step('PUSH-LINE'),
      backup: step(''),
      backupSchedule: step(''),
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
    },
  } as SetupCommandsResponse
}

const OLD = 'OLD-BLOCK-TOKEN-LINE'
const NEW = 'NEW-BLOCK-TOKEN-LINE'

function status(): SetupStatus {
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
    sources: [],
    devices: [],
    pushKinds: [],
    marks: [],
    witnesses: [],
  } as unknown as SetupStatus
}

// A walk that already holds a pasted-able block with the old token, as on
// the paste step before Reroll.
function holdingAnOldBlock() {
  wizardState.status = status()
  wizardState.open = true
  wizardState.ledgerDevice = 'edge-1'
  wizardState.commands = commands(OLD)
  wizardState.enrolment = { token: 'oldtokennotreal', expiresAt: '2026-09-19T12:15:00Z' }
  wizardRun.addr = '192.0.2.50'
  wizardRun.push = true
  wizardRun.stage = 'paste'
}

describe('wizardRun re-enrol when the token request fails (#1636)', () => {
  beforeEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'newtokennotreal', expiresAt: '2026-09-19T12:15:00Z' })
  })
  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('leaves no setup block to show or copy, and keeps the failure message', async () => {
    holdingAnOldBlock()
    expect(wizardRun.blockText).toContain(OLD)
    vi.mocked(createToken).mockResolvedValue('the server said no')

    await wizardRun.reroll('password123')

    expect(wizardState.enrolmentError).toBeTruthy()
    expect(wizardState.enrolmentError).toContain('the server said no')
    expect(wizardState.enrolment).toBeNull()
    expect(wizardRun.blockText).toBe('')
    expect(wizardRun.blockText).not.toContain(OLD)
  })

  it('guard: a successful re-enrol shows its new block', async () => {
    holdingAnOldBlock()
    vi.mocked(createToken).mockResolvedValue({ value: 'ingesttokennotreal' } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands(NEW))

    await wizardRun.reroll('password123')

    expect(wizardState.enrolmentError).toBeNull()
    expect(wizardRun.blockText).toContain(NEW)
    expect(wizardRun.blockText).not.toContain(OLD)
  })
})
