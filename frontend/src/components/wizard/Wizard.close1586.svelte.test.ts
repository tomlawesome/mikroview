// SPDX-License-Identifier: AGPL-3.0-only
//
// #1586: the full-screen wizard (#1381) lost the modal's explicit close.
// DESIGN.md carries "explicit close" forward: a close control and Escape
// on every step, no click-outside; nothing is undone by closing; Run
// setup... reopens placed on the evidence. The close control's exact
// label is not specified, so it is found as a button named Close / the
// X glyph.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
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
  fetchSetupCommands: vi.fn(),
  fetchRouterRules: vi.fn(),
  fetchRouterNat: vi.fn(),
  fetchWatchlistEntries: vi.fn(),
  mintEnrolment: vi.fn(),
  fetchBlocklistBuilder: vi.fn(),
  fetchBlocklistCommands: vi.fn(),
  markSetupStep: vi.fn(),
  createToken: vi.fn(),
  createDevice: vi.fn(),
}))

import {
  createDevice,
  fetchDevices,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchRouterRules,
  fetchSetupStatus,
  markSetupStep,
  mintEnrolment,
} from '../../lib/api'
import { copyToClipboard } from '../../lib/clipboard'
import { appState } from '../../lib/state.svelte'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { SetupStatus } from '../../lib/types'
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

const closeButton = () => screen.queryByRole('button', { name: /close|✕|×/i })
const isOpen = () => document.querySelector('.page.wiz') !== null
const escape = (target: Node | Window = document.body) => fireEvent.keyDown(target, { key: 'Escape', code: 'Escape' })

function seedCommands() {
  wizardState.commands = {
    steps: {
      caTrust: { commands: '/certificate import', note: '' },
      syslog: { commands: '/log info "mikroview-enrol demo0000demo0000demo"', note: '' },
      schedule: { commands: '', note: '' },
      backup: { commands: '', note: '' },
      backupSchedule: { commands: '', note: '' },
    },
  } as never
  wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
}

