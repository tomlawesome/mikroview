// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517: today's rendered strings for the duplicated time arithmetic the
// issue merges (HH:MM formatters, whole-days-since, the s/m/h/d ladders,
// the duration bucket steps, plural). Every row is what the function
// returns now, boundaries included, so the merge cannot move a string.
// Only exported entry points are called; where the arithmetic sits in a
// private helper, the exported function that uses it stands in.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatDaysSince,
  formatDurationShort,
  formatHM,
  formatLastHeard,
  formatRelative,
  formatSpacedAge,
  formatTime,
  formatUptimeDaysHours,
} from './format'
import { formatUntil } from './geo'
import { describeReach } from './spans'
import { formatHours } from './memory'
import { deviceState } from './fleet'
import { partsSummary } from './blocklistBuild'
import { storyFor } from './flagNarrative'
import { episodeShapeText } from './episodeShape'
import { tokenLine } from './setupsteps'
import type { Device, Flag, FlagType } from './types'
import { flag as flagFixture } from './testing/fixtures'

const now = Date.parse('2026-03-10T12:00:00Z')
const ago = (s: number) => new Date(now - s * 1000).toISOString()
const ahead = (s: number) => new Date(now + s * 1000).toISOString()

afterEach(() => vi.useRealTimers())

describe('HH:MM and HH:MM:SS from an instant (UTC in this suite)', () => {
  it.each([
    ['2026-01-01T09:05:07Z', '09:05:07', '09:05'],
    ['2026-01-01T00:00:00Z', '00:00:00', '00:00'],
    ['2026-01-01T23:59:59Z', '23:59:59', '23:59'],
  ])('%s', (iso, hms, hm) => {
    expect(formatTime(iso)).toBe(hms)
    expect(formatHM(iso)).toBe(hm)
  })

  it('formatTime and formatHM hand back text that is not a date, as it came', () => {
    expect(formatTime('junk')).toBe('junk')
    expect(formatHM('junk')).toBe('junk')
    expect(formatTime('')).toBe('')
    expect(formatHM('')).toBe('')
  })

  it('tokenLine words the expiry clock and the minutes left, rounding up', () => {
    const line = (ms: number) => tokenLine(new Date(now + ms).toISOString(), new Date(now))
    expect(line(0)).toBe('Token good until 12:00 (0 minutes)')
    expect(line(59_000)).toBe('Token good until 12:00 (1 minute)')
    expect(line(60_000)).toBe('Token good until 12:01 (1 minute)')
    expect(line(60_001)).toBe('Token good until 12:01 (2 minutes)')
    expect(line(3_600_000)).toBe('Token good until 13:00 (60 minutes)')
    expect(tokenLine('junk', new Date(now))).toBe('')
  })
})

describe('whole days since', () => {
  const at = (ms: number) => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    return formatDaysSince(new Date(now - ms).toISOString())
  }

  it('formatDaysSince: under a day until the 24th hour is whole', () => {
    expect(at(0)).toBe('under a day')
    expect(at(86_399_999)).toBe('under a day')
    expect(at(86_400_000)).toBe('1 d')
    expect(at(172_800_005)).toBe('2 d')
  })

  it('formatDaysSince: a future or unparseable date reads as under a day', () => {
    expect(at(-1000)).toBe('under a day')
    vi.useFakeTimers()
    vi.setSystemTime(now)
    expect(formatDaysSince('nope')).toBe('under a day')
  })

  const device = (status: Device['status'], lastSeen: string) =>
    ({ id: 'a', name: 'a', sourceIp: '192.0.2.1', configured: true, firstSeen: '', lastSeen, eventCount: 1, status }) as Device

  it('deviceState: LIVE and NEVER SEEN carry no count', () => {
    expect(deviceState(device('live', ''), now)).toEqual({ mark: '●', cls: 'ok', text: 'LIVE' })
    expect(deviceState(device('never_seen', ''), now)).toEqual({ mark: '◌', cls: 'quiet', text: 'NEVER SEEN' })
  })

  it.each([
    [0, 'QUIET'],
    [86_399_999, 'QUIET'],
    [86_400_000, 'QUIET · 1 d'],
    [172_800_005, 'QUIET · 2 d'],
    [-1000, 'QUIET'],
  ])('deviceState: a stale router last seen %d ms ago', (ms, text) => {
    expect(deviceState(device('stale', new Date(now - ms).toISOString()), now).text).toBe(text)
  })

  it('deviceState: an unparseable last-seen prints no count (not NaN)', () => {
    expect(deviceState(device('stale', 'junk'), now).text).toBe('QUIET')
  })
})

