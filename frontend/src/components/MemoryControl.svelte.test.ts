// SPDX-License-Identifier: AGPL-3.0-only
//
// #796's own three lines, at the component: dragging only proposes, a
// viewer cannot move the handle and is not told with a lock icon, and
// the server's refusal is shown in its own words.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'

const setStoreMaxMemory = vi.fn()
vi.mock('../lib/api', () => ({
  setStoreMaxMemory: (bytes: number) => setStoreMaxMemory(bytes),
}))

import MemoryControl from './MemoryControl.svelte'
import { MIB, TRACK_X1, ceilingCaption, formatSize, midLabel, midLabelFits, trackX } from '../lib/memory'
import { themeState } from '../lib/theme.svelte'
import type { Stats, StoreMemory } from '../lib/types'


const mem: StoreMemory = {
  maxMemory: 120 * MIB,
  min: 32 * MIB,
  max: 3584 * MIB,
  hostTotal: 8192 * MIB,
  bytesPerEvent: 624,
  resident: 180 * MIB,
  stored: false,
}

const stats = {
  total: 900_000,
  byAction: {},
  topRules: [],
  timeSeries: [],
  eventsPerSecond: 201649 / (9 * 3600),
  capacity: 201649,
  count: 201649,
  windowSeconds: 86400,
  oldestHeld: new Date(Date.now() - 9 * 3600 * 1000).toISOString(),
  connectedClients: 1,
  memory: mem,
} as unknown as Stats

beforeEach(() => {
  setStoreMaxMemory.mockReset()
  setStoreMaxMemory.mockResolvedValue({ ...mem, maxMemory: 480 * MIB })
})

