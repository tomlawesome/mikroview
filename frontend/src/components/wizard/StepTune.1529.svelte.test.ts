// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'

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

vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchRouterRules: vi.fn(),
  fetchRouterNat: vi.fn(),
  fetchWatchlistEntries: vi.fn(),
  mintEnrolment: vi.fn(),
}))

import { fetchDevices, fetchRefusedSenders, fetchRouterBackups, fetchRouterRules, fetchSetupStatus, type RouterFilterRule } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { Device, SetupStatus } from '../../lib/types'
import StepTune from './StepTune.svelte'

// #1529 part 2: the lead counts rules that log nothing apart from rules
// that already log under the setup guide's one name per action.

function status(decoded: number): SetupStatus {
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
        decodedActions: decoded,
        acceptedIp: '',
        pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' },
      },
    ],
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
  }
}

function device(): Device {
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
  }
}

function rule(over: Partial<RouterFilterRule> & { ordinal: number }): RouterFilterRule {
  return { id: '', dstPort: '', protocol: '', dstAddress: '', srcAddress: '', connectionState: [], inInterface: '', inInterfaceList: '', outInterface: '', disabled: false, packets: 0, bytes: 0, dynamic: false, comment: '', chain: 'forward', action: 'drop', srcAddressList: '', logPrefix: '', log: false, ...over }
}

const TABLE: RouterFilterRule[] = [
  rule({ ordinal: 0, chain: 'input', action: 'accept', comment: 'ssh from mgmt', inInterface: 'bridge', log: true, logPrefix: 'A|in-ssh|' }),
  rule({ ordinal: 1, chain: 'forward', action: 'accept', comment: 'established, related', connectionState: ['established', 'related'], log: true, logPrefix: 'A|est-rel|' }),
  rule({ ordinal: 2, chain: 'input', action: 'accept', comment: 'icmp', log: true, logPrefix: 'A|icmp|' }),
  rule({ ordinal: 3, chain: 'forward', action: 'drop', comment: 'drop everything else', inInterface: 'bridge', outInterface: 'ether1' }),
  rule({ ordinal: 4, chain: 'input', action: 'drop', comment: 'drop from WAN', inInterface: 'ether1' }),
  rule({ ordinal: 5, chain: 'forward', action: 'accept', comment: 'port-forward 443', inInterface: 'ether1', outInterface: 'bridge' }),
  rule({ ordinal: 6, chain: 'forward', action: 'drop', comment: 'guest to LAN', inInterface: 'bridge-guest', outInterface: 'bridge' }),
  rule({ ordinal: 7, chain: 'input', action: 'drop', comment: 'wg0 to input', inInterface: 'wg0' }),
]

const PREFIXES: Record<string, string> = {
  0: 'A|in-ssh|',
  1: 'A|est-rel|',
  2: 'A|icmp|',
  3: 'D|drop-everyth|',
  4: 'D|drop-from-wa|',
  5: 'A|port-forward|',
  6: 'D|guest-to-lan|',
  7: 'D|wg0-to-input|',
}

function rows(): HTMLLabelElement[] {
  return Array.from(document.querySelectorAll<HTMLLabelElement>('.rules label:not(.h)'))
}

function boxes(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('.rules input[type=checkbox]'))
}

function landOnTune() {
  wizardState.ledgerDevice = 'rb5009'
  wizardState.devices = [device()]
  wizardState.status = status(12)
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = true
  wizardRun.backup = false
  wizardRun.copied = true
  wizardRun.stage = 'tune'
}

function logging(table: RouterFilterRule[], ordinals: number[]): RouterFilterRule[] {
  return table.map((r) => (ordinals.includes(r.ordinal) ? { ...r, log: true, logPrefix: 'D|drop|' } : r))
}

function squash(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim()
}

describe('StepTune: the lead counts renames apart from dark rules (#1529)', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status(12))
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
    wizardState.reset()
    wizardRun.reset()
    landOnTune()
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('dark and renaming rows together: both counts in the heading, a rename sentence in the hint, every row ticked', async () => {
    vi.mocked(fetchRouterRules).mockResolvedValue({
      available: true,
      updatedAt: '2026-09-27T14:03:31Z',
      rules: logging(TABLE, [3, 4]),
      prefixes: PREFIXES,
      renames: [3, 4],
    })
    render(StepTune)
    await waitFor(() => expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('3 rules log nothing; 2 share a name.'))
    const hint = squash(document.body.textContent)
    expect(hint).toContain(
      "The push read 8 rules; 5 already log. These 3 sit on boundaries nobody watches — a rule, but no line. The other 2 log under the setup guide's one name per action",
    )
    const list = rows()
    expect(list).toHaveLength(5)
    expect(list.map((l) => l.querySelector('.why')?.textContent)).toEqual([
      'shares its name with every drop rule',
      'shares its name with every drop rule',
      'ether1 → bridge',
      'bridge-guest → bridge',
      'wg0 · input',
    ])
    expect(boxes().every((b) => b.checked && !b.disabled)).toBe(true)
  })

  it('only renaming rows: the heading and hint speak of names, not of dark rules', async () => {
    const allLog = TABLE.map((r) => (r.log ? r : { ...r, log: true, logPrefix: PREFIXES[r.ordinal] }))
    vi.mocked(fetchRouterRules).mockResolvedValue({
      available: true,
      updatedAt: '2026-09-27T14:03:31Z',
      rules: logging(allLog, [3, 4]),
      prefixes: PREFIXES,
      renames: [3, 4],
    })
    render(StepTune)
    await waitFor(() => expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('2 rules share a name.'))
    expect(squash(document.body.textContent)).toContain(
      "The push read 8 rules; 8 already log, 2 of them under the setup guide's one name per action, so a line cannot say which rule wrote it. Tick the ones to rename; this is the only second paste.",
    )
    expect(rows()).toHaveLength(2)
  })
})
