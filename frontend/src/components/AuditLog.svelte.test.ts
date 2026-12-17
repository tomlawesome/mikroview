// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

// AuditLog.svelte itself makes no requests directly -- this stops
// auditState.refresh() (called onMount) from reaching for the network
// under jsdom.
vi.mock('../lib/api', () => ({
  fetchAuditLog: vi.fn(async () => ({ entries: [], hasMore: false })),
}))

import { fetchAuditLog } from '../lib/api'
import { appState } from '../lib/state.svelte'
import { labelFor } from '../lib/metricsSeries'
import { watchlistState } from '../lib/watchlist.svelte'
import { detectorSettingsState } from '../lib/detectorSettings.svelte'
import type { AuditEntry, DetectorSettings, WatchlistEntry } from '../lib/types'
import AuditLog from './AuditLog.svelte'

function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: 1,
    timestamp: '2026-08-30T10:00:00Z',
    actor: 'alex',
    action: 'entity.upsert',
    target: 'nas',
    detail: '',
    ...overrides,
  }
}

async function renderLog(entries: AuditEntry[]) {
  vi.mocked(fetchAuditLog).mockResolvedValue({ entries, hasMore: false })
  render(AuditLog)
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

// Issue #649: every column on the docket's three tabs sorts (click a
// head, again to reverse) and filters (a quiet dashed row beneath the
// heads). The audit log is the one tab that was already a real <table>,
// so this is the most direct mapping onto the round-18/19 mockup.
describe('AuditLog sort and filter (#649)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    appState.now = new Date('2026-08-30T12:00:00Z').getTime()
  })

  function actorTexts() {
    return Array.from(document.querySelectorAll('tbody tr .actor')).map((el) => el.textContent?.trim())
  }

  it('defaults to newest first, matching the fixed order this replaces', async () => {
    await renderLog([
      entry({ id: 1, actor: 'first', timestamp: '2026-08-30T09:00:00Z' }),
      entry({ id: 2, actor: 'second', timestamp: '2026-08-30T11:00:00Z' }),
    ])
    expect(actorTexts()).toEqual(['second', 'first'])
  })

  it('clicking a column head sorts by it, and again reverses', async () => {
    await renderLog([
      entry({ id: 1, actor: 'bea', timestamp: '2026-08-30T09:00:00Z' }),
      entry({ id: 2, actor: 'alice', timestamp: '2026-08-30T11:00:00Z' }),
    ])

    // Round 30 renames the sortable "actor" column head to "Who" (#s7's
    // when|who|what table) -- see AuditLog.svelte's SortKey.
    await fireEvent.click(screen.getByRole('columnheader', { name: /Who/ }))
    flushSync()
    expect(actorTexts()).toEqual(['alice', 'bea'])

    await fireEvent.click(screen.getByRole('columnheader', { name: /Who/ }))
    flushSync()
    expect(actorTexts()).toEqual(['bea', 'alice'])
  })

  it('a filter narrows to matching rows only, case-insensitively', async () => {
    await renderLog([
      entry({ id: 1, actor: 'alex', action: 'entity.upsert', target: 'nas' }),
      entry({ id: 2, actor: 'router', action: 'ingest.routeros', target: 'ip-address-table' }),
    ])

    const actorFilter = screen.getByLabelText('Filter by actor')
    await fireEvent.input(actorFilter, { target: { value: 'ROU' } })
    flushSync()

    expect(actorTexts()).toEqual(['router'])
    expect(screen.queryByText('alex')).toBeNull()
  })

  it('the what filter matches the composed sentence, not a raw action string', async () => {
    await renderLog([
      entry({ id: 1, actor: 'alex', action: 'entity.upsert', target: 'nas' }),
      entry({ id: 2, actor: 'alex', action: 'token.revoke', target: 'ci-deploy' }),
    ])

    await fireEvent.input(screen.getByLabelText('Filter by what'), { target: { value: 'revoked' } })
    flushSync()

    expect(actorTexts()).toEqual(['alex'])
    expect(document.querySelector('tbody')?.textContent).toContain('revoked key')
    expect(document.querySelector('tbody')?.textContent).not.toContain('updated entity')
  })

  it('reads a router removal whose key was not revoked in plain words (#1547)', async () => {
    await renderLog([entry({ id: 1, actor: 'alex', action: 'device.remove_incomplete', target: 'rb5009' })])

    expect(document.querySelector('tbody')?.textContent).toContain('removed router rb5009, key not revoked')
  })

  it('says plainly when nothing matches the filters, rather than an empty table', async () => {
    await renderLog([entry({ actor: 'alex' })])

    await fireEvent.input(screen.getByLabelText('Filter by actor'), { target: { value: 'nobody' } })
    flushSync()

    expect(screen.getByText('No entries match these filters.')).toBeTruthy()
  })
})