describe('the s/m/h/d ladders', () => {
  const secs = [0, 4, 5, 59, 60, 119, 3599, 3600, 86_399, 86_400, 172_800]

  it('formatRelative', () => {
    expect(secs.map((s) => formatRelative(ago(s), now))).toEqual([
      'just now', 'just now', '5s ago', '59s ago', '1m ago', '1m ago', '59m ago', '1h ago', '23h ago', '1d ago', '2d ago',
    ])
    expect(formatRelative(ahead(5), now)).toBe('just now')
    expect(formatRelative('x', now)).toBe('x')
    expect(formatRelative('', now)).toBe('')
  })

  it('formatSpacedAge', () => {
    expect(secs.map((s) => formatSpacedAge(ago(s), now))).toEqual([
      'now', 'now', '5 s', '59 s', '1 m', '1 m', '59 m', '1 h', '23 h', '1 d', '2 d',
    ])
    expect(formatSpacedAge(ahead(5), now)).toBe('now')
    expect(formatSpacedAge('x', now)).toBe('x')
  })

  it('formatUntil, the forward twin', () => {
    const rows = [-5, 0, 1, 59, 60, 3599, 3600, 86_399, 86_400, 172_800]
    expect(rows.map((s) => formatUntil(ahead(s), now))).toEqual([
      'due', 'due', 'in 1s', 'in 59s', 'in 1m', 'in 59m', 'in 1h', 'in 23h', 'in 1d', 'in 2d',
    ])
    expect(formatUntil('zzz', now)).toBe('zzz')
  })

  // The weekday and day-month names follow the reader's locale (format.ts
  // is deliberately locale-driven), so the expected text is built with the
  // same Intl calls; the ladder branch is still proven by which shape wins.
  const weekday = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })
  const dayMonth = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

  // One calendar-day boundary each side of midnight, and the 6/7 day edge.
  it.each([
    ['2026-03-10T11:00:01Z', '2026-03-10T12:00:00Z', '59 m'],
    ['2026-03-10T11:00:00Z', '2026-03-10T12:00:00Z', '11:00'],
    ['2026-03-09T23:59:00Z', '2026-03-10T00:01:00Z', '2 m'],
    ['2026-03-10T00:00:00Z', '2026-03-10T00:30:00Z', '30 m'],
    ['2026-03-04T10:00:00Z', '2026-03-10T12:00:00Z', `${weekday('2026-03-04T10:00:00Z')} 10:00`],
    ['2026-03-04T00:00:00Z', '2026-03-10T23:59:00Z', `${weekday('2026-03-04T00:00:00Z')} 00:00`],
    ['2026-03-03T10:00:00Z', '2026-03-10T12:00:00Z', `${dayMonth('2026-03-03T10:00:00Z')} 10:00`],
    ['2026-03-03T23:59:00Z', '2026-03-10T00:01:00Z', `${dayMonth('2026-03-03T23:59:00Z')} 23:59`],
  ])('formatLastHeard %s read at %s', (iso, at, text) => {
    expect(formatLastHeard(iso, Date.parse(at))).toBe(text)
  })
})

