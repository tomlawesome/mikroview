// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: the repeated clock, age-ladder and plural code merges into
// lib/format.ts. These are the direct tests of the merged primitives:
//  - formatTime / formatHM take an optional fallback for a value that does
//    not parse (none given: the text as given, as today);
//  - ageParts is the one s/m/h/d floor ladder;
//  - calendarDaysApart is the one whole-calendar-days difference;
//  - noun / counted are the one plural rule (singular at exactly 1);
//  - blocklistBuild's hmLocal is gone (callers use formatHM(x, '')).
// Written before the build: the helpers do not exist yet, so everything
// that names one fails until they do. Suite runs with TZ=UTC.

import { describe, expect, it } from 'vitest'
import * as blocklistBuild from './blocklistBuild'
import * as fmt from './format'
import { ageParts, calendarDaysApart, counted, formatHM, formatTime, noun } from './format'

describe('formatTime / formatHM with a fallback', () => {
  it('render an instant that parses exactly as before, with or without a fallback', () => {
    expect(formatTime('2026-01-01T09:05:07Z')).toBe('09:05:07')
    expect(formatHM('2026-01-01T09:05:07Z')).toBe('09:05')
    expect(formatTime('2026-01-01T09:05:07Z', '')).toBe('09:05:07')
    expect(formatHM('2026-01-01T09:05:07Z', '')).toBe('09:05')
    expect(formatHM('2026-01-01T09:05:07Z', '—')).toBe('09:05')
  })

  it('hand back the text as given for a value that does not parse, when no fallback is given', () => {
    expect(formatTime('junk')).toBe('junk')
    expect(formatHM('junk')).toBe('junk')
    expect(formatTime('')).toBe('')
    expect(formatHM('')).toBe('')
  })

  it('say nothing for a missing value when no fallback is given', () => {
    expect(formatTime(undefined)).toBe('')
    expect(formatHM(undefined)).toBe('')
  })

  it('hand back the fallback for junk, empty or missing', () => {
    expect(formatTime('junk', '')).toBe('')
    expect(formatHM('junk', '')).toBe('')
    expect(formatTime('', '—')).toBe('—')
    expect(formatHM('', '—')).toBe('—')
    expect(formatTime(undefined, '')).toBe('')
    expect(formatHM(undefined, '')).toBe('')
    expect(formatTime('junk', '—')).toBe('—')
    expect(formatHM('junk', '—')).toBe('—')
    expect(formatHM(undefined, '—')).toBe('—')
  })

  // These replace the hmLocal rows of timeLadders.1517.test.ts: hmLocal said
  // nothing for an empty, missing or unparseable instant; formatHM(x, '')
  // does the same.
  it('formatHM(x, "") is what hmLocal was', () => {
    expect(formatHM('2026-01-01T00:00:00Z', '')).toBe('00:00')
    expect(formatHM('2026-01-01T23:59:59Z', '')).toBe('23:59')
    expect(formatHM('', '')).toBe('')
    expect(formatHM(undefined, '')).toBe('')
    expect(formatHM('junk', '')).toBe('')
  })

  it('hmLocal is no longer exported from blocklistBuild', () => {
    expect('hmLocal' in blocklistBuild).toBe(false)
    // The router's own clock text reader stays: a different computation.
    expect(typeof blocklistBuild.hm).toBe('function')
  })
})

describe('ageParts', () => {
  it.each([
    [0, 0, 's'],
    [4, 4, 's'],
    [59, 59, 's'],
    [60, 1, 'm'],
    [119, 1, 'm'],
    [3599, 59, 'm'],
    [3600, 1, 'h'],
    [86_399, 23, 'h'],
    [86_400, 1, 'd'],
    [172_800, 2, 'd'],
    [59.9, 59, 's'],
    [-5, 0, 's'],
  ])('%s s -> %s %s', (seconds, n, unit) => {
    expect(ageParts(seconds)).toEqual({ n, unit })
  })
})

describe('calendarDaysApart(then, now)', () => {
  const at = (iso: string) => Date.parse(iso)

  it('is 0 for the same instant', () => {
    expect(calendarDaysApart(at('2026-03-10T12:00:00Z'), at('2026-03-10T12:00:00Z'))).toBe(0)
  })

  it('counts calendar days, not 24-hour windows: 23:59 read at 00:01 next day is 1', () => {
    expect(calendarDaysApart(at('2026-03-09T23:59:00Z'), at('2026-03-10T00:01:00Z'))).toBe(1)
  })

  it('counts whole days between calendar days', () => {
    expect(calendarDaysApart(at('2026-03-04T12:00:00Z'), at('2026-03-10T12:00:00Z'))).toBe(6)
    expect(calendarDaysApart(at('2026-03-03T12:00:00Z'), at('2026-03-10T12:00:00Z'))).toBe(7)
  })

  it('is negative for a then after now', () => {
    expect(calendarDaysApart(at('2026-03-11T12:00:00Z'), at('2026-03-10T12:00:00Z'))).toBe(-1)
  })
})

describe('noun and counted', () => {
  it('noun picks the word, singular at exactly 1', () => {
    expect(noun(1, 'line')).toBe('line')
    expect(noun(0, 'line')).toBe('lines')
    expect(noun(2, 'line')).toBe('lines')
    expect(noun(1, 'address', 'addresses')).toBe('address')
    expect(noun(3, 'address', 'addresses')).toBe('addresses')
  })

  it('counted puts the number in front of the word', () => {
    expect(counted(1, 'part', 'parts')).toBe('1 part')
    expect(counted(0, 'time')).toBe('0 times')
    expect(counted(2, 'occurrence')).toBe('2 occurrences')
  })

  it('are exported from lib/format', () => {
    expect(typeof fmt.noun).toBe('function')
    expect(typeof fmt.counted).toBe('function')
  })
})