// Round 30 (docs/design/concepts/round-30/the-whole.html #s7) draws three
// columns -- when | who | what -- where "what" is one human-readable
// sentence composed from action/target/detail, not those raw fields
// spread across their own columns.
describe('AuditLog composes a three-column, human-readable table (round 30)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    appState.now = new Date('2026-08-30T12:00:00Z').getTime()
    // definitionNoun (#1161) reads these two lists -- start each test
    // from neither knowing anything, so a case that wants a known watch
    // or detector says so explicitly rather than inheriting a prior
    // test's state.
    watchlistState.entries = []
    detectorSettingsState.list = []
  })

  function headerTexts() {
    return Array.from(document.querySelectorAll('thead tr:first-child th')).map((el) =>
      el.textContent?.replace(/\s+/g, ' ').trim(),
    )
  }

  it('draws exactly three columns: When, Who, What', async () => {
    await renderLog([entry()])
    expect(headerTexts()).toEqual(['When ▼', 'Who', 'What'])
  })

  it('composes a plain sentence for a known action, not the raw action string', async () => {
    await renderLog([
      entry({
        actor: 'alex',
        action: 'flag.clear',
        target: 'port_scan:198.51.100.77',
        detail: 'expected, speed test',
      }),
    ])

    const cell = document.querySelector('tbody td:nth-child(3)')
    expect(cell?.textContent).toContain('cleared flag')
    expect(cell?.textContent).toContain('PORT SCAN · 198.51.100.77')
    expect(cell?.textContent).toContain('expected, speed test')
    // The raw action string never appears verbatim in the row.
    expect(cell?.textContent).not.toContain('flag.clear')
  })

  // #1161: the log is the one place an operator checks what happened,
  // and it named three things differently from the screens that did
  // them.
  it('calls a key a key, the word Settings uses to mint one', async () => {
    await renderLog([
      entry({ id: 1, action: 'token.create', target: 'setup-172.23.0.1', detail: 'kind=ingest' }),
      entry({ id: 2, action: 'token.revoke', target: 'setup-172.23.0.1', timestamp: '2026-08-30T09:00:00Z' }),
    ])

    const text = document.querySelector('tbody')?.textContent ?? ''
    expect(text).toContain('minted key')
    expect(text).toContain('revoked key')
    expect(text).not.toContain('API token')
  })

  it('leads a created definition with its name, not its 32-hex id', async () => {
    await renderLog([
      entry({
        action: 'definition.create',
        target: '3805d355a9bf611facb9df741ad6d0ea',
        detail: 'nas-shares-watch',
      }),
    ])

    const cell = document.querySelector('tbody td:nth-child(3)')
    // The name is the emphasised subject; the id follows it rather than
    // standing where the name should be.
    expect(cell?.querySelector('.k')?.textContent).toBe('nas-shares-watch')
    expect(cell?.textContent).toContain('created definition nas-shares-watch · 3805d355a9bf611facb9df741ad6d0ea')
  })

  it('leaves a created definition alone when its detail is a sentence, not a name', async () => {
    // The same action is recorded when a verdict promotes a flag into an
    // observing entry, and there the detail is prose (flags_watchlist.go).
    await renderLog([
      entry({
        action: 'definition.create',
        target: '3805d355a9bf611facb9df741ad6d0ea',
        detail: 'observing entry for 192.0.2.1, from an expected verdict on port_scan:198.51.100.77',
      }),
    ])

    const cell = document.querySelector('tbody td:nth-child(3)')
    expect(cell?.querySelector('.k')?.textContent).toBe('3805d355a9bf611facb9df741ad6d0ea')
  })

  // #1161: this used to invent its own reading from the id's words
  // ("DISTRIBUTED BRUTE FORCE", no hyphen) instead of the docket's own
  // label (lib/metricsSeries.ts's FLAG_TYPE_LABELS, "Distributed
  // brute-force", which the docket's own CSS then uppercases to
  // "DISTRIBUTED BRUTE-FORCE").
  it('reads a flag verdict with the flag the docket names, not the raw id', async () => {
    await renderLog([
      entry({ id: 1, action: 'flag.verdict', target: 'distributed_brute_force:port 22', detail: 'checked' }),
      entry({
        id: 2,
        action: 'flag.verdict_undo',
        target: 'distributed_brute_force:port 22',
        timestamp: '2026-08-30T09:00:00Z',
      }),
    ])

    const text = document.querySelector('tbody')?.textContent ?? ''
    expect(text).toContain('flag verdict DISTRIBUTED BRUTE-FORCE · port 22 · checked')
    expect(text).toContain('undid the verdict on flag DISTRIBUTED BRUTE-FORCE · port 22')
    expect(text).not.toContain('distributed_brute_force')
    expect(text).not.toContain('BRUTE FORCE')
  })

  // #1519: an unknown flag type falls back to metricsSeries.ts's one
  // labelFor, the same text Flags.svelte shows for it (the other half of
  // this check is in Flags.svelte.test.ts).
  it('reads an unknown flag type through labelFor, as the flags table does', async () => {
    await renderLog([
      entry({ action: 'flag.verdict', target: 'odd_custom_type:203.0.113.9', detail: 'checked' }),
    ])
    const text = document.querySelector('tbody')?.textContent ?? ''
    expect(text).toContain(`flag verdict ${labelFor('odd_custom_type' as never).toUpperCase()} · 203.0.113.9`)
  })

  // #1161's fourth mismatch: a watch and a custom detector share the
  // same "definition.*" audit action and the same shape of generated
  // id, so the row has to ask the app's own watch/detector lists which
  // one this was -- the same lists Watchlist.svelte and
  // EngineRoomWatchers.svelte already keep.
  it('calls a created definition a watch when its id is a live watch', async () => {
    watchlistState.entries = [
      { id: '3805d355a9bf611facb9df741ad6d0ea', name: 'nas-shares-watch', enabled: true } as WatchlistEntry,
    ]
    await renderLog([
      entry({
        action: 'definition.create',
        target: '3805d355a9bf611facb9df741ad6d0ea',
        detail: 'nas-shares-watch',
      }),
    ])

    const cell = document.querySelector('tbody td:nth-child(3)')
    expect(cell?.textContent).toContain('created watch nas-shares-watch')
    expect(cell?.textContent).not.toContain('definition')
  })

  it('calls an updated definition a detector when its id is a live detector', async () => {
    detectorSettingsState.list = [
      { name: 'ssh-brute', label: 'SSH brute force', enabled: true, scope: {} } as DetectorSettings,
    ]
    await renderLog([entry({ action: 'definition.update', target: 'ssh-brute', detail: 'threshold=5' })])

    const cell = document.querySelector('tbody td:nth-child(3)')
    expect(cell?.textContent).toContain('updated detector ssh-brute')
    expect(cell?.textContent).not.toContain('updated definition')
  })

  it('still says "definition" for an id neither list recognises -- most often one since deleted', async () => {
    await renderLog([entry({ action: 'definition.delete', target: 'long-gone', detail: 'Long Gone' })])

    const cell = document.querySelector('tbody td:nth-child(3)')
    expect(cell?.textContent).toContain('deleted definition long-gone')
  })

  // reset only ever applies to a shipped detector's params, and promote
  // only ever applies to an inverted watch's permitted list (both
  // internal/api/definitions.go) -- always the one kind, so these are
  // never ambiguous the way create/update/delete/clone are.
  it('always calls a reset a "detector" and a promote a "watch"', async () => {
    await renderLog([
      entry({ id: 1, action: 'definition.reset', target: 'port_scan' }),
      entry({
        id: 2,
        action: 'definition.promote',
        target: '3805d355a9bf611facb9df741ad6d0ea',
        detail: '2 destination(s)',
        timestamp: '2026-08-30T09:00:00Z',
      }),
    ])

    const text = document.querySelector('tbody')?.textContent ?? ''
    expect(text).toContain('reset detector')
    expect(text).toContain('promoted watch')
  })

  it('falls back to a readable phrase, not a raw dump, for an action it does not recognize', async () => {
    await renderLog([entry({ actor: 'alex', action: 'widget.reticulate', target: 'sprocket-9', detail: '' })])

    const cell = document.querySelector('tbody td:nth-child(3)')
    // Humanized (dots/underscores become spaces), not the literal
    // dotted action string, and the target is not silently dropped.
    expect(cell?.textContent).toContain('widget reticulate')
    expect(cell?.textContent).toContain('sprocket-9')
  })

  it('shows an absolute clock time for a same-day entry, not a uniform relative one', async () => {
    await renderLog([entry({ timestamp: '2026-08-30T11:47:00Z' })])
    const when = document.querySelector('tbody td:first-child')
    expect(when?.textContent?.trim()).toMatch(/^\d{2}:\d{2}$/)
    expect(when?.textContent).not.toContain('ago')
  })

  it('shows "yesterday" for an entry from the previous calendar day', async () => {
    await renderLog([entry({ timestamp: '2026-08-29T09:00:00Z' })])
    const when = document.querySelector('tbody td:first-child')
    expect(when?.textContent?.trim()).toBe('yesterday')
  })

  it('draws no explanatory paragraph above the table (round 30 apparatus removal)', async () => {
    await renderLog([entry()])
    expect(document.querySelector('.intro')).toBeNull()
    expect(screen.queryByText(/Every admin-privileged mutation/)).toBeNull()
  })
})

