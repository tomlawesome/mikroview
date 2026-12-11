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

const TITLES = ['The router', 'Mint the ingest token', 'Paste once', 'Tag firewall rules', 'Where setup stands']

function row(title: string): HTMLButtonElement {
  const found = rows().find((b) => b.querySelector('.step-title')?.textContent === title)
  if (!found) throw new Error(`no rail row titled ${title}`)
  return found
}

// The rail's rows are found by their accessible name whether or not
// they are disabled; a locked row is still in the tree, just not a
// control you can press.
function rows(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.rail .step-row'))
}

// Answer the router form and take Next, the way an operator would.
async function answerRouter() {
  await fireEvent.input(screen.getByLabelText(/^Name/), { target: { value: 'rb5009' } })
  await fireEvent.input(screen.getByLabelText(/^Its address/), { target: { value: '192.0.2.1' } })
  const [pushYes] = screen.getAllByRole('radio', { name: 'Yes' })
  const [, backupNo] = screen.getAllByRole('radio', { name: 'No' })
  await fireEvent.click(pushYes)
  await fireEvent.click(backupNo)
  await tick()
}

const closeButton = () => screen.queryByRole('button', { name: /close|✕|×/i })
const footLabels = () => Array.from(document.querySelectorAll('.foot button')).map((b) => b.textContent?.trim())

// #1608: the ledger's left-dark Rules row is the way back to step 4.
describe('Wizard: Tag them on a reopened ledger (#1608)', () => {
  // The builder is a lazy chunk; the first test to open it pays vitest's
  // transform, which on a busy runner outlasts waitFor's 1 s (#1572). Load it
  // here, outside any test body, so the test that opens the builder only waits
  // on rendering and the transform is not charged to its time limit (#1555).
  // 20 s matches CI's per-test limit: a hook's default is 10 s, and a runner
  // pause during the load would otherwise fail every test in this block.
  beforeAll(async () => {
    await import('../blocklist/lazy')
  }, 20_000)

  const sending = () =>
    status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
      devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 69, decodedActions: 0, acceptedIp: '', pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' } }],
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

  async function onTheLedger() {
    render(Wizard)
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    await waitFor(() => expect(blocklistState.data).not.toBeNull())
    await tick()
  }

  it('20. reopen end to end: closed on step 4 without Copy or Skip, Run setup… opens on the ledger with Tag them', async () => {
    render(Wizard)
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    await tick()
    wizardRun.stage = 'tune'
    await tick()
    await fireEvent.click(closeButton()!)
    await tick()
    expect(wizardState.open).toBe(false)
    wizardState.launch()
    await waitFor(() => expect(wizardState.open).toBe(true))
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    expect(wizardRun.stage).not.toBe('tune')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tag them' })).toBeTruthy())
  })

  it('10. Tag them opens step 4: the body is Tag firewall rules and the rail\'s current row is that step', async () => {
    await onTheLedger()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await tick()
    expect(screen.getByRole('heading', { name: /Tag firewall rules/ })).toBeTruthy()
    expect(row('Tag firewall rules').getAttribute('aria-current')).toBe('step')
  })

  it('11. on a first-run ledger offering the tail, Tag them and Set it up are each there once, and Set it up still opens the tail', async () => {
    await onTheLedger()
    expect(screen.getAllByRole('button', { name: 'Tag them' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Set it up' })).toHaveLength(1)
    await fireEvent.click(screen.getByRole('button', { name: 'Set it up' }))
    await waitFor(() => expect(wizardRun.stage).toBe('block'))
  })

  it('22/23. step 4 reached this way: footer is Skip this step and Next with no Back, and no rail row is pressable', async () => {
    await onTheLedger()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await tick()
    expect(footLabels()).toEqual(['Skip this step', 'Next'])
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
    expect(rows().filter((r) => !r.disabled)).toEqual([])
    expect(row('Where setup stands').classList.contains('locked')).toBe(true)
  })

  it('17. Skip this step returns to the ledger with the rules left dark and Tag them again offered', async () => {
    await onTheLedger()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }))
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    expect(wizardRun.tuneSkipped).toBe(true)
    await tick()
    expect(screen.getByRole('button', { name: 'Tag them' })).toBeTruthy()
  })

  it('14. Skip, then Tag them again: the rail reads proposed from the push, not left dark', async () => {
    await onTheLedger()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }))
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await tick()
    expect(row('Tag firewall rules').querySelector('.step-receipt')?.textContent).toBe('proposed from the push')
  })

  it('21. Close on step 4 reached through Tag them closes the wizard and marks nothing', async () => {
    await onTheLedger()
    await fireEvent.click(screen.getByRole('button', { name: 'Tag them' }))
    await waitFor(() => expect(wizardRun.stage).toBe('tune'))
    await fireEvent.click(closeButton()!)
    await tick()
    expect(wizardState.open).toBe(false)
    expect(wizardRun.tuneSkipped).toBe(false)
    expect(markSetupStep).not.toHaveBeenCalled()
  })
})
