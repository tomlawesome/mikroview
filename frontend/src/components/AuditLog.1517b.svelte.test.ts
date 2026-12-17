// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: AuditLog's formatWhen takes its whole-calendar-days count
// from the shared calendarDaysApart (its own startOfDay copy is deleted).
// Pins today's reading around the day boundaries; AuditLog.svelte.test.ts
// already pins "today" and "yesterday". Suite runs with TZ=UTC.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchAuditLog: vi.fn(async () => ({ entries: [], hasMore: false })),
}))

import { fetchAuditLog } from '../lib/api'
import { appState } from '../lib/state.svelte'
import type { AuditEntry } from '../lib/types'
import AuditLog from './AuditLog.svelte'

function entry(timestamp: string): AuditEntry {
  return { id: 1, timestamp, actor: 'alex', action: 'entity.upsert', target: 'nas', detail: '' }
}

async function whenCell(timestamp: string, now: string): Promise<string | undefined> {
  appState.now = Date.parse(now)
  vi.mocked(fetchAuditLog).mockResolvedValue({ entries: [entry(timestamp)], hasMore: false })
  const { unmount } = render(AuditLog)
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
  const text = document.querySelector('tbody td:first-child')?.textContent?.trim()
  unmount()
  return text
}

describe('AuditLog when-cell by calendar day (#1517 part 2)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('reads 23:59 the evening before, seen at 00:01, as yesterday, not 0d ago', async () => {
    expect(await whenCell('2026-08-29T23:59:00Z', '2026-08-30T00:01:00Z')).toBe('yesterday')
  })

  it('reads two calendar days ago as 2d ago', async () => {
    expect(await whenCell('2026-08-28T09:00:00Z', '2026-08-30T12:00:00Z')).toBe('2d ago')
  })

  it('reads six calendar days ago as 6d ago', async () => {
    expect(await whenCell('2026-08-24T09:00:00Z', '2026-08-30T12:00:00Z')).toBe('6d ago')
  })

  it('reads seven calendar days ago as the short date', async () => {
    const iso = '2026-08-23T09:00:00Z'
    const expected = new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    expect(await whenCell(iso, '2026-08-30T12:00:00Z')).toBe(expected)
    expect(expected).not.toMatch(/ago|yesterday/)
  })

  it('reads an entry stamped after now (clock skew) as the clock time, not a negative day count', async () => {
    expect(await whenCell('2026-08-30T13:30:00Z', '2026-08-30T12:00:00Z')).toBe('13:30')
  })
})
