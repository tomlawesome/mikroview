// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/svelte'
import { flushSync, tick } from 'svelte'

// Flags.svelte itself makes no requests directly -- these stop the
// store it pulls in (flagsState) from reaching for the network when it
// initialises under jsdom.
vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchFlagEpisode: vi.fn(async () => ({ events: [], hasMore: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })),
  // Kept mocked so a test can assert the shelf never reaches for the
  // definitions catalogue any more (#768): its warming signal rides on
  // the flags response now.
  fetchDefinitions: vi.fn(async () => ({ definitions: [], coverageEvidence: { complete: true } })),
  updateDefinition: vi.fn(),
  // The learning shelf's honesty line (#640) reads the expectations
  // ledger directly on mount -- an empty ledger by default, same
  // "swallow a failure" grammar the shelf uses throughout.
  fetchExpectations: vi.fn(async () => []),
}))

import { deleteFlagVerdict, fetchDefinitions, fetchExpectations, fetchFlagEpisode, setFlagVerdict, updateFlagNote } from '../lib/api'
import { flagsState } from '../lib/flags.svelte'
import { authState } from '../lib/auth.svelte'
import { appState } from '../lib/state.svelte'
import { topologyNavState } from '../lib/topologyNav.svelte'
import { droplistNavState } from '../lib/droplistNav.svelte'
import { countryFlag } from '../lib/format'
import { labelFor } from '../lib/metricsSeries'
import type { Flag } from '../lib/types'
// Read as text for the CSS claims below, the same way
// LiveTable.svelte.test.ts proves its sticky head's supporting rules.
import flagsSource from './Flags.svelte?raw'
import { flag } from '../lib/testing/fixtures'

// jsdom has no window.matchMedia -- polyfilled before the dynamic import
// below (a static import would already have run this file's top-level
// code too late to matter), the same fix LiveTable.svelte.test.ts needs.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList
}

const { default: Flags } = await import('./Flags.svelte')
// #1150: the docket's own narrow breakpoint, driven directly rather than
// through matchMedia -- the polyfill above is a fixed `matches: false`,
// and this is the width behaviour being tested. Imported after it, like
// Flags itself: ViewportState calls matchMedia at module-load time.
const { viewportState } = await import('../lib/viewport.svelte')

function testFlag(overrides: Partial<Flag> = {}): Flag {
  return flag({
    id: 'f1',
    type: 'port_scan',
    target: '203.0.113.9',
    detail: 'd',
    count: 1,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-01-01T00:00:00Z',
    cleared: false,
    ...overrides,
  })
}

// #688: round 29 (`#s7`) ratified a *table* -- flag · where · evidence ·
// count · age -- one row per open flag, each opening as a drawer beneath
// itself. What shipped until now was a card grid with those five words
// dressed as sort heads standing over it, which is why the ratified
// language #678 added landed inside the wrong container. These
// assertions replace the card-grid ones: they pin the structure the
// record draws, so the same substitution cannot happen again quietly.
describe('the ratified flags table (#688, round 29)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ target: '198.51.100.77', detail: '20 distinct ports in 40 s', count: 20 })]
  })

  it('draws the five ratified columns in order, plus CALL IT (#780)', () => {
    render(Flags)
    flushSync()

    const heads = Array.from(document.querySelectorAll('table.ftable thead tr:first-child th')).map((th) =>
      th.textContent?.replace(/[▲▼]/g, '').trim(),
    )
    expect(heads).toEqual(['flag', 'where', 'evidence', 'count', 'age', 'call it'])
  })

  it('renders one row per open flag, carrying flag, where, evidence, count and age', () => {
    render(Flags)
    flushSync()

    const rows = document.querySelectorAll('tr.frow')
    expect(rows).toHaveLength(1)
    const cells = Array.from(rows[0].querySelectorAll('td')).map((td) => td.textContent?.trim())
    expect(cells[0]).toBe('✱ Port scan')
    expect(cells[1]).toBe('198.51.100.77')
    expect(cells[2]).toBe('20 distinct ports in 40 s')
    expect(cells[3]).toBe('20×')
    expect(cells[4]).toBeTruthy()
  })

  it('wears the flag type’s own family ink, as stripe and mark, on the row and its drawer', async () => {
    render(Flags)
    flushSync()

    // port_scan is the scan family (lib/flagPalette.ts, the record's own
    // six hexes) -- the ink rides as --ft, which the CSS turns into the
    // left stripe and the mark's colour on both row and drawer.
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.getAttribute('style')).toContain('var(--flag-scan)')
    expect(row.querySelector('.fmark')?.textContent?.trim().startsWith('✱')).toBe(true)

    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    flushSync()
    expect((document.querySelector('tr.drawer') as HTMLElement).getAttribute('style')).toContain('var(--flag-scan)')
  })

  it('opens a drawer as the very next row beneath its own row, not a panel inside a card', async () => {
    render(Flags)
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    await Promise.resolve()
    flushSync()

    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.classList.contains('open')).toBe(true)
    expect(row.nextElementSibling?.classList.contains('drawer')).toBe(true)
    expect(row.nextElementSibling?.querySelector('td')?.getAttribute('colspan')).toBe('6')
  })

  it('opens the drawer from a click anywhere on the row, as the record has it', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeTruthy()
  })

  it('leaves no card grid behind', () => {
    render(Flags)
    flushSync()

    expect(document.querySelector('.card')).toBeNull()
    expect(document.querySelector('.card-grid')).toBeNull()
  })
})

// A custom detector's type is a string the sixteen-entry label table
// cannot know. familyOf/labelFor fall back rather than index blindly;
// indexing FLAG_FAMILIES directly used to crash the render on the first
// such flag, and because the deck mounts every scene, that one flag took
// down every scene at once. This pins the render surviving.
describe('a custom detection type renders without crashing', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [
      {
        id: 'custom:198.51.100.9',
        type: 'live-custom-detection watch' as never,
        target: '198.51.100.9',
        detail: 'an operator-authored detection fired',
        count: 3,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        cleared: false,
      },
    ]
  })

  it('shows the row with the author-named type as its label', () => {
    render(Flags)
    flushSync()
    expect(screen.getByText('▲ live-custom-detection watch')).toBeTruthy()
  })
})

// #1519: AuditLog and Flags each had their own fallback for a type the
// label table does not know; both now read metricsSeries.ts's one
// labelFor. The exact fallback form is the builder's choice, so the test
// compares against labelFor itself (AuditLog.svelte.test.ts holds the
// other half, against the same function).
describe('an unknown flag type reads labelFor\'s fallback (#1519)', () => {
  it('shows labelFor(type) as the row\'s flag label', () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 'odd1', type: 'odd_custom_type' as never })]
    render(Flags)
    flushSync()
    const cell = document.querySelector('tr.frow td')
    const here = (cell?.textContent ?? '').trim().replace(/^\S+\s+/, '')
    expect(here).toBe(labelFor('odd_custom_type' as never))
  })
})

// #1519: Flags.svelte's episodeParams and filterToTarget were the same
// per-type switch twice; the target now reads through one targetParts.
describe('Flags.svelte parses a flag target in one place (#1519)', () => {
  it('has at most one per-type switch over the target-shaped types', () => {
    expect(flagsSource.split("case 'distributed_brute_force':").length - 1).toBeLessThanOrEqual(1)
  })
})

// #649, kept in the shape round 29 draws it: the column head *is* the
// sort control, and the quiet dashed row beneath the heads is the
// filter.
describe('Flags table sort and filter (#649)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [
      testFlag({
        id: 'f1',
        type: 'port_scan',
        target: '198.51.100.1',
        detail: 'twenty ports',
        count: 20,
        firstSeen: '2026-01-01T00:00:00Z',
        lastSeen: '2026-01-01T00:00:00Z',
      }),
      testFlag({
        id: 'f2',
        type: 'outbound_anomaly',
        target: '198.51.100.2',
        detail: 'mail server',
        count: 3,
        firstSeen: '2026-01-01T00:10:00Z',
        lastSeen: '2026-01-01T00:10:00Z',
      }),
    ]
  })

  // Was `.card .target`; the wheres now sit in the table's own second
  // column, so this reads them from there. Same flags, same order
  // expectations -- only the container changed.
  function rowWheres() {
    return Array.from(document.querySelectorAll('tr.frow td.k')).map((el) => el.textContent?.trim())
  }

  it('defaults to newest first (age ascending), matching the order this replaces', () => {
    render(Flags)
    flushSync()
    expect(rowWheres()).toEqual(['198.51.100.2', '198.51.100.1'])
  })

  it('clicking a sort head (count) sorts by it, and again reverses', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /^count/ }))
    flushSync()
    expect(rowWheres()).toEqual(['198.51.100.2', '198.51.100.1'])

    await fireEvent.click(screen.getByRole('button', { name: /^count/ }))
    flushSync()
    expect(rowWheres()).toEqual(['198.51.100.1', '198.51.100.2'])
  })

  it('a filter on evidence narrows the table to matching flags only', async () => {
    render(Flags)
    flushSync()

    await fireEvent.input(screen.getByLabelText('Filter by evidence'), { target: { value: 'mail' } })
    flushSync()

    expect(rowWheres()).toEqual(['198.51.100.2'])
  })

  it('says plainly when nothing matches the filters, rather than the "nothing open" empty state', async () => {
    render(Flags)
    flushSync()

    await fireEvent.input(screen.getByLabelText('Filter by where'), { target: { value: 'nobody-home' } })
    flushSync()

    expect(screen.getByText('No flags match these filters.')).toBeTruthy()
    expect(screen.queryByText('Nothing open.')).toBeNull()
  })

  // #1304 E9: the table's filter-and-sort pass (building and ordering
  // `rows`) used to read appState.now unconditionally while checking the
  // age filter and while sorting by age, which made the whole pass a
  // clock dependency -- it reran in full (re-filtering, re-grouping,
  // re-sorting) on every tick even with no age filter set and nothing
  // about the flags or filters changed. `rows`/campaign members are only
  // ever produced by calling .sort(), so a spy on it proves whether the
  // pass re-ran without timing anything (which would flake on a
  // contended runner the way #728's LiveTable test comment describes).
  it('does not re-sort the table on a clock tick alone, with no age filter set', () => {
    render(Flags)
    flushSync()

    const sortSpy = vi.spyOn(Array.prototype, 'sort')
    sortSpy.mockClear()

    appState.now += 5 * 60 * 1000
    flushSync()

    expect(sortSpy).not.toHaveBeenCalled()
    sortSpy.mockRestore()
  })

  // The flip side of the test above: an age filter is exactly the case
  // that legitimately needs the clock (a flag's matching age changes as
  // time passes), so the pass must still track it once one is set --
  // proving the short-circuit above only skips the clock when it is
  // genuinely unneeded, not always.
  it('still re-filters on a clock tick once an age filter is set', async () => {
    render(Flags)
    flushSync()

    await fireEvent.input(screen.getByLabelText('Filter by age'), { target: { value: 'm' } })
    flushSync()

    const sortSpy = vi.spyOn(Array.prototype, 'sort')
    sortSpy.mockClear()

    appState.now += 5 * 60 * 1000
    flushSync()

    expect(sortSpy).toHaveBeenCalled()
    sortSpy.mockRestore()
  })
})

