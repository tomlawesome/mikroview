// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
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

// Only the network boundary is faked, so these exercise the real shell
// markup: which rows are real buttons, which are locked and why, and
// what the bar says as evidence arrives.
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
  fetchBlocklistBuilder: vi.fn(),
  fetchBlocklistCommands: vi.fn(),
  markSetupStep: vi.fn(),
  createToken: vi.fn(),
}))

import {
  createToken,
  fetchBlocklistBuilder,
  fetchBlocklistCommands,
  fetchDevices,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchRouterRules,
  fetchSetupStatus,
  markSetupStep,
  type BlocklistBuilder,
} from '../../lib/api'
import { blocklistState } from '../../lib/blocklist.svelte'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import { wizardJourney } from '../../lib/wizardJourney.svelte'
import type { Device, SetupStatus } from '../../lib/types'
import Wizard from './Wizard.svelte'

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
    eventCount: 69,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    ...over,
  }
}

// #1784 L3: Not now on the first-run tail must not swallow a failed save.
describe('Wizard: Not now on the tail when the save fails (#1784)', () => {
  beforeAll(async () => {
    await import('../blocklist/lazy')
  }, 20_000)

  const sending = () =>
    status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
      devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 69, decodedActions: 0, acceptedIp: '' }],
    })

  function builder(held: boolean): BlocklistBuilder {
    return {
      device: 'rb5009',
      deviceName: 'rb5009',
      devices: [{ id: 'rb5009', name: 'rb5009' }],
      routerosVersion: '7.24.4',
      reportedAt: '2026-09-27T14:23:00Z',
      reviewedVersion: '7.24.4',
      minimumVersion: '7.18',
      standing: 'ok',
      pushCurrent: held,
      catalogueDate: '2026-10-01',
      catalogue: [
        { key: 'spamhaus', name: 'Spamhaus DROP', short: 'Spamhaus DROP', url: 'u', terms: 't', default: true, defaultDirection: 'from', ipv6: true, refresh: [{ value: 'daily' }], refreshDefault: 'daily', facts: 'f', guide: 'g', flaggedByMikroView: true, startTime: '04:17' },
        { key: 'et', name: 'Emerging Threats compromised IPs', short: 'Emerging Threats', url: 'u', terms: 't', default: true, defaultDirection: 'both', ipv6: false, refresh: [{ value: 'daily' }], refreshDefault: 'daily', facts: 'f', guide: 'g', flaggedByMikroView: true, startTime: '04:31' },
      ],
      leftOut: [],
      lists: [
        held
          ? { key: 'spamhaus', state: 'held', count: 1692, count6: 0, loadedAt: '2026-09-27 14:07:10', firedToday: 3, flags24h: 0, undo: 'u' }
          : { key: 'spamhaus', state: 'off', count: 0, count6: 0, firedToday: null, flags24h: null, undo: 'u' },
        { key: 'et', state: 'off', count: 0, count6: 0, firedToday: null, flags24h: null, undo: 'u' },
      ],
      ownDroplist: { held: 0, total: 0 },
      undoAll: '/ip firewall raw remove [find comment~"^mikroview blocklist: "]',
      disableAll: 'd',
    }
  }

  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(sending())
    vi.mocked(fetchDevices).mockResolvedValue([device({ acceptedIp: '192.0.2.1', enrolledAt: '2026-09-27T14:03:04Z' })])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
    vi.mocked(fetchRouterBackups).mockResolvedValue({ enabled: true, keyUnreadable: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0, lock: 'open' } as never)
    vi.mocked(fetchBlocklistBuilder).mockResolvedValue(builder(false))
    vi.mocked(fetchBlocklistCommands).mockResolvedValue({ parts: [{ ordinal: 1, ink: 'push', title: 'The push', note: [], shown: [], commands: 'x' }], copyText: 'x' })
    vi.mocked(markSetupStep).mockResolvedValue({ step: 8, outcome: 'skipped', actor: 'admin', at: '2026-09-27T14:10:00Z' } as never)
    vi.mocked(createToken).mockResolvedValue({ value: 'tok' } as never)
    wizardState.reset()
    wizardRun.reset()
    blocklistState.reset()
    wizardState.status = sending()
    wizardState.devices = [device({ acceptedIp: '192.0.2.1', enrolledAt: '2026-09-27T14:03:04Z' })]
    wizardState.ledgerDevice = 'rb5009'
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    blocklistState.reset()
    vi.clearAllMocks()
  })

  async function onTheBlockStage() {
    render(Wizard)
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    await waitFor(() => expect(blocklistState.data).not.toBeNull())
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Block known-bad addresses' }))
    await waitFor(() => expect(wizardRun.stage).toBe('block'))
  }

  function foot(name: string): HTMLButtonElement {
    const b = Array.from(document.querySelectorAll<HTMLButtonElement>('.foot button')).find((x) => x.textContent?.trim() === name)
    if (!b) throw new Error(`no foot button ${name}`)
    return b
  }

  it('shows the server words in an alert, stays on the stage and does not mark it skipped', async () => {
    await onTheBlockStage()
    // A refusal: the call returns the server's words, it does not throw.
    vi.mocked(markSetupStep).mockResolvedValue('the disk is full')
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not save your choice: the disk is full'))
    expect(wizardRun.tailSkipped).toBe(false)
    expect(wizardRun.stage).toBe('block')
    expect(wizardRun.blockNotNowError).toBe('the disk is full')
  })

  it('says so when the connection is lost and the call throws', async () => {
    await onTheBlockStage()
    vi.mocked(markSetupStep).mockRejectedValue(new Error('Failed to fetch'))
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not save your choice: Failed to fetch'))
    expect(wizardRun.tailSkipped).toBe(false)
    expect(wizardRun.stage).toBe('block')
  })

  it('drops the colon when the server gave no words', async () => {
    await onTheBlockStage()
    vi.mocked(markSetupStep).mockRejectedValue(new Error(''))
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not save your choice'))
    expect(wizardRun.tailSkipped).toBe(false)
    expect(wizardRun.stage).toBe('block')
  })

  it('retries on the next Not now, and a success clears the line and moves on', async () => {
    await onTheBlockStage()
    vi.mocked(markSetupStep).mockRejectedValueOnce(new Error('try later'))
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    expect(markSetupStep).toHaveBeenCalledTimes(2)
    expect(wizardRun.tailSkipped).toBe(true)
    expect(wizardRun.blockNotNowError).toBe('')
    expect(screen.queryByText(/Could not save your choice/)).toBeNull()
  })

  it('lets Back work while the line shows, and clears it', async () => {
    await onTheBlockStage()
    vi.mocked(markSetupStep).mockRejectedValue(new Error('nope'))
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    await fireEvent.click(foot('Back'))
    expect(wizardRun.stage).toBe('done')
    expect(wizardRun.blockNotNowError).toBe('')
    expect(screen.queryByText(/Could not save your choice/)).toBeNull()
  })

  it('still sets the tail aside as before when the save succeeds', async () => {
    await onTheBlockStage()
    await fireEvent.click(foot('Not now'))
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    expect(wizardRun.tailSkipped).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
