// SPDX-License-Identifier: AGPL-3.0-only
//
// #1802, from the specification alone: ThemeDock draws the applied theme's dock part once, ahead of the main content,
// and hands it `label`, `items(narrow)`, `icon`, `go(id)` and `status`. The theme is a test dock (testTheme/TestDock)
// that records what it was handed and draws both forms as buttons. The Back button and the half-sheet itself are in
// BottomBar.themeDock.svelte.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('../lib/api', () => ({
  fetchEventsWindow: vi.fn(async () => []),
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearAllFlags: vi.fn(),
  setFlagVerdict: vi.fn(),
  deleteFlagVerdict: vi.fn(),
  fetchFlagEpisode: vi.fn(),
  fetchWatchlistEntries: vi.fn(async () => ({ entries: [], coverage: {} })),
  fetchStatsTops: vi.fn(async () => []),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
  logout: vi.fn(),
}))

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { deckOrderState } from '../lib/deckOrder.svelte'
import { deckCards } from '../lib/deckCards'
import { visibleGroups } from '../lib/navGroups'
import { ringReason } from '../lib/rail.svelte'
import { navSheet } from '../lib/navSheet.svelte'
import { themeLoader } from './loader.svelte'
import type { ThemeParts } from './parts'
import type { DockItem } from './pack'
import TestDock from './testTheme/TestDock.svelte'
import { probe, resetProbe } from './testTheme/dockProbe'
import RailIcon from '../components/RailIcon.svelte'
import { flag as flagFixture } from '../lib/testing/fixtures'
const { default: ThemeDock } = await import('./ThemeDock.svelte')
const { viewportState } = await import('../lib/viewport.svelte')

const give = (extra: Partial<ThemeParts> = {}) => {
  themeLoader.parts = { dock: TestDock as unknown as ThemeParts['dock'], ...extra }
}
const dockEls = () => document.querySelectorAll('[data-test-dock]')
const items = (narrow: boolean): readonly DockItem[] => probe.props!.items(narrow)
const item = (narrow: boolean, id: string) => items(narrow).find((i) => i.id === id)!
const btn = (form: 'wide' | 'narrow', id: string) =>
  document.querySelector<HTMLElement>(`[data-test-dock] ul[data-form="${form}"] button[data-id="${id}"]`)!
const svg = (e: Element | null | undefined) => (e?.querySelector('svg') ? new XMLSerializer().serializeToString(e.querySelector('svg')!) : '')
const openFlags = (n: number) => {
  flagsState.list = Array.from({ length: n }, (_, i) => flagFixture({ id: String(i + 1), cleared: false })) as typeof flagsState.list
}
const breakWatches = (n: number) => {
  const entries = Array.from({ length: n }, (_, i) => ({ id: `w${i}`, name: `watch ${i}`, enabled: true, createdAt: '2026-01-01T00:00:00Z' }))
  watchlistState.entries = entries as typeof watchlistState.entries
  watchlistState.coverage = Object.fromEntries(entries.map((e) => [e.id, 'no-logging'])) as typeof watchlistState.coverage
}
const defaultOrder = [...deckOrderState.order]

beforeEach(() => {
  resetProbe()
  themeLoader.reset()
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  appState.view = 'fall'
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  deckOrderState.order = [...defaultOrder]
  viewportState.isMobile = false
  // jsdom's session history is not driven here; closing the sheet only has to take its entry away
  vi.spyOn(window.history, 'back').mockImplementation(() => window.history.replaceState(null, '', '/'))
  window.history.replaceState(null, '', '/')
})
afterEach(() => {
  navSheet.close()
  themeLoader.reset()
  viewportState.isMobile = false
  vi.restoreAllMocks()
})

