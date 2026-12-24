// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import { buildHour } from '../lib/metricsSeries'
import { formatHM } from '../lib/format'
import MetricsSeismograph from './MetricsSeismograph.svelte'

// jsdom implements no ResizeObserver, and the drum measures itself with
// one (#690 -- it used to be `bind:clientWidth`, which compiled to one
// too) -- see Metrics.svelte.test.ts's own stub for why a no-op is
// enough here too (jsdom reports every box as zero-sized regardless, so
// the drum draws at its own minimum width).
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

function minute(n: number): string {
  return new Date(Date.UTC(2026, 7, 24, 13, n, 0)).toISOString()
}

// #634 round-13 verdict: the drum draws one mirrored stroke per minute
// -- an outer half for every event, an inner half for its refused
// share -- superseding the per-action horizon lanes this component used
// to draw. Pinned here so a future edit cannot silently reintroduce a
// per-series lane without the test noticing the stroke count is wrong.
describe('MetricsSeismograph', () => {
  it('says the drum has not started yet when the hour is empty', () => {
    const hour = buildHour([], [])
    render(MetricsSeismograph, { hour, cursor: -1, onselect: () => {} })
    expect(screen.getByText(/drum starts as soon as events arrive/)).toBeTruthy()
  })

  it('draws one mirrored outer/inner stroke pair per axis minute', () => {
    const hour = buildHour(
      [
        { time: minute(0), byAction: { accept: 400, drop: 9 } },
        { time: minute(1), byAction: { accept: 410, drop: 88, reject: 2 } },
        { time: minute(2), byAction: { accept: 421, drop: 12 } },
      ],
      [],
    )
    const { container } = render(MetricsSeismograph, { hour, cursor: -1, onselect: () => {} })
    expect(container.querySelectorAll('.stroke.outer').length).toBe(hour.axis.length)
    expect(container.querySelectorAll('.stroke.inner').length).toBe(hour.axis.length)
  })

  // #644: the ratified drum (round 13, and every round 20-29 mockup of
  // it) carries no per-flag-type panel -- flag detail lives only in the
  // register's flag columns and the table's flag-episodes column. This
  // file used to keep a FLAG EPISODES row per detector type left over
  // from the pre-#644 build; pinned here so it cannot silently return.
  it('draws no per-flag-type rows even when flag episodes were raised', () => {
    const hour = buildHour(
      [{ time: minute(0), byAction: { accept: 400, drop: 9 } }],
      [{ time: minute(0), byType: { port_scan: 2, new_device: 1 } }],
    )
    const { container } = render(MetricsSeismograph, { hour, cursor: -1, onselect: () => {} })
    expect(container.querySelector('.f-name')).toBeNull()
    expect(container.querySelector('.tick')).toBeNull()
    expect(screen.queryByText('FLAG EPISODES')).toBeNull()
  })

  it("does not grow the drum's height with the number of flag types", () => {
    const noFlags = buildHour([{ time: minute(0), byAction: { accept: 400 } }], [])
    const withFlags = buildHour(
      [{ time: minute(0), byAction: { accept: 400 } }],
      [{ time: minute(0), byType: { port_scan: 2 } }],
    )
    expect(withFlags.flags.length).toBeGreaterThan(0)
    const { container: a } = render(MetricsSeismograph, { hour: noFlags, cursor: -1, onselect: () => {} })
    const { container: b } = render(MetricsSeismograph, { hour: withFlags, cursor: -1, onselect: () => {} })
    expect(a.querySelector('svg')?.getAttribute('height')).toBe(b.querySelector('svg')?.getAttribute('height'))
  })

  // #1192: the record's gutter is this view's axis and its legend --
  // name, now-value and declared scale per series -- which is why it
  // carries no numbered axis and no colour key. The drum had been
  // drawing the gutter empty.
  it('prints each series name, its now-value and its declared scale in the gutter', () => {
    const hour = buildHour(
      [
        { time: minute(0), byAction: { accept: 400, drop: 9 } },
        { time: minute(1), byAction: { accept: 90, drop: 8, reject: 2 } },
      ],
      [],
    )
    const { container } = render(MetricsSeismograph, { hour, cursor: -1, onselect: () => {} })
    const names = [...container.querySelectorAll('.g-name')].map((e) => e.textContent)
    expect(names).toEqual(['TRAFFIC', 'REFUSED'])
    const now = [...container.querySelectorAll('.g-now')].map((e) => e.textContent)
    expect(now).toEqual(['100/min', '10/min'])
    // One shared ceiling, declared on both rows: refused is a subset of
    // the minute's total, so the inner half is drawn against the total's
    // scale (the hour peaked at 409) and never one of its own.
    const scales = [...container.querySelectorAll('.g-scale')].map((e) => e.textContent)
    expect(scales).toEqual(['scale 409/min', 'scale 409/min'])
  })

  // #1192, second half: minutes that ended before this process started
  // counting are blank paper, not the stub stroke MIN_HALF gives a
  // genuine zero -- the same distinction the table's em dashes draw
  // (#1169) -- and the note says why the paper is empty there.
  it('leaves the minutes before counting began blank, with the note anchored at the first counted one', () => {
    const hour = buildHour(
      [
        { time: minute(0), byAction: {} },
        { time: minute(1), byAction: {} },
        { time: minute(2), byAction: { accept: 400 } },
        { time: minute(3), byAction: { accept: 410 } },
      ],
      [],
    )
    const { container } = render(MetricsSeismograph, {
      hour,
      cursor: -1,
      onselect: () => {},
      liveSince: minute(2),
    })
    expect(container.querySelectorAll('.stroke.outer').length).toBe(2)
    expect(container.querySelector('.note')?.textContent).toBe(
      `counting since ${formatHM(minute(2))} — nothing before`,
    )
  })

  it('draws every minute and no note when the whole hour was counted', () => {
    const hour = buildHour(
      [
        { time: minute(0), byAction: {} },
        { time: minute(1), byAction: { accept: 400 } },
      ],
      [],
    )
    const { container } = render(MetricsSeismograph, {
      hour,
      cursor: -1,
      onselect: () => {},
      liveSince: minute(0),
    })
    expect(container.querySelectorAll('.stroke.outer').length).toBe(2)
    expect(container.querySelector('.note')).toBeNull()
  })

  it('draws the cursor only once a minute is selected', () => {
    const hour = buildHour(
      [
        { time: minute(0), byAction: { accept: 400 } },
        { time: minute(1), byAction: { accept: 410 } },
      ],
      [],
    )
    const { container: noCursor } = render(MetricsSeismograph, { hour, cursor: -1, onselect: () => {} })
    expect(noCursor.querySelector('.cursor')).toBeNull()

    const { container: withCursor } = render(MetricsSeismograph, { hour, cursor: 1, onselect: () => {} })
    expect(withCursor.querySelector('.cursor')).not.toBeNull()
    expect(withCursor.querySelector('.time.cursor-label')?.textContent).toBe(formatHM(minute(1)))
  })
})

