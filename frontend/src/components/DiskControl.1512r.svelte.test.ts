// SPDX-License-Identifier: AGPL-3.0-only
//
// Review findings on #1512 (history bounds), at the component:
//   A. a days figure in force above the served maximum is not cut down by
//      a move that stays at or beyond the slider's end -- no proposal, no
//      PUT -- while a move to below the maximum still proposes;
//   B. the lower day and byte bounds are the served ones, not the front
//      end's own (minDays, minBytes);
//   C. a four-digit handle label stays inside the drawing: end-anchored
//      when the handle is in the right-most tenth of the track, centred
//      elsewhere.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

const setHistorySettings = vi.fn()
const deleteHistoryFiles = vi.fn()
vi.mock('../lib/api', () => ({
  setHistorySettings: (body: unknown) => setHistorySettings(body),
  deleteHistoryFiles: (password: string) => deleteHistoryFiles(password),
}))

import DiskControl from './DiskControl.svelte'
import { MIB } from '../lib/memory'
import type { HistorySettings, Stats } from '../lib/types'

const GIB = 1024 * MIB
const VIEWBOX_W = 520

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

// 1000 days in force against a served maximum of 365, with more days on
// disk than the maximum, so a cut to 365 would really delete some.
function over(): HistorySettings {
  return story({
    days: 1000,
    maxDays: 365,
    held: { days: 500, oldest: '2025-07-15', newest: '2026-11-26', bytes: 812 * MIB },
  })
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

function sliderOf(settings: HistorySettings): SVGSVGElement {
  render(DiskControl, { props: { settings, stats, canEdit: true } })
  return screen.getByRole('slider', { name: 'Days kept on disk' }) as unknown as SVGSVGElement
}

// jsdom has no layout and no pointer capture: give the slider a 520 px
// box (one pixel per viewBox unit) and no-op capture calls.
function layOut(slider: SVGSVGElement) {
  slider.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: VIEWBOX_W, bottom: 54, width: VIEWBOX_W, height: 54, x: 0, y: 0, toJSON() {} }) as DOMRect
  slider.setPointerCapture = () => {}
  slider.releasePointerCapture = () => {}
  slider.hasPointerCapture = () => false
}

async function press(slider: SVGSVGElement, clientX: number) {
  layOut(slider)
  await fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX, clientY: 20 })
  await fireEvent.pointerUp(slider, { pointerId: 1, clientX, clientY: 20 })
}

function expectNoProposal(slider: SVGSVGElement) {
  expect(screen.queryByRole('button', { name: /^(apply|delete)/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^keep/ })).toBeNull()
  expect(screen.queryByText(/delete \d+ days?/)).toBeNull()
  // The card stays as it was: the over-limit note is still there and the
  // slider still sits at its end.
  expect(screen.getByText(/more than the 365 this slider reaches/)).toBeTruthy()
  expect(slider.getAttribute('aria-valuenow')).toBe('365')
  expect(setHistorySettings).not.toHaveBeenCalled()
}

describe('A. a value in force above the maximum', () => {
  it.each(['ArrowRight', 'ArrowUp', 'End'])('%s opens no proposal and sends nothing', async (key) => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key })
    expectNoProposal(slider)
    // Enter would apply a proposal if one had opened.
    await fireEvent.keyDown(slider, { key: 'Enter' })
    expectNoProposal(slider)
  }, 20000)

  it.each([508, 520])('a press at the right end (x=%i) opens no proposal and sends nothing', async (x) => {
    const slider = sliderOf(over())
    await press(slider, x)
    expectNoProposal(slider)
    await fireEvent.keyDown(slider, { key: 'Enter' })
    expectNoProposal(slider)
  }, 20000)

  // Pins: a move to below the maximum still proposes, so the fix cannot
  // switch proposals off wholesale.
  it('ArrowLeft still opens a proposal below the maximum, and applying it sends that figure', async () => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(slider.getAttribute('aria-valuenow')).toBe('364')
    await fireEvent.click(screen.getByRole('button', { name: /^delete \d+ days?$/ }))
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: 364, maxBytes: GIB })
  }, 20000)

  it('Home still opens a proposal', async () => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key: 'Home' })
    expect(slider.getAttribute('aria-valuenow')).toBe('1')
    expect(screen.getByRole('button', { name: /^delete \d+ days?$/ })).toBeTruthy()
  }, 20000)

  it('a press further left still opens a proposal', async () => {
    const slider = sliderOf(over())
    await press(slider, 300)
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeLessThan(365)
    expect(screen.getByRole('button', { name: /^delete \d+ days?$/ })).toBeTruthy()
  }, 20000)
})

