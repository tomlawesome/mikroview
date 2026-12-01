// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: setupsteps.ts's `when()` keeps its same-day/date logic but
// takes its time part from formatTime; `witnessedWhen()` becomes
// `${formatDayMonth(iso)} at ${formatHM(iso)}`. Pins of today's receipts,
// reached through buildLedger (the CA receipt and the witness receipt).
// Suite runs with TZ=UTC; the clock is faked so "today" is fixed.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildLedger } from './setupsteps'
import type { SetupStatus } from './types'

function status(over: Partial<SetupStatus> = {}): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: ['192.0.2.10'],
      effectiveHosts: ['192.0.2.10'],
      certificateCoversAddress: true,
      addressHost: '',
      syslogPort: ':6514',
      syslogEnabled: true,
      address: '',
      addressCandidates: [],
      backupTransport: 'sftp',
    },
    sources: [],
    devices: [],
    pushKinds: ['filter-rule', 'address-list', 'dhcp-lease', 'arp'],
    marks: [],
    witnesses: [],
    ...over,
  }
}

const NOW = '2026-03-10T15:00:00Z'

afterEach(() => vi.useRealTimers())

function caReceipt(caFetchedAt: string): string {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse(NOW))
  const ledger = buildLedger(status({ sources: [{ source: '192.0.2.1', caFetchedAt }] }), [], '192.0.2.10')
  return ledger[0].receipt
}

describe('when() through the CA receipt', () => {
  it('prints a same-day instant as the bare clock time', () => {
    expect(caReceipt('2026-03-10T14:03:04Z')).toBe('ca.crt fetched by 192.0.2.1 · 14:03:04')
  })

  it('prints an instant on another day as the local date, then the time', () => {
    const iso = '2026-03-01T10:20:30Z'
    expect(caReceipt(iso)).toBe(`ca.crt fetched by 192.0.2.1 · ${new Date(iso).toLocaleDateString()} 10:20:30`)
  })

  it('prints text that is not a date as given', () => {
    expect(caReceipt('junk')).toBe('ca.crt fetched by 192.0.2.1 · junk')
  })
})

describe('witnessedWhen() through the witness receipt', () => {
  function witnessReceipt(at: string): string {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(NOW))
    const ledger = buildLedger(status({ witnesses: [{ step: 1, receipt: 'ca.crt fetched', at }] }), [], '192.0.2.10')
    expect(ledger[0].witnessed).toBe(true)
    return ledger[0].receipt
  }

  it('always dates the witness: day and short month, then "at" and HH:MM', () => {
    const iso = '2026-09-02T21:14:00Z'
    const day = new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    expect(witnessReceipt(iso)).toBe(`ca.crt fetched — seen on ${day} at 21:14`)
  })

  it('dates a witness from today too, never a bare time', () => {
    const iso = '2026-03-10T09:30:45Z'
    const day = new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    expect(witnessReceipt(iso)).toBe(`ca.crt fetched — seen on ${day} at 09:30`)
  })

  it('prints text that is not a date as given', () => {
    expect(witnessReceipt('junk')).toBe('ca.crt fetched — seen on junk')
  })
})