// #1304 E10: each campaign row's "why these are one campaign" sentence
// used to find its own nearest same-IP outsider by scanning *every* open
// flag. Fixed by grouping every open flag by source IP once
// (activeBySourceIp), so each campaign only walks the flags sharing its
// own IP. The risk a grouping rewrite like that specifically invites is
// cross-talk between groups -- one campaign's row quoting another
// campaign's outsider, or missing its own because it looked in the wrong
// bucket -- so this pins two campaigns at different IPs, each with its
// own distinct outsider, open at once.
describe('campaign summaries stay per-campaign after the one-pass rewrite (#1304 E10)', () => {
  const now = Date.parse('2026-01-01T13:55:00Z')

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.now = now
    flagsState.clearPins()
    flagsState.list = [
      // Campaign 1, at .14: two flags inside the window, plus its own
      // outsider two hours earlier.
      testFlag({ id: 'a1', type: 'port_scan', target: '10.0.20.14', detail: 'twenty ports', count: 20, firstSeen: '2026-01-01T13:28:00Z', lastSeen: '2026-01-01T13:30:00Z' }),
      testFlag({ id: 'a2', type: 'repeated_drops', target: '10.0.20.14 -> port 445', detail: 'six drops', count: 6, firstSeen: '2026-01-01T13:40:00Z', lastSeen: '2026-01-01T13:52:00Z' }),
      testFlag({ id: 'a-outsider', type: 'activity_spike', target: '10.0.20.14', detail: 'busy hour', count: 300, firstSeen: '2026-01-01T11:10:00Z', lastSeen: '2026-01-01T11:50:00Z' }),
      // Campaign 2, at a different IP entirely: two flags inside the
      // window, plus a *different* outsider at a different distance.
      testFlag({ id: 'b1', type: 'port_scan', target: '10.0.30.2', detail: 'ten ports', count: 10, firstSeen: '2026-01-01T13:20:00Z', lastSeen: '2026-01-01T13:22:00Z' }),
      testFlag({ id: 'b2', type: 'repeated_drops', target: '10.0.30.2 -> port 22', detail: 'four drops', count: 4, firstSeen: '2026-01-01T13:35:00Z', lastSeen: '2026-01-01T13:36:00Z' }),
      testFlag({ id: 'b-outsider', type: 'outbound_anomaly', target: '10.0.30.2', detail: 'mail out', count: 3, firstSeen: '2026-01-01T12:00:00Z', lastSeen: '2026-01-01T12:05:00Z' }),
    ]
  })

  function campaigns() {
    return Array.from(document.querySelectorAll('tr.frow.camp')) as HTMLElement[]
  }

  it("names each campaign's own outsider, never the other campaign's", async () => {
    render(Flags)
    flushSync()

    const rows = campaigns()
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      await fireEvent.click(row)
    }
    flushSync()

    const rules = Array.from(document.querySelectorAll('tr.crule td')).map((td) => td.textContent?.replace(/\s+/g, ' ').trim())
    const ruleFor14 = rules.find((r) => r?.includes("10.0.20.14's"))
    const ruleFor30 = rules.find((r) => r?.includes("10.0.30.2's"))

    expect(ruleFor14).toContain("10.0.20.14's ACTIVITY SPIKE at 11:10 is 1 h from these, so it keeps its own row.")
    expect(ruleFor30).toContain("10.0.30.2's OUTBOUND ANOMALY at 12:00 is 1 h from these, so it keeps its own row.")
    // Neither row's sentence mentions the other campaign's IP or outsider.
    expect(ruleFor14).not.toContain('10.0.30.2')
    expect(ruleFor30).not.toContain('10.0.20.14')
  })
})

// #653's tiers, on the ratified surface: clearing a flag is a normal
// operational action (user tier), not an owner-level one -- only a
// viewer, the tier below user, must see none of it. Hidden, never
// disabled. The verdict row this describe used to also cover is not on
// this surface at all any more (#688's gap list); flagsState's own
// judge/undo tests are untouched in lib/flags.svelte.test.ts.
describe('Flags tiers (#653)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    flagsState.list = [testFlag()]
    authState.username = 'kai'
  })

  it('a viewer gets no way to judge a flag -- absent, not disabled', async () => {
    authState.state = 'authenticated'
    authState.role = 'viewer'
    render(Flags)
    flushSync()

    expect(screen.queryByRole('button', { name: /expected/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /checked/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /investigate/ })).toBeNull()

    // The drawer is still reachable -- a viewer may read the evidence,
    // just not act on it.
    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    await Promise.resolve()
    flushSync()
    expect(document.querySelector('tr.drawer')).toBeTruthy()
  })

  it('a user gets all three verdicts on a fresh flag', () => {
    authState.state = 'authenticated'
    authState.role = 'user'
    render(Flags)
    flushSync()

    expect(screen.getByRole('button', { name: /expected/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /checked/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /investigate/ })).toBeTruthy()
  })
})

// #678: the drawer's headline, story and episode shape -- generated per
// flag type from the evidence the flag already carries (flagNarrative.ts,
// episodeShape.ts each have their own direct unit tests; these confirm
// the component actually wires them in, not just that the functions work
// in isolation). Unchanged by #688 except for the container they now
// live in: the drawer row beneath the flag's own row.
describe('the drawer: headline, story and episode shape (#678)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [
      testFlag({
        type: 'port_scan',
        target: '198.51.100.77',
        evidence: { ports: [1000, 1001, 1002] },
        firstSeen: '2026-01-01T13:41:00Z',
        lastSeen: '2026-01-01T13:41:40Z',
      }),
    ]
  })

  async function openDrawer() {
    render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    await Promise.resolve()
    flushSync()
  }

  it('shows the generated headline and story, not just the raw evidence line', async () => {
    await openDrawer()

    expect(document.querySelector('.headline')?.textContent).toBe('One source, three doors.')
    expect(document.querySelector('.story')?.textContent).toContain('198.51.100.77')
  })

  it('shows a non-empty episode shape derived from the flag before the episode fetch resolves richer data', async () => {
    await openDrawer()

    const shape = document.querySelector('.side .span')?.textContent ?? ''
    expect(shape.length).toBeGreaterThan(0)
  })

  it('once the real episode resolves, the shape reflects its actual per-event timestamps', async () => {
    // Five events inside a forty-second window -- port_scan's own
    // shape (see episodeShape.test.ts): short burst, second precision.
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [0, 8, 16, 24, 40].map((s, i) => ({
        id: i,
        time: `2026-01-01T13:41:${String(s).padStart(2, '0')}Z`,
        deviceId: 'd1',
        sourceIp: '198.51.100.77',
        action: 'drop' as const,
        ruleLabel: 'wan-in-drop',
        chain: 'input',
        raw: '',
      })),
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T13:40:00Z',
      serverTime: '2026-01-01T13:42:00Z',
    })
    await openDrawer()
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('.side .span')?.textContent).toMatch(/→/)
  })

  it('draws the matched log lines verbatim in the drawer', async () => {
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [
        {
          id: 1,
          time: '2026-01-01T13:41:42Z',
          deviceId: 'd1',
          sourceIp: '198.51.100.77',
          action: 'drop' as const,
          ruleLabel: 'wan-in-drop',
          chain: 'input',
          raw: '',
          srcIp: '198.51.100.77',
          dstIp: '203.0.113.7',
          dstPort: 1019,
        },
      ],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T13:40:00Z',
      serverTime: '2026-01-01T13:42:00Z',
    })
    await openDrawer()
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('.lines')?.textContent).toContain('198.51.100.77->203.0.113.7:1019')
  })
})

// #791 (restoring #654): the drawer's per-host evidence pairs -- the
// (host, port) combinations actually observed together, grouped one row
// per host, never a flat host:port list and never a cross-product that
// implies combinations never seen. Dropped by 68fd460's round-29
// rebuild; #791 placed it closing the drawer's left column, with #750's
// ruled truncation foot landing with the list it closes.
describe('the drawer: evidence pairs by host (#791, #654)', () => {
  // Five observed pairs across three hosts -- the same shape
  // live-evidence-pairs.mjs's assertion 6 feeds (5 pairs, 3 hosts,
  // 9 cross-product combinations), so the two tests state one claim.
  const fivePairs = [
    { host: '192.168.2.10', port: 3389 },
    { host: '192.168.2.10', port: 22 },
    { host: '192.168.2.11', port: 22 },
    { host: '192.168.2.11', port: 445 },
    { host: '192.168.2.12', port: 3389 },
  ]

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })
    authState.state = 'authenticated'
    authState.role = 'admin'
  })

  async function openDrawer() {
    render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    await Promise.resolve()
    flushSync()
  }

  it('groups the pairs one row per host -- three rows, not five per pair or nine per combination', async () => {
    flagsState.list = [
      testFlag({ type: 'critical_port', evidence: { ports: [22, 445, 3389], pairs: fivePairs } }),
    ]
    await openDrawer()

    const rows = Array.from(document.querySelectorAll('.ev-pair-row'))
    expect(rows.length).toBe(3)
    // Each host's row carries that host's own ports, ascending -- the
    // display unit #654 ratified (groupPairsByHost's HostPortGroup).
    expect(rows[0]?.textContent).toContain('192.168.2.10')
    expect(rows[0]?.textContent).toContain('22, 3389')
    expect(rows[1]?.textContent).toContain('192.168.2.11')
    expect(rows[1]?.textContent).toContain('22, 445')
    expect(rows[2]?.textContent).toContain('192.168.2.12')
    expect(rows[2]?.textContent).toContain('3389')
  })

  it('closes a truncated list with the ruled foot, spelling a floor out as "at least"', async () => {
    flagsState.list = [
      testFlag({ type: 'critical_port', evidence: { pairs: fivePairs, pairsTotal: 8 } }),
    ]
    await openDrawer()

    expect(document.querySelector('.ev-foot')?.textContent).toBe('5 of 8 pairs')
  })

  it('says "at least" when the total is itself a floor', async () => {
    flagsState.list = [
      testFlag({ type: 'critical_port', evidence: { pairs: fivePairs, pairsTotal: 8, pairsTotalIsFloor: true } }),
    ]
    await openDrawer()

    expect(document.querySelector('.ev-foot')?.textContent).toBe('5 of at least 8 pairs')
  })

  it('draws no foot when nothing was cut', async () => {
    flagsState.list = [
      testFlag({ type: 'critical_port', evidence: { pairs: fivePairs } }),
    ]
    await openDrawer()
    expect(document.querySelectorAll('.ev-pair-row').length).toBe(3)
    expect(document.querySelector('.ev-foot')).toBeNull()
  })

  it('draws no panel at all for a flag without pairs', async () => {
    flagsState.list = [testFlag({ type: 'port_scan', evidence: { ports: [1000, 1001] } })]
    await openDrawer()
    expect(document.querySelector('.evpairs')).toBeNull()
    expect(document.querySelectorAll('.ev-pair-row').length).toBe(0)
  })
})

