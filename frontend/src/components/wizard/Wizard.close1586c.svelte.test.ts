// SPDX-License-Identifier: AGPL-3.0-only
//
// #1586, two defects a review found: Esc while the last step's Forget is
// armed must only disarm it (like the drop box's password fold), and the
// opener must not outlive a Finish that ends the wizard without
// closeSetup.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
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

vi.mock('../../lib/clipboard', () => ({ copyToClipboard: vi.fn() }))
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchRouterRules: vi.fn(),
  fetchSetupCommands: vi.fn(),
}))

import { fetchDevices, fetchRefusedSenders, fetchRouterBackups, fetchRouterRules, fetchSetupCommands, fetchSetupStatus } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardJourney } from '../../lib/wizardJourney.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { SetupStatus } from '../../lib/types'
import Wizard from './Wizard.svelte'

const status = (): SetupStatus =>
  ({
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
  }) as SetupStatus

const closedBox = {
  enabled: true,
  keyUnreadable: false,
  transport: 'sftp',
  routers: [],
  totalGenerations: 0,
  totalRouters: 0,
  totalBytes: 0,
  lock: { passphraseSet: false, locked: false, unlockedForYou: false, minPassphraseLength: 12, idleTimeoutSeconds: 900 },
}

const escape = (target: Node | Window = document.body) => fireEvent.keyDown(target, { key: 'Escape', code: 'Escape' })

describe('Wizard: Close, review defects (#1586)', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
    vi.mocked(fetchSetupCommands).mockResolvedValue(null as never)
    vi.mocked(fetchRouterBackups).mockResolvedValue(closedBox as never)
    wizardState.reset()
    wizardRun.reset()
    wizardJourney.end()
    wizardState.status = status()
    wizardState.devices = []
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    wizardJourney.end()
    vi.clearAllMocks()
  })

  it('Esc on an armed Forget disarms it first; a second Esc closes', async () => {
    const landed = status()
    landed.sources = [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }] as never
    landed.devices = [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 1204, decodedActions: 5, pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' } }] as never
    wizardState.status = landed
    wizardState.devices = [
      { id: 'rb5009', name: 'rb5009', sourceIp: '192.0.2.1', configured: true, firstSeen: '2026-09-27T14:03:04Z', lastSeen: '2026-09-27T14:05:00Z', eventCount: 1204, status: 'live', acceptedIp: '192.0.2.1', enrolledAt: '2026-09-27T14:03:04Z', routerosVersion: '7.24.4' },
    ] as never
    wizardState.ledgerDevice = 'rb5009'
    wizardRun.push = true
    wizardRun.backup = true
    wizardRun.name = 'rb5009'
    wizardRun.addr = '192.0.2.1'
    wizardRun.stage = 'done'
    render(Wizard)
    await tick()
    await tick()
    await fireEvent.click(await screen.findByRole('button', { name: 'undo everything on the router first' }))
    await tick()
    const forget = await screen.findByRole('button', { name: /^forget rb5009/ })
    await fireEvent.click(forget)
    await tick()
    expect(forget.classList.contains('armed')).toBe(true)
    expect(forget.textContent).toContain('confirm — the router must enrol again')
    await escape()
    await tick()
    expect(wizardState.open).toBe(true)
    expect(forget.classList.contains('armed')).toBe(false)
    await escape()
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('focus after Close goes to the control that opened this time, not one from a walk that ended by Finish', async () => {
    const a = document.createElement('button')
    const b = document.createElement('button')
    document.body.append(a, b)
    wizardState.open = false
    a.focus()
    render(Wizard)
    wizardState.open = true
    await tick()
    await tick()
    // Finish ends the walk without closeSetup.
    wizardState.close()
    await tick()
    await tick()
    b.focus()
    wizardState.open = true
    await tick()
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Close setup' }))
    await tick()
    await tick()
    expect(document.activeElement).toBe(b)
    a.remove()
    b.remove()
  })
})