describe('mounting', () => {
  it('draws nothing while the theme supplies no dock: no parts, parts not loaded, parts without a dock part', () => {
    themeLoader.parts = undefined
    const { container } = render(ThemeDock)
    flushSync()
    expect(container.children).toHaveLength(0)
    themeLoader.parts = { scenes: 'one' }
    flushSync()
    expect(container.children).toHaveLength(0)
    expect(dockEls()).toHaveLength(0)
    expect(probe.mounts).toBe(0)
  })

  it('draws the theme\'s dock part once', () => {
    give()
    render(ThemeDock)
    flushSync()
    expect(dockEls()).toHaveLength(1)
    expect(probe.mounts).toBe(1)
  })

  it('draws the dock when the parts arrive after it mounted, and takes it away when they go', () => {
    render(ThemeDock)
    flushSync()
    expect(dockEls()).toHaveLength(0)
    give()
    flushSync()
    expect(dockEls()).toHaveLength(1)
    themeLoader.parts = undefined
    flushSync()
    expect(dockEls()).toHaveLength(0)
    expect(probe.unmounts).toBe(1)
  })

  it('takes the dock away when the theme is switched to one with no dock part, and brings it back with the dock', () => {
    give()
    render(ThemeDock)
    flushSync()
    themeLoader.parts = { scenes: 'one' }
    flushSync()
    expect(dockEls()).toHaveLength(0)
    give()
    flushSync()
    expect(dockEls()).toHaveLength(1)
  })

  it('hands over the five props', () => {
    give()
    render(ThemeDock)
    flushSync()
    const p = probe.props!
    expect(typeof p.label).toBe('string')
    expect(typeof p.items).toBe('function')
    expect(typeof p.go).toBe('function')
    expect(p.icon).toBeTruthy()
    expect(p.status).toBeTruthy()
  })
})

describe('label', () => {
  it('is "The deck" above 700 px', () => {
    give()
    render(ThemeDock)
    flushSync()
    expect(probe.props!.label).toBe('The deck')
    expect(document.querySelector('[data-test-dock]')!.getAttribute('aria-label')).toBe('The deck')
  })

  it('is "Main" at 700 px and under, and follows the width', () => {
    give()
    render(ThemeDock)
    viewportState.isMobile = true
    flushSync()
    expect(probe.props!.label).toBe('Main')
    expect(document.querySelector('[data-test-dock]')!.getAttribute('aria-label')).toBe('Main')
    viewportState.isMobile = false
    flushSync()
    expect(probe.props!.label).toBe('The deck')
  })
})

describe('items(false): the deck\'s cards', () => {
  beforeEach(() => {
    give()
  })

  it('one item per card, in the deck\'s order, id the card key and label its name', () => {
    render(ThemeDock)
    flushSync()
    const cards = deckCards(true, true)
    expect(items(false).map((i) => i.id)).toEqual(cards.map((c) => c.key))
    expect(items(false).map((i) => i.label)).toEqual(cards.map((c) => c.name))
  })

  it('a viewer has the cards a viewer has', () => {
    authState.role = 'viewer'
    render(ThemeDock)
    flushSync()
    const cards = deckCards(authState.isAdmin, authState.canEdit)
    expect(items(false).map((i) => i.id)).toEqual(cards.map((c) => c.key))
  })

  it('follows the order the user keeps, as it changes', () => {
    render(ThemeDock)
    flushSync()
    deckOrderState.move('docket', 'fall')
    flushSync()
    expect(items(false)[0].id).toBe('docket')
    expect(document.querySelector('[data-test-dock] ul[data-form="wide"] button')).toBe(btn('wide', 'docket'))
    deckOrderState.move('metrics')
    flushSync()
    expect(items(false).at(-1)!.id).toBe('metrics')
  })

  it('marks the card on show as current, and only that one', () => {
    appState.view = 'metrics'
    render(ThemeDock)
    flushSync()
    expect(items(false).filter((i) => i.current).map((i) => i.id)).toEqual(['metrics'])
    appState.view = 'live'
    flushSync()
    expect(items(false).filter((i) => i.current).map((i) => i.id)).toEqual(['live'])
    expect(btn('wide', 'live').getAttribute('aria-current')).toBe('page')
  })

  it('the docket is current on each of its views', () => {
    render(ThemeDock)
    for (const v of ['flags', 'watchlist', 'audit'] as const) {
      appState.view = v
      flushSync()
      expect(items(false).filter((i) => i.current).map((i) => i.id)).toEqual(['docket'])
    }
  })

  it('carries the open flags as the docket\'s count, and on no other card', () => {
    openFlags(2)
    render(ThemeDock)
    flushSync()
    expect(item(false, 'docket').count).toBe(flagsState.activeCount)
    expect(flagsState.activeCount).toBeGreaterThan(0)
    expect(items(false).filter((i) => i.id !== 'docket' && i.count)).toEqual([])
  })

  it('has no count with no open flags', () => {
    render(ThemeDock)
    flushSync()
    expect(item(false, 'docket').count ?? 0).toBe(0)
  })

  it('speaks "<name>, <n> open" for the docket with open flags, and nothing otherwise', () => {
    openFlags(2)
    render(ThemeDock)
    flushSync()
    expect(item(false, 'docket').spoken).toBe(`The docket, ${flagsState.activeCount} open`)
    expect(items(false).filter((i) => i.id !== 'docket').map((i) => i.spoken)).toEqual(items(false).slice(1).map(() => undefined))
    flagsState.list = []
    flushSync()
    expect(item(false, 'docket').spoken).toBeUndefined()
  })

  it('has no `expanded` on a card', () => {
    render(ThemeDock)
    flushSync()
    expect(items(false).map((i) => i.expanded)).toEqual(items(false).map(() => undefined))
  })
})