// #678's third item: "where" is a link into the topography at its
// sensible level, not the live stream -- filterToTarget/appState.view =
// 'live' (still used by "open in stream" in the drawer) is no longer
// what the where value itself does.
describe('"where" links into the topography, not the stream (#678)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ target: '198.51.100.77' })]
    appState.view = 'flags'
  })

  it('clicking the where value opens the topography rather than the live stream', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: '198.51.100.77' }))
    flushSync()

    expect(appState.view).toBe('topography')
  })

  it('does not toggle the drawer on its way past the row', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: '198.51.100.77' }))
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeNull()
  })
})

// #1199: the country flag beside "where" and the IP lookup inside the
// drawer, both already living on the Stream row/sheet -- e51193b2 (#1200)
// did the row/sheet side, this is the flags table's own surface.
describe('the country flag and IP lookup on a flag row (#1199)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.view = 'flags'
  })

  it('shows the country flag beside "where" when the flag carries a code', () => {
    flagsState.list = [testFlag({ target: '198.51.100.77', country: 'DE' })]
    render(Flags)
    flushSync()

    expect(document.querySelector('tr.frow td.k .geo')?.textContent).toBe(countryFlag('DE'))
  })

  it('renders no flag at all when the flag carries no country code', () => {
    flagsState.list = [testFlag({ target: '198.51.100.77' })]
    render(Flags)
    flushSync()

    expect(document.querySelector('tr.frow td.k .geo')).toBeNull()
  })

  it('carries the IP lookup button in the drawer for a public address', async () => {
    flagsState.list = [testFlag({ target: '198.51.100.77' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /the drawer for this flag/ }))
    flushSync()

    expect(screen.getByTitle('Investigate 198.51.100.77')).toBeTruthy()
  })

  it('carries no IP lookup button in the drawer for a target with no public address', () => {
    // rule_spike's target is a rule label, not an IP -- extractSourceIp
    // returns null, so there is nothing for IpInvestigateButton to key
    // off (same gate as EventDetailSheet.svelte's isPublicIp check).
    flagsState.list = [testFlag({ type: 'rule_spike', target: 'drop-bad-actors' })]
    render(Flags)
    flushSync()

    const drawerButton = screen.queryByRole('button', { name: /the drawer for this flag/ })
    if (drawerButton) fireEvent.click(drawerButton)
    flushSync()

    expect(document.querySelector('[title^="Investigate "]')).toBeNull()
  })
})

// Round 26/29's honest empty state, drawn as `.caempty`: zero open is a
// fact with a history, not a blank.
describe('the empty state (round 26/29)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
  })

  it('says nothing has been flagged yet when no flag has ever cleared', () => {
    flagsState.list = []
    render(Flags)
    flushSync()

    expect(screen.getByText('Nothing open.')).toBeTruthy()
    expect(screen.getByText(/Nothing has been flagged yet/)).toBeTruthy()
    expect(document.querySelector('table.ftable')).toBeNull()
  })

  it('says when the last clear happened, and offers the audit log to an admin', () => {
    flagsState.list = [testFlag({ cleared: true, clearedAt: '2026-01-01T13:58:00Z' })]
    render(Flags)
    flushSync()

    expect(screen.getByText('Nothing open.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'audit log' })).toBeTruthy()
  })
})

// #724's second click: a dial panel row on the topography hands off which
// flag it was through topologyNavState.pendingFlagId (topologyNav.svelte.ts)
// rather than just switching the view -- this is the tab side that
// consumes it.
describe('opening a flag drawer from the topography dial (#724)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 'f1', target: '198.51.100.1' }), testFlag({ id: 'f2', target: '198.51.100.2' })]
    topologyNavState.pendingFlagId = null
  })

  it("opens that flag's drawer on arrival, through the same episode-fetch path a click on the row would use, and clears the pending selection", async () => {
    topologyNavState.pendingFlagId = 'f2'
    render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()

    const rows = document.querySelectorAll('tr.frow')
    expect(rows[1].classList.contains('open')).toBe(true)
    expect(rows[0].classList.contains('open')).toBe(false)
    expect(rows[1].nextElementSibling?.classList.contains('drawer')).toBe(true)
    expect(fetchFlagEpisode).toHaveBeenCalledWith(expect.objectContaining({ ip: '198.51.100.2' }))
    expect(topologyNavState.pendingFlagId).toBeNull()
  })

  it('a pending id that matches nothing lands on the tab with no drawer open and no error', () => {
    topologyNavState.pendingFlagId = 'no-such-flag'
    render(Flags)
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeNull()
    expect(topologyNavState.pendingFlagId).toBeNull()
  })

  // The part that rots if it's missed (#724's own Care note): once the
  // dial's row has been followed and its drawer opened, a later, ordinary
  // visit to this tab -- not through the dial -- must not silently reopen
  // it. Simulated here the same way the deck's own keep-alive card
  // lifecycle would produce it: the tab's component is torn down when the
  // docket scrolls out of view, and freshly built again on a later visit.
  it('does not reopen a drawer on a later, unrelated visit to the tab', async () => {
    topologyNavState.pendingFlagId = 'f1'
    const { unmount } = render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()
    expect(document.querySelector('tr.drawer')).toBeTruthy()
    expect(topologyNavState.pendingFlagId).toBeNull()

    unmount()

    // A plain, later visit to the flags tab -- nothing pending this time.
    render(Flags)
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeNull()
  })
})

// #654's evidence panel is not tested here any more, and that is
// deliberate rather than an oversight. Round 30's drawer shows the
// generated narrative, the episode's shape and the matched lines -- not
// the raw evidence the old panel listed -- so the host:port pairs #654
// added have no surface in this component to assert against. The
// backend work is untouched and the grouping logic keeps its own tests
// in lib/evidencePairs.test.ts. The missing home is recorded on #691.

// The learning shelf (#642): provisional flags -- raised while their
// baseline was still warming -- live in their own bounded section below
// the settled table, hatched AND worded (#616: never meaning by colour
// alone), absent when empty and nothing is warming. See the issue body's
// ruling for why it is not a fourth docket tab and not interleaved.
describe('the learning shelf (#642)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'user'
    authState.username = 'kai'
    flagsState.list = []
    // #768: the warming signal is a field on the flags response, so the
    // shelf's default here is "the server says nothing is warming".
    flagsState.baselinesWarming = false
  })

  it('a provisional flag renders on the shelf, not in the settled table', () => {
    flagsState.list = [
      testFlag({ id: 's1', target: '198.51.100.1' }),
      testFlag({ id: 'p1', target: '198.51.100.2', provisional: true }),
    ]
    render(Flags)
    flushSync()

    const settled = document.querySelector('section[aria-label^="Active flags"]') as HTMLElement
    const shelf = document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement
    expect(shelf).toBeTruthy()
    expect(settled.querySelectorAll('tr.frow')).toHaveLength(1)
    expect(settled.textContent).toContain('198.51.100.1')
    expect(shelf.querySelectorAll('tr.frow')).toHaveLength(1)
    expect(shelf.textContent).toContain('198.51.100.2')
  })

  it('is absent when nothing is provisional and no baseline is warming', () => {
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    expect(document.querySelector('section[aria-label^="Learning shelf"]')).toBeNull()
  })

  it('wears the word "provisional" on the row and the hatch class, never colour alone', () => {
    flagsState.list = [testFlag({ id: 'p1', provisional: true })]
    render(Flags)
    flushSync()

    const row = document.querySelector('section[aria-label^="Learning shelf"] tr.frow') as HTMLElement
    expect(row.classList.contains('provisional')).toBe(true)
    expect(row.querySelector('.ptag')?.textContent?.trim()).toBe('provisional')
  })

  it("the shelf's own heading carries its number", () => {
    flagsState.list = [
      testFlag({ id: 'p1', target: '198.51.100.2', provisional: true }),
      testFlag({ id: 'p2', target: '198.51.100.3', provisional: true }),
    ]
    render(Flags)
    flushSync()

    expect(screen.getByText(/2 provisional/)).toBeTruthy()
  })

  it('a warming baseline with no provisional flags states the case in the learning notice (#1598), not on a shelf', async () => {
    flagsState.baselinesWarming = true
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    expect(await screen.findByText(/still learning what is normal/)).toBeTruthy()
    // The notice carries the words; with nothing provisional there is no shelf (#1598).
    expect(document.querySelector('section[aria-label^="Learning shelf"]')).toBeNull()
  })

  it('a viewer gets the learning notice too -- #768 made the signal viewer-readable', async () => {
    authState.role = 'viewer'
    flagsState.baselinesWarming = true
    // A well-stocked ledger (#640), so the shelf's other reason to
    // appear -- the early-noise honesty line -- stays out of this
    // assertion, which is about the warming signal alone.
    vi.mocked(fetchExpectations).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, type: 'port_scan', target: `198.51.100.${i}` })) as never,
    )
    flagsState.list = []
    render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(await screen.findByText(/still learning what is normal/)).toBeTruthy()
    // The shelf no longer reaches for the definitions catalogue at all:
    // one surface, one request (#768).
    expect(fetchDefinitions).not.toHaveBeenCalled()
  })

  it('says nothing when the server did not answer the warming question -- absence, not "settled"', async () => {
    flagsState.baselinesWarming = undefined
    vi.mocked(fetchExpectations).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, type: 'port_scan', target: `198.51.100.${i}` })) as never,
    )
    flagsState.list = []
    render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('section[aria-label^="Learning shelf"]')).toBeNull()
  })

  it('the settled empty state points at an occupied shelf instead of claiming nothing was flagged', () => {
    flagsState.list = [testFlag({ id: 'p1', provisional: true })]
    render(Flags)
    flushSync()

    expect(screen.getByText('Nothing open.')).toBeTruthy()
    expect(screen.getByText(/learning shelf below/)).toBeTruthy()
    expect(screen.queryByText(/Nothing has been flagged yet/)).toBeNull()
  })

  // #780 moved the trio out of the drawer and onto the row itself (a
  // row's verb, not a drawer's), so a shelf row's chips are reached
  // directly -- no need to open the drawer first any more.
  it("a shelf row's chips call checked, stamp it in place, and offer undo -- no drawer involved", async () => {
    const judged = testFlag({
      id: 'p1',
      provisional: true,
      cleared: true,
      clearedAt: '2026-01-01T00:01:00Z',
      verdict: 'checked' as const,
      verdictBy: 'kai',
      verdictAt: '2026-01-01T00:01:00Z',
    })
    vi.mocked(setFlagVerdict).mockResolvedValue(judged as never)
    flagsState.list = [testFlag({ id: 'p1', provisional: true })]
    render(Flags)
    flushSync()

    const shelf = document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement
    await fireEvent.click(within(shelf).getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('p1', 'checked', '')
    expect(within(shelf).getByText('checked', { selector: '.stamp' })).toBeTruthy()
    expect(within(shelf).getByRole('button', { name: 'undo' })).toBeTruthy()
    // The row stays -- pinned in place, dimmed -- rather than vanishing
    // the instant the server marks it cleared (the recently-cleared
    // list, in place).
    expect(shelf.querySelector('tr.frow.fdone')).toBeTruthy()
  })

  it('a viewer gets no verdict chips on a shelf row', () => {
    authState.role = 'viewer'
    flagsState.list = [testFlag({ id: 'p1', provisional: true })]
    render(Flags)
    flushSync()

    const shelf = document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement
    expect(within(shelf).queryByRole('button', { name: /checked/ })).toBeNull()
    expect(within(shelf).queryByRole('button', { name: /expected/ })).toBeNull()
    expect(within(shelf).queryByRole('button', { name: /investigate/ })).toBeNull()
  })
})

