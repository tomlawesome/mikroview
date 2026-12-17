// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 (one duration parser, one time formatter, one age ladder): the
// new behaviour of lib/format.ts. Written from the issue and the builder
// contract, before the code.

import { describe, expect, it } from 'vitest'
import { parseGoDurationSeconds, wholeDaysSince } from './format'

const DAY = 86_400_000
const now = Date.parse('2026-03-10T12:00:00Z')

describe('parseGoDurationSeconds, one unit at a time', () => {
  it.each([
    ['1h', 3600],
    ['2h', 7200],
    ['1m', 60],
    ['45m', 2700],
    ['1s', 1],
    ['30s', 30],
    ['500ms', 0.5],
    ['1500ms', 1.5],
    ['250µs', 0.00025],
    ['250us', 0.00025],
    ['100ns', 0.0000001],
    ['1500000ns', 0.0015],
  ])('reads %s as %s seconds', (text, seconds) => {
    expect(parseGoDurationSeconds(text)).toBeCloseTo(seconds, 9)
  })
})

describe('parseGoDurationSeconds, the forms Go prints', () => {
  it.each([
    ['1h30m0s', 5400],
    ['1h0m0s', 3600],
    ['1m30.5s', 90.5],
    ['1.5s', 1.5],
    ['2m0.5s', 120.5],
    ['5m0s', 300],
    ['1m0s', 60],
    ['0s', 0],
    ['1s500µs', 1.0005],
  ])('reads %s as %s seconds', (text, seconds) => {
    expect(parseGoDurationSeconds(text)).toBeCloseTo(seconds, 9)
  })

  it('does not read ms as m then s', () => {
    // 1m + 1s would be 61; 5ms is 0.005.
    expect(parseGoDurationSeconds('5ms')).toBeCloseTo(0.005, 9)
    expect(parseGoDurationSeconds('500ms')).toBeCloseTo(0.5, 9)
    expect(parseGoDurationSeconds('1m500ms')).toBeCloseTo(60.5, 9)
  })

  it('gives 0 for text that is not a duration', () => {
    expect(parseGoDurationSeconds('')).toBe(0)
    expect(parseGoDurationSeconds('soon')).toBe(0)
  })
})

describe('wholeDaysSince', () => {
  it('is the floor of the whole days between the date and the clock it is given', () => {
    expect(wholeDaysSince(new Date(now).toISOString(), now)).toBe(0)
    expect(wholeDaysSince(new Date(now - (DAY - 1)).toISOString(), now)).toBe(0)
    expect(wholeDaysSince(new Date(now - DAY).toISOString(), now)).toBe(1)
    expect(wholeDaysSince(new Date(now - 2.5 * DAY).toISOString(), now)).toBe(2)
    expect(wholeDaysSince(new Date(now - 412 * DAY).toISOString(), now)).toBe(412)
  })

  it('takes the clock as an argument rather than reading Date.now()', () => {
    const iso = '2026-03-01T00:00:00Z'
    expect(wholeDaysSince(iso, Date.parse('2026-03-04T00:00:00Z'))).toBe(3)
    expect(wholeDaysSince(iso, Date.parse('2026-03-11T00:00:00Z'))).toBe(10)
  })

  it('gives 0, not NaN, for a date that does not parse', () => {
    for (const bad of ['', 'junk', '2026-13-45']) {
      const days = wholeDaysSince(bad, now)
      expect(Number.isNaN(days)).toBe(false)
      expect(days === 0).toBe(true)
    }
  })

  it('gives 0 for a date in the future', () => {
    expect(wholeDaysSince(new Date(now + 1000).toISOString(), now) === 0).toBe(true)
    expect(wholeDaysSince(new Date(now + 5 * DAY).toISOString(), now) === 0).toBe(true)
  })
})
