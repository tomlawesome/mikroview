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

// #1584, verdict 49, design AP (round 16, ap-form-row.html): the drop box
// is no longer a caution box under Back up nightly. It is a fifth,
// labelled row of the step 1 form -- "The drop box" with "Where every
// router's backup arrives." -- its words and its password field in the
// row's own value column, with no separate box around it.
describe('StepRouter: the drop box is a fifth row of the form (#1584)', () => {
  function backups(over: Partial<RouterBackupsResponse> = {}): RouterBackupsResponse {
    return {
      enabled: true,
      keyUnreadable: false,
      transport: 'sftp',
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: { passphraseSet: false, locked: false, unlockedForYou: false, minPassphraseLength: 12, idleTimeoutSeconds: 900 },
      ...over,
    } as RouterBackupsResponse
  }

  beforeEach(() => {
    wizardState.reset()
    wizardRun.reset()
    wizardState.open = true
    vi.mocked(setRouterBackupSwitch).mockReset()
    wizardState.backups = backups({ port: undefined })
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
  })

  // The row's label, found by what it says rather than by class.
  function dropLabel(): HTMLElement | null {
    const hit = [...document.querySelectorAll<HTMLElement>('.form .k')].find((el) =>
      /^The drop box/.test(el.textContent?.trim() ?? ''),
    )
    return hit ?? null
  }

  function dropValue(): Element | null {
    return dropLabel()?.nextElementSibling ?? null
  }

  it('labels the drop box as its own row, with what it is for', async () => {
    render(StepRouter)
    await tick()
    const label = dropLabel()
    expect(label).toBeTruthy()
    expect(label!.textContent).toMatch(/Where every router[’']s backup arrives\./)
  })

  it('makes it the fifth row of the one form, after Back up nightly', async () => {
    render(StepRouter)
    await tick()
    expect(document.querySelectorAll('.form > .k')).toHaveLength(5)
    const backupLabel = document.getElementById('l-backup')!
    expect(backupLabel.compareDocumentPosition(dropLabel()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('has no separate box: no caution box, and the caution is not inside the Back up nightly row', async () => {
    render(StepRouter)
    await tick()
    expect(document.querySelector('.cautionbox')).toBeNull()
    const backupValue = document.querySelector('[aria-labelledby="l-backup"]')!.parentElement!
    expect(backupValue.textContent).not.toMatch(/drop box/i)
    expect(backupValue.querySelector('button.linkish')).toBeNull()
  })

  it('keeps the closed words and the one act, in the drop box row', async () => {
    render(StepRouter)
    await tick()
    const said = dropValue()!.textContent!.replace(/\s+/g, ' ')
    expect(said).toMatch(/The drop box is closed — a backup would have nowhere to arrive\./)
    expect(said).toMatch(/Open it now, or later from Settings → router backups\./)
    expect(dropValue()!.contains(screen.getByRole('button', { name: 'Open it now' }))).toBe(true)
  })

  it('unfolds the password field, Open and Cancel inside that row, and Cancel folds it back', async () => {
    render(StepRouter)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Open it now' }))
    const field = screen.getByLabelText(/your password/i)
    const value = dropValue()!
    expect(value.contains(field)).toBe(true)
    expect(value.contains(screen.getByRole('button', { name: /^open$/i }))).toBe(true)
    expect(value.contains(screen.getByRole('button', { name: /^cancel$/i }))).toBe(true)
    expect(value.textContent).toMatch(/RouterOS never checks who it is sending to/)
    await fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(screen.queryByLabelText(/your password/i)).toBeNull()
    expect(dropValue()!.contains(screen.getByRole('button', { name: 'Open it now' }))).toBe(true)
  })

  it('opening leaves its receipt in the same row, and the row stays labelled', async () => {
    vi.mocked(setRouterBackupSwitch).mockResolvedValue({ open: true, port: '2222' })
    render(StepRouter)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Open it now' }))
    await fireEvent.input(screen.getByLabelText(/your password/i), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /^open$/i }))
    await waitFor(() => expect(screen.queryByLabelText(/your password/i)).toBeNull())
    expect(vi.mocked(setRouterBackupSwitch)).toHaveBeenCalledWith(true, 'hunter2')
    expect(dropLabel()).toBeTruthy()
    expect(dropValue()!.textContent).toMatch(/The drop box is open on port 2222 — the router must be able to reach this host there\./)
  })
})