// The learning shelf's early-noise honesty line (#640): while the
// expectations ledger is thin (fewer than five recorded), the shelf
// says so in words, rather than leaving a noisy inbox unexplained.
describe('the learning shelf states the early-noise honesty line (#640)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchDefinitions).mockResolvedValue({ definitions: [], coverageEvidence: { complete: true } } as never)
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'user'
    authState.username = 'kai'
    flagsState.list = []
    // #768: the warming signal is a field on the flags response, so the
    // shelf's default here is "the server says nothing is warming".
    flagsState.baselinesWarming = false
  })

  it('with no expectations recorded yet, the shelf shows the early-noise line', async () => {
    vi.mocked(fetchExpectations).mockResolvedValue([])
    render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()

    const shelf = document.querySelector('section[aria-label^="Learning shelf"]') as HTMLElement
    expect(shelf).toBeTruthy()
    expect(shelf.textContent).toContain('Flags will be noisy')
  })

  it('with five or more expectations recorded and nothing provisional or warming, the line is absent', async () => {
    vi.mocked(fetchExpectations).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, type: 'port_scan', target: `198.51.100.${i}` })) as never,
    )
    render(Flags)
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('section[aria-label^="Learning shelf"]')).toBeNull()
  })

  it('a rejected fetch renders no line and does not throw', async () => {
    vi.mocked(fetchExpectations).mockRejectedValue(new Error('boom'))
    expect(() => render(Flags)).not.toThrow()
    flushSync()
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('section[aria-label^="Learning shelf"]')).toBeNull()
  })
})

// #780 (rounds 34-35) put the verdicts on every open row's own CALL IT
// column, gated on canEdit alone. #640 replaced what they say: a fresh
// flag offers expected · checked · investigate, an investigated one
// expected · resolved.
describe('CALL IT: the four verdicts on the row (#780, #640)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'alex'
  })

  it('a fresh flag offers expected · checked · investigate, with no drawer open', () => {
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    const settled = document.querySelector('section[aria-label^="Active flags"]') as HTMLElement
    expect(document.querySelector('tr.drawer')).toBeNull()
    expect(within(settled).getByRole('button', { name: /expected/ })).toBeTruthy()
    expect(within(settled).getByRole('button', { name: /checked/ })).toBeTruthy()
    expect(within(settled).getByRole('button', { name: /investigate/ })).toBeTruthy()
    // The verdicts #640 removed, gone from the row rather than renamed.
    expect(within(settled).queryByRole('button', { name: /noise/ })).toBeNull()
    expect(within(settled).queryByRole('button', { name: /clear with a note/ })).toBeNull()
    expect(within(settled).queryByRole('button', { name: /never again/ })).toBeNull()
  })

  it('an investigated flag offers expected · resolved instead, and stays open', () => {
    flagsState.list = [
      testFlag({ id: 's1', verdict: 'investigate', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }),
    ]
    render(Flags)
    flushSync()

    const settled = document.querySelector('section[aria-label^="Active flags"]') as HTMLElement
    expect(within(settled).getByRole('button', { name: /expected/ })).toBeTruthy()
    expect(within(settled).getByRole('button', { name: /resolved/ })).toBeTruthy()
    expect(within(settled).queryByRole('button', { name: /checked/ })).toBeNull()
    expect(within(settled).queryByRole('button', { name: /investigate$/ })).toBeNull()

    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.classList.contains('investigating')).toBe(true)
    expect(row.classList.contains('fdone')).toBe(false)
    expect(row.querySelector('.openc')).toBeTruthy()
  })

  it('calling resolved from an investigated row clears it', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'resolved', verdictBy: 'alex', verdictAt: '2026-01-01T00:02:00Z' }) as never,
    )
    flagsState.list = [
      testFlag({ id: 's1', verdict: 'investigate', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }),
    ]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /resolved/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'resolved', '')
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.querySelector('.stamp.resolved')?.textContent).toBe('resolved')
    expect(row.classList.contains('fdone')).toBe(true)
  })

  it('a viewer gets no chips, only the caret, in the settled table', () => {
    authState.role = 'viewer'
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    const settled = document.querySelector('section[aria-label^="Active flags"]') as HTMLElement
    expect(within(settled).queryByRole('button', { name: /expected/ })).toBeNull()
    expect(within(settled).getByRole('button', { name: /the drawer for this flag/ })).toBeTruthy()
  })

  it('a chip click never toggles the drawer on its way past the row', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(testFlag({ id: 's1', cleared: true, verdict: 'checked' }) as never)
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('tr.drawer')).toBeNull()
  })

  it('calling checked stamps the row, flashes/dims it, and offers undo, which restores the chips', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'checked', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }) as never,
    )
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'checked', '')
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.classList.contains('struck')).toBe(true)
    expect(row.classList.contains('fdone')).toBe(true)
    expect(row.querySelector('.stamp.checked')?.textContent).toBe('checked')
    // The caret is gone from a judged-and-cleared row (round 35's
    // close(r)) -- only the stamp and its undo remain.
    expect(row.querySelector('.openc')).toBeNull()

    vi.mocked(deleteFlagVerdict).mockResolvedValue(testFlag({ id: 's1', cleared: false }) as never)
    await fireEvent.click(screen.getByRole('button', { name: 'undo' }))
    await Promise.resolve()
    flushSync()

    expect(deleteFlagVerdict).toHaveBeenCalledWith('s1')
    expect(document.querySelector('.stamp')).toBeNull()
    expect(screen.getByRole('button', { name: /checked/ })).toBeTruthy()
  })

  // #1841: lets settled promise chains run, with no timer.
  async function settle() {
    for (let i = 0; i < 50; i++) await Promise.resolve()
    flushSync()
  }

  it('an undo whose answer says the flag is cleared with no verdict (cleared by someone else) takes the row out of the table (#1841)', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'checked', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }) as never,
    )
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await settle()
    expect(document.querySelector('tr.frow')).toBeTruthy()

    vi.mocked(deleteFlagVerdict).mockResolvedValue(testFlag({ id: 's1', cleared: true }) as never)
    await fireEvent.click(screen.getByRole('button', { name: 'undo' }))
    await settle()

    expect(deleteFlagVerdict).toHaveBeenCalledWith('s1')
    expect(document.querySelector('tr.frow')).toBeNull()
    expect(screen.queryByRole('button', { name: 'undo' })).toBeNull()
  })

  it('a failed first call while a second change on the row is waiting leaves the row in the table (#1841)', async () => {
    let rejectFirst!: (e: Error) => void
    vi.mocked(setFlagVerdict).mockReturnValueOnce(new Promise((_, rej) => (rejectFirst = rej)) as never)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(
      testFlag({ id: 's1', cleared: true, verdict: 'resolved', verdictBy: 'alex', verdictAt: '2026-01-01T00:02:00Z' }) as never,
    )
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /investigate/ }))
    await settle()
    await fireEvent.click(screen.getByRole('button', { name: /resolved/ }))
    await settle()
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)

    rejectFirst(new Error('first failed'))
    await settle()

    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row).toBeTruthy()
    expect(row.querySelector('.stamp.resolved')).toBeTruthy()
  })

  it('calling expected records the expectation through the same verdict call, and clears the flag', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'expected', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }) as never,
    )
    flagsState.list = [testFlag({ id: 's1', size: 30 })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /expected/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'expected', '')
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.querySelector('.stamp.expected')?.textContent).toBe('expected')
    expect(row.classList.contains('fdone')).toBe(true)
  })

  it('calling investigate keeps the row open, switches its chips, and leads the story with it', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', verdict: 'investigate', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }) as never,
    )
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    await fireEvent.click(screen.getByRole('button', { name: /investigate/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'investigate', '')
    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row.classList.contains('investigating')).toBe(true)
    // Investigate never sets `cleared`, so the row is not dimmed away.
    expect(row.classList.contains('fdone')).toBe(false)
    expect(row.querySelector('.openc')).toBeTruthy()
    expect(screen.getByRole('button', { name: /resolved/ })).toBeTruthy()

    await fireEvent.click(row)
    flushSync()
    expect(document.querySelector('.story .called')?.textContent).toContain('Being investigated since')
  })

  it('a returning flag says what was expected and what it saw (#640)', () => {
    flagsState.list = [testFlag({ id: 's1', size: 120, expectedSize: 30 })]
    render(Flags)
    flushSync()

    expect(screen.getByText('expected up to 30, saw 120')).toBeTruthy()
  })

  it('a re-fire on a checked pair says when it was checked and that it was fine', () => {
    flagsState.list = [testFlag({ id: 's1', priorVerdict: 'checked', priorVerdictAt: '2026-09-02T09:00:00Z' })]
    render(Flags)
    flushSync()

    const note = document.querySelector('.returned')?.textContent ?? ''
    expect(note).toContain('you checked this on')
    expect(note).toContain('and found it fine')
  })

  it("a re-fire on a resolved pair says it's back", () => {
    flagsState.list = [testFlag({ id: 's1', priorVerdict: 'resolved', priorVerdictAt: '2026-09-02T09:00:00Z' })]
    render(Flags)
    flushSync()

    const note = document.querySelector('.returned')?.textContent ?? ''
    expect(note).toContain('resolved on')
    expect(note).toContain("it's back")
  })

  it('a flag with no history behind it says nothing extra', () => {
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    expect(document.querySelector('.returned')).toBeNull()
  })
})

