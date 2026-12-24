// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest'
import * as metricsSeries from './metricsSeries'
import {
  beforeCounting,
  buildAxis,
  buildHour,
  FLAG_TYPE_ORDER,
  inkFor,
  labelFor,
  rememberCustomLabels,
  METRIC_ACTION_ORDER,
  minuteIndexOf,
  readMinute,
  scaleFor,
  SCALE_FLOOR,
} from './metricsSeries'
import { DETECTORS } from './detectorCopy'
import type { FlagTimeBucket, FlagType, TimeBucket } from './types'

function minute(n: number): string {
  return new Date(Date.UTC(2026, 7, 24, 13, n, 0)).toISOString()
}

const traffic: TimeBucket[] = [
  { time: minute(0), byAction: { accept: 400, drop: 9 } },
  { time: minute(1), byAction: { accept: 410, drop: 88, reject: 2 } },
  { time: minute(2), byAction: { accept: 421, drop: 12 } },
]

const flags: FlagTimeBucket[] = [
  { time: minute(1), byType: { repeated_drops: 2, activity_spike: 1 } },
  { time: minute(2), byType: {} },
]

describe('the metrics hour', () => {
  it('reads both payloads against one shared minute axis', () => {
    // The record's "flags share the traffic coordinate space" only holds
    // if one axis covers both -- otherwise an episode at 13:01 would not
    // sit under the burst at 13:01.
    const axis = buildAxis(traffic, flags)
    expect(axis).toEqual([minute(0), minute(1), minute(2)])
  })

  it('matches minutes that are spelled differently by the two endpoints', () => {
    const axis = buildAxis([{ time: '2026-08-24T13:00:00Z', byAction: {} }], [
      { time: '2026-08-24T13:00:00.000+00:00', byType: {} },
    ])
    expect(axis).toHaveLength(1)
  })

  it('ignores buckets whose time does not parse rather than inventing a column', () => {
    expect(buildAxis([{ time: 'not a time', byAction: { accept: 1 } }], [])).toEqual([])
  })

  it('draws every action, including one that stayed silent all hour', () => {
    const hour = buildHour(traffic, flags)
    expect(hour.traffic.map((s) => s.key)).toEqual([...METRIC_ACTION_ORDER])
    expect(hour.traffic.find((s) => s.key === 'marked')!.total).toBe(0)
  })

  it('groups the two inks contiguously so the group brackets can bracket them', () => {
    const inks = METRIC_ACTION_ORDER.map(inkFor)
    expect(inks.slice(0, 5).every((i) => i === 'traffic')).toBe(true)
    expect(inks.slice(5)).toEqual(['refused', 'refused'])
  })

  it('declares a per-series scale, floored at 12/min', () => {
    const hour = buildHour(traffic, flags)
    expect(hour.traffic.find((s) => s.key === 'accept')!.scale).toBe(421)
    // reject peaked at 2 -- without the floor it would fill its strip
    // and read as a busy series.
    expect(hour.traffic.find((s) => s.key === 'reject')!.scale).toBe(SCALE_FLOOR)
    expect(scaleFor([])).toBe(SCALE_FLOOR)
    expect(scaleFor([0, 1, 2])).toBe(SCALE_FLOOR)
    expect(scaleFor([0, 40])).toBe(40)
  })

  it('keeps every flag type, live ones first and the silent ones as labelled hairlines', () => {
    const hour = buildHour(traffic, flags)
    expect(hour.flags).toHaveLength(16)
    expect(hour.flags.slice(0, 2).map((s) => s.key)).toEqual(['activity_spike', 'repeated_drops'])
    expect(hour.flags.slice(0, 2).every((s) => s.spoke)).toBe(true)
    expect(hour.flags.slice(2).every((s) => !s.spoke && s.total === 0)).toBe(true)
    // Every row is named, silent or not -- "never twelve empty charts
    // and never hidden".
    expect(hour.flags.every((s) => s.label.length > 0 && s.short.length > 0)).toBe(true)
  })

  it('counts the hour the way the header reports it', () => {
    const hour = buildHour(traffic, flags)
    expect(hour.eventsInHour).toBe(400 + 9 + 410 + 88 + 2 + 421 + 12)
    expect(hour.episodesInHour).toBe(3)
    expect(hour.typesThatSpoke).toBe(2)
    expect(hour.episodesPerMinute).toEqual([0, 3, 0])
    expect(hour.brink).toBe(minute(2))
  })

  it('defaults every minute to an unknown top port/talker, then fills in whatever the tops payload answers for (#644 round 21)', () => {
    const hour = buildHour(traffic, flags, [
      { time: minute(0), talker: 'nas', port: '443', complete: true },
      { time: minute(1), complete: false },
      // No entry at all for minute(2) -- e.g. the tops poll hasn't
      // landed yet, or that minute has aged off the tops axis.
    ])
    expect(hour.tops).toHaveLength(3)
    expect(hour.tops[0]).toEqual({ talker: 'nas', port: '443', complete: true })
    expect(hour.tops[1]).toEqual({ talker: undefined, port: undefined, complete: false })
    expect(hour.tops[2]).toEqual({ complete: false })
  })

  it('reads a whole minute at once, across every series', () => {
    const hour = buildHour(traffic, flags)
    const reading = readMinute(hour, 1)!
    expect(reading.time).toBe(minute(1))
    expect(reading.traffic).toHaveLength(7)
    expect(reading.traffic.find((t) => t.key === 'drop')).toMatchObject({ value: 88, ink: 'refused' })
    expect(reading.traffic.find((t) => t.key === 'accept')).toMatchObject({ value: 410, ink: 'traffic' })
    expect(reading.episodeTotal).toBe(3)
    expect(reading.episodes.map((e) => e.value)).toEqual([1, 2])
  })

  it('has no reading for a minute off the axis', () => {
    const hour = buildHour(traffic, flags)
    expect(readMinute(hour, -1)).toBeNull()
    expect(readMinute(hour, 3)).toBeNull()
  })

  it('finds the cursor by its own minute, so a sliding axis cannot move it', () => {
    const axis = buildAxis(traffic, flags)
    expect(minuteIndexOf(axis, minute(1))).toBe(1)
    // The same minute, spelled by the other endpoint.
    expect(minuteIndexOf(axis, '2026-08-24T13:01:00.000+00:00')).toBe(1)
    // Aged off the hour: the cursor is simply gone, not clamped onto a
    // neighbouring minute the operator never selected.
    expect(minuteIndexOf(axis, minute(9))).toBe(-1)
    expect(minuteIndexOf(axis, null)).toBe(-1)
  })

  it('is empty, not broken, before any data arrives', () => {
    const hour = buildHour([], [])
    expect(hour.axis).toEqual([])
    expect(hour.brink).toBeNull()
    expect(hour.eventsInHour).toBe(0)
    expect(hour.traffic.every((s) => s.scale === SCALE_FLOOR && s.now === 0)).toBe(true)
  })
})

