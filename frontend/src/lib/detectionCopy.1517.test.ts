// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517: windowSeconds keeps its signature and its fallback, but reads
// what parseGoDurationSeconds reads (a 500ms window is 0.5, not the
// caller's 60).

import { describe, expect, it } from 'vitest'
import { windowSeconds } from './detectionCopy'

describe('windowSeconds reads what parseGoDurationSeconds reads', () => {
  it('reads a millisecond window as a fraction of a second', () => {
    expect(windowSeconds('500ms', 60)).toBe(0.5)
  })

  it('keeps the fraction of a compound duration', () => {
    expect(windowSeconds('1m30.5s', 60)).toBe(90.5)
  })
})

describe('windowSeconds on whole-second inputs, as before', () => {
  it.each([
    ['300s', 300],
    ['5m0s', 300],
    ['1h0m0s', 3600],
    ['60s', 60],
    ['1m30s', 90],
    ['2h', 7200],
    ['45m', 2700],
  ])('reads %s as %s', (text, seconds) => {
    expect(windowSeconds(text, 7)).toBe(seconds)
  })
})

describe('windowSeconds falls back to the caller’s number', () => {
  it.each([
    ['empty text', ''],
    ['no text', undefined],
    ['unparseable text', 'junk'],
    ['text with no unit', 'abc'],
    ['a zero duration', '0s'],
    ['a zero duration with no unit', '0'],
  ])('for %s', (_label, text) => {
    expect(windowSeconds(text, 60)).toBe(60)
    expect(windowSeconds(text, 45)).toBe(45)
  })
})