// #1718: the foot's two labels -- "counting since HH:MM — nothing before"
// and "the brink" -- printed over each other when counting began close to
// the brink. jsdom has no text layout, so each label is a box whose width
// is characters times a cautious advance for a mono face at 11px, the
// most a theme may lift this 9.5px step to (the widest common face takes 0.602em, so a pass here means a browser passes
// too) and whose height is one line. Positions are not pinned: a label may
// move to its own line; the boxes only must not meet.
describe('MetricsSeismograph foot labels (#1718)', () => {
  const MONO_ADVANCE = 6.65
  const LINE_H = 12

  type Box = { left: number; right: number; top: number; bottom: number }

  function boxOf(el: Element): Box {
    const w = (el.textContent ?? '').length * MONO_ADVANCE
    const x = Number(el.getAttribute('x'))
    const y = Number(el.getAttribute('y'))
    const anchor = el.getAttribute('text-anchor') ?? 'start'
    const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x
    return { left, right: left + w, top: y - LINE_H, bottom: y + 3 }
  }

  const meet = (a: Box, b: Box) =>
    a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom

  // The drum measures its box once at mount from clientWidth; jsdom reports
  // zero, so a wide drum is simulated by answering for it.
  function withDrumWidth(px: number, run: () => void) {
    const saved = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => px })
    try {
      run()
    } finally {
      if (saved) Object.defineProperty(HTMLElement.prototype, 'clientWidth', saved)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
    }
  }

  function check(minutesBefore: number) {
    const minutes = Array.from({ length: 60 }, (_, m) => m)
    const hour = buildHour(
      minutes.map((m) => ({ time: minute(m), byAction: { accept: 400 } })),
      [],
    )
    const { container, unmount } = render(MetricsSeismograph, {
      hour,
      cursor: -1,
      onselect: () => {},
      liveSince: minute(59 - minutesBefore),
    })
    const svgWidth = Number(container.querySelector('svg')?.getAttribute('width'))
    const brink = Array.from(container.querySelectorAll('text.time')).find((t) => t.textContent === 'the brink')
    const note = container.querySelector('.note')
    expect(brink).toBeTruthy()
    // 59 minutes before the brink is the hour's oldest minute: nothing is
    // before it, so there is nothing to note.
    if (minutesBefore < 59) expect(note?.textContent).toBe(`counting since ${formatHM(minute(59 - minutesBefore))} — nothing before`)
    const oldest = Array.from(container.querySelectorAll('text.time')).find((t) => t.textContent === formatHM(minute(0)))
    expect(oldest).toBeTruthy()
    const boxes = [brink!, oldest!, ...(note ? [note] : [])].map(boxOf)
    for (const b of boxes) {
      expect(b.left).toBeGreaterThanOrEqual(0)
      expect(b.right).toBeLessThanOrEqual(svgWidth)
    }
    if (note) {
      expect(meet(boxes[0], boxes[2])).toBe(false)
      expect(meet(boxes[1], boxes[2])).toBe(false)
    }
    unmount()
  }

  it.each([0, 1, 2, 5, 15, 30, 57, 58, 59])('keeps both labels apart and on the drawing, counting from %i min before the brink', (m) => {
    check(m)
  })

  it.each([0, 1, 2, 5, 15, 30, 57, 58, 59])('does the same in a wide drum, counting from %i min before the brink', (m) => {
    withDrumWidth(1440, () => check(m))
  })
})
