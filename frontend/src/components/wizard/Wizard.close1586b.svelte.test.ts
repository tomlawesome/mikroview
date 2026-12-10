// SPDX-License-Identifier: AGPL-3.0-only
//
// #1586, the rest of DESIGN.md's "Close" block that the first pinning
// file does not reach: the button's place and name, the drop box's
// password folding on the first Esc, no Esc on the way in or out, and
// focus going back to the control that opened the wizard.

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
}))

import { fetchDevices, fetchRefusedSenders, fetchRouterBackups, fetchRouterRules, fetchSetupStatus } from '../../lib/api'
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

describe('Wizard: Close, the rest of the ruling (#1586)', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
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

  it('is one button, named "Close setup", last in the bar, reading "Close ✕"', async () => {
    render(Wizard)
    await tick()
    const x = screen.getByRole('button', { name: 'Close setup' })
    const bar = document.querySelector('.wiz .bar')!
    expect(bar.lastElementChild).toBe(x)
    expect(x.textContent!.replace(/\s+/g, '')).toBe('Close✕')
    expect(x.getAttribute('title')).toBe('Close setup (Esc). Admin ▸ Run setup… reopens it at the first step still waiting.')
  })

  it('is the first Tab stop, and does not take focus on arrival', async () => {
    render(Wizard)
    await tick()
    const x = screen.getByRole('button', { name: 'Close setup' })
    expect(document.activeElement).not.toBe(x)
    const stops = [...document.querySelectorAll<HTMLElement>('.wiz button, .wiz input, .wiz a[href]')].filter((e) => !(e as HTMLButtonElement).disabled)
    expect(stops[0]).toBe(x)
  })

  async function unfold() {
    render(Wizard)
    await tick()
    await tick()
    await fireEvent.click(await screen.findByRole('button', { name: 'Open it now' }))
    await tick()
    return screen.getByLabelText('your password')
  }

  it('Esc folds an unfolded drop box first and a second Esc closes', async () => {
    const pw = await unfold()
    await escape(pw)
    await tick()
    expect(screen.queryByLabelText('your password')).toBeNull()
    expect(wizardState.open).toBe(true)
    await escape()
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('Close, clicked with the drop box unfolded, closes at once', async () => {
    await unfold()
    await fireEvent.click(screen.getByRole('button', { name: 'Close setup' }))
    await tick()
    expect(wizardState.open).toBe(false)
  })

  for (const phase of ['in', 'out'] as const) {
    it(`Esc does nothing during the way ${phase}`, async () => {
      wizardJourney.begin(phase)
      render(Wizard)
      await tick()
      await escape()
      await tick()
      expect(wizardState.open).toBe(true)
    })
  }

  it('puts focus back on the control that opened it', async () => {
    wizardState.open = false
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    render(Wizard)
    wizardState.open = true
    await tick()
    await tick()
    expect(document.activeElement).not.toBe(opener)
    await escape()
    await tick()
    await tick()
    expect(wizardState.open).toBe(false)
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('puts focus back on the opener after the Close button too', async () => {
    wizardState.open = false
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    render(Wizard)
    wizardState.open = true
    await tick()
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Close setup' }))
    await tick()
    await tick()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