// #1169: the table printed "0" for the minutes that ended before this
// process started counting, which reads as "nothing happened" where it
// means "nobody was watching".
describe('beforeCounting (#1169)', () => {
  it('claims the minutes that ended before counting started, and no others', () => {
    expect(beforeCounting(minute(0), minute(2))).toBe(true)
    expect(beforeCounting(minute(1), minute(2))).toBe(true)
    expect(beforeCounting(minute(3), minute(2))).toBe(false)
  })

  // Partial, not unknown: counting began part-way through it, so what
  // was recorded is real if incomplete, and a figure that undercounts is
  // still a figure.
  it('leaves the minute counting began in alone', () => {
    expect(beforeCounting(minute(2), minute(2))).toBe(false)
    expect(beforeCounting(minute(2), new Date(Date.UTC(2026, 7, 24, 13, 2, 30)).toISOString())).toBe(false)
  })

  it('claims nothing when the server sent no start, or sent an unreadable one', () => {
    expect(beforeCounting(minute(0), null)).toBe(false)
    expect(beforeCounting(minute(0), undefined)).toBe(false)
    expect(beforeCounting(minute(0), 'not a time')).toBe(false)
    expect(beforeCounting('not a time', minute(2))).toBe(false)
  })
})

// #1519: one record per FlagType -- label, short, chip, bench -- instead
// of four tables that drifted ("Known-bad IP (blocklist match)" here,
// "Known bad IP" there). The record's export name is the builder's to
// choose, so it is found by shape: the one export that maps every
// FlagType to an object with a `chip` field. No such export today.
type FlagWording = { label: string; short: string; chip: string; bench: string }