// #1232 (round 59): the note band across the bottom of the drawer.
// Write first, judge second -- the box is there while you look at the
// flag, and what is in it goes with the verdict you then click.
describe('the drawer’s note (#1232, round 59)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'alex'
  })

  async function openDrawer(f: Flag) {
    flagsState.list = [f]
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
    return document.querySelector('tr.drawer') as HTMLElement
  }

  it('what you type in the box travels with the verdict you click next', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'checked', note: 'all on the block list already' }) as never,
    )
    const drawer = await openDrawer(testFlag({ id: 's1' }))

    const box = drawer.querySelector('#note-s1') as HTMLTextAreaElement
    expect(box).toBeTruthy()
    expect(drawer.querySelector('.note .nhint')?.textContent).toContain('goes if the verdict is undone')

    await fireEvent.input(box, { target: { value: 'all on the block list already' } })
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'checked', 'all on the block list already')
  })

  // #1218 audit finding 8: the draft used to be deleted synchronously
  // before the verdict call was even awaited, win or lose. judgeAndClear
  // reverts the flag's own note on a failed call, so noteText(f) had
  // nothing left to fall back to but the pre-verdict note -- what the
  // operator typed was gone, with no way to recover it for a retry.
  it('keeps what was typed in the box when the verdict call fails', async () => {
    vi.mocked(setFlagVerdict).mockRejectedValue(new Error('network unreachable'))
    const drawer = await openDrawer(testFlag({ id: 's1' }))

    const box = drawer.querySelector('#note-s1') as HTMLTextAreaElement
    await fireEvent.input(box, { target: { value: 'still checking this one' } })
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    await Promise.resolve()
    flushSync()

    // The drawer collapses on the click regardless of outcome -- reopen
    // it to read back what the box now holds.
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
    const reopened = document.querySelector('tr.drawer') as HTMLElement
    expect((reopened.querySelector('#note-s1') as HTMLTextAreaElement).value).toBe('still checking this one')
  })

  it('editing the note on an already-judged flag saves it on blur', async () => {
    vi.mocked(updateFlagNote).mockResolvedValue(testFlag({ id: 's1', note: 'reworded' }) as never)
    const drawer = await openDrawer(
      testFlag({
        id: 's1',
        verdict: 'investigate',
        verdictBy: 'alex',
        verdictAt: '2026-01-01T00:01:00Z',
        note: 'first go',
      }),
    )

    const box = drawer.querySelector('#note-s1') as HTMLTextAreaElement
    expect(box.value).toBe('first go')

    await fireEvent.input(box, { target: { value: 'reworded' } })
    await fireEvent.blur(box)
    await Promise.resolve()
    flushSync()

    expect(updateFlagNote).toHaveBeenCalledWith('s1', 'reworded')
  })

  it('an unchanged box saves nothing on blur', async () => {
    const drawer = await openDrawer(
      testFlag({ id: 's1', verdict: 'investigate', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z', note: 'first go' }),
    )

    await fireEvent.blur(drawer.querySelector('#note-s1') as HTMLTextAreaElement)
    await Promise.resolve()
    flushSync()

    expect(updateFlagNote).not.toHaveBeenCalled()
  })

  it('a returning flag reads back what was written last time, in full, above the box', async () => {
    const drawer = await openDrawer(
      testFlag({
        id: 's1',
        priorVerdict: 'checked',
        priorVerdictAt: '2026-09-02T09:00:00Z',
        priorNote: 'Checked the upstream block list — every source already on it. Left it alone.',
      }),
    )

    const label = drawer.querySelector('.prior .plab')?.textContent?.replace(/\s+/g, ' ').trim()
    expect(label).toContain('you wrote last time · checked')
    // formatDayMonth follows the runtime's locale ("2 Sep" here, "Sep 2"
    // on the CI runner), so assert the parts the way format.test.ts does.
    expect(label).toContain('2')
    expect(label).toContain('Sep')
    expect(drawer.querySelector('.prior p')?.textContent).toBe(
      'Checked the upstream block list — every source already on it. Left it alone.',
    )
    // The read-back introduces the empty box rather than replacing it:
    // this firing gets its own note.
    expect((drawer.querySelector('#note-s1') as HTMLTextAreaElement).value).toBe('')
  })

  it('a viewer reads a note but cannot write one', async () => {
    authState.role = 'viewer'
    const drawer = await openDrawer(
      testFlag({ id: 's1', verdict: 'investigate', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z', note: 'alex’s own' }),
    )

    const box = drawer.querySelector('#note-s1') as HTMLTextAreaElement
    expect(box.value).toBe('alex’s own')
    expect(box.readOnly).toBe(true)
    expect(drawer.querySelector('.note .nhint')).toBeNull()
  })

  it('an unjudged flag a viewer opens offers no box at all', async () => {
    authState.role = 'viewer'
    const drawer = await openDrawer(testFlag({ id: 's1' }))

    expect(drawer.querySelector('.note')).toBeNull()
  })
})

// #641: "Resolved — undo · watch for this". The offer rides on the undo
// line a resolved flag already leaves behind, and it is an offer -- the
// operator can decline, and the flag stays resolved.
describe("the resolved row's offer of a watcher (#641)", () => {
  const paired = { pairs: [{ host: '192.168.1.10', port: 445 }], pairsTotal: 1 }

  // A judged row stays in place, dimmed with its stamp and undo, only
  // for the flag this session judged -- so every case here goes through
  // the click rather than starting from an already-resolved flag, which
  // the table filters away.
  async function resolveIt(evidence: Flag['evidence'] = paired) {
    flagsState.list = [
      testFlag({
        id: 's1',
        type: 'internal_recon',
        target: '192.168.1.50',
        evidence,
        verdict: 'investigate',
        verdictBy: 'alex',
        verdictAt: '2026-09-02T09:00:00Z',
      }),
    ]
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({
        id: 's1',
        type: 'internal_recon',
        target: '192.168.1.50',
        evidence,
        cleared: true,
        verdict: 'resolved',
        verdictBy: 'alex',
        verdictAt: '2026-09-02T09:01:00Z',
      }) as never,
    )
    render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /resolved/ }))
    await Promise.resolve()
    flushSync()
  }

  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.view = 'flags'
    topologyNavState.pendingWatchDraft = null
  })

  it('offers "watch for this" beside undo once a flag is resolved', async () => {
    await resolveIt()

    const done = document.querySelector('.vdone') as HTMLElement
    expect(done.textContent?.replace(/\s+/g, ' ').trim()).toBe('resolved undo · watch for this')
  })

  it('opens the watchlist draft prefilled, and remembers to come back here', async () => {
    await resolveIt()

    await fireEvent.click(screen.getByRole('button', { name: 'watch for this' }))
    flushSync()

    expect(topologyNavState.pendingWatchDraft).toEqual({
      who: '192.168.1.50',
      toward: '192.168.1.10 · :445',
      mode: 'expect',
      provenance: expect.stringContaining('From the last firing window'),
      returnTo: 'flags',
    })
    expect(appState.view).toBe('watchlist')
  })

  it('offers nothing to watch where the flag recorded no pairs', async () => {
    await resolveIt({ ports: [22, 23] })

    expect(screen.queryByRole('button', { name: 'watch for this' })).toBeNull()
    expect(screen.getByRole('button', { name: 'undo' })).toBeTruthy()
  })

  it('offers it only on resolved, not on the other verdicts that clear', async () => {
    flagsState.list = [testFlag({ id: 's1', type: 'internal_recon', target: '192.168.1.50', evidence: paired })]
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({
        id: 's1',
        type: 'internal_recon',
        target: '192.168.1.50',
        evidence: paired,
        cleared: true,
        verdict: 'checked',
        verdictBy: 'alex',
        verdictAt: '2026-09-02T09:01:00Z',
      }) as never,
    )
    render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    flushSync()

    expect(document.querySelector('.stamp.checked')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'watch for this' })).toBeNull()
  })

  it('a viewer never reaches it -- a viewer cannot judge a flag in the first place', () => {
    authState.role = 'viewer'
    flagsState.list = [testFlag({ id: 's1', type: 'internal_recon', target: '192.168.1.50', evidence: paired })]
    render(Flags)
    flushSync()

    expect(screen.queryByRole('button', { name: /resolved/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'watch for this' })).toBeNull()
  })
})

// #961: the watch-for-this round trip must not cost the operator the row
// they just judged. flagsState.pinnedIds (moved out of this component's
// own $state for exactly this) survives Docket.svelte tearing Flags.svelte
// down on the tab switch to watchlist and back; onMount decides whether to
// keep it, using topologyNavState.pendingFlagsReturn -- the signal
// Watchlist's closeDraft sets right before it flips appState.view back to
// 'flags' (see that state's own doc comment).
describe('a pinned row across the watch-for-this detour (#961)', () => {
  const paired = { pairs: [{ host: '192.168.1.10', port: 445 }], pairsTotal: 1 }

  beforeEach(() => {
    vi.resetAllMocks()
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.view = 'flags'
    topologyNavState.pendingWatchDraft = null
    topologyNavState.pendingFlagsReturn = false
    flagsState.clearPins()
  })

  // Resolves the flag (pinning it, same as callVerdict always does),
  // takes the "watch for this" offer, and tears the component down --
  // simulating Docket's `{#if tab === 'watchlist'}...{:else}<Flags/>` on
  // the switch to the watchlist tab, the same way the #724 "does not
  // reopen ... on a later visit" test above simulates the deck's own
  // keep-alive teardown.
  async function resolveAndDetour() {
    flagsState.list = [
      testFlag({
        id: 's1',
        type: 'internal_recon',
        target: '192.168.1.50',
        evidence: paired,
        verdict: 'investigate',
        verdictBy: 'alex',
        verdictAt: '2026-09-02T09:00:00Z',
      }),
    ]
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({
        id: 's1',
        type: 'internal_recon',
        target: '192.168.1.50',
        evidence: paired,
        cleared: true,
        verdict: 'resolved',
        verdictBy: 'alex',
        verdictAt: '2026-09-02T09:01:00Z',
      }) as never,
    )
    const view = render(Flags)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /resolved/ }))
    await Promise.resolve()
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: 'watch for this' }))
    flushSync()
    view.unmount()
  }

  it('survives the detour when Watchlist signals the return', async () => {
    await resolveAndDetour()
    // What Watchlist's closeDraft does (save or discard alike) right
    // before sending the operator back to this tab.
    topologyNavState.signalFlagsReturn()

    render(Flags)
    flushSync()

    const row = document.querySelector('tr.frow') as HTMLElement
    expect(row).toBeTruthy()
    expect(row.querySelector('.stamp.resolved')?.textContent).toBe('resolved')
    // Consumed on arrival, like every other slot in topologyNav.svelte.ts.
    expect(topologyNavState.pendingFlagsReturn).toBe(false)
  })

  it('does not survive a plain fresh mount of the tab', async () => {
    await resolveAndDetour()
    // No detour signal this time: an ordinary, unrelated later visit.

    render(Flags)
    flushSync()

    expect(document.querySelector('tr.frow')).toBeNull()
    expect(screen.getByText('Nothing open.')).toBeTruthy()
  })
})

