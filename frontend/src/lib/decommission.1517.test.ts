// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517: decommission.ts stops dividing nanoseconds by hand. Two parts:
// a source check that the hand-written hour-in-nanoseconds literal is
// gone, and a table of what the functions that used it answer today, so
// the change to the shared parser cannot move an answer.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hoursOfWindow, receiptSentence, retiredNote, retiresAt } from './decommission'
import type { DecommissionReceipt, DecommissionWatch } from './types'

describe('decommission.ts source', () => {
  it('has no hour-in-nanoseconds literal', () => {
    const text = readFileSync(resolve(process.cwd(), 'src/lib/decommission.ts'), 'utf8')
    expect(text).not.toMatch(/3_?600_?000_?000_?000/)
  })
})

const H_NS = 3_600_000_000_000

const watch = (cleanWindow: number): DecommissionWatch =>
  ({
    id: 'w1',
    cidr: '198.51.100.0/24',
    device: 'rb5009',
    interface: 'garage',
    name: 'Garage',
    createdAt: '2026-08-31T22:07:00Z',
    retiredAt: '2026-09-01T04:07:00Z',
    cleanWindow,
    state: 'holding',
  }) as DecommissionWatch

// The window as the wire carries it (nanoseconds), through every
// function that reads it. `later` is long past the end of every window
// here, so hoursOfWindow shows the window itself, capped.
describe('what the nanosecond window reads as today', () => {
  const later = Date.parse('2026-09-05T00:00:00Z')

  it.each([
    [0, '0 h of 0 h', 0, '22:07'],
    [1, '0 h of 0 h', 0, '22:07'],
    [H_NS - 1, '0 h of 0 h', 0, '23:07'],
    [H_NS, '1 h of 1 h', 1, '23:07'],
    [H_NS + 1, '1 h of 1 h', 1, '23:07'],
    [90 * 60e9, '1 h of 1 h', 1, '23:37'],
    [6 * H_NS, '6 h of 6 h', 6, '04:07'],
    [24 * H_NS, '24 h of 24 h', 24, '22:07'],
    [36 * H_NS, '36 h of 36 h', 36, '10:07'],
    [100 * H_NS, '97 h of 100 h', 100, '02:07'],
  ])('a window of %d ns', (ns, quiet, hours, retires) => {
    const w = watch(ns)
    expect(hoursOfWindow(w, later)).toBe(quiet)
    expect(retiredNote(w)).toBe(
      `Garage · 198.51.100.0/24 retired at 04:07 — quiet for ${hours} h — the ghost has left the map and the watch is closed`,
    )
    expect(retiresAt(w)).toBe(retires)
  })

  it('counts whole quiet hours against a six-hour window, rounding down', () => {
    const from = Date.parse('2026-08-31T22:07:00Z')
    const w = watch(6 * H_NS)
    expect(hoursOfWindow(w, from)).toBe('0 h of 6 h')
    expect(hoursOfWindow(w, from + 3_599_999)).toBe('0 h of 6 h')
    expect(hoursOfWindow(w, from + 3_600_000)).toBe('1 h of 6 h')
    expect(hoursOfWindow(w, from + 5 * 3_600_000 + 1)).toBe('5 h of 6 h')
    expect(hoursOfWindow(w, from + 7 * 3_600_000)).toBe('6 h of 6 h')
    expect(hoursOfWindow(w, from - 3_600_000)).toBe('0 h of 6 h')
  })
})

// The replay span in the receipt's first words: the other place this
// file turns a time span into hours or minutes by hand.
describe('the receipt’s span words today', () => {
  const start = Date.parse('2026-08-30T22:07:00Z')
  const sentence = (ms: number) =>
    receiptSentence({
      emissionCount: 3,
      start: new Date(start).toISOString(),
      end: new Date(start + ms).toISOString(),
      duration: '',
      eventCount: 1,
      truncated: false,
    } as DecommissionReceipt)

  it.each([
    [0, 'in the ring so far'],
    [-1, 'in the ring so far'],
    [1, 'in the last 1 min'],
    [29_999, 'in the last 1 min'],
    [30_000, 'in the last 1 min'],
    [59 * 60_000, 'in the last 59 min'],
    [3_599_999, 'in the last 60 min'],
    [3_600_000, 'in the last 1 h'],
    [7_199_999, 'in the last 1 h'],
    [7_200_000, 'in the last 2 h'],
    [86_400_000, 'in the last 24 h'],
  ])('a span of %d ms', (ms, words) => {
    expect(sentence(ms)).toBe(`${words} a watch here would have caught 3 lines`)
  })
})