// Once a proposal is open the slider is an ordinary slider again: a step
// or a drag back to the end proposes exactly the maximum (#1512).
describe('A2. back at the end from inside a proposal', () => {
  const MAX = 365
  const del = () => screen.getByRole('button', { name: /^delete \d+ days?$/ })

  function expectProposalAtEnd(slider: SVGSVGElement) {
    expect(slider.getAttribute('aria-valuenow')).toBe(String(MAX))
    expect(screen.getAllByRole('button', { name: /^delete \d+ days?$/ })).toHaveLength(1)
    expect(screen.queryByText(/more than the 365 this slider reaches/)).toBeNull()
    expect(setHistorySettings).not.toHaveBeenCalled()
  }

  it.each(['ArrowRight', 'End'])('ArrowLeft then %s proposes 365, not dropped', async (key) => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(slider.getAttribute('aria-valuenow')).toBe('364')
    await fireEvent.keyDown(slider, { key })
    expectProposalAtEnd(slider)
    await fireEvent.click(del())
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: MAX, maxBytes: GIB })
  }, 20000)

  it('ArrowLeft, ArrowRight, ArrowRight again: still 365, one proposal, no PUT', async () => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    await fireEvent.keyDown(slider, { key: 'ArrowRight' })
    await fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expectProposalAtEnd(slider)
  }, 20000)

  it('a drag from the left back to the right end proposes 365, and apply sends it', async () => {
    const slider = sliderOf(over())
    layOut(slider)
    await fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 300, clientY: 20 })
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeLessThan(MAX)
    await fireEvent.pointerMove(slider, { pointerId: 1, clientX: 520, clientY: 20 })
    await fireEvent.pointerUp(slider, { pointerId: 1, clientX: 520, clientY: 20 })
    expectProposalAtEnd(slider)
    await fireEvent.click(del())
    expect(setHistorySettings).toHaveBeenCalledTimes(1)
    expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: MAX, maxBytes: GIB })
  }, 20000)

  // Pin: a drag that never leaves the end is still a no-op at rest.
  it('at rest, a press and drag that stay at the right end open no proposal', async () => {
    const slider = sliderOf(over())
    layOut(slider)
    await fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 520, clientY: 20 })
    await fireEvent.pointerMove(slider, { pointerId: 1, clientX: 520, clientY: 20 })
    await fireEvent.pointerUp(slider, { pointerId: 1, clientX: 520, clientY: 20 })
    expectNoProposal(slider)
  }, 20000)

  it('Escape from the 365 proposal drops it: the note is back, 365 shown, no PUT', async () => {
    const slider = sliderOf(over())
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    await fireEvent.keyDown(slider, { key: 'End' })
    expectProposalAtEnd(slider)
    await fireEvent.keyDown(slider, { key: 'Escape' })
    expectNoProposal(slider)
  }, 20000)
})