// #988 (round 47): campaigns, the scored number, flags by type -- the
// three ratified additions, each pinned by what it renders rather than
// how it is styled. The middle one moved in #1231 (round 58): the
// number left the row and became a coloured rating in the drawer.
describe('campaigns, the confidence rating and the by-type strip (#988 round 47, #1231 round 58)', () => {
  const now = Date.parse('2026-01-01T13:55:00Z')

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '2026-01-01T00:00:00Z', serverTime: '2026-01-01T00:00:00Z' })
    // The API answers with the judged flag; the store copies its verdict
    // fields back onto the row.
    vi.mocked(setFlagVerdict).mockImplementation(async (id, verdict) => ({
      ...(flagsState.list.find((f) => f.id === id) as Flag),
      verdict,
      verdictBy: 'alex',
      verdictAt: '2026-01-01T13:56:00Z',
      cleared: verdict !== 'investigate',
      clearedAt: verdict !== 'investigate' ? '2026-01-01T13:56:00Z' : undefined,
    }))
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.now = now
    flagsState.clearPins()
    flagsState.list = [
      // Two from one source inside 30 minutes: a campaign.
      testFlag({ id: 'a', type: 'port_scan', target: '10.0.20.14', detail: 'twenty ports', count: 20, firstSeen: '2026-01-01T13:28:00Z', lastSeen: '2026-01-01T13:30:00Z' }),
      testFlag({ id: 'b', type: 'repeated_drops', target: '10.0.20.14 -> port 445', detail: 'six drops', count: 6, firstSeen: '2026-01-01T13:40:00Z', lastSeen: '2026-01-01T13:52:00Z' }),
      // The same source two hours earlier: outside the window, its own row, and scored.
      testFlag({ id: 'c', type: 'activity_spike', target: '10.0.20.14', detail: 'busy hour', count: 300, firstSeen: '2026-01-01T11:10:00Z', lastSeen: '2026-01-01T11:50:00Z', confidence: 72 }),
      // Unrelated, unscored.
      testFlag({ id: 'd', type: 'outbound_anomaly', target: '10.0.30.2', detail: 'mail out', count: 3, firstSeen: '2026-01-01T13:45:00Z', lastSeen: '2026-01-01T13:45:00Z' }),
    ]
  })

  function campaign() {
    return document.querySelector('tr.frow.camp') as HTMLElement
  }

  it('folds the two flags into one campaign row: count, source, one word per type, the span, the sum', () => {
    render(Flags)
    flushSync()

    const rows = document.querySelectorAll('tr.frow')
    expect(rows).toHaveLength(3)
    const c = campaign()
    const cells = Array.from(c.querySelectorAll('td')).map((td) => td.textContent?.replace(/\s+/g, ' ').trim())
    expect(cells[0]).toBe('⁂ campaign2 flags')
    expect(cells[1]).toBe('10.0.20.14')
    expect(cells[2]).toBe('Port scanRepeated drops on a port 13:28 → still arriving')
    expect(cells[3]).toBe('26×')
    // Age from the oldest flag (13:28, 27 minutes before now).
    expect(cells[4]).toBe('27 m')
    // Members are not rendered until the campaign opens.
    expect(document.querySelector('tr.frow.mem')).toBeNull()
  })

  it('wears the worst flag’s ink, the port scan’s, not the repeated drop’s', () => {
    render(Flags)
    flushSync()
    expect(campaign().getAttribute('style')).toContain('var(--flag-scan)')
  })

  it('opens on a click to its members, one step in, under the rule line naming the flag that kept its own row', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(campaign())
    flushSync()

    const members = Array.from(document.querySelectorAll('tr.frow.mem td.k')).map((td) => td.textContent?.trim())
    expect(members).toEqual(['10.0.20.14 -> port 445', '10.0.20.14'])
    const rule = document.querySelector('tr.crule td')?.textContent?.replace(/\s+/g, ' ').trim()
    expect(rule).toContain('one source, two flags, each inside 30 minutes of the last — one campaign.')
    expect(rule).toContain("10.0.20.14's ACTIVITY SPIKE at 11:10 is 1 h from these, so it keeps its own row.")

    await fireEvent.click(campaign())
    flushSync()
    expect(document.querySelector('tr.frow.mem')).toBeNull()
  })

  it('a call on the campaign row calls every flag inside it, and the stamp reads for the set', async () => {
    render(Flags)
    flushSync()

    await fireEvent.click(within(campaign()).getByRole('button', { name: /checked/ }))
    // The members are called one after another, each awaiting its own
    // (mocked) request.
    await new Promise((r) => setTimeout(r, 0))
    flushSync()

    expect(vi.mocked(setFlagVerdict).mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b'])
    const stamp = campaign().querySelector('.vdone')?.textContent?.replace(/\s+/g, ' ').trim()
    expect(stamp).toBe('checked all 2 undo')
    expect(campaign().classList.contains('fdone')).toBe(true)
  })

  it('a filter that only a member matches shows the campaign opened to just that member', async () => {
    render(Flags)
    flushSync()

    await fireEvent.input(screen.getByLabelText('Filter by evidence'), { target: { value: 'six drops' } })
    flushSync()

    expect(document.querySelectorAll('tr.frow.camp')).toHaveLength(1)
    const members = Array.from(document.querySelectorAll('tr.frow.mem td.k')).map((td) => td.textContent?.trim())
    expect(members).toEqual(['10.0.20.14 -> port 445'])
    expect(document.querySelector('tr.crule')?.textContent).toContain('Showing the one that matches the filters.')
  })

  it('keeps the row to its type alone, and rates the confidence in the drawer under the sparkline (#1231)', async () => {
    render(Flags)
    flushSync()

    // #1231: nothing numeric beside the type any more -- the row that
    // carries a scored flag reads exactly as the rows that do not. #988
    // put the figure here and #1167 put the word "scored" in front of
    // it; it still read as an event count.
    expect(document.querySelector('tr.frow .fmark .conf')).toBeNull()
    const marks = Array.from(document.querySelectorAll('tr.frow:not(.camp) .fmark'))
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim())
      .sort()
    expect(marks).toEqual(['▲ Activity spike', '✱ Outbound anomaly'])

    const scored = Array.from(document.querySelectorAll('tr.frow')).find(
      (r) => r.querySelector('td.k')?.textContent?.trim() === '10.0.20.14' && !r.classList.contains('camp'),
    ) as HTMLElement
    await fireEvent.click(scored)
    flushSync()

    const drawer = document.querySelector('tr.drawer') as HTMLElement
    const block = drawer.querySelector('.side .conf') as HTMLElement
    expect(block.classList.contains('c-high')).toBe(true)
    expect(block.getAttribute('aria-label')).toBe('confidence 72 of 100, high')
    expect(block.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      // The number and the word sit against each other in the markup --
      // the gap between them is the word's own margin, per the drawing.
      "confidence 72high how far this sits from 10.0.20.14's usual × how much history backs that. The detector's number, not a verdict.",
    )
    expect(block.querySelector('.cbar span')?.getAttribute('style')).toContain('width: 72%')
    // The rating says the number once: the episode's caption lost the
    // "· scored 72" tail it carried alongside it.
    expect(drawer.querySelector('.side .span')?.textContent).not.toContain('scored')
    expect(drawer.querySelector('.story .scored')).toBeNull()
  })

  it('an unscored flag gets no rating block at all — no dash, no word (#1231)', async () => {
    render(Flags)
    flushSync()

    const unscored = Array.from(document.querySelectorAll('tr.frow')).find(
      (r) => r.querySelector('td.k')?.textContent?.trim() === '10.0.30.2',
    ) as HTMLElement
    await fireEvent.click(unscored)
    flushSync()

    expect(document.querySelector('tr.drawer .side .conf')).toBeNull()
  })

  it('the strip counts open flags by type, and a click filters the table to that type; again clears it', async () => {
    render(Flags)
    flushSync()

    const cells = () =>
      Array.from(document.querySelectorAll('.btc')).map((b) => b.textContent?.replace(/\s+/g, ' ').trim())
    expect(document.querySelector('.bytype .btl')?.textContent?.replace(/\s+/g, ' ')).toBe('by type · 4 open')
    // Equal counts fall back to the metrics order the engine room uses.
    expect(cells()).toEqual(['✱Port scan1', '▲Activity spike1', '✱Outbound anomaly1', '✱Repeated drops on a port1'])

    await fireEvent.click(screen.getByRole('button', { name: /Repeated drops on a port/ }))
    flushSync()

    expect((screen.getByLabelText('Filter by flag type') as HTMLInputElement).value).toBe('Repeated drops on a port')
    // Only the campaign's repeated-drops member is left, the campaign opened to it.
    const wheres = Array.from(document.querySelectorAll('tr.frow.mem td.k, tr.frow:not(.camp):not(.mem) td.k')).map((td) => td.textContent?.trim())
    expect(wheres).toEqual(['10.0.20.14 -> port 445'])

    await fireEvent.click(screen.getByRole('button', { name: /Repeated drops on a port/ }))
    flushSync()
    expect((screen.getByLabelText('Filter by flag type') as HTMLInputElement).value).toBe('')
    expect(document.querySelectorAll('tr.frow')).toHaveLength(3)
  })

  it('the strip is gone when nothing is open', () => {
    flagsState.list = []
    render(Flags)
    flushSync()
    expect(document.querySelector('.bytype')).toBeNull()
  })
})