describe('the duration bucket steps', () => {
  it('formatDurationShort', () => {
    const rows = [0, 0.4, 0.5, 59, 59.5, 60, 119, 3599, 3600, 3661, 86_399, 86_400, 90_000, -5]
    expect(rows.map(formatDurationShort)).toEqual([
      '0s', '0s', '1s', '59s', '1m 0s', '1m 0s', '1m 59s', '59m 59s', '1h 0m', '1h 1m', '23h 59m', '1d 0h', '1d 1h', '0s',
    ])
  })

  it('formatUptimeDaysHours', () => {
    const rows = [0, 3599, 3600, 86_399, 86_400, 90_061, -1]
    expect(rows.map(formatUptimeDaysHours)).toEqual([
      '0 d 0 h', '0 d 0 h', '0 d 1 h', '0 d 23 h', '1 d 0 h', '1 d 1 h', '0 d 0 h',
    ])
  })

  it('describeReach', () => {
    const rows = [0, 89, 89.5, 90, 5399, 5400, 172_799, 172_800, 1_000_000]
    expect(rows.map(describeReach)).toEqual([
      'holding 0 s', 'holding 89 s', 'holding 90 s', 'holding 2 min', 'holding 90 min', 'holding 2 h',
      'holding 48 h', 'holding 2 d', 'holding 12 d',
    ])
    expect(describeReach(null)).toBe('nothing held yet')
  })

  it('formatHours', () => {
    const rows = [0, NaN, -1, 1 / 60 - 1e-6, 1 / 60, 0.5, 0.999, 1, 9.94, 10, 10.5, 36.4]
    expect(rows.map(formatHours)).toEqual([
      '0 s', '0 s', '0 s', '60 s', '1 min', '30 min', '60 min', '1 h', '9.9 h', '10 h', '11 h', '36 h',
    ])
  })

  // flagNarrative's humanizeDuration, through the stories that use it.
  const flag = (type: FlagType, count: number, spanMs: number): Flag =>
    flagFixture({
      id: 'f',
      type,
      target: '198.51.100.7',
      detail: 'd',
      count,
      firstSeen: '2026-01-01T13:00:00Z',
      lastSeen: new Date(Date.parse('2026-01-01T13:00:00Z') + spanMs).toISOString(),
      cleared: false,
    })

  it.each([
    [1, ' over 1 second'],
    [1499, ' over 1 second'],
    [1500, ' over 2 seconds'],
    [59_499, ' over 59 seconds'],
    [59_500, ' over 60 seconds'],
    [60_000, ' over 1 minute'],
    [89_999, ' over 1 minute'],
    [90_000, ' over 2 minutes'],
    [3_599_000, ' over 60 minutes'],
    [3_600_000, ' over 1 hour'],
    [5_400_000, ' over 2 hours'],
    [86_399_000, ' over 24 hours'],
    [86_400_000, ' over 1 day'],
    [129_600_000, ' over 2 days'],
  ])('flagNarrative duration of %d ms', (ms, clause) => {
    expect(storyFor(flag('off_hours_activity', 2, ms))).toBe(
      `198.51.100.7 logged 2 events${clause} during a stretch of the clock it has no established history of using.`,
    )
  })

  it('flagNarrative: no span, no clause', () => {
    expect(storyFor(flag('off_hours_activity', 2, 0))).toBe(
      '198.51.100.7 logged 2 events during a stretch of the clock it has no established history of using.',
    )
  })

  it.each([
    [1, 'One identical attempt -- machine-regular, not a person retrying -- every one refused at the same boundary.'],
    [2, 'Two identical attempts, one every 2 minutes -- machine-regular, not a person retrying -- every one refused at the same boundary.'],
    [3, 'Three identical attempts, one every 1 minute -- machine-regular, not a person retrying -- every one refused at the same boundary.'],
  ])('flagNarrative cadence for %d repeated drops over two minutes', (count, text) => {
    expect(storyFor(flag('repeated_drops', count, 120_000))).toBe(text)
  })

  // episodeShape's humanizeGap: five events at an even gap.
  it.each([
    [45_000, 'every ~45 s since 11:00'],
    [59_000, 'every ~59 s since 11:00'],
    [59_999, 'every ~60 s since 11:00'],
    [60_000, 'every ~1 m since 11:00'],
    [89_000, 'every ~1 m since 11:00'],
    [90_000, 'every ~2 m since 11:00'],
    [150_000, 'every ~3 m since 11:00'],
    [600_000, 'every ~10 m since 11:00'],
  ])('episodeShapeText with a %d ms gap', (gap, text) => {
    const t0 = now - 3_600_000
    expect(episodeShapeText([0, 1, 2, 3, 4].map((i) => t0 + i * gap), now)).toBe(text)
  })
})

describe('plural', () => {
  it('blocklistBuild: partsSummary, singular only at exactly one', () => {
    expect(partsSummary(0, 0)).toBe('Copy — no lists chosen')
    expect(partsSummary(0, 1)).toBe('Copy — no lists chosen')
    expect(partsSummary(1, 1)).toBe('Copy — 1 list · 1 part')
    expect(partsSummary(2, 0)).toBe('Copy — 2 lists · 0 parts')
    expect(partsSummary(2, 2)).toBe('Copy — 2 lists · 2 parts')
    expect(partsSummary(1, 5)).toBe('Copy — 1 list · 5 parts')
  })

  const flag = (type: FlagType, count: number): Flag =>
    flagFixture({
      id: 'f',
      type,
      target: '198.51.100.7',
      detail: 'd',
      count,
      firstSeen: '2026-01-01T13:00:00Z',
      lastSeen: '2026-01-01T13:00:00Z',
      cleared: false,
    })

  it.each([
    [0, '0 times', '0 attempts', '0 occurrences'],
    [1, '1 time', '1 attempt', '1 occurrence'],
    [2, '2 times', '2 attempts', '2 occurrences'],
  ])('flagNarrative with a count of %d', (count, times, attempts, occurrences) => {
    expect(storyFor(flag('rule_spike', count))).toBe(
      `Rule 198.51.100.7 fired ${times}, well above its own usual rate -- the rule itself hasn't changed, only how often something is hitting it.`,
    )
    expect(storyFor(flag('critical_port', count))).toBe(
      `198.51.100.7 made ${attempts} against a critical port -- ports this deployment has flagged as worth knowing about the moment anything external asks.`,
    )
    expect(storyFor(flag('custom_thing' as FlagType, count))).toBe(`198.51.100.7: d -- ${occurrences} since 13:00.`)
  })
})
