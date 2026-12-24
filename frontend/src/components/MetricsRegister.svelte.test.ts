// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { buildHour, FLAG_TYPE_SHORT_LABELS } from '../lib/metricsSeries'
import MetricsRegister from './MetricsRegister.svelte'

// jsdom implements no ResizeObserver, and `bind:clientWidth` compiles to
// one -- see Metrics.svelte.test.ts's own stub for why a no-op is enough
// here too (jsdom reports every box as zero-sized regardless, so the
// register draws at its own minimum width).
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

function minute(n: number): string {
  return new Date(Date.UTC(2026, 7, 24, 13, n, 0)).toISOString()
}

// The same estimate MetricsRegister.svelte itself uses to size the
// header and the flag columns -- duplicated here (not imported) so the
// test pins the *intended relationship* between the constants rather
// than just re-running the component's own arithmetic against itself.
const FLAG_LABEL_CHAR_W = 6
const FLAG_ROTATE_RAD = (60 * Math.PI) / 180
const LONGEST_FLAG_LABEL_LEN = Math.max(...Object.values(FLAG_TYPE_SHORT_LABELS).map((s) => s.length))
const FLAG_LABEL_DROP = Math.sin(FLAG_ROTATE_RAD) * LONGEST_FLAG_LABEL_LEN * FLAG_LABEL_CHAR_W
const FLAG_LABEL_REACH = Math.cos(FLAG_ROTATE_RAD) * LONGEST_FLAG_LABEL_LEN * FLAG_LABEL_CHAR_W

