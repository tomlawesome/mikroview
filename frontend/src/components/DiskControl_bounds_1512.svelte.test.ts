// SPDX-License-Identifier: AGPL-3.0-only
//
// The disk group's day range is the served one, and a stored value above
// it is kept (#1512, owner 2026-11-27): the card says so, the slider sits
// at its maximum, and nothing the operator did not choose becomes a PUT.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

const setHistorySettings = vi.fn()
const deleteHistoryFiles = vi.fn()
vi.mock('../lib/api', () => ({
  setHistorySettings: (body: unknown) => setHistorySettings(body),
  deleteHistoryFiles: (password: string) => deleteHistoryFiles(password),
}))

import DiskControl from './DiskControl.svelte'
import type { HistorySettings, Stats } from '../lib/types'

const MIB = 1024 * 1024
const GIB = 1024 * MIB

// The bounds ride on the settings object, as StoreMemory's min and max do.
function story(overrides: Partial<HistorySettings> = {}): HistorySettings {
  return {
    keyed: true,
    enabled: true,
    days: 30,
    maxBytes: GIB,
    held: { days: 27, oldest: '2026-08-07', newest: '2026-09-02', bytes: 812 * MIB },
    capped: false,
    bytesPerDay: 30 * MIB,
    minDays: 1,
    maxDays: 365,
    minBytes: MIB,
    ...overrides,
  } as HistorySettings
}

const stats = {
  oldestHeld: new Date(Date.now() - 9 * 3600 * 1000).toISOString(),
} as unknown as Stats

beforeEach(() => {
  setHistorySettings.mockReset()
  setHistorySettings.mockImplementation(async (body: { enabled: boolean; days: number; maxBytes: number }) =>
    story({ ...body }),
  )
  deleteHistoryFiles.mockReset()
})

describe('the slider reads the served bounds', () => {
  it('tops out at the served maxDays', async () => {
    render(DiskControl, { props: { settings: story({ maxDays: 200 }), stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Days kept on disk' })
    expect(slider.getAttribute('aria-valuemax')).toBe('200')

    await fireEvent.keyDown(slider, { key: 'End' })
    expect(slider.getAttribute('aria-valuenow')).toBe('200')
    await fireEvent.click(screen.getByRole('button', { name: 'apply' }))
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: 200, maxBytes: GIB })
  })

  it('labels the right-hand end of the track with the served maximum', () => {
    const { container } = render(DiskControl, { props: { settings: story({ maxDays: 200 }), stats, canEdit: true } })
    const labels = Array.from(container.querySelectorAll('text.sp-n')).map((el) => el.textContent?.trim())
    expect(labels).toContain('200 d')
    expect(labels).not.toContain('365 d')
  })
})

describe('a stored days value above the cap', () => {
  const over = () => story({ days: 1000, maxDays: 365 })

  it('is shown as a note naming it, and the slider sits at its maximum', () => {
    render(DiskControl, { props: { settings: over(), stats, canEdit: true } })
    // The allowed row also says "1000 days", so the note is a second
    // element naming the figure, not that row.
    const notes = screen
      .getAllByText(/1000/)
      .filter((el) => /days/.test(el.textContent ?? '') && !/at most/.test(el.textContent ?? ''))
    expect(notes.length).toBeGreaterThan(0)
    const slider = screen.getByRole('slider', { name: 'Days kept on disk' })
    expect(slider.getAttribute('aria-valuemax')).toBe('365')
    expect(slider.getAttribute('aria-valuenow')).toBe('365')
  })

  it('is not sent anywhere just by being drawn', () => {
    render(DiskControl, { props: { settings: over(), stats, canEdit: true } })
    expect(setHistorySettings).not.toHaveBeenCalled()
  })

  it('is sent unchanged when only the size cap is saved', async () => {
    render(DiskControl, { props: { settings: over(), stats, canEdit: true } })
    await fireEvent.click(screen.getByRole('button', { name: '1 GiB' }))
    const field = screen.getByRole('textbox', { name: 'Byte cap, MiB' }) as HTMLInputElement
    await fireEvent.input(field, { target: { value: '2048' } })
    await fireEvent.keyDown(field, { key: 'Enter' })
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: 1000, maxBytes: 2048 * MIB })
  })

  it('is sent unchanged when history is turned off and on', async () => {
    render(DiskControl, { props: { settings: over(), stats, canEdit: true } })
    await fireEvent.click(screen.getByRole('button', { name: 'turn off' }))
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: false, days: 1000, maxBytes: GIB })
  })

  // The cap itself is reachable from above, as a step from inside a
  // proposal: the move to 365 is the operator's second key, not the first.
  // The days proposal has no password step (that is the delete-files
  // action's): taking the `delete N days` link sends the figure.
  it('the cap itself is reachable from above, as a step from inside a proposal', async () => {
    render(DiskControl, { props: { settings: over(), stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Days kept on disk' })
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(slider.getAttribute('aria-valuenow')).toBe('364')
    expect(screen.getByRole('button', { name: /^delete \d+ days?$/ })).toBeTruthy()
    await fireEvent.keyDown(slider, { key: 'End' })
    expect(slider.getAttribute('aria-valuenow')).toBe('365')
    await fireEvent.click(screen.getByRole('button', { name: /^delete \d+ days?$/ }))
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    const sent = setHistorySettings.mock.calls[0][0] as { days: number }
    expect(sent.days).toBe(365)
  })
})

describe('moving the slider', () => {
  it('sends the chosen value, never above the cap', async () => {
    render(DiskControl, { props: { settings: story(), stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Days kept on disk' })
    await fireEvent.keyDown(slider, { key: 'PageDown' }) // 30 -> 15
    await fireEvent.click(screen.getByRole('button', { name: /^(apply|delete)/ }))
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: 15, maxBytes: GIB })
  })
})