describe('items(true): the visible groups', () => {
  beforeEach(() => {
    give()
    viewportState.isMobile = true
  })

  it('one item per visible group, id and label the group\'s name', () => {
    render(ThemeDock)
    flushSync()
    const names = visibleGroups(authState.isAdmin, authState.canEdit).map((g) => g.name)
    expect(names).toEqual(['Live', 'Investigate', 'Detect', 'Expect', 'Admin'])
    expect(items(true).map((i) => i.id)).toEqual(names)
    expect(items(true).map((i) => i.label)).toEqual(names)
  })

  it('a viewer sees the groups a viewer sees', () => {
    authState.role = 'viewer'
    render(ThemeDock)
    flushSync()
    const names = visibleGroups(authState.isAdmin, authState.canEdit).map((g) => g.name)
    expect(names).not.toContain('Expect')
    expect(items(true).map((i) => i.id)).toEqual(names)
  })

  it('marks the group whose page is on show as current, and only that one', () => {
    appState.view = 'metrics'
    render(ThemeDock)
    flushSync()
    expect(items(true).filter((i) => i.current).map((i) => i.id)).toEqual(['Investigate'])
    appState.view = 'fleet'
    flushSync()
    expect(items(true).filter((i) => i.current).map((i) => i.id)).toEqual(['Admin'])
  })

  it('carries the open flags on the group whose page has the badge, and speaks "<name>, <n> open"', () => {
    openFlags(3)
    render(ThemeDock)
    flushSync()
    expect(item(true, 'Detect').count).toBe(flagsState.activeCount)
    expect(items(true).filter((i) => i.id !== 'Detect' && i.count)).toEqual([])
    expect(item(true, 'Detect').spoken).toBe(`Detect, ${flagsState.activeCount} open`)
    expect(item(true, 'Live').spoken).toBeUndefined()
  })

  it('has no spoken name for a group with neither a count nor a broken watch', () => {
    render(ThemeDock)
    flushSync()
    expect(items(true).map((i) => i.spoken)).toEqual(items(true).map(() => undefined))
  })

  it('a broken watch: the group speaks its name and the reason the bottom bar speaks', () => {
    breakWatches(1)
    render(ThemeDock)
    flushSync()
    const spoken = item(true, 'Expect').spoken!
    expect(spoken).toContain('Expect')
    expect(spoken).toContain(ringReason(1))
    expect(items(true).filter((i) => i.id !== 'Expect' && i.spoken)).toEqual([])
  })

  it('a broken watch, plural, and clearing when coverage recovers', () => {
    breakWatches(2)
    render(ThemeDock)
    flushSync()
    expect(item(true, 'Expect').spoken).toContain(ringReason(2))
    watchlistState.coverage = {}
    flushSync()
    expect(item(true, 'Expect').spoken).toBeUndefined()
  })

  it('only groups with several pages carry `expanded`, and it says whether their half-sheet is open', () => {
    render(ThemeDock)
    flushSync()
    for (const g of visibleGroups(true, true)) {
      const e = item(true, g.name).expanded
      if (g.items.length > 1) expect(e, g.name).toBe(false)
      else expect(e, g.name).toBeUndefined()
    }
    navSheet.raise('Admin')
    flushSync()
    expect(item(true, 'Admin').expanded).toBe(true)
    expect(item(true, 'Investigate').expanded).toBe(false)
    expect(btn('narrow', 'Admin').getAttribute('aria-expanded')).toBe('true')
    navSheet.raise('Investigate')
    flushSync()
    expect(item(true, 'Admin').expanded).toBe(false)
    expect(item(true, 'Investigate').expanded).toBe(true)
    navSheet.close()
    flushSync()
    expect(items(true).filter((i) => i.expanded)).toEqual([])
  })
})

