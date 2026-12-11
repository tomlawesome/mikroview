// SPDX-License-Identifier: AGPL-3.0-only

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

describe('StepStand: Tag them on the left-dark rules row (#1608)', () => {
  beforeEach(() => {
    vi.mocked(fetchRouterRules).mockResolvedValue(TABLE)
    vi.mocked(deleteDevice).mockResolvedValue(null)
    // forget() re-reads the ledger after a successful delete (so the
    // reopened walk does not read the just-forgotten router's own stale
    // evidence) -- an empty fleet is what a real server reports once
    // Delete has actually removed the only router this suite ever names.
    vi.mocked(fetchSetupStatus).mockResolvedValue({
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
    })
    vi.mocked(fetchDevices).mockResolvedValue([])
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

  const rulesRow = (c: HTMLElement) => Array.from(c.querySelectorAll('.ledger .row')).find((r) => /^\s*[–✓]?\s*Rules( tagged)?\b/.test(r.textContent ?? '')) as HTMLElement

  it('7. shows a Tag them button, type=button, classes linkish u, in the row\'s action column', async () => {
    landOnStand()
    const { container } = render(StepStand)
    await tick()
    const b = screen.getByRole('button', { name: 'Tag them' }) as HTMLButtonElement
    expect(b.type).toBe('button')
    expect(b.classList.contains('linkish')).toBe(true)
    expect(b.classList.contains('u')).toBe(true)
    expect(rulesRow(container).contains(b)).toBe(true)
  })

  it('8. keeps the set-aside look: row skip, mark – in skip, no Undo button', async () => {
    landOnStand()
    const { container } = render(StepStand)
    await tick()
    const row = rulesRow(container)
    expect(row.textContent).toContain('left dark')
    expect(row.classList.contains('skip')).toBe(true)
    const mark = row.querySelector('.step-n')!
    expect(mark.textContent).toBe('–')
    expect(mark.classList.contains('skip')).toBe(true)
    expect(Array.from(row.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual(['Tag them'])
  })

  it('9. has no Tag them when the rules are tagged, or push was not chosen', async () => {
    landOnStand({ tagged: true })
    const first = render(StepStand)
    await tick()
    expect(screen.queryByRole('button', { name: 'Tag them' })).toBeNull()
    first.unmount()
    wizardRun.reset()
    landOnStand({ push: false })
    render(StepStand)
    await tick()
    expect(screen.queryByRole('button', { name: 'Tag them' })).toBeNull()
  })

  it('9b. clicking it calls toTune (the run moves to step 4)', async () => {
    landOnStand({ backup: false })
    render(StepStand)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await tick()
    expect(wizardRun.stage).toBe('tune')
  })

  it('12. counts the left-dark rules row among the set-aside things, as before', async () => {
    landOnStand()
    const { container } = render(StepStand)
    await tick()
    expect(container.querySelector('.hint')?.textContent?.replace(/\s+/g, ' ')).toContain('4 things stand on evidence; 1 was set aside.')
  })
})