// #1150: at 1100 the docket's verdict buttons and the row's chevron went
// off-screen -- a flag could be read there but not judged. Below 1300px
// the trio moves into the row's own drawer; nothing about it changes
// above that width.
describe('the docket below 1300px (#1150)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'alex'
    viewportState.isNarrow = false
  })

  afterEach(() => {
    viewportState.isNarrow = false
  })

  async function openDrawer() {
    await fireEvent.click(document.querySelector('.openc') as HTMLElement)
    flushSync()
    await Promise.resolve()
    flushSync()
  }

  it('leaves the trio in the row at desktop width', async () => {
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    expect((document.querySelector('td.vc') as HTMLElement).querySelector('.vrow')).toBeTruthy()

    await openDrawer()
    expect((document.querySelector('.dwr-acts') as HTMLElement).querySelector('.vrow')).toBeNull()
  })

  it('moves the trio into the row drawer below 1300px, once, with the same three buttons', async () => {
    viewportState.isNarrow = true
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()

    // Gone from the crowded cell -- but the chevron that reaches the
    // drawer is still there, so the verdict is still reachable.
    expect((document.querySelector('td.vc') as HTMLElement).querySelector('.vrow')).toBeNull()
    expect(document.querySelector('.openc')).toBeTruthy()

    await openDrawer()
    const acts = document.querySelector('.dwr-acts') as HTMLElement
    expect(acts.querySelector('.vrow')).toBeTruthy()
    expect(within(acts).getByRole('button', { name: /expected/ })).toBeTruthy()
    expect(within(acts).getByRole('button', { name: /checked/ })).toBeTruthy()
    expect(within(acts).getByRole('button', { name: /investigate/ })).toBeTruthy()
    // One set of chips on the page, never two worded differently.
    expect(document.querySelectorAll('.vrow').length).toBe(1)
  })

  it('still records the verdict from the drawer', async () => {
    vi.mocked(setFlagVerdict).mockResolvedValue(
      testFlag({ id: 's1', cleared: true, verdict: 'expected', verdictBy: 'alex', verdictAt: '2026-01-01T00:01:00Z' }) as never,
    )
    viewportState.isNarrow = true
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()
    await openDrawer()

    const acts = document.querySelector('.dwr-acts') as HTMLElement
    await fireEvent.click(within(acts).getByRole('button', { name: /expected/ }))
    flushSync()

    expect(setFlagVerdict).toHaveBeenCalledWith('s1', 'expected', '')
  })

  it('floors the COUNT and AGE heads so their words survive, and wraps the by-type chips instead of cutting them', () => {
    const floor = flagsSource.match(/\.ftable thead th\.num,\n\s*\.ftable thead th\.age,[^}]*\{([^}]*)\}/)
    expect(floor).toBeTruthy()
    expect(floor![1]).toMatch(/min-width:/)
    // Not truncation: a head that cannot be read cannot be sorted by.
    expect(floor![1]).not.toMatch(/text-overflow/)

    const cells = flagsSource.match(/\n\s*\.btcells\s*\{([^}]*)\}/)
    expect(cells).toBeTruthy()
    expect(cells![1]).toMatch(/flex-wrap:\s*wrap/)
    const chip = flagsSource.match(/\n\s*\.btc\s*\{([^}]*)\}/)
    // grow, no shrink, a floor wide enough for the longest type word.
    expect(chip![1]).toMatch(/flex:\s*1 0 \d+px/)
  })
})

// #1839: a campaign's verdict buttons, by width. Up to 1300px they leave the
// row for the line that opens beneath it (the #1150 pattern); from 1301px they
// stay in the row. Checks 2, 3, 4, 5, 7 and 8 of the decision on the issue.
describe('a campaign row\'s verdict buttons by width (#1839)', () => {
  const GROUP = 'Call all 2 flags in this campaign'
  const now = Date.parse('2026-01-01T13:55:00Z')

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'alex'
    appState.now = now
    viewportState.isNarrow = true
    flagsState.clearPins()
    flagsState.list = [
      testFlag({ id: 'c1', type: 'port_scan', target: '10.0.20.14', detail: 'twenty ports', count: 20, firstSeen: '2026-01-01T13:28:00Z', lastSeen: '2026-01-01T13:30:00Z' }),
      testFlag({ id: 'c2', type: 'repeated_drops', target: '10.0.20.14 -> port 445', detail: 'six drops', count: 6, firstSeen: '2026-01-01T13:40:00Z', lastSeen: '2026-01-01T13:52:00Z' }),
    ]
  })

  afterEach(() => {
    viewportState.isNarrow = false
  })

  const campRow = () => document.querySelector('tr.frow.camp') as HTMLElement
  const rules = () => Array.from(document.querySelectorAll('tr.crule')) as HTMLElement[]
  async function settle() {
    await Promise.resolve()
    await Promise.resolve()
    flushSync()
  }
  async function openCampaign() {
    await fireEvent.click(campRow())
    flushSync()
  }

  it('up to 1300px the row holds a caret and no buttons or stamp (check 2)', () => {
    render(Flags)
    flushSync()
    const cell = campRow().querySelector('td.vc') as HTMLElement
    expect(cell.querySelectorAll('button')).toHaveLength(1)
    expect(cell.querySelector('button.openc')).toBeTruthy()
    expect(cell.querySelector('.vrow, .stamp')).toBeNull()
  })

  it('closed and not called there is no line beneath; opened there is one, with one group of three buttons (check 3)', async () => {
    render(Flags)
    flushSync()
    expect(rules()).toHaveLength(0)
    expect(screen.queryByRole('group', { name: GROUP })).toBeNull()

    await openCampaign()
    expect(rules()).toHaveLength(1)
    const groups = screen.getAllByRole('group', { name: GROUP })
    expect(groups).toHaveLength(1)
    expect(rules()[0].contains(groups[0])).toBe(true)
    expect(within(groups[0]).getAllByRole('button').map((b) => b.textContent?.replace(/\W/g, ''))).toEqual(['expected', 'checked', 'investigate'])
  })

  it('the buttons come after the caret and before the first flag, "expected" first (check 4, document order)', async () => {
    render(Flags)
    flushSync()
    await openCampaign()
    const caret = campRow().querySelector('button.openc') as HTMLElement
    const group = screen.getByRole('group', { name: GROUP })
    const buttons = within(group).getAllByRole('button')
    const firstMember = document.querySelector('tr.frow.mem button, tr.frow.mem a') as HTMLElement
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(before(caret, buttons[0])).toBe(true)
    expect(buttons[0].textContent).toMatch(/expected/)
    expect(before(buttons[2], firstMember)).toBe(true)
  })

  it('"checked" calls both flags and closes it; the line shows the stamp, "all 2" and undo, focus on undo; undo restores, focus on the caret (check 5)', async () => {
    vi.mocked(setFlagVerdict).mockImplementation(
      async (id: string) => testFlag({ id, cleared: true, verdict: 'checked', verdictBy: 'alex', verdictAt: '2026-01-01T13:56:00Z' }) as never,
    )
    vi.mocked(deleteFlagVerdict).mockImplementation(async (id: string) => testFlag({ id, cleared: false }) as never)
    render(Flags)
    flushSync()
    await openCampaign()
    await fireEvent.click(within(screen.getByRole('group', { name: GROUP })).getByRole('button', { name: /checked/ }))
    await settle()

    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(document.querySelectorAll('tr.frow.mem')).toHaveLength(0)
    expect(rules()).toHaveLength(1)
    expect(screen.queryByRole('group', { name: GROUP })).toBeNull()
    const line = rules()[0]
    expect(line.querySelector('.stamp')?.textContent).toMatch(/checked/)
    expect(line.textContent).toContain('all 2')
    const undo = within(line).getByRole('button', { name: 'undo' })
    expect(document.activeElement).toBe(undo)

    await fireEvent.click(undo)
    await settle()
    expect(deleteFlagVerdict).toHaveBeenCalledTimes(2)
    expect(rules()).toHaveLength(0)
    expect(document.activeElement).toBe(campRow().querySelector('button.openc'))
  })

  it('a failed call says so, and undo does not take the focus when the flag is called later', async () => {
    const called = (id: string) => testFlag({ id, cleared: true, verdict: 'checked', verdictBy: 'alex', verdictAt: '2026-01-01T13:56:00Z' })
    vi.mocked(setFlagVerdict).mockImplementation(async (id: string) => {
      if (id === 'c2') throw new Error('boom')
      return called(id) as never
    })
    render(Flags)
    flushSync()
    await openCampaign()
    await fireEvent.click(within(screen.getByRole('group', { name: GROUP })).getByRole('button', { name: /checked/ }))
    await vi.waitFor(() => expect(screen.getByText(/Could not record the verdict/)).toBeTruthy())
    await tick()
    await tick()

    // The operator is typing in a filter when the other flag is called.
    const box = document.querySelector('thead input') as HTMLInputElement
    box.focus()
    flagsState.pin('c2')
    const c2 = flagsState.list.find((f) => f.id === 'c2')!
    c2.cleared = true
    c2.verdict = 'checked'
    flushSync()
    expect(rules()[0].textContent).toContain('all 2')
    expect(document.activeElement).toBe(box)
  })

  it('undo leaves the focus alone when the operator has moved on before the answer', async () => {
    const answers: (() => void)[] = []
    vi.mocked(setFlagVerdict).mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          answers.push(() => resolve(testFlag({ id, cleared: true, verdict: 'checked', verdictBy: 'alex', verdictAt: '2026-01-01T13:56:00Z' }) as never))
        }),
    )
    render(Flags)
    flushSync()
    await openCampaign()
    await fireEvent.click(within(screen.getByRole('group', { name: GROUP })).getByRole('button', { name: /checked/ }))
    const box = document.querySelector('thead input') as HTMLInputElement
    box.focus()
    for (const answer of answers) answer()
    await vi.waitFor(() => expect(rules()[0]?.textContent).toContain('all 2'))
    expect(document.activeElement).toBe(box)
  })

  it('from 1301px the buttons are in the row and no group is beneath (check 7)', async () => {
    viewportState.isNarrow = false
    render(Flags)
    flushSync()
    const cell = campRow().querySelector('td.vc') as HTMLElement
    expect(cell.querySelectorAll('.vrow button')).toHaveLength(3)
    await openCampaign()
    expect(screen.queryByRole('group', { name: GROUP })).toBeNull()
  })

  it('a viewer sees no buttons at either width (check 8)', async () => {
    authState.role = 'viewer'
    for (const narrow of [true, false]) {
      viewportState.isNarrow = narrow
      const { unmount } = render(Flags)
      flushSync()
      await openCampaign()
      expect(document.querySelectorAll('.vrow')).toHaveLength(0)
      expect(screen.queryByRole('group', { name: GROUP })).toBeNull()
      expect(within(campRow()).queryByRole('button', { name: /expected|checked|investigate/ })).toBeNull()
      unmount()
    }
  })
})

