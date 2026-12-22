// SPDX-License-Identifier: AGPL-3.0-only
//
// #1620: the token line before Copy reads
// `Token good until HH:MM (15 minutes) · Reroll`, one space each side of
// the dot. The markup once dropped the space before the dot.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { tick } from 'svelte'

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

vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchEvents: vi.fn(),
  mintEnrolment: vi.fn(),
}))

import { fetchEvents } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepPaste from './StepPaste.svelte'

const ENROL_LINE = '/log info "mikroview-enrol demo0000demo0000demo"'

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
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
  }
}

function commands(): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '/tool fetch url="https://mikroview.lan/ca.crt" dst-path=mikroview-ca.crt', note: '', blocked: [] },
      syslog: { commands: ENROL_LINE, note: '', blocked: [] },
      ruleTagging: { commands: '', note: '', blocked: [] },
      push: { commands: '', note: '', blocked: [] },
      schedule: { commands: '', note: '', blocked: [] },
      backup: { commands: '', note: '', blocked: [] },
      backupSchedule: { commands: '', note: '', blocked: [] },
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
    },
  }
}

const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim()

beforeEach(() => {
  // The token is dated 2026-09-27 and lives 15 minutes: stand inside it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-09-27T14:05:00Z'))
  vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
  wizardState.reset()
  wizardRun.reset()
  wizardState.commands = commands()
  wizardState.status = status()
  wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
  wizardState.enrolmentMintedAt = '2026-09-27T14:00:00Z'
  wizardState.token = 'ingest0000ingest0000'
  wizardState.tokenDevice = 'rb5009'
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = false
  wizardRun.backup = false
  wizardRun.copied = false
  wizardRun.stage = 'paste'
  wizardState.open = true
})

afterEach(() => {
  vi.useRealTimers()
  wizardState.reset()
  wizardRun.reset()
  vi.clearAllMocks()
})

describe('#1620: the token line before Copy', () => {
  it('reads "Token good until HH:MM (15 minutes) · Reroll" with a space on each side of the dot', async () => {
    render(StepPaste)
    await tick()
    const line = document.querySelector('.token-life')
    expect(line).toBeTruthy()
    expect(norm(line!.textContent)).toMatch(/^Token good until \d\d:\d\d \(15 minutes\) · Reroll$/)
  })
})
