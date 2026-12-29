// SPDX-License-Identifier: AGPL-3.0-only
//
// #1828, from the specification alone: under a theme of one scene at a time (`scenes: 'one'`) the status parts
// (connection word, watch mark, account button) are drawn exactly once on every page: in the title row where there is no
// theme dock drawn (none given, a dock that is not a component, a dock that failed), in the dock where one is drawn.
// A dock that throws, on mount or on a later update, counts as no dock: the app's own rail (wide) or bottom bar (narrow)
// is back and the page stays usable. The built-in themes are as they were.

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
import { viewportState } from '../lib/viewport.svelte'
import { themeLoader } from './loader.svelte'
import type { ThemeParts } from './parts'
import TestDock from './testTheme/TestDock.svelte'
import BrokenMountDock from './testTheme/BrokenMountDock.svelte'
import BrokenUpdateDock from './testTheme/BrokenUpdateDock.svelte'
import { resetProbe } from './testTheme/dockProbe'
const { default: Deck } = await import('../components/Deck.svelte')
const { default: BottomBar } = await import('../components/BottomBar.svelte')
const { default: ThemeDock } = await import('./ThemeDock.svelte')

const WIDE = 1200
const NARROW = 600
const asDock = (c: unknown) => c as ThemeParts['dock']

const give = (dock?: unknown) => {
  themeLoader.parts = { ...(dock === undefined ? {} : { dock: asDock(dock) }), scenes: 'one', sceneHeading: 'row' } as ThemeParts
}
// the page as App.svelte draws it: the bottom bar at 700 px and under, the theme dock, the deck
const mount = (w: number) => {
  resize(w)
  viewportState.isMobile = w <= 700
  if (w <= 700) render(BottomBar)
  render(ThemeDock)
  render(Deck)
  flushSync()
}

const PARTS = { conn: '.conn', watch: '.wmk', account: '.account button.chip' } as const
type Part = keyof typeof PARTS
const ALL = ['conn', 'watch', 'account'] as const
const count = (root: ParentNode | null, part: Part) => root?.querySelectorAll(PARTS[part]).length ?? 0
const title = () => document.querySelector('.title')
const dockStatus = () => document.querySelector('[data-test-dock-status]')
/** the dock's own element, so a count can leave out what a dock draws in its narrow form */
const outsideDock = (part: Part) =>
  [...document.querySelectorAll(PARTS[part])].filter((e) => !e.closest('[data-test-dock]')).length
const rail = () => document.querySelector('nav.roll-rail')
const bar = () => document.querySelector('nav.bottom-bar')
const seen = (part: Part) => ({ title: count(title(), part), dock: count(dockStatus(), part), all: count(document, part) })

/** the status parts once, in the title row, and nowhere else */
function inTitleOnly() {
  expect(title(), 'a title row').not.toBeNull()
  for (const p of ALL) expect(seen(p), p).toEqual({ title: 1, dock: 0, all: 1 })
}
/** the status parts once, in the dock, and not in the title row */
function inDockOnly() {
  for (const p of ALL) expect(seen(p), p).toEqual({ title: 0, dock: 1, all: 1 })
}
/** at 700 px and under: once in the title row, and none drawn anywhere else but a dock's own form */
function inTitleAtNarrow() {
  for (const p of ALL) {
    expect(count(title(), p), `${p} in the title row`).toBe(1)
    expect(outsideDock(p), `${p} outside the dock`).toBe(1)
  }
}

beforeEach(() => {
  resetProbe()
  themeLoader.reset()
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  appState.view = 'flags'
  flagsState.list = []
  viewportState.isMobile = false
  resize(WIDE)
})
afterEach(() => {
  navSheet.close()
  themeLoader.reset()
  viewportState.isMobile = false
  mqs.clear()
  vi.restoreAllMocks()
})

describe('above 700 px, scenes one, no dock drawn: the status parts once, in the title row', () => {
  for (const [name, dock] of [
    ['no dock (undefined)', undefined],
    ['a dock that is an object, not a component', { place: { name: 'x' }, attach: () => () => {} }],
  ] as const) {
    it(`${name}: each part once, in the title row, with the app's own rail`, () => {
      give(dock)
      mount(WIDE)
      expect(rail()).not.toBeNull()
      inTitleOnly()
      expect(document.querySelector('[data-test-dock]')).toBeNull()
    })

    it(`${name}: the account button still opens its menu`, async () => {
      give(dock)
      mount(WIDE)
      ;(title()!.querySelector(PARTS.account) as HTMLElement).click()
      flushSync()
      await Promise.resolve()
      flushSync()
      expect(document.querySelector('.account .menu')).not.toBeNull()
    })

    it(`${name}: a viewer sees the connection and account once, and no watch mark`, () => {
      authState.role = 'viewer'
      give(dock)
      mount(WIDE)
      for (const p of ['conn', 'account'] as const) expect(seen(p), p).toEqual({ title: 1, dock: 0, all: 1 })
      expect(seen('watch').all).toBe(0)
    })
  }
})