describe('B. the lower bounds are the served ones', () => {
  const served = () => story({ minDays: 3, days: 30 })

  it('Home proposes the served minimum', async () => {
    const slider = sliderOf(served())
    await fireEvent.keyDown(slider, { key: 'Home' })
    expect(slider.getAttribute('aria-valuemin')).toBe('3')
    expect(slider.getAttribute('aria-valuenow')).toBe('3')
    expect(screen.getByText(/^3 days holds/)).toBeTruthy()
  }, 20000)

  it('a press at the left end reads the served minimum, not 1', async () => {
    const slider = sliderOf(served())
    await press(slider, 0)
    expect(slider.getAttribute('aria-valuenow')).toBe('3')
  }, 20000)

  it('ArrowLeft at the served minimum stays there and proposes nothing', async () => {
    const slider = sliderOf(story({ minDays: 3, days: 3, held: null }))
    await fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(slider.getAttribute('aria-valuenow')).toBe('3')
    expect(screen.queryByRole('button', { name: /^(apply|delete)/ })).toBeNull()
    expect(setHistorySettings).not.toHaveBeenCalled()
  }, 20000)

  it('PageDown does not halve below the served minimum', async () => {
    const slider = sliderOf(story({ minDays: 3, days: 4, held: null }))
    await fireEvent.keyDown(slider, { key: 'PageDown' }) // 4 -> 2 -> 3
    expect(slider.getAttribute('aria-valuenow')).toBe('3')
  }, 20000)

  it('labels the left-hand end of the track with the served minimum', () => {
    const slider = sliderOf(served())
    const labels = Array.from(slider.querySelectorAll('text.sp-n')).map((el) => el.textContent?.trim())
    expect(labels).toContain('3 d')
    expect(labels).not.toContain('1 d')
  })

  describe('the byte cap', () => {
    const MIN = 64 * MIB

    async function typeCap(mib: string) {
      render(DiskControl, { props: { settings: story({ minBytes: MIN }), stats, canEdit: true } })
      await fireEvent.click(screen.getByRole('button', { name: '1 GiB' }))
      const field = screen.getByRole('textbox', { name: 'Byte cap, MiB' }) as HTMLInputElement
      await fireEvent.input(field, { target: { value: mib } })
      return field
    }

    it('sends nothing below the served minimum', async () => {
      const field = await typeCap('32')
      await fireEvent.keyDown(field, { key: 'Enter' })
      const apply = screen.queryByRole('button', { name: /^(apply|delete)/ })
      if (apply) await fireEvent.click(apply)
      for (const call of setHistorySettings.mock.calls) {
        expect((call[0] as { maxBytes: number }).maxBytes).toBeGreaterThanOrEqual(MIN)
      }
    }, 20000)

    it('does not propose less than the served minimum', async () => {
      await typeCap('32')
      expect(screen.queryByText(/^32 MiB holds/)).toBeNull()
      expect(screen.queryByText(/32 MiB is less than/)).toBeNull()
    }, 20000)

    // Pin: the minimum itself is allowed.
    it('still proposes and sends exactly the served minimum', async () => {
      const field = await typeCap('64')
      await fireEvent.keyDown(field, { key: 'Enter' })
      expect(setHistorySettings).toHaveBeenCalledTimes(1)
      expect(setHistorySettings.mock.calls[0][0]).toEqual({ enabled: true, days: 30, maxBytes: MIN })
    }, 20000)
  })
})

describe('C. the handle label stays inside the drawing', () => {
  function labelOf(slider: SVGSVGElement): Element {
    const label = Array.from(slider.querySelectorAll('text.sp-k')).find((el) => /^\d+ d$/.test(el.textContent?.trim() ?? ''))
    if (!label) throw new Error('handle label not found')
    return label
  }

  it('1000 d (handle at the right end) is end-anchored, at or inside the right edge', () => {
    const label = labelOf(sliderOf(over()))
    expect(label.textContent?.trim()).toBe('1000 d')
    expect(label.getAttribute('text-anchor')).toBe('end')
    expect(Number(label.getAttribute('x'))).toBeLessThanOrEqual(VIEWBOX_W)
  })

  it('a handle elsewhere in the right-most tenth (250 d) is end-anchored inside the edge', () => {
    const label = labelOf(sliderOf(story({ days: 250 })))
    expect(label.getAttribute('text-anchor')).toBe('end')
    expect(Number(label.getAttribute('x'))).toBeLessThanOrEqual(VIEWBOX_W)
  })

  it('the reader\'s still track (no slider role) is end-anchored too', () => {
    const { container } = render(DiskControl, { props: { settings: over(), stats, canEdit: false } })
    const still = container.querySelector('svg.stmemctl.still') as SVGSVGElement
    const label = labelOf(still)
    expect(label.getAttribute('text-anchor')).toBe('end')
    expect(Number(label.getAttribute('x'))).toBeLessThanOrEqual(VIEWBOX_W)
  })

  it.each([30, 128])('%i d (handle left of the right-most tenth) stays centred', (days) => {
    const label = labelOf(sliderOf(story({ days })))
    expect(label.getAttribute('text-anchor')).toBe('middle')
  })
})
