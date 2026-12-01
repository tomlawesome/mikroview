// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import {
  footSpec,
  freshAnswers,
  ledgerRows,
  NO_EVIDENCE,
  railRows,
  undoOrder,
  type Evidence,
  type RunAnswers,
} from './wizardRun'

// #1608: a reopened wizard lands on Where setup stands, and the dashed
// "Rules" row (left dark) is the way back to step 4. ledgerRows marks that
// row with `tag`; nothing else changes.

function answered(over: Partial<RunAnswers> = {}): RunAnswers {
  return { ...freshAnswers(), name: 'rb5009', addr: '192.0.2.1', push: true, backup: true, ...over }
}

function ev(over: Partial<Evidence> = {}): Evidence {
  return { ...NO_EVIDENCE, ...over }
}

const ARRIVED = { cert: 'x', enrol: 'y', push: 'z', backup: 'b', from: '192.0.2.1' }
const DARK2 = [
  { lane: '', watched: false, dark: true },
  { lane: '', watched: false, dark: true },
  { lane: 'x', watched: true, dark: false },
]

describe('ledgerRows: the Rules row left dark carries tag (#1608)', () => {
  it('1. marks the left-dark rules row tag: true and leaves it otherwise as it was', () => {
    const rows = ledgerRows(answered(), ev({ ...ARRIVED, boundaries: DARK2 }))
    const r = rows.find((x) => x.t === 'Rules')!
    expect(r).toEqual({ done: false, t: 'Rules', r: 'left dark · 2 boundaries log nothing', ink: '', u: '', tag: true })
    expect(r.offer).toBeUndefined()
  })

  it('2. does so whether the rules were skipped on this walk or never reached', () => {
    for (const tuneSkipped of [true, false]) {
      const r = ledgerRows(answered({ tuneSkipped }), ev({ ...ARRIVED, boundaries: DARK2 })).find((x) => x.t === 'Rules')
      expect(r, `tuneSkipped=${tuneSkipped}`).toMatchObject({ done: false, u: '', ink: '', tag: true })
    }
  })

  it('3. has no tag once tagged rules stand, on either witness', () => {
    for (const e of [ev({ ...ARRIVED, tagged: true }), ev({ ...ARRIVED, taggedRules: 3, taggedAt: '2026-09-27T14:23:31Z' })]) {
      const rows = ledgerRows(answered(), e)
      expect(rows.find((x) => x.t === 'Rules tagged')).toMatchObject({ done: true, u: 'tune' })
      expect(rows.find((x) => x.t === 'Rules tagged')!.tag).toBeUndefined()
      expect(rows.some((x) => x.t === 'Rules')).toBe(false)
    }
  })

  it('4. has no rules row, so no tag anywhere, when the push was answered no', () => {
    const rows = ledgerRows(answered({ push: false }), ev(ARRIVED))
    expect(rows.some((x) => x.t === 'Rules' || x.t === 'Rules tagged')).toBe(false)
    expect(rows.some((x) => x.tag)).toBe(false)
  })

  it('5. gives no other row a tag, in any form of backup or known-bad addresses', () => {
    const tails = [
      { state: 'none' as const },
      { state: 'offer' as const, flaggedFrom: 'Spamhaus DROP' },
      { state: 'skipped' as const },
      { state: 'done' as const, lists: 2, rail: 'r', ledger: 'l', flaggedFrom: '' },
    ]
    const cases: [Partial<RunAnswers>, Partial<Evidence>][] = [
      [{}, {}],
      [{ backup: false }, {}],
      [{ backup: true, backupLeftOut: true }, {}],
      [{ push: false, backup: false }, {}],
    ]
    for (const [a, e] of cases) {
      for (const t of tails) {
        const rows = ledgerRows(answered(a), ev({ ...ARRIVED, boundaries: DARK2, ...e, tail: { ...NO_EVIDENCE.tail, ...t } }))
        for (const r of rows) {
          if (r.t !== 'Rules') expect(r.tag, r.t).toBeUndefined()
        }
      }
    }
  })

  it('6. leaves undoOrder alone: a tag row contributes nothing', () => {
    const rows = ledgerRows(answered(), ev({ ...ARRIVED, boundaries: DARK2 }))
    expect(rows.find((x) => x.tag)).toBeTruthy()
    expect(undoOrder(rows)).toEqual(['cert', 'logs', 'push', 'backup'])
  })
})

describe('step 4 reached from the ledger: footer and rail as on a first walk (#1608)', () => {
  it('22. footSpec at stage tune has no Back, Skip this step then Next, Next disabled until tagged', () => {
    const s = answered({ stage: 'tune' })
    const f = footSpec(s, ev(ARRIVED))
    expect(f.left).toBeNull()
    expect(f.right.map((b) => [b.label, b.action, b.disabled])).toEqual([
      ['Skip this step', 'tune-skip', false],
      ['Next', 'to-done', true],
    ])
    expect(footSpec(s, ev({ ...ARRIVED, tagged: true })).right[1].disabled).toBe(false)
  })

  it('23. railRows at stage tune: no row can be pressed, Where setup stands is locked, no tail row', () => {
    const rows = railRows(answered({ stage: 'tune' }), ev({ ...ARRIVED, tail: { ...NO_EVIDENCE.tail, state: 'offer' } }))
    expect(rows.some((r) => r.can)).toBe(false)
    expect(rows.find((r) => r.id === 'stand')!.locked).toBe(true)
    expect(rows.some((r) => r.id === 'block')).toBe(false)
  })

  it('24. railRows at stage done: rows 1 to 4 are not pressable, whether the rules read left dark or proposed', () => {
    for (const tuneSkipped of [true, false]) {
      const rows = railRows(answered({ stage: 'done', tuneSkipped }), ev(ARRIVED))
      expect(rows.slice(0, 4).map((r) => r.can)).toEqual([false, false, false, false])
      const tune = rows.find((r) => r.title === 'Tag firewall rules')!
      expect(tune.state.receipt).toBe(tuneSkipped ? 'left dark' : 'proposed from the push')
    }
  })
})
