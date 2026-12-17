// SPDX-License-Identifier: AGPL-3.0-only
//
// The slider's day range comes from the server (#1512): GET
// /api/settings/history carries minDays, maxDays and minBytes, as the
// memory group's carries min and max, and lib/history.ts keeps no copy
// of the cap. The helpers take the served maximum as a trailing
// `maxDays` argument.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dayX, daysAtX, pageStepDays, stepDays } from './history'
import { TRACK_X0, TRACK_X1 } from './memory'

describe('the day range is the served one', () => {
  it('has no cap literal of its own', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/history.ts'), 'utf8')
    expect(src).not.toMatch(/DAYS_MAX\s*=\s*365/)
  })

  it('puts the served maximum at the right-hand end of the track', () => {
    expect(dayX(200, 1, 200)).toBeCloseTo(TRACK_X1, 9)
    expect(dayX(1, 1, 200)).toBe(TRACK_X0)
  })

  it('reads the right-hand end of the track back as the served maximum', () => {
    expect(daysAtX(TRACK_X1, 1, 200)).toBe(200)
    expect(daysAtX(TRACK_X1 + 40, 1, 200)).toBe(200)
    expect(daysAtX(TRACK_X0, 1, 200)).toBe(1)
  })

  it('does not let the keys step past the served maximum', () => {
    expect(stepDays(200, 1, 1, 200)).toBe(200)
    expect(stepDays(199, 1, 1, 200)).toBe(200)
    expect(pageStepDays(150, 1, 1, 200)).toBe(200)
  })

  it('lets a larger served maximum reach past 365', () => {
    expect(daysAtX(TRACK_X1, 1, 400)).toBe(400)
    expect(stepDays(365, 1, 1, 400)).toBe(366)
  })

  it('draws a stored value above the maximum at the maximum, not off the track', () => {
    expect(dayX(1000, 1, 365)).toBeCloseTo(TRACK_X1, 9)
  })
})