// #736 (corrected 2026-08-31): colour the action by its subject family,
// not by a mutation/refusal/routine split -- the backend's action set is
// almost entirely mutations, so that split left one bucket holding ~95%
// of rows and the log one colour again. Covered by tests so the family
// mapping can't silently rot as actions are added or renamed.
describe('AuditLog classifies the action by subject family (#736)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    appState.now = new Date('2026-08-30T12:00:00Z').getTime()
  })

  function rowHasClass(index: number, cls: string): boolean {
    return document.querySelectorAll('tbody tr')[index]?.classList.contains(cls) ?? false
  }

  it('classes access-and-identity actions (token.*, user.*) as row-identity', async () => {
    await renderLog([
      entry({ id: 1, action: 'token.revoke', target: 'ci-deploy' }),
      entry({ id: 2, action: 'user.create', target: 'newuser', timestamp: '2026-08-30T09:00:00Z' }),
    ])
    expect(rowHasClass(0, 'row-identity')).toBe(true)
    expect(rowHasClass(1, 'row-identity')).toBe(true)
  })

  it('classes engine actions (definition.*, detector.*) as row-engine', async () => {
    await renderLog([
      entry({ id: 1, action: 'definition.update', target: 'ssh-brute' }),
      entry({ id: 2, action: 'detector.update', target: 'port-scan', timestamp: '2026-08-30T09:00:00Z' }),
    ])
    expect(rowHasClass(0, 'row-engine')).toBe(true)
    expect(rowHasClass(1, 'row-engine')).toBe(true)
  })

  it('classes naming-and-coverage actions (entity.*, coverage.*) as row-naming', async () => {
    await renderLog([
      entry({ id: 1, action: 'entity.upsert', target: 'nas' }),
      entry({ id: 2, action: 'coverage.declare', target: 'core', timestamp: '2026-08-30T09:00:00Z' }),
    ])
    expect(rowHasClass(0, 'row-naming')).toBe(true)
    expect(rowHasClass(1, 'row-naming')).toBe(true)
  })

  it('classes exactly flag.clear as row-flag, not a sibling flag.* action', async () => {
    await renderLog([
      entry({ id: 1, action: 'flag.clear', target: 'port_scan:198.51.100.77' }),
      entry({ id: 2, action: 'flag.clear_all', timestamp: '2026-08-30T09:00:00Z' }),
    ])
    expect(rowHasClass(0, 'row-flag')).toBe(true)
    // Not in the family table -- falls through to the unstyled default
    // rather than borrowing flag.clear's ink for a neighbouring action.
    expect(rowHasClass(1, 'row-flag')).toBe(false)
    expect(rowHasClass(1, 'row-routine')).toBe(true)
  })

  it('classes store.retention as row-retention', async () => {
    await renderLog([entry({ id: 1, action: 'store.retention', target: '30d' })])
    expect(rowHasClass(0, 'row-retention')).toBe(true)
  })

  it('classes an accepted ingest push as row-routine, unstyled', async () => {
    await renderLog([entry({ id: 1, action: 'ingest.routeros', target: 'core' })])
    expect(rowHasClass(0, 'row-routine')).toBe(true)
  })

  it('classes a refused ingest push as row-refusal', async () => {
    await renderLog([entry({ id: 1, action: 'ingest.routeros.refused', target: 'core' })])
    expect(rowHasClass(0, 'row-refusal')).toBe(true)
  })

  it('refusal outranks its own family: a refused identity action is still row-refusal', async () => {
    await renderLog([entry({ id: 1, action: 'user.create.refused', target: 'newuser' })])
    expect(rowHasClass(0, 'row-refusal')).toBe(true)
    expect(rowHasClass(0, 'row-identity')).toBe(false)
  })

  it('an action this classifier has never seen falls to row-routine, not another family', async () => {
    await renderLog([entry({ id: 1, action: 'widget.reticulate', target: 'sprocket-9' })])
    expect(rowHasClass(0, 'row-routine')).toBe(true)
  })

  it('keeps the appended detail out of the coloured action span, so it stays body ink', async () => {
    await renderLog([entry({ id: 1, action: 'entity.upsert', target: 'nas', detail: 'reclassified as server' })])
    const action = document.querySelector('tbody .what .action')
    const detail = document.querySelector('tbody .what .detail')
    expect(action?.textContent).not.toContain('reclassified as server')
    expect(detail?.textContent).toContain('reclassified as server')
  })
})