describe('an admin', () => {
  it('is offered the drag, and the figure in effect', () => {
    render(MemoryControl, { props: { mem, stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Event buffer size' })
    expect(slider.getAttribute('aria-valuenow')).toBe(String(120 * MIB))
    expect(slider.getAttribute('aria-valuemin')).toBe(String(32 * MIB))
    expect(slider.getAttribute('aria-valuemax')).toBe(String(3584 * MIB))
    expect(screen.getByText('120 MiB')).toBeTruthy()
  })

  it('proposes rather than applies: no apply, no request until the link is clicked', async () => {
    render(MemoryControl, { props: { mem, stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Event buffer size' })

    // Nothing is offered until something is proposed.
    expect(screen.queryByRole('button', { name: 'apply' })).toBeNull()

    await fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(setStoreMaxMemory).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'apply' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'keep 120 MiB' })).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'apply' }))
    expect(setStoreMaxMemory).toHaveBeenCalledTimes(1)
    expect(setStoreMaxMemory.mock.calls[0][0]).toBeGreaterThan(120 * MIB)
  })

  it('puts the handle back where it was on keep, without asking the server', async () => {
    render(MemoryControl, { props: { mem, stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Event buffer size' })

    await fireEvent.keyDown(slider, { key: 'End' })
    expect(slider.getAttribute('aria-valuenow')).toBe(String(3584 * MIB))

    await fireEvent.click(screen.getByRole('button', { name: 'keep 120 MiB' }))
    expect(setStoreMaxMemory).not.toHaveBeenCalled()
    expect(slider.getAttribute('aria-valuenow')).toBe(String(120 * MIB))
    expect(screen.queryByRole('button', { name: 'apply' })).toBeNull()
  })

  it('says the consequence of a shrink in the drawing’s own words', async () => {
    render(MemoryControl, { props: { mem, stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Event buffer size' })
    await fireEvent.keyDown(slider, { key: 'Home' })
    // 32 MiB against a full 120 MiB ring: something really does go.
    expect(screen.getByText(/32 MiB holds ~.* at today's rate — everything before \d\d:\d\d lets go/)).toBeTruthy()
  })

  it('shows the server’s own refusal rather than a status code', async () => {
    setStoreMaxMemory.mockResolvedValue('4 GiB is more than this host can spare for the event buffer (3.5 GiB)')
    render(MemoryControl, { props: { mem, stats, canEdit: true } })
    const slider = screen.getByRole('slider', { name: 'Event buffer size' })
    await fireEvent.keyDown(slider, { key: 'End' })
    await fireEvent.click(screen.getByRole('button', { name: 'apply' }))
    expect(
      await screen.findByText('4 GiB is more than this host can spare for the event buffer (3.5 GiB)'),
    ).toBeTruthy()
  })
})

describe('a viewer', () => {
  it('sees the bar and the figure', () => {
    render(MemoryControl, { props: { mem, stats, canEdit: false } })
    expect(screen.getByText('120 MiB')).toBeTruthy()
    expect(
      screen.getByRole('img', {
        name: 'The event buffer is set to 120 MiB, of the 3.5 GiB this host can spare',
      }),
    ).toBeTruthy()
  })

  it('cannot move it -- there is no slider to reach, by pointer or by key', async () => {
    const { container } = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    expect(screen.queryByRole('slider')).toBeNull()

    const svg = container.querySelector('svg.stmemctl') as SVGSVGElement
    expect(svg.getAttribute('tabindex')).toBeNull()
    await fireEvent.keyDown(svg, { key: 'ArrowRight' })
    expect(screen.queryByRole('button', { name: 'apply' })).toBeNull()
    expect(setStoreMaxMemory).not.toHaveBeenCalled()
  })

  // #796, verbatim: "is not told with a lock icon". The whole point is
  // that nothing appears to explain the absence -- no padlock, no
  // "admin only", no greyed-out control.
  it('is not told why with a lock icon or a disabled control', () => {
    const { container } = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    const text = container.textContent ?? ''
    expect(text).not.toMatch(/🔒|lock|admin only|read.only|permission/i)
    expect(container.querySelector('[disabled]')).toBeNull()
    expect(container.querySelector('[aria-disabled]')).toBeNull()
  })
})

// The middle figure is placed from the width of a character as drawn, not
// from the app's own 9.5px estimate (spec: mv-memory-label).
describe('the middle figure and the drawn character width', () => {
  const ESTIMATE = 9.5 * 0.55
  const proto = SVGElement.prototype as unknown as Record<string, unknown>
  const had = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'getComputedTextLength')
  const savedTheme = themeState.id

  // Length of a text element = characters x width; the width may depend on
  // the text, so one test can draw two right-hand figures differently.
  function drawWith(widthFor: (text: string) => number | undefined) {
    const spy = vi.fn(function (this: SVGElement) {
      const text = this.textContent ?? ''
      const w = widthFor(text)
      return w === undefined ? 0 : text.length * w
    })
    Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
      value: spy,
      configurable: true,
      writable: true,
    })
    return spy
  }

  afterEach(() => {
    if (had) Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', had)
    else delete proto.getComputedTextLength
    themeState.id = savedTheme
  })

  function figures(container: HTMLElement) {
    const all = Array.from(container.querySelectorAll('text[y="46"]'))
    return {
      left: all.find((t) => !t.classList.contains('quiet') && t.getAttribute('text-anchor') !== 'end'),
      mid: all.find((t) => t.classList.contains('quiet')),
      right: all.find((t) => t.getAttribute('text-anchor') === 'end'),
    }
  }

  // The widest character that still leaves the middle figure clear of the
  // right-hand one, by the same sum as midLabelFits but at width w.
  function widthLimit(m: StoreMemory): number {
    const mid = midLabel(m.min, m.max)!
    const cap = ceilingCaption(m.max, m.hostTotal)
    return (TRACK_X1 - trackX(mid, m.min, m.max)) / (cap.length + formatSize(mid).length / 2)
  }

  it('shows the arithmetic: the estimate fits, a wide character does not', () => {
    expect(midLabelFits(midLabel(mem.min, mem.max)!, mem.min, mem.max, ceilingCaption(mem.max, mem.hostTotal))).toBe(true)
    expect(widthLimit(mem)).toBeGreaterThan(ESTIMATE)
    const wide = widthLimit(mem) * 1.5
    const cap = ceilingCaption(mem.max, mem.hostTotal)
    const mid = midLabel(mem.min, mem.max)!
    expect(trackX(mid, mem.min, mem.max) + (formatSize(mid).length * wide) / 2).toBeGreaterThan(TRACK_X1 - cap.length * wide)
  })

  it('drops the middle figure when the drawn character is wide; the ends stay', async () => {
    drawWith(() => widthLimit(mem) * 1.5)
    const { container } = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    await tick()
    const f = figures(container)
    expect(f.mid).toBeUndefined()
    expect(f.left?.textContent).toBe(formatSize(mem.min))
    expect(f.right?.textContent).toBe(ceilingCaption(mem.max, mem.hostTotal))
  })

  it('shows the middle figure when the drawn character is narrow', async () => {
    drawWith(() => ESTIMATE)
    const { container } = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    await tick()
    const f = figures(container)
    expect(f.mid?.textContent).toBe(formatSize(midLabel(mem.min, mem.max)!))
    expect(f.left).toBeTruthy()
    expect(f.right).toBeTruthy()
  })

  it('follows a change of drawn width and theme: gone when wide, back when narrow', async () => {
    let w = ESTIMATE
    drawWith(() => w)
    const { container } = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    await tick()
    expect(figures(container).mid).toBeTruthy()

    w = widthLimit(mem) * 1.5
    themeState.id = `${savedTheme}-wide-test`
    await tick()
    await tick()
    expect(figures(container).mid).toBeUndefined()

    w = ESTIMATE
    themeState.id = savedTheme
    await tick()
    await tick()
    expect(figures(container).mid).toBeTruthy()
  })

  it('measures again when the right-hand figure changes', async () => {
    const other: StoreMemory = { ...mem, max: 2048 * MIB }
    const midOther = midLabel(other.min, other.max)!
    // Both ranges fit by today's estimate, so only a measurement can tell them apart.
    expect(midLabelFits(midLabel(mem.min, mem.max)!, mem.min, mem.max, ceilingCaption(mem.max, mem.hostTotal))).toBe(true)
    expect(midLabelFits(midOther, other.min, other.max, ceilingCaption(other.max, other.hostTotal))).toBe(true)

    const wide = widthLimit(other) * 1.5
    const otherCaption = ceilingCaption(other.max, other.hostTotal)
    const spy = drawWith((text) => (text === otherCaption ? wide : ESTIMATE))
    const view = render(MemoryControl, { props: { mem, stats, canEdit: false } })
    await tick()
    expect(figures(view.container).mid).toBeTruthy()
    const before = spy.mock.calls.length

    await view.rerender({ mem: other })
    await tick()
    expect(spy.mock.calls.length).toBeGreaterThan(before)
    expect(figures(view.container).right?.textContent).toBe(otherCaption)
    expect(figures(view.container).mid).toBeUndefined()
  })

  describe('with no usable length, today’s estimate decides', () => {
    // 174 MiB can be spared above a 32 MiB floor: the estimate hides the middle (#1143).
    const tight: StoreMemory = { ...mem, min: 32 * MIB, max: 174 * MIB, hostTotal: 1024 * MIB, maxMemory: 64 * MIB }

    it('has sizes where the estimate fits and where it hides', () => {
      expect(midLabelFits(midLabel(mem.min, mem.max)!, mem.min, mem.max, ceilingCaption(mem.max, mem.hostTotal))).toBe(true)
      expect(midLabelFits(midLabel(tight.min, tight.max)!, tight.min, tight.max, ceilingCaption(tight.max, tight.hostTotal))).toBe(false)
    })

    it('no getComputedTextLength at all: shown where it fits, hidden where it does not', async () => {
      delete proto.getComputedTextLength
      const a = render(MemoryControl, { props: { mem, stats, canEdit: false } })
      await tick()
      expect(figures(a.container).mid).toBeTruthy()
      a.unmount()
      const b = render(MemoryControl, { props: { mem: tight, stats, canEdit: false } })
      await tick()
      expect(figures(b.container).mid).toBeUndefined()
      expect(figures(b.container).left).toBeTruthy()
      expect(figures(b.container).right).toBeTruthy()
    })

    it('a length of 0: the same answers', async () => {
      Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
        value: () => 0,
        configurable: true,
        writable: true,
      })
      const a = render(MemoryControl, { props: { mem, stats, canEdit: false } })
      await tick()
      expect(figures(a.container).mid).toBeTruthy()
      a.unmount()
      const b = render(MemoryControl, { props: { mem: tight, stats, canEdit: false } })
      await tick()
      expect(figures(b.container).mid).toBeUndefined()
    })
  })
})
