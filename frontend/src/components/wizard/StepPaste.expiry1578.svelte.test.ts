// SPDX-License-Identifier: AGPL-3.0-only
//
// #1578 (a:A2-R1): once the setup token has expired the step says so and
// offers the Reroll the step already has, instead of showing the token as
// good until a time already past. It changes by itself as the time passes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'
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
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-09-27T14:10:00Z'))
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

const line = () => norm(document.querySelector('.token-life')?.textContent)

describe('#1578 a:A2-R1: the token line once the token has expired', () => {
  it('still reads good until the time, with Reroll, while the token is live', async () => {
    render(StepPaste)
    await tick()
    expect(line()).toMatch(/^Token good until \d\d:\d\d \(15 minutes\) · Reroll$/)
    expect(line()).not.toMatch(/expired/i)
  })

  it('says it has expired, offers Reroll, and no longer says good until, when the token was already past at mount', async () => {
    vi.setSystemTime(new Date('2026-09-27T14:20:00Z'))
    render(StepPaste)
    await tick()
    expect(document.body.textContent).toMatch(/expired/i)
    expect(document.body.textContent).not.toMatch(/good until/i)
    expect(screen.getByRole('button', { name: 'Reroll' })).toBeTruthy()
  })

  it('changes by itself when the expiry time passes', async () => {
    render(StepPaste)
    await tick()
    expect(document.body.textContent).not.toMatch(/expired/i)
    await vi.advanceTimersByTimeAsync(7 * 60 * 1000 + 2000)
    await tick()
    expect(document.body.textContent).toMatch(/expired/i)
    expect(document.body.textContent).not.toMatch(/good until/i)
    expect(screen.getByRole('button', { name: 'Reroll' })).toBeTruthy()
  })

  it('does not say it has expired one minute before the time', async () => {
    vi.setSystemTime(new Date('2026-09-27T14:16:00Z'))
    render(StepPaste)
    await tick()
    await vi.advanceTimersByTimeAsync(30 * 1000)
    await tick()
    expect(line()).toMatch(/^Token good until \d\d:\d\d/)
    expect(document.body.textContent).not.toMatch(/expired/i)
  })
})