// #1089: auditState.refresh() used to have no catch at all, and the
// "No admin actions recorded yet." message showed whenever `list` was
// empty -- including the instant after a failed fetch, which read as a
// confirmed-empty log rather than a load that never landed.
describe('AuditLog surfaces a failed fetch, not an empty log (#1089)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    appState.now = new Date('2026-08-30T12:00:00Z').getTime()
  })

  it('renders the error, and never the empty-log message, when the fetch rejects', async () => {
    vi.mocked(fetchAuditLog).mockRejectedValue(new Error('network unreachable'))
    render(AuditLog)
    await Promise.resolve()
    await Promise.resolve()
    flushSync()

    expect(screen.getByText('Could not load the audit log: network unreachable')).toBeTruthy()
    expect(screen.queryByText('No admin actions recorded yet.')).toBeNull()
  })

  it('still shows the empty-log message once a fetch actually succeeds with nothing to show', async () => {
    vi.mocked(fetchAuditLog).mockResolvedValue({ entries: [], hasMore: false })
    render(AuditLog)
    await Promise.resolve()
    await Promise.resolve()
    flushSync()

    expect(screen.getByText('No admin actions recorded yet.')).toBeTruthy()
    expect(screen.queryByText(/Could not load the audit log/)).toBeNull()
  })
})