describe('Wizard: explicit close (#1586)', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
    vi.mocked(fetchRouterBackups).mockResolvedValue({ enabled: true, keyUnreadable: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0, lock: 'open' } as never)
    vi.mocked(copyToClipboard).mockResolvedValue(true)
    wizardState.reset()
    wizardRun.reset()
    wizardState.status = status()
    wizardState.devices = []
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  // Each step the run can be on, set the way the existing shell tests do.
  const STEPS: [string, () => void][] = [
    ['The router', () => { wizardRun.stage = 'ask'; wizardRun.q = 0 }],
    ['Mint the ingest token', () => { wizardRun.stage = 'ask'; wizardRun.q = 4 }],
    ['Paste once (before Copy)', () => { wizardRun.stage = 'paste'; seedCommands() }],
    ['Paste once (the router’s turn, after Copy)', () => { wizardRun.stage = 'watch'; wizardRun.copied = true }],
    ['Tag firewall rules', () => { wizardRun.stage = 'tune' }],
    ['Where setup stands', () => { wizardRun.stage = 'done' }],
  ]

  describe.each(STEPS)('on %s', (_name, place) => {
    it('has a close control that closes the wizard', async () => {
      render(Wizard)
      await tick()
      place()
      await tick()
      const x = closeButton()
      expect(x).not.toBeNull()
      await fireEvent.click(x!)
      await tick()
      expect(wizardState.open).toBe(false)
      expect(isOpen()).toBe(false)
    })

    it('closes on Escape', async () => {
      render(Wizard)
      await tick()
      place()
      await tick()
      await escape()
      await tick()
      expect(wizardState.open).toBe(false)
      expect(isOpen()).toBe(false)
    })
  })

  it('closes on Escape with focus inside a field of the step', async () => {
    render(Wizard)
    await tick()
    const field = screen.getByLabelText(/^Name/)
    field.focus()
    await escape(field)
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('closes from the router’s turn with the evidence still waiting (the owner’s stuck case)', async () => {
    render(Wizard)
    await tick()
    wizardRun.stage = 'watch'
    wizardRun.copied = true
    await tick()
    expect(wizardState.status?.sources).toHaveLength(0)
    await escape()
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('has a close control on the first-run tail step', async () => {
    render(Wizard)
    await tick()
    wizardRun.stage = 'block'
    await tick()
    const x = closeButton()
    expect(x).not.toBeNull()
    await fireEvent.click(x!)
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('does not close on a click outside the steps (no click-outside close)', async () => {
    render(Wizard)
    await tick()
    await fireEvent.click(document.querySelector('.page.wiz')!)
    await fireEvent.click(document.body)
    await fireEvent.mouseDown(document.body)
    await tick()
    expect(wizardState.open).toBe(true)
    expect(isOpen()).toBe(true)
  })

  it('closes to where it was opened from: the page underneath is untouched', async () => {
    const before = appState.view
    render(Wizard)
    await tick()
    await escape()
    await tick()
    expect(appState.view).toBe(before)
    expect(isOpen()).toBe(false)
  })

  it('closes an Add a router walk without navigating either', async () => {
    const before = appState.view
    wizardState.openAddRouter()
    render(Wizard)
    await tick()
    await fireEvent.click(closeButton()!)
    await tick()
    expect(wizardState.open).toBe(false)
    expect(appState.view).toBe(before)
  })

  it('undoes nothing: no mark, mint or router is written, and the ledger stands', async () => {
    const standing = status({ marks: [{ step: 3, outcome: 'skipped', actor: 'admin', at: '2026-09-27T14:10:00Z' }] as never })
    vi.mocked(fetchSetupStatus).mockResolvedValue(standing)
    vi.mocked(fetchSetupStatus).mockResolvedValue(standing)
    wizardState.status = standing
    render(Wizard)
    await tick()
    wizardRun.stage = 'watch'
    wizardRun.copied = true
    await tick()
    await escape()
    await tick()
    expect(wizardState.open).toBe(false)
    expect(wizardState.open).toBe(false)
    expect(markSetupStep).not.toHaveBeenCalled()
    expect(mintEnrolment).not.toHaveBeenCalled()
    expect(createDevice).not.toHaveBeenCalled()
    expect(wizardState.status?.marks).toHaveLength(1)
  })

  it('does not reopen itself after a close (auto-launch is spent)', async () => {
    wizardState.open = false
    wizardState.maybeAutoLaunch(false)
    expect(wizardState.open).toBe(true)
    render(Wizard)
    await tick()
    await escape()
    await tick()
    expect(wizardState.open).toBe(false)
    wizardState.maybeAutoLaunch(false)
    await tick()
    expect(wizardState.open).toBe(false)
  })

  describe('closing from step 3 after Copy, and reopening', () => {
    async function closeAfterCopy() {
      render(Wizard)
      await tick()
      wizardRun.stage = 'paste'
      seedCommands()
      await tick()
      await fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      await tick()
      await waitFor(() => expect(wizardRun.stage).toBe('watch'))
      await fireEvent.click(closeButton()!)
      await tick()
      expect(wizardState.open).toBe(false)
    }

    it('reopens at the first step still waiting when nothing has arrived', async () => {
      await closeAfterCopy()
      wizardState.launch()
      await tick()
      expect(isOpen()).toBe(true)
      await waitFor(() => expect(wizardRun.stage).toBe('ask'))
    })

    it('reopens placed on the evidence once the router has sent while it was closed', async () => {
      await closeAfterCopy()
      const sending = status({
        sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
      })
      vi.mocked(fetchSetupStatus).mockResolvedValue(sending)
      wizardState.launch()
      await waitFor(() => expect(wizardRun.evidence.enrol).toBe('2026-09-27T14:03:04Z'))
      await waitFor(() => expect(wizardRun.stage).not.toBe('ask'))
      expect(isOpen()).toBe(true)
    })

    it('still has its close control after reopening', async () => {
      await closeAfterCopy()
      wizardState.launch()
      await tick()
      expect(closeButton()).not.toBeNull()
      await escape()
      await tick()
      expect(wizardState.open).toBe(false)
    })
  })
})
