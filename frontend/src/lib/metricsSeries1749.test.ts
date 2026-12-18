// SPDX-License-Identifier: AGPL-3.0-only
//
// #1749 (Glass Metrics to match the round 76 drawing), the ruling's "the per-minute totals and the peak become pure
// functions in lib/metricsSeries.ts, used by both drawings". Written from the issue and its ruling alone.
// Names taken as given (the builder provides them):
//   perMinuteTotals(hour: MetricsHour): { traffic: number[]; refused: number[] }
//     one value per axis minute, oldest first. traffic is every event of the minute (all seven actions: the figure the
//     page already calls "traffic", a minute's rate); refused is the drop and reject part of it.
//   peakOf(values: number[]): { index: number; value: number } | null
//     the highest minute (the earliest, on a tie); null for no minutes or a peak of zero (nothing to mark).

import { describe, expect, it } from 'vitest'
import { buildHour, peakOf, perMinuteTotals } from './metricsSeries'
import type { TimeBucket } from './types'

const minute = (n: number) => new Date(Date.UTC(2026, 7, 24, 13, n, 0)).toISOString()
const bucket = (n: number, byAction: TimeBucket['byAction']): TimeBucket => ({ time: minute(n), byAction })

describe('perMinuteTotals (#1749)', () => {
  it('adds every action of a minute into traffic and the drop and reject part into refused', () => {
    const hour = buildHour(
      [
        bucket(0, { accept: 10, log: 1, marked: 2, natted: 3, unknown: 4, drop: 5, reject: 6 }),
        bucket(1, { accept: 7 }),
        bucket(2, { drop: 3, reject: 1 }),
      ],
      [],
    )
    const t = perMinuteTotals(hour)
    expect(t.traffic).toEqual([31, 7, 4])
    expect(t.refused).toEqual([11, 0, 4])
  })

  it('has one value per axis minute, even for minutes only the flags payload knows', () => {
    const hour = buildHour([bucket(1, { accept: 5 })], [{ time: minute(3), byType: { port_scan: 1 } }])
    const t = perMinuteTotals(hour)
    expect(hour.axis).toHaveLength(2)
    expect(t.traffic).toEqual([5, 0])
    expect(t.refused).toEqual([0, 0])
  })

  it('is empty before any data, and never refuses more than it counts', () => {
    expect(perMinuteTotals(buildHour([], []))).toEqual({ traffic: [], refused: [] })
    const hour = buildHour([bucket(0, { accept: 2, drop: 9 }), bucket(1, { reject: 4 })], [])
    const t = perMinuteTotals(hour)
    t.refused.forEach((r, i) => expect(r).toBeLessThanOrEqual(t.traffic[i]))
  })

  it("agrees with the hour's own series: the last minute is the brink's traffic and refused 'now'", () => {
    const hour = buildHour([bucket(0, { accept: 400, drop: 9 }), bucket(1, { accept: 401, drop: 10, reject: 2 })], [])
    const t = perMinuteTotals(hour)
    expect(t.traffic.at(-1)).toBe(hour.traffic.reduce((a, s) => a + s.now, 0))
    expect(t.refused.at(-1)).toBe(hour.traffic.filter((s) => s.ink === 'refused').reduce((a, s) => a + s.now, 0))
    expect(t.traffic.reduce((a, b) => a + b, 0)).toBe(hour.eventsInHour)
  })
})

describe('peakOf (#1749)', () => {
  it('finds the highest minute and its index', () => {
    expect(peakOf([3, 9, 4, 1])).toEqual({ index: 1, value: 9 })
  })
  it('takes the earliest minute on a tie', () => {
    expect(peakOf([2, 8, 8, 1])).toEqual({ index: 1, value: 8 })
  })
  it('marks nothing for no minutes or a flat zero hour', () => {
    expect(peakOf([])).toBeNull()
    expect(peakOf([0, 0, 0])).toBeNull()
  })
  it('works on a single minute', () => {
    expect(peakOf([5])).toEqual({ index: 0, value: 5 })
  })
})