describe('above 700 px with a proper dock: where they are now, never twice', () => {
  it('each part once, in the dock, none in the title row, and no app rail', () => {
    give(TestDock)
    mount(WIDE)
    expect(rail()).toBeNull()
    inDockOnly()
  })

  it('on every card of the deck, not only the first', () => {
    give(TestDock)
    mount(WIDE)
    for (const view of ['metrics', 'live', 'flags'] as const) {
      appState.view = view
      flushSync()
      inDockOnly()
    }
  })
})

describe('at 700 px and under, no dock drawn: the status parts once, with the bottom bar', () => {
  for (const [name, dock] of [
    ['no dock (undefined)', undefined],
    ['a dock that is an object, not a component', { place: { name: 'x' }, attach: () => () => {} }],
  ] as const) {
    it(`${name}: each part once, in the title row, with the app's own bottom bar`, () => {
      give(dock)
      mount(NARROW)
      expect(bar()).not.toBeNull()
      inTitleOnly()
    })
  }
})

describe('at 700 px and under with a proper dock: in the title row once, never twice', () => {
  it('each part once outside the dock, in the title row, and no app bottom bar', () => {
    give(TestDock)
    mount(NARROW)
    expect(bar()).toBeNull()
    inTitleAtNarrow()
  })
})

describe('a dock that throws while it is drawn is treated as no dock', () => {
  const cases = [
    ['on mount', BrokenMountDock, () => {}],
    [
      'on a later update',
      BrokenUpdateDock,
      () => {
        appState.view = 'metrics'
        flushSync()
      },
    ],
  ] as const

  for (const [when, Broken, trigger] of cases) {
    describe(when, () => {
      beforeEach(() => {
        // the failure is reported, which is not what is being tried
        vi.spyOn(console, 'error').mockImplementation(() => {})
      })

      it('wide: the app\'s own rail is there, the status parts once in the title row, the page usable', () => {
        give(Broken)
        expect(() => {
          mount(WIDE)
          trigger()
        }).not.toThrow()
        expect(rail(), 'the rail').not.toBeNull()
        expect(rail()!.querySelectorAll('button.rail-name').length).toBeGreaterThan(1)
        inTitleOnly()
        // still usable: the rail moves the page
        ;(rail()!.querySelector('button[data-card="docket"]') as HTMLElement).click()
        flushSync()
        expect(appState.view).toBe('flags')
        expect(title()!.querySelector('h1')).not.toBeNull()
      })

      it('narrow: the app\'s own bottom bar is there, the status parts once in the title row', () => {
        give(Broken)
        expect(() => {
          mount(NARROW)
          trigger()
        }).not.toThrow()
        expect(bar(), 'the bottom bar').not.toBeNull()
        inTitleOnly()
      })

      it('wide: choosing another theme with a good dock afterwards draws that dock, the parts once in it', () => {
        give(Broken)
        expect(() => {
          mount(WIDE)
          trigger()
        }).not.toThrow()
        give(TestDock)
        flushSync()
        expect(document.querySelectorAll('[data-test-dock]')).toHaveLength(1)
        expect(rail()).toBeNull()
        inDockOnly()
      })

      it('narrow: choosing another theme with a good dock afterwards draws that dock, the bottom bar gone', () => {
        give(Broken)
        expect(() => {
          mount(NARROW)
          trigger()
        }).not.toThrow()
        give(TestDock)
        flushSync()
        expect(document.querySelectorAll('[data-test-dock]')).toHaveLength(1)
        expect(bar()).toBeNull()
        inTitleAtNarrow()
      })
    })
  }
})

describe('the built-in themes (Atlas, Atlas II, Water carry no parts) draw what they did', () => {
  // what these drew before this change, counted on the unchanged app
  const drawn = () => ({
    rail: rail() !== null,
    bar: bar() !== null,
    title: title() !== null,
    parts: ALL.map((p) => count(document, p)),
  })

  it('wide: the rail, the scene bar\'s status parts once, no title row', () => {
    themeLoader.parts = undefined
    mount(WIDE)
    expect(drawn()).toEqual({ rail: true, bar: false, title: false, parts: [1, 1, 1] })
  })

  it('narrow: the bottom bar, the scene bar\'s status parts once, no title row', () => {
    themeLoader.parts = undefined
    mount(NARROW)
    expect(drawn()).toEqual({ rail: true, bar: true, title: false, parts: [1, 1, 1] })
  })

  it('a theme with several scenes at a time and no dock draws its own scene bar, once, at both widths', () => {
    for (const w of [WIDE, NARROW]) {
      document.body.replaceChildren()
      themeLoader.parts = { sceneHeading: 'row' } as ThemeParts
      mount(w)
      expect(document.querySelectorAll('.scene-head').length).toBeGreaterThan(0)
      for (const p of ALL) expect(count(document.querySelector('.scene-head'), p), `${p} at ${w}`).toBe(1)
    }
  })
})