describe('items read the app\'s state when called, not a copy', () => {
  it('the same function, called again, gives the new answer', () => {
    give()
    render(ThemeDock)
    flushSync()
    const read = probe.props!.items
    expect(read(false).find((i) => i.id === 'fall')!.current).toBe(true)
    expect(read(false).find((i) => i.id === 'docket')!.count ?? 0).toBe(0)
    expect(read(true).find((i) => i.id === 'Detect')!.count ?? 0).toBe(0)

    appState.view = 'topography'
    openFlags(2) // no flushSync: items() is called again with no render in between
    expect(read(false).find((i) => i.id === 'fall')!.current).toBeFalsy()
    expect(read(false).find((i) => i.id === 'topography')!.current).toBe(true)
    expect(read(false).find((i) => i.id === 'docket')!.count).toBe(flagsState.activeCount)
    expect(read(true).find((i) => i.id === 'Detect')!.count).toBe(flagsState.activeCount)
    expect(read(true).find((i) => i.id === 'Live')!.current).toBe(true)

    authState.role = 'viewer'
    expect(read(true).map((i) => i.id)).not.toContain('Expect')
    expect(read(false).map((i) => i.id)).toEqual(deckCards(authState.isAdmin, authState.canEdit).map((c) => c.key))

    // Admin is Fleet alone for a viewer, and `expanded` is for groups with several pages: back to an admin
    authState.role = 'admin'
    navSheet.raise('Admin')
    expect(read(true).find((i) => i.id === 'Admin')!.expanded).toBe(true)
  })

  it('gives a fresh answer each call, and the dock draws it: a count shows after the state changes', () => {
    give()
    render(ThemeDock)
    flushSync()
    expect(btn('wide', 'docket').getAttribute('aria-label')).toBe('The docket')
    openFlags(2)
    flushSync()
    expect(btn('wide', 'docket').getAttribute('aria-label')).toBe(`The docket, ${flagsState.activeCount} open`)
    expect(btn('narrow', 'Detect').getAttribute('aria-label')).toBe(`Detect, ${flagsState.activeCount} open`)
    flagsState.list = []
    flushSync()
    expect(btn('wide', 'docket').getAttribute('aria-label')).toBe('The docket')
  })
})

describe('icon', () => {
  beforeEach(() => {
    give()
  })

  const iconOf = (id: string) => svg(render(probe.props!.icon, { id }).container)
  const railIcon = (name: string) => svg(render(RailIcon, { name: name as never }).container)

  it('draws each card\'s icon from its key, the one the rail draws', () => {
    render(ThemeDock)
    flushSync()
    for (const c of deckCards(true, true)) {
      expect(iconOf(c.key), c.key).not.toBe('')
      expect(iconOf(c.key), c.key).toBe(railIcon(c.icon))
    }
  })

  it('draws each group\'s icon from its name, the first page\'s', () => {
    render(ThemeDock)
    flushSync()
    for (const g of visibleGroups(true, true)) {
      expect(iconOf(g.name), g.name).not.toBe('')
      expect(iconOf(g.name), g.name).toBe(railIcon(g.items[0].icon))
    }
  })

  it('draws in currentColor, with no colour of its own', () => {
    render(ThemeDock)
    flushSync()
    const s = iconOf('topography')
    expect(s).toContain('currentColor')
    expect(s).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i)
  })

  it('is drawn inside each place of the dock', () => {
    render(ThemeDock)
    flushSync()
    expect(btn('wide', 'topography').querySelector('svg')).not.toBeNull()
    expect(btn('narrow', 'Live').querySelector('svg')).not.toBeNull()
  })

  it('a broken watch puts a ring round the Expect group\'s icon, and no other', () => {
    render(ThemeDock)
    flushSync()
    expect(btn('narrow', 'Expect').querySelector('.broken')).toBeNull()
    breakWatches(1)
    flushSync()
    expect(btn('narrow', 'Expect').querySelector('.broken')).not.toBeNull()
    for (const g of ['Live', 'Investigate', 'Detect', 'Admin']) expect(btn('narrow', g).querySelector('.broken'), g).toBeNull()
    watchlistState.coverage = {}
    flushSync()
    expect(btn('narrow', 'Expect').querySelector('.broken')).toBeNull()
  })
})