// #716 reverses 778203f: the owner ruled the flag-type labels should be
// diagonal again, just placed so nothing collides. These tests pin that
// reversal so a future edit can't silently re-flatten the labels, or
// restore the rotation without also fixing the position.
describe('MetricsRegister flag-type labels', () => {
  it('rotates a fired flag-type label -60deg, anchored at its end', () => {
    const hour = buildHour(
      [{ time: minute(0), byAction: { accept: 400 } }],
      [{ time: minute(0), byType: { activity_spike: 3 } }],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const label = container.querySelector('.f-name')
    expect(label).not.toBeNull()
    expect(label?.getAttribute('text-anchor')).toBe('end')
    expect(label?.getAttribute('transform')).toMatch(/^rotate\(-60 /)
  })

  it("keeps the longest flag-type label's rotated tail clear of the brink/axis line", () => {
    const hour = buildHour(
      [{ time: minute(0), byAction: { accept: 400 } }],
      [{ time: minute(0), byType: { activity_spike: 3 } }],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const label = container.querySelector('.f-name')
    const axisLine = container.querySelector('.axis')
    const anchorY = Number(label?.getAttribute('y'))
    const axisY = Number(axisLine?.getAttribute('y1'))
    // The axis/brink line is the same y for every column (it's `HEADER`);
    // the rotated label's tail -- anchorY + the downward sweep -- must
    // stay above it, not sweep across it the way 778203f's predecessor did.
    expect(anchorY + FLAG_LABEL_DROP).toBeLessThan(axisY)
  })

  it('spaces adjacent fired flag columns wide enough that their rotated labels do not overlap', () => {
    const hour = buildHour(
      [{ time: minute(0), byAction: { accept: 400 } }],
      [{ time: minute(0), byType: { activity_spike: 3, internal_recon: 2 } }],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const labels = Array.from(container.querySelectorAll('.f-name'))
    expect(labels.length).toBe(2)
    const [x0, x1] = labels.map((l) => Number(l.getAttribute('x')))
    expect(Math.abs(x1 - x0)).toBeGreaterThan(FLAG_LABEL_REACH)
  })

  it('draws no rotated label at all when no flag type fired this hour', () => {
    const hour = buildHour([{ time: minute(0), byAction: { accept: 400 } }], [])
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    expect(container.querySelector('.f-name')).toBeNull()
  })
})

// #1155: the ×N annotations beside the ticks are 9px type on rows 8px
// apart, so a run of busy minutes printed them on top of each other.
describe('MetricsRegister episode-count annotations', () => {
  // The annotation's own line height -- MetricsRegister's TICK_N_GAP,
  // named here rather than imported so the test pins the claim (they do
  // not overlap) instead of re-running the component's arithmetic.
  const LINE_H = 11

  it('spreads the ×N figures of a run of busy minutes so none overlaps its neighbour', () => {
    const hour = buildHour(
      [0, 1, 2, 3].map((m) => ({ time: minute(m), byAction: { accept: 400 } })),
      [
        { time: minute(0), byType: { activity_spike: 6 } },
        { time: minute(1), byType: { activity_spike: 5 } },
        { time: minute(2), byType: { activity_spike: 4 } },
        { time: minute(3), byType: { activity_spike: 3 } },
      ],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const labels = Array.from(container.querySelectorAll('.tick-n'))
    // Every minute still prints its own figure: spreading them, not
    // dropping the ones that would not fit.
    expect(labels.map((l) => l.textContent)).toEqual(['×3', '×4', '×5', '×6'])
    const ys = labels.map((l) => Number(l.getAttribute('y')))
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(LINE_H)
    }
  })

  it('leaves a lone ×N on its own tick rather than nudging it', () => {
    const hour = buildHour(
      [0, 1].map((m) => ({ time: minute(m), byAction: { accept: 400 } })),
      [{ time: minute(0), byType: { activity_spike: 4 } }],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const label = container.querySelector('.tick-n')
    const tick = container.querySelector('.tick')
    expect(label?.textContent).toBe('×4')
    // The text sits on the tick's baseline offset (+3), nowhere else --
    // within the half-pixel by which snapFill (text) and snapLine (the
    // tick) differ from each other.
    expect(Math.abs(Number(label?.getAttribute('y')) - (Number(tick?.getAttribute('y1')) + 3))).toBeLessThanOrEqual(0.5)
  })

  // #1218 audit finding 9: TICK_N_GAP (11px) asks more room per label than
  // ROW_H (8px) gives per row, so a *long* busy run -- not the short
  // four-minute one above -- pushed the ladder's last figure well past
  // the row-based height a plain n*ROW_H canvas provides. Previously
  // nothing grew the paper to hold it, so the labels ran off the bottom
  // margin instead. BOTTOM is MetricsRegister's own bottom-margin
  // constant, pinned here the same way LINE_H above pins TICK_N_GAP.
  const BOTTOM = 26

  it('grows the paper to keep every ×N figure on it, through a long busy run', () => {
    const minutes = Array.from({ length: 40 }, (_, m) => m)
    const hour = buildHour(
      minutes.map((m) => ({ time: minute(m), byAction: { accept: 400 } })),
      minutes.map((m) => ({ time: minute(m), byType: { activity_spike: 2 + (m % 5) } })),
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const svgHeight = Number(container.querySelector('svg')?.getAttribute('height'))
    const labels = Array.from(container.querySelectorAll('.tick-n'))
    // Every minute still gets its figure, and none of them overlaps its
    // neighbour -- growing the paper is not a licence to reopen #1155's
    // smudge, only to stop it running off the edge.
    expect(labels.length).toBe(40)
    const ys = labels.map((l) => Number(l.getAttribute('y')))
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(LINE_H)
    }
    for (const y of ys) {
      expect(y).toBeLessThanOrEqual(svgHeight - BOTTOM + 3)
      expect(y).toBeGreaterThan(0)
    }
    // The paper actually grew past what a plain 40-row canvas would be --
    // this is the defect itself, not an implementation detail: a fixed
    // canvas is exactly what let the labels run off it before. HEADER
    // mirrors the component's own Math.max(118, ...) -- see its comment
    // above FLAG_LABEL_DROP for why the flag-label sweep can ask for
    // more than the 118px floor.
    const HEADER = Math.max(118, Math.ceil(34 + FLAG_LABEL_DROP + 8))
    const rowBasedHeight = HEADER + 40 * 8 + BOTTOM
    expect(svgHeight).toBeGreaterThan(rowBasedHeight)
  })
})

// #1717: the group heading starts at flagsX0 and has only the flag
// columns' own width (plus the right margin) to run in, so a heading wider
// than that was cut off at the drawing's edge ("FLAG EPISOD"). jsdom has no
// text layout, so the heading's width is estimated, deliberately on the
// wide side: bold capitals at 0.75em (wider than any common sans
// face's average capital) plus the 0.16em letter-spacing the style adds
// after every character. Sized at 11px, not this step's own 9px, because
// a theme may lift its smallest words that far. A pass here means a
// browser's heading fits too.
describe('MetricsRegister FLAG EPISODES heading (#1717)', () => {
  const GROUP_FONT_PX = 11
  const GROUP_CAP_EM = 0.75
  const GROUP_TRACKING_EM = 0.16
  const headingWidth = (text: string) => text.length * GROUP_FONT_PX * (GROUP_CAP_EM + GROUP_TRACKING_EM)

  const FLAG_TYPES = Object.keys(FLAG_TYPE_SHORT_LABELS)

  function heading(flagColumns: number) {
    const byType = Object.fromEntries(FLAG_TYPES.slice(0, flagColumns).map((t) => [t, 2]))
    const hour = buildHour(
      [{ time: minute(0), byAction: { accept: 400 } }],
      flagColumns === 0 ? [] : [{ time: minute(0), byType }],
    )
    const { container } = render(MetricsRegister, { hour, cursor: -1, onselect: () => {} })
    const text = Array.from(container.querySelectorAll('text.group')).find((t) => t.textContent === 'FLAG EPISODES')
    return { text, svgWidth: Number(container.querySelector('svg')?.getAttribute('width')) }
  }

  it.each([1, 2, 3, 6])('ends inside the drawing with %i flag column(s), words intact', (cols) => {
    const { text, svgWidth } = heading(cols)
    expect(text).toBeTruthy()
    const x0 = Number(text?.getAttribute('x'))
    expect(x0 + headingWidth('FLAG EPISODES')).toBeLessThanOrEqual(svgWidth)
  })

  it('draws no heading at all when no flag column is drawn', () => {
    expect(heading(0).text).toBeUndefined()
  })
})
