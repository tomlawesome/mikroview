// SPDX-License-Identifier: AGPL-3.0-only
//
// Review finding on #1512 (history bounds), B: lib/history.ts keeps no
// day or byte minimum of its own. The lower day bound is passed to the
// helpers as `minDays`, immediately before `maxDays`:
//
//   dayX(days, minDays, maxDays)
//   daysAtX(x, minDays, maxDays)
//   stepDays(days, direction, minDays, maxDays)
//   pageStepDays(days, direction, minDays, maxDays)
//
// proposeDays and proposeCap read s.minDays and s.minBytes.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dayX, daysAtX, pageStepDays, proposeCap, proposeDays, stepDays } from './history'
import { TRACK_X0, TRACK_X1 } from './memory'
import type { HistorySettings } from './types'

const MIB = 1024 * 1024
const GIB = 1024 * MIB

function settings(overrides: Partial<HistorySettings> = {}): HistorySettings {
  return {
    keyed: true,
    enabled: true,
    days: 30,
    maxBytes: GIB,
    held: { days: 27, oldest: '2026-08-07', newest: '2026-09-02', bytes: 812 * MIB },
    capped: false,
    bytesPerDay: 30 * MIB,
    minDays: 3,
    maxDays: 365,
    minBytes: 64 * MIB,
    ...overrides,
  } as HistorySettings
}

describe('the lower day bound is the served one', () => {
  it('declares no DAYS_MIN of its own', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/history.ts'), 'utf8')
    expect(src).not.toMatch(/\bDAYS_MIN\s*=/)
  })

  it('reads the left-hand end of the track as the served minimum', () => {
    expect(daysAtX(TRACK_X0, 3, 365)).toBe(3)
    expect(daysAtX(TRACK_X0 - 40, 3, 365)).toBe(3)
    expect(daysAtX(TRACK_X1, 3, 365)).toBe(365)
  })

  it('does not let the keys step below the served minimum', () => {
    expect(stepDays(3, -1, 3, 365)).toBe(3)
    expect(stepDays(4, -1, 3, 365)).toBe(3)
    expect(stepDays(3, 1, 3, 365)).toBe(4)
    expect(pageStepDays(3, -1, 3, 365)).toBe(3)
    expect(pageStepDays(4, -1, 3, 365)).toBe(3)
    expect(pageStepDays(3, 1, 3, 365)).toBe(6)
  })

  it('draws a figure below the served minimum where the minimum is', () => {
    expect(dayX(1, 3, 365)).toBeCloseTo(dayX(3, 3, 365), 9)
    expect(dayX(365, 3, 365)).toBeCloseTo(TRACK_X1, 9)
  })

  it('places and reads back the same day across the served range', () => {
    for (const d of [3, 4, 30, 200, 365]) {
      expect(daysAtX(dayX(d, 3, 365), 3, 365)).toBe(d)
    }
  })

  it('proposes the served minimum, not 1, for a figure below it', () => {
    expect(proposeDays(settings(), 1)?.days).toBe(3)
    expect(proposeDays(settings(), 2)?.days).toBe(3)
  })

  it('proposes nothing when the figure below the minimum is the one in force', () => {
    expect(proposeDays(settings({ days: 3 }), 1)).toBeNull()
  })
})

describe('the lower byte bound is the served one', () => {
  it('proposes no cap below the served minimum', () => {
    const p = proposeCap(settings(), 32 * MIB)
    // Refusing and raising to the minimum are both honest; proposing less is not.
    if (p !== null) expect(p.maxBytes).toBeGreaterThanOrEqual(64 * MIB)
  })

  it('still proposes the served minimum itself', () => {
    expect(proposeCap(settings(), 64 * MIB)?.maxBytes).toBe(64 * MIB)
  })
})
