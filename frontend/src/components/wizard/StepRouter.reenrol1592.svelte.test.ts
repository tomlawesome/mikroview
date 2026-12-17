// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

// The drop box's switch (#1361) is the one call that leaves this step:
// faked at the network boundary, like StepPaste's own acts. Everything
// else stays real.
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupCommands: vi.fn(),
  setRouterBackupSwitch: vi.fn(),
}))

import { setRouterBackupSwitch } from '../../lib/api'
import type { Device, RouterBackupsResponse, SetupStatus } from '../../lib/types'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import StepRouter from './StepRouter.svelte'

// #1592, verdict 53a (round 16, ap-form-row.html?scene=reenrol): Re-enrol…
// opens on step 1, not at Mint the token, when a choice has no evidence
// from the router. That choice is left unanswered, never shown as No. A
// choice with evidence shows Yes with its receipt. The heading names the
// existing router and the name is fixed.
describe('Re-enrol… opens on step 1 (#1592)', () => {
  // rb5009 has pushed (13:43:21, RouterOS 7.24.4) and no backup has ever
  // arrived from it.
  function device(): Device {
    return {
      id: 'rb5009',
      name: 'rb5009',
      sourceIp: '198.51.100.1',
      configured: false,
      firstSeen: '2026-11-29T10:00:00Z',
      lastSeen: '2026-11-29T13:43:21Z',
      eventCount: 10,
      status: 'live',
      routerosVersion: '7.24.4',
      routerosStanding: 'reviewed',
      acceptedIp: '198.51.100.1',
      enrolledAt: '2026-11-29T10:00:05Z',
    } as Device
  }

  function status(): SetupStatus {
    return {
      instance: {
        tlsEnabled: true,
        hosts: [],
        syslogPort: '6514',
        syslogEnabled: true,
        address: '198.51.100.15:8080',
        addressCandidates: [],
        backupTransport: 'sftp',
      },
      sources: [{ source: '198.51.100.1', syslogFirstSeenAt: '2026-11-29T10:00:05Z' }],
      devices: [
        {
          device: 'rb5009',
          events: 10,
          decodedActions: 0,
          pushedKinds: { 'filter-rule': '2026-11-29T13:43:21Z' },
        },
      ],
      pushKinds: ['filter-rule'],
      marks: [],
      witnesses: [],
    } as unknown as SetupStatus
  }

  beforeEach(() => {
    wizardState.reset()
    wizardRun.reset()
    wizardState.devices = [device()]
    wizardState.status = status()
    wizardState.backups = {
      enabled: true,
      keyUnreadable: false,
      transport: 'sftp',
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      port: ':2222',
      lock: { passphraseSet: false, locked: false, unlockedForYou: false, minPassphraseLength: 12, idleTimeoutSeconds: 900 },
    } as unknown as RouterBackupsResponse
    // The door: Re-enrol… on the router's card, then the run begins.
    wizardState.openReEnrol('rb5009')
    wizardRun.begin()
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
  })

  function group(id: 'l-push' | 'l-backup'): HTMLElement {
    return document.querySelector(`[aria-labelledby="${id}"]`) as HTMLElement
  }

  function checked(id: 'l-push' | 'l-backup'): string[] {
    return [...group(id).querySelectorAll('[role="radio"]')]
      .filter((r) => r.getAttribute('aria-checked') === 'true')
      .map((r) => r.textContent ?? '')
  }

  it('lands on step 1 of the form, not on Mint the token', () => {
    expect(wizardRun.stage).toBe('ask')
    expect(wizardRun.q).toBe(0)
  })

  it('names the existing router in the heading, not "Your first router."', async () => {
    render(StepRouter)
    await tick()
    expect(screen.getByRole('heading', { name: 'Re-enrol rb5009.' })).toBeTruthy()
    expect(screen.queryByText('Your first router.')).toBeNull()
  })

  it('fixes the name: it is shown but is not an editable field', async () => {
    render(StepRouter)
    await tick()
    expect(screen.queryByRole('textbox', { name: /^Name/ })).toBeNull()
    expect(screen.getByText('rb5009', { selector: '.form *' })).toBeTruthy()
    // The address stays the operator's to check.
    expect((screen.getByLabelText(/^Its address/) as HTMLInputElement).value).toBe('198.51.100.1')
  })

  it('shows push as Yes, with its receipt, because a push arrived', async () => {
    render(StepRouter)
    await tick()
    expect(checked('l-push')).toEqual(['Yes'])
    const cell = group('l-push').parentElement!
    expect(cell.textContent).toMatch(/last push \d\d:\d\d/i)
    expect(cell.textContent).toMatch(/7\.24\.4/)
  })

  it('leaves backup unanswered, never shown as No, and says why', async () => {
    render(StepRouter)
    await tick()
    expect(wizardRun.backup).toBeNull()
    expect(checked('l-backup')).toEqual([])
    expect(group('l-backup').parentElement!.textContent).toMatch(/No backup has arrived from rb5009/)
  })

  it('holds Next back until the unanswered choice is answered', async () => {
    render(StepRouter)
    await tick()
    expect(wizardRun.routerDone).toBe(false)
    await fireEvent.click(screen.getAllByRole('radio', { name: 'Yes' })[1])
    await tick()
    expect(wizardRun.backup).toBe(true)
    expect(wizardRun.routerDone).toBe(true)
  })
})
