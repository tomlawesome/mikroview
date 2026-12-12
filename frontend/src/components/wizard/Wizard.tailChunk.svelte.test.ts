// SPDX-License-Identifier: AGPL-3.0-only
//
// A2-R2: the wizard's tail stage (the blocklist builder's body) is a lazily
// loaded chunk. When it fails to load, the stage says so and offers "Try
// again", which loads it again -- never a blank stage.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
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

const chunk = vi.hoisted(() => ({ fails: true, loads: 0 }))

vi.mock('../blocklist/lazy', () => {
  chunk.loads++
  if (chunk.fails) throw new Error('Failed to fetch dynamically imported module')
  return { Builder: () => {}, BuilderBody: () => {} }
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
  fetchBlocklistBuilder: vi.fn(),
  fetchBlocklistCommands: vi.fn(),
  markSetupStep: vi.fn(),
  createToken: vi.fn(),
}))

import {
  fetchBlocklistBuilder,
  fetchDevices,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchRouterRules,
  fetchSetupStatus,
} from '../../lib/api'
import { blocklistState } from '../../lib/blocklist.svelte'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { Device, SetupStatus } from '../../lib/types'
import Wizard from './Wizard.svelte'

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
        events: 69,
        decodedActions: 0,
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
    eventCount: 69,
    acceptedIp: '192.0.2.1',
    enrolledAt: '2026-09-27T14:03:04Z',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
  }
}

beforeEach(() => {
  chunk.fails = true
  chunk.loads = 0
  vi.mocked(fetchSetupStatus).mockResolvedValue(status())
  vi.mocked(fetchDevices).mockResolvedValue([device()])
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
  vi.mocked(fetchBlocklistBuilder).mockReturnValue(new Promise(() => {}))
  wizardState.reset()
  wizardRun.reset()
  blocklistState.reset()
  wizardState.status = status()
  wizardState.devices = [device()]
  wizardState.ledgerDevice = 'rb5009'
  wizardState.open = true
})

afterEach(() => {
  cleanup()
  wizardState.reset()
  wizardRun.reset()
  blocklistState.reset()
})

describe('the wizard tail stage chunk fails to load (A2-R2)', () => {
  it('says so and offers Try again, which loads the chunk again', async () => {
    render(Wizard)
    await waitFor(() => expect(wizardRun.stage).toBe('done'))
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()

    wizardRun.stage = 'block'
    await tick()
    const retry = await screen.findByRole('button', { name: /try again/i })
    const before = chunk.loads
    expect(before).toBeGreaterThanOrEqual(1)

    chunk.fails = false
    await fireEvent.click(retry)

    await waitFor(() => expect(chunk.loads).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByRole('button', { name: /try again/i })).toBeNull())
  })
})
