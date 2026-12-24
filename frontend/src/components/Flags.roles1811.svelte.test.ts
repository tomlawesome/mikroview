// SPDX-License-Identifier: AGPL-3.0-only
//
// #1811, from the specification alone: both flags tables (the settled one and the learning shelf's) name their roles
// outright -- table, rowgroup, row, columnheader, cell -- so a style that lays the rows out as blocks cannot strip them
// from the accessibility tree. Every cell sits in a row, every row in a rowgroup, every rowgroup in the table; the
// drawer row and a campaign's rows are rows like any other. Nothing about how the tables look changes.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchFlagEpisode: vi.fn(async () => ({ events: [], hasMore: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })),
  fetchDefinitions: vi.fn(async () => ({ definitions: [], coverageEvidence: { complete: true } })),
  updateDefinition: vi.fn(),
  fetchExpectations: vi.fn(async () => []),
}))

import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { appState } from '../lib/state.svelte'
import { flag } from '../lib/testing/fixtures'
import type { Flag } from '../lib/types'

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}

const { default: Flags } = await import('./Flags.svelte')

const f = (o: Partial<Flag>): Flag =>
  flag({ id: 'f1', type: 'port_scan', target: '203.0.113.9', detail: 'd', count: 1, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z', cleared: false, ...o })

const role = (e: Element) => e.getAttribute('role')

/** Every table drawn must name its roles, and its tree must be table > rowgroup > row > columnheader|cell. */
function expectRoles(root: ParentNode, tables: number) {
  const found = [...root.querySelectorAll('table')]
  expect(found).toHaveLength(tables)
  for (const t of found) {
    expect(role(t)).toBe('table')
    const groups = [...t.querySelectorAll('thead, tbody, tfoot')]
    expect(groups.length).toBeGreaterThan(0)
    for (const g of groups) {
      expect(role(g), g.tagName).toBe('rowgroup')
      expect(g.parentElement).toBe(t)
    }
    const rows = [...t.querySelectorAll('tr')]
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(role(r), `tr.${r.className}`).toBe('row')
      expect(role(r.parentElement!), `parent of tr.${r.className}`).toBe('rowgroup')
    }
    const cells = [...t.querySelectorAll('th, td')]
    expect(cells.length).toBeGreaterThan(0)
    for (const c of cells) {
      expect(role(c), `${c.tagName}.${c.className}`).toBe(c.tagName === 'TH' ? 'columnheader' : 'cell')
      expect(role(c.parentElement!), `parent of ${c.tagName}`).toBe('row')
    }
  }
}

const settled = () => document.querySelector('section[aria-label^="Active flags"]') as HTMLElement
const shelf = () => document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement

beforeEach(() => {
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  appState.now = Date.parse('2026-01-01T13:55:00Z')
  flagsState.clearPins()
  flagsState.baselinesWarming = false
  flagsState.list = []
})

describe('the settled flags table names its roles (#1811)', () => {
  it('with rows', () => {
    flagsState.list = [f({ id: 'a', target: '198.51.100.1' }), f({ id: 'b', target: '198.51.100.2', type: 'repeated_drops' })]
    render(Flags)
    flushSync()
    expect(settled().querySelectorAll('tr.frow')).toHaveLength(2)
    expectRoles(settled(), 1)
  })

  it('as a viewer, whose call-it head is blank', () => {
    authState.role = 'viewer'
    flagsState.list = [f({ id: 'a', target: '198.51.100.1' })]
    render(Flags)
    flushSync()
    expectRoles(settled(), 1)
  })

  it('with a row\'s drawer open: the drawer row is a row and its one cell a cell', async () => {
    flagsState.list = [f({ id: 'a', target: '198.51.100.1' })]
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow button.openc')!)
    flushSync()
    expect(document.querySelectorAll('tr.drawer')).toHaveLength(1)
    expectRoles(settled(), 1)
    const drawer = document.querySelector('tr.drawer')!
    expect(role(drawer)).toBe('row')
    expect(role(drawer.querySelector('td')!)).toBe('cell')
  })

  it('with a campaign closed, then open to its members, rule line and a member\'s drawer', async () => {
    flagsState.list = [
      f({ id: 'a', type: 'port_scan', target: '192.0.2.14', firstSeen: '2026-01-01T13:28:00Z', lastSeen: '2026-01-01T13:30:00Z' }),
      f({ id: 'b', type: 'repeated_drops', target: '192.0.2.14 -> port 445', firstSeen: '2026-01-01T13:40:00Z', lastSeen: '2026-01-01T13:52:00Z' }),
      f({ id: 'c', type: 'activity_spike', target: '192.0.2.14', firstSeen: '2026-01-01T11:10:00Z', lastSeen: '2026-01-01T11:50:00Z' }),
    ]
    render(Flags)
    flushSync()
    expect(document.querySelectorAll('tr.frow.camp')).toHaveLength(1)
    expectRoles(settled(), 1)

    await fireEvent.click(document.querySelector('tr.frow.camp')!)
    flushSync()
    expect(document.querySelectorAll('tr.frow.mem').length).toBeGreaterThan(0)
    expect(document.querySelector('tr.crule')).not.toBeNull()
    expectRoles(settled(), 1)
    expect(role(document.querySelector('tr.crule')!)).toBe('row')

    await fireEvent.click(document.querySelector('tr.frow.mem')!)
    flushSync()
    expect(document.querySelector('tr.drawer.inc')).not.toBeNull()
    expectRoles(settled(), 1)
  })

  it('empty after a filter: the head, the filter row and the "no flags match" row', async () => {
    flagsState.list = [f({ id: 'a', target: '198.51.100.1' })]
    render(Flags)
    flushSync()
    await fireEvent.input(screen.getByLabelText('Filter by where'), { target: { value: 'nothing-like-this' } })
    flushSync()
    expect(document.querySelector('tr.frow')).toBeNull()
    expect(settled().textContent).toContain('No flags match')
    expectRoles(settled(), 1)
  })
})

describe('the learning shelf\'s table names its roles (#1811)', () => {
  it('with provisional rows: both tables, every part named', () => {
    flagsState.list = [f({ id: 's1', target: '198.51.100.1' }), f({ id: 'p1', target: '198.51.100.2', provisional: true })]
    render(Flags)
    flushSync()
    expect(shelf().querySelectorAll('tr.frow')).toHaveLength(1)
    expectRoles(shelf(), 1)
    expectRoles(settled(), 1)
  })

  it('with a provisional row\'s drawer open', async () => {
    flagsState.list = [f({ id: 'p1', target: '198.51.100.2', provisional: true })]
    render(Flags)
    flushSync()
    await fireEvent.click(shelf().querySelector('tr.frow button.openc')!)
    flushSync()
    expect(shelf().querySelectorAll('tr.drawer')).toHaveLength(1)
    expectRoles(shelf(), 1)
    expect(role(shelf().querySelector('tr.drawer')!)).toBe('row')
  })
})
