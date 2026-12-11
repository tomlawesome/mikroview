// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: ingestLossBanners.ts's private `noun` is replaced by the
// shared one from lib/format. Pins both sides of every counted noun it
// words (singular at exactly 1) through the rows it builds.

import { describe, expect, it } from 'vitest'
import { selectIngestLossRows, type IngestLossRowInputs } from './ingestLossBanners'
import type { SyslogIngestLoss } from './types'

function inputs(over: Partial<SyslogIngestLoss>, wsRecent = 0): IngestLossRowInputs {
  const loss: SyslogIngestLoss = {
    dropped: { recent: 0, lastAt: null, active: false },
    rejectedConfigured: { recent: 0, lastAt: null, active: false, hosts: [] },
    rejected: { recent: 0, lastAt: null, active: false },
    duplicate: { recent: 0, lastAt: null, active: false },
    oversized: { recent: 0, lastAt: null, active: false, declared: false, runs: 0 },
    ...over,
  }
  return { loss, outrun: { recent: 0, active: false }, wsDropped: { recent: wsRecent, active: wsRecent > 0 } }
}

const at = '2026-09-06T19:49:15Z'

function detail(over: Partial<SyslogIngestLoss>, wsRecent = 0): string {
  const rows = selectIngestLossRows(inputs(over, wsRecent))
  expect(rows).toHaveLength(1)
  return rows[0].detail
}

describe('ingest loss row nouns (#1517 part 2)', () => {
  it.each([
    [1, '1 log line lost'],
    [2, '2 log lines lost'],
  ])('dropped %s', (n, expected) => {
    expect(detail({ dropped: { recent: n, lastAt: at, active: true } })).toBe(expected)
  })

  it.each([
    [1, '1 connection refused'],
    [5, '5 connections refused'],
  ])('rejected %s', (n, expected) => {
    expect(detail({ rejected: { recent: n, lastAt: at, active: true } })).toBe(expected)
  })

  it.each([
    [1, '1 over-long run was truncated'],
    [2, '2 over-long runs were truncated'],
  ])('oversized runs %s', (runs, expected) => {
    expect(detail({ oversized: { recent: 9, lastAt: at, active: true, declared: true, runs } })).toContain(expected)
  })

  it.each([
    [1, '1 discarded read was truncated'],
    [7, '7 discarded reads were truncated'],
  ])('oversized reads %s (older server, no runs)', (recent, expected) => {
    expect(detail({ oversized: { recent, lastAt: at, active: true, declared: true, runs: 0 } })).toContain(expected)
  })

  it.each([
    [1, '1 event not shown (but still logged)'],
    [4, '4 events not shown (but still logged)'],
  ])('events dropped on the live feed %s', (n, expected) => {
    expect(detail({}, n)).toBe(expected)
  })
})
