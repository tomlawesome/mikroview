// SPDX-License-Identifier: AGPL-3.0-only
//
// #1594 / #1585, round 17's AV (the bar), owner verdict 55a: the enrol
// timer runs 0 to 3:00 from the certificate fetch, travels blue -> amber
// -> orange, never reaches the alarm red, stops and turns green when the
// enrol line lands, and past 3:00 stays full while the time keeps
// counting. The timing and the colour are pure functions of the two
// server timestamps and the clock; the component only draws them.
//
// Contract pinned here (names are new, in lib/wizardRun.ts):
//   ENROL_USUAL_SECONDS = 180                  -- the one figure
//   formatElapsed(seconds): 'm:ss'
//   enrolTimer(certAt, enrolAt, nowMs): { state, elapsed, fraction, label }
//     state 'idle' (no certificate yet), 'run', 'landed', 'over'
//   enrolTimerInk(fraction, state): a CSS colour built from the --log,
//     --now, --warn tokens, or var(--accept) once landed.

import { describe, expect, it } from 'vitest'
import { ENROL_USUAL_SECONDS, enrolTimer, enrolTimerInk, formatElapsed } from './wizardRun'

const CERT = '2026-09-27T14:02:58Z'
const at = (s: number) => Date.parse(CERT) + s * 1000

describe('the one figure', () => {
  it('is three minutes', () => {
    expect(ENROL_USUAL_SECONDS).toBe(180)
  })
})

describe('formatElapsed', () => {
  it('writes minutes and two-digit seconds', () => {
    expect(formatElapsed(0)).toBe('0:00')
    expect(formatElapsed(42)).toBe('0:42')
    expect(formatElapsed(59)).toBe('0:59')
    expect(formatElapsed(60)).toBe('1:00')
    expect(formatElapsed(95)).toBe('1:35')
    expect(formatElapsed(260)).toBe('4:20')
    expect(formatElapsed(600)).toBe('10:00')
  })
})

describe('enrolTimer', () => {
  it('is idle until the certificate has been fetched', () => {
    const t = enrolTimer('', '', at(500))
    expect(t.state).toBe('idle')
    expect(t.elapsed).toBe(0)
    expect(t.fraction).toBe(0)
    expect(t.label).toBe('0:00')
  })

  it('runs from the certificate fetch, not from Copy', () => {
    expect(enrolTimer(CERT, '', at(0))).toMatchObject({ state: 'run', elapsed: 0, fraction: 0, label: '0:00' })
    expect(enrolTimer(CERT, '', at(20))).toMatchObject({ state: 'run', elapsed: 20, label: '0:20' })
    const mid = enrolTimer(CERT, '', at(95))
    expect(mid).toMatchObject({ state: 'run', elapsed: 95, label: '1:35' })
    expect(mid.fraction).toBeCloseTo(95 / 180, 5)
  })

  it('counts whole seconds', () => {
    expect(enrolTimer(CERT, '', at(20.9))).toMatchObject({ elapsed: 20, label: '0:20' })
  })

  it('is full, and still running, at exactly three minutes', () => {
    expect(enrolTimer(CERT, '', at(180))).toMatchObject({ state: 'run', fraction: 1, label: '3:00' })
  })

  it('past three minutes stays full while the time keeps counting', () => {
    expect(enrolTimer(CERT, '', at(181))).toMatchObject({ state: 'over', fraction: 1, label: '3:01' })
    expect(enrolTimer(CERT, '', at(260))).toMatchObject({ state: 'over', elapsed: 260, fraction: 1, label: '4:20' })
  })

  it('stops where it is when the enrol line lands, whatever the clock says later', () => {
    const enrol = '2026-09-27T14:03:40Z' // 42 s after the certificate
    for (const now of [at(42), at(100), at(900)]) {
      const t = enrolTimer(CERT, enrol, now)
      expect(t).toMatchObject({ state: 'landed', elapsed: 42, label: '0:42' })
      expect(t.fraction).toBeCloseTo(42 / 180, 5)
    }
  })

  it('a late enrol line is still landed, not over', () => {
    const t = enrolTimer(CERT, '2026-09-27T14:07:18Z', at(900)) // 260 s
    expect(t).toMatchObject({ state: 'landed', elapsed: 260, fraction: 1, label: '4:20' })
  })

  it('never runs backwards when clocks disagree', () => {
    expect(enrolTimer(CERT, '', at(-5))).toMatchObject({ state: 'run', elapsed: 0, label: '0:00' })
    expect(enrolTimer(CERT, '2026-09-27T14:02:50Z', at(30))).toMatchObject({ state: 'landed', elapsed: 0, label: '0:00' })
  })
})

describe('enrolTimerInk', () => {
  it('starts blue (--log), passes amber (--now) at the middle, ends orange (--warn)', () => {
    expect(enrolTimerInk(0, 'run')).toBe('color-mix(in oklab, var(--now) 0%, var(--log))')
    expect(enrolTimerInk(0.25, 'run')).toBe('color-mix(in oklab, var(--now) 50%, var(--log))')
    expect(enrolTimerInk(0.5, 'run')).toBe('color-mix(in oklab, var(--warn) 0%, var(--now))')
    expect(enrolTimerInk(0.75, 'run')).toBe('color-mix(in oklab, var(--warn) 50%, var(--now))')
    expect(enrolTimerInk(1, 'run')).toBe('color-mix(in oklab, var(--warn) 100%, var(--now))')
  })

  it('three bands read differently at the start, the middle and the end', () => {
    const inks = new Set([0, 0.5, 1].map((f) => enrolTimerInk(f, 'run')))
    expect(inks.size).toBe(3)
  })

  it('past three minutes it stays at the orange end, never the alarm red', () => {
    expect(enrolTimerInk(1, 'over')).toBe(enrolTimerInk(1, 'run'))
    for (const f of [0, 0.3, 0.7, 1]) expect(enrolTimerInk(f, 'run')).not.toMatch(/--(bad|alarm|err|danger|red)/)
  })

  it('turns green when the enrol line has landed, at any fraction', () => {
    for (const f of [0, 0.23, 0.9, 1]) expect(enrolTimerInk(f, 'landed')).toBe('var(--accept)')
  })
})