describe('go(id), wide', () => {
  beforeEach(() => {
    give()
  })

  it('goes to the card\'s first view', () => {
    render(ThemeDock)
    flushSync()
    probe.props!.go('metrics')
    expect(appState.view).toBe('metrics')
    probe.props!.go('docket')
    expect(appState.view).toBe('flags')
    probe.props!.go('entities')
    expect(appState.view).toBe('entities')
  })

  it('does nothing for a card already showing, whichever of its views is on show', () => {
    appState.view = 'watchlist'
    render(ThemeDock)
    flushSync()
    probe.props!.go('docket')
    expect(appState.view).toBe('watchlist')
    appState.view = 'fleet' // the Entities card answers for Fleet too
    probe.props!.go('entities')
    expect(appState.view).toBe('fleet')
  })

  it('does not raise a sheet', () => {
    render(ThemeDock)
    flushSync()
    probe.props!.go('metrics')
    expect(navSheet.open).toBeNull()
  })

  it('a press on the card\'s button is a go for its id', async () => {
    render(ThemeDock)
    flushSync()
    await fireEvent.click(btn('wide', 'live'))
    expect(appState.view).toBe('live')
  })
})

describe('go(id), narrow', () => {
  beforeEach(() => {
    give()
    viewportState.isMobile = true
  })

  it('a group with one page goes straight there', () => {
    render(ThemeDock)
    flushSync()
    probe.props!.go('Detect')
    expect(appState.view).toBe('flags')
    expect(navSheet.open).toBeNull()
    probe.props!.go('Expect')
    expect(appState.view).toBe('watchlist')
    expect(navSheet.open).toBeNull()
  })

  it('a group with one page for this role goes straight there too', () => {
    authState.role = 'viewer' // Admin is Fleet alone for a viewer
    render(ThemeDock)
    flushSync()
    probe.props!.go('Admin')
    expect(appState.view).toBe('fleet')
    expect(navSheet.open).toBeNull()
  })

  it('a group with several pages raises the half-sheet and leaves the page where it is', () => {
    render(ThemeDock)
    flushSync()
    probe.props!.go('Investigate')
    expect(navSheet.open).toBe('Investigate')
    expect(appState.view).toBe('fall')
  })

  it('a second group replaces the first', () => {
    render(ThemeDock)
    flushSync()
    probe.props!.go('Investigate')
    probe.props!.go('Admin')
    expect(navSheet.open).toBe('Admin')
  })

  it('a press on a group\'s button is a go for its name', async () => {
    render(ThemeDock)
    flushSync()
    await fireEvent.click(btn('narrow', 'Admin'))
    expect(navSheet.open).toBe('Admin')
    await fireEvent.click(btn('narrow', 'Detect'))
    expect(appState.view).toBe('flags')
  })
})

describe('status', () => {
  it('is the live word, the watch count and the account, as they sit in the rail', () => {
    give()
    render(ThemeDock)
    flushSync()
    const status = document.querySelector('[data-test-dock-status]')!
    expect(status.querySelector('.conn')).not.toBeNull()
    expect(status.querySelector('.account')!.textContent).toContain('kai')
  })
})

describe('the seams with the rest of the app, read from source', () => {
  const src = resolve(import.meta.dirname, '..')
  const text = (p: string) => readFileSync(resolve(src, p), 'utf8')

  it('App mounts ThemeDock once, after the bottom bar and before .shell, and keeps .with-bottom-bar', () => {
    const app = text('App.svelte')
    const bar = app.indexOf('<BottomBar')
    const dock = app.indexOf('<ThemeDock')
    const shell = app.indexOf('<div class="shell"')
    expect(app.match(/<ThemeDock\b/g)).toHaveLength(1)
    expect(bar).toBeGreaterThan(-1)
    expect(dock).toBeGreaterThan(bar)
    expect(shell).toBeGreaterThan(dock)
    expect(app).toContain('with-bottom-bar')
  })

  it('the \'drop\' icon is gone from RailIcon, and \'dock\' stays', () => {
    const rail = text('components/RailIcon.svelte')
    expect(rail).not.toMatch(/['"]drop['"]/)
    expect(rail).toMatch(/['"]dock['"]/)
  })

  it('the Deck keeps .rail-icon in the rail, and the scene bar keeps tabindex="-1" on its title', () => {
    expect(text('components/Deck.svelte')).toContain('rail-icon')
    // as it stands: -1 when the theme shows one scene at a time (the title the skin focuses), none otherwise
    expect(text('components/SceneBar.svelte')).toMatch(/<h1 tabindex=(\{[^}]*-1[^}]*\}|"-1")/)
  })

  it('the test dock pieces for the removed controller are gone', () => {
    expect(() => readFileSync(resolve(src, 'themes/testTheme/TestDockTucked.svelte'))).toThrow()
    expect(() => readFileSync(resolve(src, 'themes/testTheme/dockSpies.svelte.ts'))).toThrow()
  })
})
