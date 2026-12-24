// SPDX-License-Identifier: AGPL-3.0-only
//
// #1810, from the specification alone: a theme with a dock may give `statusInHeadQuery`, a media query under which the
// app draws the status parts (connection, watch mark, account button) in the page's title row and does not hand them to
// the theme's dock. In exactly one place at any width, moving without a reload as the window crosses the line, both
// ways. No query: as before. No dock component: nothing changes. The test dock (testTheme/TestDock) draws what it is
// handed in [data-test-dock-status]; the title row is `.title`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchEventsWindow: vi.fn(async () => []),
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  fetchFlagEpisode: vi.fn(),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  createWatchlistEntry: vi.fn(),
  updateWatchlistEntry: vi.fn(),
  deleteWatchlistEntry: vi.fn(),
  fetchWatchlistMatches: vi.fn(),
  fetchRecentMatches: vi.fn(async () => []),
  promoteWatchlistDestinations: vi.fn(),
  setWatchlistObserving: vi.fn(),
  fetchSuggestions: vi.fn(async () => []),
  acceptSuggestion: vi.fn(),
  hideSuggestion: vi.fn(),
  unhideSuggestion: vi.fn(),
  resetSuggestions: vi.fn(),
  fetchAuditLog: vi.fn(async () => ({ entries: [], hasMore: false })),
  fetchStatsTops: vi.fn(async () => []),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
  logout: vi.fn(),
  updateFlagNote: vi.fn(),
  fetchDefinitions: vi.fn(async () => ({ definitions: [], coverageEvidence: { complete: true } })),
  updateDefinition: vi.fn(),
  fetchExpectations: vi.fn(async () => []),
}))

