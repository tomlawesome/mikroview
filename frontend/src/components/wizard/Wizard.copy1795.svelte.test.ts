// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/svelte'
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
import { authState } from '../../lib/auth.svelte'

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

// #1795: the Copy buttons on "Block known-bad addresses" in the setup wizard
// say whether the copy worked, and the footer's Copy brings the key prompt
// into view when no key is made. Words and timing as copyFlash.svelte.ts.
const IDLE = /^Copy — /
let written: string[] = []

function fakeClipboard(refuse: boolean) {
  written = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (t: string) => {
        if (refuse) return Promise.reject(new Error('denied'))
        written.push(t)
        return Promise.resolve()
      },
    },
  })
}

// jsdom has no scrollIntoView: a spy, removed afterwards.
const scroll = vi.fn()
function installScroll() {
  scroll.mockClear()
  ;(Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scroll
}
function removeScroll() {
  delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
}


const FOOT = () => document.querySelector<HTMLButtonElement>('.foot button.primary')!

describe('Wizard block step: what the Copy buttons say (#1795)', () => {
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
    authState.state = 'authenticated'
    authState.role = 'admin'
    installScroll()
    vi.mocked(fetchSetupStatus).mockResolvedValue(sending())
    vi.mocked(fetchDevices).mockResolvedValue([device({ acceptedIp: '192.0.2.1', enrolledAt: '2026-09-27T14:03:04Z' })])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
    vi.mocked(fetchRouterBackups).mockResolvedValue({ enabled: true, keyUnreadable: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0, lock: 'open' } as never)
    vi.mocked(fetchBlocklistBuilder).mockResolvedValue(builder(false))
    vi.mocked(fetchBlocklistCommands).mockResolvedValue({ parts: [{ ordinal: 1, ink: 'push', title: 'The push', note: [], shown: [], commands: 'PUSH' }], copyText: 'PUSH' })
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
    vi.useRealTimers()
    removeScroll()
    cleanup()
    wizardState.reset()
    wizardRun.reset()
    blocklistState.reset()
    vi.clearAllMocks()
  })

  async function setup(haveKey: boolean) {
    if (haveKey) {
      wizardState.token = 'tok'
      wizardState.tokenDevice = 'rb5009'
    }
    render(Wizard)
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    await waitFor(() => expect(blocklistState.data).not.toBeNull())
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Block known-bad addresses' }))
    await waitFor(() => expect(wizardRun.stage).toBe('block'))
    await waitFor(() => expect(document.querySelector('.copyrow button')?.textContent).toMatch(IDLE))
    await waitFor(() => expect(FOOT()?.textContent).toMatch(IDLE))
    await waitFor(() => expect(blocklistState.block?.copyText).toContain('PUSH'))
    await waitFor(() => expect(!!document.querySelector('.keyask')).toBe(!haveKey))
  }

  const WHICH = [
    { which: 'beside the block', get: () => document.querySelector<HTMLButtonElement>('.copyrow button')!, other: () => FOOT() },
    { which: 'in the footer', get: () => FOOT(), other: () => document.querySelector<HTMLButtonElement>('.copyrow button')! },
  ] as const
  const OUTCOMES = [
    { name: 'a copy that succeeds', refuse: false, word: 'Copied' },
    { name: 'a refused clipboard', refuse: true, word: 'copy failed' },
  ] as const
  function suite(setup: (haveKey: boolean) => Promise<void>) {
    describe.each(WHICH)('Copy $which', ({ get, other }) => {
      it.each(OUTCOMES)('says its word for 1.5 s after $name, then its idle label; the other button keeps its own', async ({ refuse, word }) => {
        await setup(false)
        fakeClipboard(refuse)
        const idleBtn = get().textContent!.trim()
        const otherIdle = other().textContent!.trim()
        expect(idleBtn).toMatch(IDLE)
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        await fireEvent.click(get())
        await vi.advanceTimersByTimeAsync(10)
        expect(get().textContent!.trim()).toBe(word)
        expect(other().textContent!.trim()).toBe(otherIdle)
        await vi.advanceTimersByTimeAsync(1000)
        expect(get().textContent!.trim()).toBe(word)
        await vi.advanceTimersByTimeAsync(600)
        expect(get().textContent!.trim()).toBe(idleBtn)
        expect(other().textContent!.trim()).toBe(otherIdle)
      })
    })
  
    describe('the key prompt', () => {
      it('with no key, the footer Copy scrolls .keyask into view (nearest) and still copies the block', async () => {
        await setup(false)
        fakeClipboard(false)
        const ask = document.querySelector('.keyask')!
        expect(ask).toBeTruthy()
        await fireEvent.click(FOOT())
        await waitFor(() => expect(written).toHaveLength(1))
        expect(written[0]).toContain('PUSH')
        expect(scroll).toHaveBeenCalledTimes(1)
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
        expect(scroll.mock.contexts[0]).toBe(ask)
      })
  
      it('with a key made there is no prompt, and the footer Copy copies without scrolling', async () => {
        await setup(true)
        fakeClipboard(false)
        expect(document.querySelector('.keyask')).toBeNull()
        await fireEvent.click(FOOT())
        await waitFor(() => expect(written).toHaveLength(1))
        expect(written[0]).toContain('PUSH')
        expect(scroll).not.toHaveBeenCalled()
      })
  
      it.each([false, true])('the Copy beside the block scrolls nothing (key made: %s) and still copies', async (haveKey) => {
        await setup(haveKey)
        fakeClipboard(false)
        await fireEvent.click(document.querySelector<HTMLButtonElement>('.copyrow button')!)
        await waitFor(() => expect(written).toHaveLength(1))
        expect(scroll).not.toHaveBeenCalled()
      })
    })
  }

  suite(setup)
})
