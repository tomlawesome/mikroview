// SPDX-License-Identifier: AGPL-3.0-only
//
// #1578 (review follow-up R1): Wizard.svelte's own auto-open waits for a
// device list that really loaded. A load that failed leaves the list empty
// without it being so, so the wizard stays shut; a later successful load
// with an empty list may open it, once.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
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
import { appState } from '../../lib/state.svelte'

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


describe('Wizard: the auto-open and a failed device list (#1578 R1)', () => {
  const settle = async () => {
    await tick()
    await tick()
  }

  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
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
    wizardJourney.end()
    wizardState.status = status()
    wizardState.devices = []
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.devices = []
    appState.fetchFailed = false
    appState.initialLoadDone = false
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    appState.fetchFailed = false
    appState.initialLoadDone = false
    appState.devices = []
    vi.clearAllMocks()
  })

  it('does not open when the device list failed to load', async () => {
    appState.fetchFailed = true
    appState.initialLoadDone = true
    render(Wizard)
    await settle()
    expect(wizardState.open).toBe(false)
  })

  it('opens when a later load succeeds with an empty list', async () => {
    appState.fetchFailed = true
    appState.initialLoadDone = true
    render(Wizard)
    await settle()
    expect(wizardState.open).toBe(false)
    appState.fetchFailed = false
    await settle()
    expect(wizardState.open).toBe(true)
  })

  it('opens for a list that loaded and is empty, and only once', async () => {
    appState.initialLoadDone = true
    render(Wizard)
    await settle()
    expect(wizardState.open).toBe(true)
    wizardState.open = false
    appState.devices = []
    await settle()
    expect(wizardState.open).toBe(false)
  })

  it('does not open when the list loaded with a router in it', async () => {
    appState.devices = [{ id: 'rb5009', name: 'rb5009' }] as unknown as (typeof appState)['devices']
    appState.initialLoadDone = true
    render(Wizard)
    await settle()
    expect(wizardState.open).toBe(false)
  })
})