// A window of a width we choose: each (min|max)-width query is answered from it, and a change of width tells every
// listener whose answer changed, as a real window does when it is resized.
let width = 1200
type Mq = { query: string; matches: boolean; listeners: Set<(e: { matches: boolean; media: string }) => void> }
const mqs = new Set<Mq>()
const answer = (query: string): boolean => {
  const parts = query.split(/\s+and\s+/i).map((p) => p.trim())
  return parts.every((p) => {
    const m = /^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/i.exec(p)
    if (!m) return false
    return m[1].toLowerCase() === 'min' ? width >= Number(m[2]) : width <= Number(m[2])
  })
}
window.matchMedia = ((query: string) => {
  const mq: Mq = { query, matches: answer(query), listeners: new Set() }
  mqs.add(mq)
  return {
    get matches() {
      return mq.matches
    },
    media: query,
    onchange: null,
    addEventListener: (_: string, l: (e: { matches: boolean; media: string }) => void) => mq.listeners.add(l),
    removeEventListener: (_: string, l: (e: { matches: boolean; media: string }) => void) => mq.listeners.delete(l),
    addListener: (l: (e: { matches: boolean; media: string }) => void) => mq.listeners.add(l),
    removeListener: (l: (e: { matches: boolean; media: string }) => void) => mq.listeners.delete(l),
    dispatchEvent: () => false,
  } as unknown as MediaQueryList
}) as typeof window.matchMedia
const resize = (w: number) => {
  width = w
  for (const mq of mqs) {
    const now = answer(mq.query)
    if (now === mq.matches) continue
    mq.matches = now
    for (const l of [...mq.listeners]) l({ matches: now, media: mq.query })
  }
  flushSync()
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { navSheet } from '../lib/navSheet.svelte'
import { themeLoader } from './loader.svelte'
import type { ThemeParts } from './parts'
import TestDock from './testTheme/TestDock.svelte'
import { probe, resetProbe } from './testTheme/dockProbe'
const { default: Deck } = await import('../components/Deck.svelte')
const { default: ThemeDock } = await import('./ThemeDock.svelte')

const QUERY = '(max-width: 1000px)'
const PHONE = 600
const MID = 900 // under QUERY and over the phone line
const WIDE = 1200 // over QUERY

const give = (extra: Partial<ThemeParts> & { statusInHeadQuery?: string } = {}) => {
  themeLoader.parts = { dock: TestDock as unknown as ThemeParts['dock'], scenes: 'one', sceneHeading: 'row', ...extra } as ThemeParts
}
const mount = (w: number) => {
  resize(w)
  render(Deck)
  render(ThemeDock)
  flushSync()
}

const PARTS = { conn: '.conn', watch: '.wmk', account: '.account button.chip' } as const
type Part = keyof typeof PARTS
const count = (root: ParentNode | null, part: Part) => root?.querySelectorAll(PARTS[part]).length ?? 0
const head = () => document.querySelector('.title')
const dockStatus = () => document.querySelector('[data-test-dock-status]')
/** where each part is drawn: in the title row, in the dock's status, and in the whole document */
const seen = (part: Part) => ({ head: count(head(), part), dock: count(dockStatus(), part), all: count(document, part) })

function inHeadOnly(parts: Part[]) {
  for (const p of parts) expect(seen(p), p).toEqual({ head: 1, dock: 0, all: 1 })
}
function inDockOnly(parts: Part[]) {
  for (const p of parts) expect(seen(p), p).toEqual({ head: 0, dock: 1, all: 1 })
}

beforeEach(() => {
  resetProbe()
  themeLoader.reset()
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  appState.view = 'flags'
  flagsState.list = []
  resize(WIDE)
})
afterEach(() => {
  navSheet.close()
  themeLoader.reset()
  mqs.clear()
})

describe('with no query: as today', () => {
  it('wide: the parts are the dock\'s alone, once each', () => {
    give()
    mount(WIDE)
    inDockOnly(['conn', 'watch', 'account'])
  })

  it('at a width the query below would match, still the dock\'s', () => {
    give()
    mount(MID)
    inDockOnly(['conn', 'watch', 'account'])
  })

  it('at phone width the title row carries them, as it does now, and the dock is still handed them', () => {
    give()
    mount(PHONE)
    for (const p of ['conn', 'watch', 'account'] as const) expect(seen(p), p).toEqual({ head: 1, dock: 1, all: 2 })
  })
})

describe('with a query that matches', () => {
  it('admin: the parts are in the title row, once each, and the dock has none', () => {
    give({ statusInHeadQuery: QUERY })
    mount(MID)
    inHeadOnly(['conn', 'watch', 'account'])
    expect(dockStatus()!.querySelector('button, .conn')).toBeNull()
  })

  it('viewer: the connection and account, and no watch mark in either place', () => {
    authState.role = 'viewer'
    give({ statusInHeadQuery: QUERY })
    mount(MID)
    inHeadOnly(['conn', 'account'])
    expect(seen('watch')).toEqual({ head: 0, dock: 0, all: 0 })
  })

  it('at phone width too: the title row alone, not the title row and the dock', () => {
    give({ statusInHeadQuery: QUERY })
    mount(PHONE)
    inHeadOnly(['conn', 'watch', 'account'])
  })

  it('the dock is still drawn once and handed its other four props', () => {
    give({ statusInHeadQuery: QUERY })
    mount(MID)
    expect(document.querySelectorAll('[data-test-dock]')).toHaveLength(1)
    const p = probe.props!
    expect(typeof p.label).toBe('string')
    expect(typeof p.items).toBe('function')
    expect(typeof p.go).toBe('function')
    expect(p.icon).toBeTruthy()
    expect(p.items(false).length).toBeGreaterThan(0)
  })

  it('the title row\'s account button still opens its menu', async () => {
    give({ statusInHeadQuery: QUERY })
    mount(MID)
    ;(head()!.querySelector(PARTS.account) as HTMLElement).click()
    flushSync()
    await Promise.resolve()
    flushSync()
    expect(document.querySelector('.account .menu')).not.toBeNull()
  })
})

describe('with a query that does not match', () => {
  it('wide: the parts are the dock\'s alone', () => {
    give({ statusInHeadQuery: QUERY })
    mount(WIDE)
    inDockOnly(['conn', 'watch', 'account'])
  })

  it('viewer: the dock\'s, and no watch mark', () => {
    authState.role = 'viewer'
    give({ statusInHeadQuery: QUERY })
    mount(WIDE)
    inDockOnly(['conn', 'account'])
    expect(seen('watch').all).toBe(0)
  })
})

describe('crossing the line, with no reload', () => {
  it('stops matching: the parts leave the title row for the dock, the dock is not drawn again', () => {
    give({ statusInHeadQuery: QUERY })
    mount(MID)
    inHeadOnly(['conn', 'watch', 'account'])
    const dock = document.querySelector('[data-test-dock]')
    resize(WIDE)
    inDockOnly(['conn', 'watch', 'account'])
    expect(document.querySelector('[data-test-dock]')).toBe(dock)
    expect(probe.mounts).toBe(1)
  })

  it('starts matching: the parts leave the dock for the title row', () => {
    give({ statusInHeadQuery: QUERY })
    mount(WIDE)
    inDockOnly(['conn', 'watch', 'account'])
    resize(MID)
    inHeadOnly(['conn', 'watch', 'account'])
    expect(probe.mounts).toBe(1)
  })

  it('both ways in a row, and never in two places or none while it moves', () => {
    authState.role = 'viewer'
    give({ statusInHeadQuery: QUERY })
    mount(WIDE)
    for (const w of [MID, WIDE, PHONE, WIDE, MID]) {
      resize(w)
      const where = w <= 1000 ? inHeadOnly : inDockOnly
      where(['conn', 'account'])
    }
  })
})

describe('a theme with no dock component', () => {
  const noDock = (extra: Record<string, unknown> = {}) => {
    themeLoader.parts = { scenes: 'one', sceneHeading: 'row', ...extra } as ThemeParts
  }
  const drawn = () => (['conn', 'watch', 'account'] as const).map((p) => [seen(p).head, seen(p).all])

  for (const w of [WIDE, MID, PHONE]) {
    it(`gives the query and nothing changes, at ${w} px`, () => {
      noDock()
      mount(w)
      const without = drawn()
      document.body.replaceChildren()
      mqs.clear()
      noDock({ statusInHeadQuery: QUERY })
      mount(w)
      expect(drawn()).toEqual(without)
      expect(document.querySelector('[data-test-dock]')).toBeNull()
    })
  }

  it('an old dock that is not a component counts as none: the query changes nothing', () => {
    themeLoader.parts = { dock: { place: { name: 'x' }, attach: () => () => {} }, scenes: 'one', sceneHeading: 'row', statusInHeadQuery: QUERY } as unknown as ThemeParts
    mount(WIDE)
    const wide = drawn()
    resize(MID)
    expect(document.querySelector('[data-test-dock]')).toBeNull()
    expect(wide).toEqual(drawn())
  })
})