// "block…" (#1225, #461): the drawer's own handoff into Settings' drop
// list group. Admin-only, unlike every other drawer action here, and
// gated the same way canWatchSource already is -- only a flag whose
// target resolves to a single source IP names an address worth
// dropping.
describe('block… into the drop list (#1225, #461)', () => {
  async function openDrawer() {
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    appState.view = 'flags'
    droplistNavState.pendingDraft = null
  })

  it('offers it to an admin for a flag with a source ip', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 's1', type: 'distributed_brute_force', target: '203.0.113.5' })]
    await openDrawer()

    expect(screen.getByRole('button', { name: 'block…' })).toBeTruthy()
  })

  it('hides it from a non-admin', async () => {
    authState.state = 'authenticated'
    authState.role = 'user'
    flagsState.list = [testFlag({ id: 's1', target: '203.0.113.5' })]
    await openDrawer()

    expect(screen.queryByRole('button', { name: 'block…' })).toBeNull()
  })

  it('hides it where the target names no single source ip', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 's1', type: 'rule_spike', target: 'ssh-guard' })]
    await openDrawer()

    expect(screen.queryByRole('button', { name: 'block…' })).toBeNull()
  })

  it('records the draft, built from the flag, and switches to the drop list', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 's1', type: 'distributed_brute_force', target: '203.0.113.5' })]
    await openDrawer()

    await fireEvent.click(screen.getByRole('button', { name: 'block…' }))
    flushSync()

    expect(droplistNavState.pendingDraft).toEqual({
      cidr: '203.0.113.5',
      reason: 'distributed brute-force from 203.0.113.5',
      flagID: 's1',
    })
    expect(appState.view).toBe('engineroom')
  })
})

// #1304 P1: dead CSS from two retired flows -- `.act.quiet` (no button
// ever carried `quiet` alongside `.act`; the four action buttons above
// are the whole set) and `.clear-note`/`.clear-note-input` (#640's
// retired inline note-input shown after clicking a verdict, superseded
// by the always-present `.note` textarea round 59 added, #1232). Pinned
// here so either does not quietly come back: a class with no markup to
// match it is dead weight in the stylesheet, not a preserved feature.
describe('dead CSS removed (#1304 P1)', () => {
  it('does not carry .act.quiet or .clear-note/.clear-note-input rules any more', () => {
    expect(flagsSource).not.toMatch(/\.act\.quiet\s*\{/)
    expect(flagsSource).not.toMatch(/\.clear-note\s*\{/)
    expect(flagsSource).not.toMatch(/\.clear-note-input\s*\{/)
  })
})

// #1540 (C4): a failed verdict goes through the shared failure line, not
// the page's own `.mutation-error` paragraph.
describe('a failed verdict uses the shared failure line (#1540 C4)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    authState.username = 'alex'
  })

  it('shows role="alert" "Could not record the verdict: <server words>" as the shared line', async () => {
    vi.mocked(setFlagVerdict).mockRejectedValue(new Error('network unreachable'))
    flagsState.list = [testFlag({ id: 's1' })]
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
    await fireEvent.click(screen.getByRole('button', { name: /checked/ }))
    await Promise.resolve()
    await Promise.resolve()
    flushSync()

    const line = screen.getByRole('alert')
    expect(line.textContent?.trim()).toBe('Could not record the verdict: network unreachable')
    expect(line.classList.contains('failure-line')).toBe(true)
  })
})

// #1519 (one flag wording table): what a flag's target turns into, per flag
// type -- the query sent through fetchFlagEpisode when the drawer opens, and
// what the drawer's "open in stream" button sets on appState. Written from
// the ratified table, not from the code that reads the target.
describe('what each flag type filters on (#1519)', () => {
  type Episode = { ip?: string; port?: string; rule?: string; device?: string }
  type Stream = { key: 'srcQuery' | 'port' | 'rule' | 'device'; value: string }
  type Row = { type: string; target: string; episode: Episode; stream: Stream | null | 'none' }
  // stream: a filter pair -> view becomes live with that one filter set;
  // null -> view becomes live with no filter set; 'none' -> no effect at all.

  const ipTypes = [
    'port_scan',
    'activity_spike',
    'critical_port',
    'outbound_anomaly',
    'internal_recon',
    'low_slow_scan',
    'off_hours_activity',
    'unexpected_mail_sender',
    'known_bad_ip',
  ]
  const rows: Row[] = [
    ...ipTypes.map((type): Row => ({
      type,
      target: '198.51.100.7',
      episode: { ip: '198.51.100.7' },
      stream: { key: 'srcQuery', value: '198.51.100.7' },
    })),
    {
      type: 'repeated_drops',
      target: '198.51.100.7 -> port 22',
      episode: { ip: '198.51.100.7' },
      stream: { key: 'srcQuery', value: '198.51.100.7' },
    },
    { type: 'distributed_brute_force', target: 'port 22', episode: { port: '22' }, stream: { key: 'port', value: '22' } },
    { type: 'rule_spike', target: 'drop-wan-in', episode: { rule: 'drop-wan-in' }, stream: { key: 'rule', value: 'drop-wan-in' } },
    { type: 'stale_rule', target: 'drop-wan-in', episode: { rule: 'drop-wan-in' }, stream: { key: 'rule', value: 'drop-wan-in' } },
    // A rule label that happens to end like a "-> port N" target is still
    // the whole label.
    { type: 'rule_spike', target: 'fwd -> port 5', episode: { rule: 'fwd -> port 5' }, stream: { key: 'rule', value: 'fwd -> port 5' } },
    { type: 'device_silence', target: 'router-1', episode: { device: 'router-1' }, stream: { key: 'device', value: 'router-1' } },
    { type: 'device_silence', target: 'gw -> port 9', episode: { device: 'gw -> port 9' }, stream: { key: 'device', value: 'gw -> port 9' } },
    { type: 'global_spike', target: 'global', episode: {}, stream: 'none' },
    { type: 'new_device', target: 'AA:BB:CC:00:11:22', episode: {}, stream: 'none' },
    { type: 'odd_custom_type', target: 'anything', episode: {}, stream: null },
  ]

  async function openDrawer(type: string, target: string) {
    authState.state = 'authenticated'
    authState.role = 'admin'
    flagsState.list = [testFlag({ id: 'pt1', type: type as never, target })]
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    appState.resetFilters()
    appState.view = 'flags'
  })

  it.each(rows)('$type, target "$target": the episode query', async ({ type, target, episode }) => {
    await openDrawer(type, target)

    expect(fetchFlagEpisode).toHaveBeenCalledTimes(1)
    const query = vi.mocked(fetchFlagEpisode).mock.calls[0][0] as Episode
    for (const key of ['ip', 'port', 'rule', 'device'] as const) {
      expect(query[key], key).toBe(episode[key])
    }
  })

  it.each(rows)('$type, target "$target": what "open in stream" sets', async ({ type, target, stream }) => {
    await openDrawer(type, target)
    const button = screen.queryByRole('button', { name: /open in stream/ })

    if (stream === 'none') {
      // Either the button is not offered, or pressing it does nothing.
      if (button) {
        await fireEvent.click(button)
        flushSync()
      }
      expect(appState.view).toBe('flags')
      expect(appState.hasActiveFilters).toBe(false)
      return
    }

    expect(button).not.toBeNull()
    await fireEvent.click(button as HTMLElement)
    flushSync()

    expect(appState.view).toBe('live')
    const set = Object.entries(appState.filters).filter(([k, v]) => k !== 'ruleRegex' && v !== '')
    expect(set).toEqual(stream === null ? [] : [[stream.key, stream.value]])
  })
})

// #1518 review: the drawer's "watch this source" and "block…" decide from
// the flag's target. A new_device flag's target is a MAC address: it can be
// watched (a fence on that device) but never blocked (the drop list holds
// IP addresses). A target that is neither an address nor a MAC offers
// neither.
describe('the drawer’s watch and block actions by target kind (#1518)', () => {
  async function openDrawer() {
    render(Flags)
    flushSync()
    await fireEvent.click(document.querySelector('tr.frow') as HTMLElement)
    flushSync()
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchFlagEpisode).mockResolvedValue({
      events: [],
      hasMore: false,
      cursorEvicted: false,
      windowStart: '2026-01-01T00:00:00Z',
      serverTime: '2026-01-01T00:00:00Z',
    })
    authState.state = 'authenticated'
    authState.role = 'admin'
    appState.view = 'flags'
    topologyNavState.pendingWatchDraft = null
    droplistNavState.pendingDraft = null
  })

  it('offers "watch this source" for a new_device flag whose target is a MAC, and requests a fence on it', async () => {
    flagsState.list = [testFlag({ id: 'm1', type: 'new_device', target: 'AA:BB:CC:00:11:22' })]
    await openDrawer()

    await fireEvent.click(screen.getByRole('button', { name: 'watch this source' }))
    flushSync()

    expect(topologyNavState.pendingWatchDraft).toEqual(expect.objectContaining({ who: 'AA:BB:CC:00:11:22', mode: 'fence' }))
    expect(appState.view).toBe('watchlist')
  })

  it('offers it to a user who can edit but is not an admin', async () => {
    authState.role = 'user'
    flagsState.list = [testFlag({ id: 'm1', type: 'new_device', target: 'AA:BB:CC:00:11:22' })]
    await openDrawer()

    expect(screen.getByRole('button', { name: 'watch this source' })).toBeTruthy()
  })

  it('never offers "block…" for a MAC target, even to an admin', async () => {
    flagsState.list = [testFlag({ id: 'm1', type: 'new_device', target: 'AA:BB:CC:00:11:22' })]
    await openDrawer()

    expect(screen.queryByRole('button', { name: 'block…' })).toBeNull()
  })

  const neither: [string, Partial<Flag>][] = [
    ['a rule label', { type: 'rule_spike', target: 'drop-wan-in' }],
    ['a port', { type: 'distributed_brute_force', target: 'port 22' }],
    ['a malformed address', { type: 'port_scan', target: 'dead:beef' }],
  ]
  for (const [what, flag] of neither) {
    it(`offers neither watch this source nor block… for ${what}`, async () => {
      flagsState.list = [testFlag({ id: 'n1', ...flag })]
      await openDrawer()

      expect(screen.queryByRole('button', { name: 'watch this source' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'block…' })).toBeNull()
    })
  }

  it('still offers both for an address target', async () => {
    flagsState.list = [testFlag({ id: 'a1', type: 'port_scan', target: '198.51.100.7' })]
    await openDrawer()

    expect(screen.getByRole('button', { name: 'watch this source' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'block…' })).toBeTruthy()
  })
})