function findWordingRecord(): Record<FlagType, FlagWording> {
  for (const value of Object.values(metricsSeries)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
    const first = (value as Record<string, unknown>)[FLAG_TYPE_ORDER[0]]
    if (first !== null && typeof first === 'object' && 'chip' in first) {
      return value as Record<FlagType, FlagWording>
    }
  }
  throw new Error('metricsSeries.ts exports no per-FlagType record with label/short/chip/bench fields')
}

// Today's wording, copied from the four tables this replaces, with the
// one hyphen the issue asks for (bench known_bad_ip). FLAG_TYPE_ORDER is
// the runtime list of every FlagType.
const WORDING: Record<FlagType, FlagWording> = {
  port_scan: { label: 'Port scan', short: 'Port scan', chip: 'port scan', bench: 'Port scan' },
  activity_spike: { label: 'Activity spike', short: 'Activity spike', chip: 'activity spike', bench: 'Activity spike' },
  critical_port: { label: 'Critical-port attempts', short: 'Critical port', chip: 'critical port', bench: 'Critical-port attempts' },
  global_spike: { label: 'Network-wide volume spike', short: 'Network spike', chip: 'network surge', bench: 'Network-wide volume spike' },
  distributed_brute_force: { label: 'Distributed brute-force', short: 'Brute force', chip: 'brute force', bench: 'Distributed brute-force' },
  outbound_anomaly: { label: 'Outbound anomaly', short: 'Outbound', chip: 'outbound', bench: 'Outbound anomaly' },
  internal_recon: { label: 'Internal reconnaissance', short: 'Internal recon', chip: 'internal recon', bench: 'Internal reconnaissance' },
  rule_spike: { label: 'Rule hit-rate spike', short: 'Rule spike', chip: 'rule spike', bench: 'Rule hit-rate spike' },
  repeated_drops: { label: 'Repeated drops on a port', short: 'Repeated drops', chip: 'repeated drops', bench: 'Repeated drops on a port' },
  low_slow_scan: { label: 'Low-and-slow port scan', short: 'Low and slow', chip: 'low & slow scan', bench: 'Low-and-slow port scan' },
  off_hours_activity: { label: 'Off-hours activity', short: 'Off-hours', chip: 'off hours', bench: 'Off-hours activity' },
  device_silence: { label: 'Device gone quiet', short: 'Device quiet', chip: 'gone quiet', bench: 'Device gone quiet' },
  new_device: { label: 'New device', short: 'New device', chip: 'new device', bench: 'New device' },
  stale_rule: { label: 'Stale firewall rule', short: 'Stale rule', chip: 'stale rule', bench: 'Stale firewall rule' },
  unexpected_mail_sender: { label: 'Unexpected mail sender', short: 'Mail sender', chip: 'mail sender', bench: 'Unexpected mail sender' },
  known_bad_ip: { label: 'Known-bad IP (blocklist match)', short: 'Known-bad IP', chip: 'known-bad IP', bench: 'Known-bad IP' },
}

