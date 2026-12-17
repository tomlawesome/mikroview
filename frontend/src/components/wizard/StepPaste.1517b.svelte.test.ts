// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: StepPaste's stream line takes its time from formatTime
// (lib/format.ts) instead of its own guard-less toLocaleTimeString. A time
// that parses is unchanged (HH:MM:SS). CHANGED output, decided in the design
// note: a time that does not parse (junk or empty) now shows as given
// ('junk', '') where today it prints the word "Invalid Date". Suite runs
// with TZ=UTC.
//
// The fixtures below are copied from StepPaste.svelte.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/svelte'

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load somewhere down the import chain.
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

// Only the network boundary is faked: the block the server rendered, the
// devices/status it is read against, and the two acts this step can take
// (Reroll, "enrol at <other> instead") both go through mintEnrolment, the
// same call Mint uses.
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

import {
  fetchDevices,
  fetchEvents,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchSetupCommands,
  fetchSetupStatus,
} from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { Device, SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepPaste from './StepPaste.svelte'

function status(over: Partial<SetupStatus> = {}): SetupStatus {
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
    ...over,
  }
}

function device(over: Partial<Device> = {}): Device {
  return {
    id: 'rb5009',
    name: 'rb5009',
    sourceIp: '192.0.2.1',
    configured: true,
    firstSeen: '2026-09-27T14:03:04Z',
    lastSeen: '2026-09-27T14:05:00Z',
    eventCount: 0,
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    acceptedIp: '192.0.2.1',
    enrolledAt: '2026-09-27T14:03:04Z',
    ...over,
  }
}

const ENROL_LINE = '/log info "mikroview-enrol demo0000demo0000demo"'

function commands(steps: Partial<SetupCommandsResponse['steps']> = {}): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '/tool fetch url="https://mikroview.lan/ca.crt" dst-path=mikroview-ca.crt', note: '', blocked: [] },
      syslog: {
        commands: `:if ([:len [/system logging action find name=mikroview]] = 0) do={ /system logging action add name=mikroview }\n${ENROL_LINE}`,
        note: '',
        blocked: [],
      },
      ruleTagging: { commands: '', note: '', blocked: [] },
      push: { commands: '', note: '', blocked: [] },
      schedule: { commands: '/system script add name=mv-push ...\n/system scheduler add name=mv-push interval=20m ...', note: '', blocked: [] },
      backup: { commands: '/system script add name=mv-backup ...', note: '', blocked: [] },
      backupSchedule: { commands: '/system scheduler add name=mv-backup start-time=03:00:00 ...', note: '', blocked: [] },
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
      ...steps,
    },
  }
}

// The run as it stands when Copy on the paste step lands here: named,
// addressed, a token minted, both push and backup answered.
function landOnPaste(over: { push?: boolean; backup?: boolean } = {}) {
  wizardState.ledgerDevice = 'rb5009'
  wizardState.devices = [device()]
  wizardState.status = status()
  wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
  wizardState.enrolmentMintedAt = '2026-09-27T14:00:00Z'
  // Set already, so the step's own ingest-token effect (needed only for
  // push/backup) has nothing to do -- its own test below leaves this
  // unset on purpose.
  wizardState.token = 'ingest0000ingest0000'
  wizardState.tokenDevice = 'rb5009'
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = over.push ?? true
  wizardRun.backup = over.backup ?? true
  wizardRun.stage = 'paste'
}


import type { FirewallEvent } from '../../lib/types'
import { firewallEvent } from '../../lib/testing/fixtures'

function fwEvent(time: string): FirewallEvent {
  return firewallEvent({
    id: 1,
    time,
    deviceId: 'rb5009',
    sourceIp: '192.0.2.1',
    action: 'drop',
    ruleLabel: 'input-drop',
    chain: 'input',
    srcIp: '192.0.2.50',
    srcPort: 1234,
    dstIp: '192.0.2.1',
    dstPort: 22,
    raw: '',
  })
}

describe('StepPaste: the stream line time (#1517 part 2)', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands())
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste({ backup: false })
    wizardRun.copied = true
    wizardRun.copiedAt = '2026-09-27T14:00:05Z'
    wizardRun.stage = 'watch'
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  async function timeOf(time: string): Promise<string | null | undefined> {
    vi.mocked(fetchEvents).mockResolvedValue({ events: [fwEvent(time)], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    render(StepPaste)
    await waitFor(() => expect(document.querySelector('.stream .l')).not.toBeNull())
    return document.querySelector('.stream .l .dim')?.textContent
  }

  it('shows an event time that parses as HH:MM:SS', async () => {
    expect(await timeOf('2026-01-01T09:05:07Z')).toBe('09:05:07')
  })

  it('shows a time that does not parse as given, not "Invalid Date" (changed)', async () => {
    expect(await timeOf('junk')).toBe('junk')
  })

  it('shows an empty time as empty, not "Invalid Date" (changed)', async () => {
    expect(await timeOf('')).toBe('')
  })
})
