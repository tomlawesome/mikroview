// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: wizardRun.ts's private `hms` is deleted and its uses call
// formatTime. Pins of what the receipts print today (they must not move):
// an instant that parses prints HH:MM:SS, text that does not parse prints
// as given. Suite runs with TZ=UTC.

import { describe, expect, it } from 'vitest'
import { chipsFor, freshAnswers, ledgerRows, NO_EVIDENCE, rowState, trackStations, type Evidence, type RunAnswers } from './wizardRun'

function answered(over: Partial<RunAnswers> = {}): RunAnswers {
  return { ...freshAnswers(), name: 'rb5009', addr: '192.0.2.1', push: true, backup: true, ...over }
}

function ev(over: Partial<Evidence> = {}): Evidence {
  return { ...NO_EVIDENCE, ...over }
}

describe('wizardRun clock text (#1517 part 2)', () => {
  it('the cert chip carries the certificate time as HH:MM:SS', () => {
    const chips = chipsFor(answered(), ev({ cert: '2026-01-01T09:05:07Z' }))
    expect(chips).toContainEqual({ kind: 'cert', text: 'cert · 09:05:07' })
  })

  it('the logs chip carries the enrol time as HH:MM:SS', () => {
    const chips = chipsFor(answered(), ev({ enrol: '2026-01-01T14:03:04Z' }))
    expect(chips).toContainEqual({ kind: 'logs', text: 'logs · 14:03:04' })
  })

  it('a ledger row carries an enrol time that is not a date as given, where the time goes', () => {
    const rows = ledgerRows(answered(), ev({ cert: '2026-01-01T09:05:07Z', certFrom: '192.0.2.1', enrol: 'junk', from: '192.0.2.1', lines: 3 }))
    expect(rows[0].r).toBe('fetched by 192.0.2.1 · 09:05:07')
    expect(rows[1].r).toBe('enrolled at 192.0.2.1 · junk · 3 lines')
  })

  it('the track stations print the same clock for push and backup', () => {
    const st = trackStations(
      answered({ stage: 'watch', copied: true }),
      ev({ cert: '2026-01-01T09:05:07Z', enrol: '2026-01-01T09:06:08Z', push: '2026-01-01T09:07:09Z', version: '7.24.4', backup: '2026-01-01T09:08:10Z', lines: 1 }),
      '2026-01-01T09:00:00Z',
    )
    const texts = st.map((s) => s.st)
    expect(texts).toContain('09:05:07')
    expect(texts).toContain('09:06:08 · 1 lines')
    expect(texts).toContain('09:07:09 · v7.24.4')
    expect(texts).toContain('09:08:10 · 03:00')
  })

  it('the tune receipt prints the push time of the tagged rules', () => {
    const r = rowState(
      answered({ stage: 'done' }),
      ev({ cert: '2026-01-01T09:05:07Z', enrol: '2026-01-01T09:06:08Z', push: '2026-01-01T09:07:09Z', taggedRules: 4, taggedAt: '2026-01-01T09:10:11Z' }),
      'tune',
    )
    expect(r.receipt).toBe('4 rules tagged · pushed 09:10:11')
  })
})