describe('the one flag-type wording record (#1519)', () => {
  it('gives every FlagType a non-empty label, short, chip and bench', () => {
    const record = findWordingRecord()
    for (const type of FLAG_TYPE_ORDER) {
      for (const field of ['label', 'short', 'chip', 'bench'] as const) {
        const text = record[type]?.[field]
        expect(typeof text, `${type}.${field}`).toBe('string')
        expect((text as string).trim(), `${type}.${field}`).not.toBe('')
      }
    }
  })

  it('holds exactly the registry\'s types, no more', () => {
    expect(Object.keys(findWordingRecord()).sort()).toEqual([...FLAG_TYPE_ORDER].sort())
  })

  it('keeps every label, short, chip and bench word as today, bar the hyphen', () => {
    const record = findWordingRecord()
    for (const type of FLAG_TYPE_ORDER) {
      expect(record[type], type).toEqual(WORDING[type])
    }
  })

  it('spells known_bad_ip with the hyphenated adjective in every field', () => {
    const record = findWordingRecord().known_bad_ip
    for (const field of ['label', 'short', 'chip', 'bench'] as const) {
      expect(record[field], field).toMatch(/known-bad IP/i)
      expect(record[field], field).not.toMatch(/known bad/i)
    }
  })

  it('has the watchers bench read its labels from the record', () => {
    const record = findWordingRecord()
    for (const type of FLAG_TYPE_ORDER) {
      const info = DETECTORS[type]
      if (info) expect(info.label, type).toBe(record[type].bench)
    }
  })

  it('has the register series read label and short from the record', () => {
    const record = findWordingRecord()
    for (const s of buildHour(traffic, []).flags) {
      expect(s.label, s.key).toBe(record[s.key as FlagType].label)
      expect(s.short, s.key).toBe(record[s.key as FlagType].short)
    }
  })
})

describe('labelFor (#1519)', () => {
  it('returns the record label for a known type', () => {
    for (const type of FLAG_TYPE_ORDER) {
      expect(labelFor(type), type).toBe(WORDING[type].label)
    }
  })

  it('gives an unknown type one fixed, non-empty fallback', () => {
    const odd = labelFor('odd_custom_type' as FlagType)
    expect(odd.trim()).not.toBe('')
    expect(odd).toBe(labelFor('odd_custom_type' as FlagType))
    // It still names the type -- a blank would hide an author's detector.
    expect(odd.toLowerCase().replace(/[_\s-]+/g, ' ')).toContain('odd custom type')
  })
})

// #1799: a custom detection's flag type is its definition id (32 lowercase
// hex characters, engine.newDefinitionID); its name is held in a register
// that labelFor reads, replaced wholesale like flagPalette's.
describe('labelFor reads a custom detection\'s name (#1799)', () => {
  const ID = '0123456789abcdef0123456789abcdef'
  const OTHER = 'fedcba9876543210fedcba9876543210'
  afterEach(() => rememberCustomLabels({}))

  it('gives a registered definition id its name', () => {
    rememberCustomLabels({ [ID]: 'Night-time printer chatter' })
    expect(labelFor(ID as FlagType)).toBe('Night-time printer chatter')
  })

  it('replaces the register wholesale, so a dropped definition stops answering', () => {
    rememberCustomLabels({ [ID]: 'First', [OTHER]: 'Second' })
    rememberCustomLabels({ [OTHER]: 'Second' })
    expect(labelFor(OTHER as FlagType)).toBe('Second')
    expect(labelFor(ID as FlagType)).toBe('Deleted detection')
  })

  it('ignores a blank or missing name', () => {
    rememberCustomLabels({ [ID]: '', [OTHER]: undefined })
    expect(labelFor(ID as FlagType)).toBe('Deleted detection')
    expect(labelFor(OTHER as FlagType)).toBe('Deleted detection')
  })

  it('never changes a built-in type\'s label, even if the register holds its key', () => {
    rememberCustomLabels({ port_scan: 'Hijacked' })
    expect(labelFor('port_scan')).toBe(WORDING.port_scan.label)
  })

  it('reads "Deleted detection" for an unregistered definition-id-shaped type', () => {
    expect(labelFor(ID as FlagType)).toBe('Deleted detection')
  })

  it('returns any other unknown type unchanged', () => {
    expect(labelFor('live-custom-detection watch' as FlagType)).toBe('live-custom-detection watch')
    expect(labelFor('0123456789ABCDEF0123456789ABCDEF' as FlagType)).toBe('0123456789ABCDEF0123456789ABCDEF')
    expect(labelFor((ID + '0') as FlagType)).toBe(ID + '0')
  })
})
