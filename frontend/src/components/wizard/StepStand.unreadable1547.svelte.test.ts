// SPDX-License-Identifier: AGPL-3.0-only

//
// #1547 A2-R1: a reopened ledger finds the tagged rules' Undo by reading
// the pushed rule table. When that read fails there is nothing to undo
// from, and the box must say so (and offer to read again) rather than show
// an empty block. Chosen wording, for the builder to use verbatim:
//   notice: "Could not read the rules from the router, so there is nothing to undo from yet."
//   button: "Try again"
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, getDefaultNormalizer } from '@testing-library/svelte'
import { tick } from 'svelte'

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

// Only the network boundary is faked: the ledger's own Undo lines come
// from POST /api/setup/commands (wizardState.commands, set directly
// below rather than through a fetch this step re-triggers), the tagged
// rule's Undo from the same pushed rule table StepTune reads
// (fetchRouterRules), and the forget act from DELETE /api/devices/{id}.
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchRouterRules: vi.fn(),
  deleteDevice: vi.fn(),
}))

import { deleteDevice, fetchDevices, fetchRefusedSenders, fetchRouterBackups, fetchRouterRules, fetchSetupStatus, type RouterFilterRule, type RouterTable } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { Device, RouterBackupsResponse, SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepStand from './StepStand.svelte'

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
    sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
    devices: [
      {
        device: 'rb5009',
        configured: true,
        sourceIp: '192.0.2.1',
        events: 1204,
        decodedActions: 5,
        acceptedIp: '',
        pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' },
      },
    ],
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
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
    eventCount: 1204,
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    acceptedIp: '192.0.2.1',
    enrolledAt: '2026-09-27T14:03:04Z',
    routerosVersion: '7.24.4',
    ...over,
  }
}

const keepLines = getDefaultNormalizer({ collapseWhitespace: false })

const UNDO = {
  caTrust: '/certificate remove [find where name~"^mikroview-ca.crt"]\n/file remove [find name=mikroview-ca.crt]',
  syslog: '/system logging remove [find action=mikroview]\n/system logging action remove [find name=mikroview]',
  schedule: '/system scheduler remove [find name=mv-push]\n/system script remove [find name=mv-push]',
  backup: '/system scheduler remove [find name=mv-backup]\n/system script remove [find name=mv-backup]',
}

function commands(): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '/tool fetch ...', note: '', blocked: [] },
      syslog: { commands: ':if ...', note: '', blocked: [] },
      ruleTagging: { commands: '', note: '', blocked: [] },
      push: { commands: '', note: '', blocked: [] },
      schedule: { commands: '/system script add name=mv-push ...', note: '', blocked: [] },
      backup: { commands: '/system script add name=mv-backup ...', note: '', blocked: [] },
      backupSchedule: { commands: '/system scheduler add name=mv-backup ...', note: '', blocked: [] },
      undo: UNDO,
    },
  }
}

function rule(over: Partial<RouterFilterRule> & { ordinal: number }): RouterFilterRule {
  return { id: '', dstPort: '', protocol: '', dstAddress: '', srcAddress: '', connectionState: [], inInterface: '', inInterfaceList: '', outInterface: '', disabled: false, packets: 0, bytes: 0, dynamic: false, comment: '', chain: 'forward', action: 'drop', srcAddressList: '', logPrefix: '', log: false, ...over }
}

const TABLE: RouterTable<RouterFilterRule> = {
  available: true,
  rules: [
    rule({ ordinal: 0, chain: 'input', action: 'accept', comment: 'ssh from mgmt', log: true, logPrefix: 'A|in-ssh|' }),
    rule({ ordinal: 4, chain: 'input', action: 'drop', comment: 'drop from WAN', inInterface: 'ether1' }),
  ],
}

// The run as it stands once every green row has arrived and Finish is
// offered (StepStand's own guard, arrivedAll -- Wizard.svelte only ever
// mounts this body at that point).
function landOnStand(over: { push?: boolean; backup?: boolean; tagged?: boolean } = {}) {
  wizardState.ledgerDevice = 'rb5009'
  wizardState.devices = [device()]
  wizardState.status = status()
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = over.push ?? true
  wizardRun.backup = over.backup ?? true
  wizardRun.stage = 'done'
  if (over.tagged) {
    wizardRun.tuneCopied = true
    wizardRun.chosenCount = 1
    wizardRun.tunedAt = '14:06:00'
    wizardRun.tuneChosen = [
      { ordinal: 4, chain: 'input', action: 'drop', comment: 'drop from WAN', why: 'a boundary nobody watches', prefix: 'D|drop-from-wan|', boundaryKey: 'wan-in' },
    ]
  }
}

const NOTICE = /could not read the rules/i

describe('StepStand: the tagged-rules Undo when the rules cannot be read (#1547 A2-R1)', () => {
  beforeEach(() => {
    vi.mocked(fetchRouterRules).mockRejectedValue(new Error('unavailable'))
    vi.mocked(deleteDevice).mockResolvedValue(null)
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({ enabled: true, keyUnreadable: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0, lock: 'open' } as never)
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  // A reopened ledger: the push shows tagged rules, this run remembers
  // none of them, so the Undo text can come only from the table read here.
  function reopened() {
    landOnStand()
    wizardRun.pushed = {
      available: true,
      updatedAt: '2026-09-27T14:23:31Z',
      rules: [rule({ ordinal: 4, chain: 'input', action: 'drop', comment: 'drop from WAN', inInterface: 'ether1', log: true, logPrefix: 'D|drop-from-wan|' })],
    } as never
  }

  async function openRulesUndo() {
    const undoButtons = screen.getAllByRole('button', { name: 'Undo' })
    await fireEvent.click(undoButtons[undoButtons.length - 1])
    await tick()
  }

  it('says the rules could not be read, with a Try again button, instead of an empty box', async () => {
    reopened()
    render(StepStand)
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalled())
    await tick()
    await openRulesUndo()
    expect(screen.getByText(NOTICE)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('Try again reads the rules again, and the Undo line then replaces the notice', async () => {
    reopened()
    render(StepStand)
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalledTimes(1))
    await tick()
    await openRulesUndo()
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: true, rules: wizardRun.pushed!.rules } as never)
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByText('/ip firewall filter set [find where !dynamic log-prefix="D|drop-from-wan|"] log=no log-prefix=""')).toBeTruthy())
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  it('does not claim failure while the read is under way', async () => {
    reopened()
    render(StepStand)
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalledTimes(1))
    await tick()
    await openRulesUndo()
    vi.mocked(fetchRouterRules).mockReturnValue(new Promise(() => {}))
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await tick()
    expect(fetchRouterRules).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  it('"undo everything" carries the same notice rather than silently leaving the tagged rules out', async () => {
    reopened()
    render(StepStand)
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalled())
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'undo everything on the router first' }))
    await tick()
    expect(screen.getByText(NOTICE)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('shows no notice when this run set the tags itself, even if the table cannot be read', async () => {
    landOnStand({ tagged: true })
    render(StepStand)
    await waitFor(() => expect(fetchRouterRules).toHaveBeenCalled())
    await tick()
    await openRulesUndo()
    expect(screen.getByText('/ip firewall filter set [find where !dynamic log-prefix="D|drop-from-wan|"] log=no log-prefix=""')).toBeTruthy()
    expect(screen.queryByText(NOTICE)).toBeNull()
  })
})
