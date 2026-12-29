// SPDX-License-Identifier: AGPL-3.0-only
//
// #1802, from the specification alone: while the applied theme supplies a dock (`parts.dock`), the bottom bar draws no
// `nav.bottom-bar`; the phone half-sheet stays in BottomBar and still opens, from the dock's `go(group)` through
// `navSheet`. With no dock, or when it goes, the bar is back as it was. Back closes the sheet, one entry per sheet.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearFlag: vi.fn(),
  clearAllFlags: vi.fn(),
  clearFlagPermanent: vi.fn(),
  logout: vi.fn(),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList
}

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { wizardState } from '../lib/wizard.svelte'
import { navSheet } from '../lib/navSheet.svelte'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import TestDock from '../themes/testTheme/TestDock.svelte'
import { resetProbe } from '../themes/testTheme/dockProbe'
import BottomBar from './BottomBar.svelte'

// loaded where it is used, so that the bar's own tests run before ThemeDock exists
const loadDock = async () => (await import('../themes/ThemeDock.svelte')).default
const give = (extra: Partial<ThemeParts> = {}) => {
  themeLoader.parts = { dock: TestDock as unknown as ThemeParts['dock'], ...extra }
}
const bar = () => document.querySelector('nav.bottom-bar')
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')
const rows = () => [...document.querySelectorAll('.sheet-item')].map((b) => b.textContent!.replace(/\s+/g, ' ').trim())
const narrowBtn = (id: string) => document.querySelector<HTMLElement>(`[data-test-dock] ul[data-form="narrow"] button[data-id="${id}"]`)!
const popstate = () => {
  window.history.replaceState(null, '', '/') // what Back leaves behind
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
  flushSync()
}

let back: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  resetProbe()
  themeLoader.reset()
  appState.view = 'live'
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'kai'
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  back = vi.spyOn(window.history, 'back').mockImplementation(() => window.history.replaceState(null, '', '/'))
  window.history.replaceState(null, '', '/')
  navSheet.close()
  back.mockClear()
  window.history.replaceState(null, '', '/')
  document.documentElement.removeAttribute('data-dock-state')
})
afterEach(() => {
  navSheet.close()
  themeLoader.reset()
  vi.restoreAllMocks()
})

describe('the bar while the theme supplies a dock', () => {
  it('draws no nav.bottom-bar, and no group buttons', () => {
    give()
    render(BottomBar)
    flushSync()
    expect(bar()).toBeNull()
    expect(document.querySelector('.group-btn')).toBeNull()
  })

  it('draws no bar when the dock arrives after it mounted, and the bar is back when the dock goes', () => {
    themeLoader.parts = undefined
    render(BottomBar)
    flushSync()
    expect(bar()).not.toBeNull()
    give()
    flushSync()
    expect(bar()).toBeNull()
    themeLoader.parts = undefined
    flushSync()
    expect(bar()!.getAttribute('aria-label')).toBe('Main')
    expect(bar()!.querySelectorAll('.group-btn')).toHaveLength(5)
  })

  it('the bar is back when the theme is switched to one with no dock part', () => {
    give()
    render(BottomBar)
    flushSync()
    themeLoader.parts = { scenes: 'one' }
    flushSync()
    expect(bar()).not.toBeNull()
  })

  it('with no dock part (parts not loaded, or none) the bar is the app\'s own', () => {
    themeLoader.parts = {}
    render(BottomBar)
    flushSync()
    expect(bar()!.querySelectorAll('.group-btn')).toHaveLength(5)
    expect(document.querySelector('[data-dock-blob]')).toBeNull()
    expect(document.querySelector('[data-dock-loz]')).toBeNull()
    expect(document.querySelector('.dock-place')).toBeNull()
  })

  it('touches no dock state of its own', () => {
    give()
    render(BottomBar)
    flushSync()
    expect(document.documentElement.hasAttribute('data-dock-state')).toBe(false)
  })

  it('with no dock, a group button still raises the sheet, and navSheet says which', async () => {
    render(BottomBar)
    flushSync()
    await fireEvent.click(document.querySelector('nav.bottom-bar')!.querySelectorAll('.group-btn')[4])
    expect(navSheet.open).toBe('Admin')
    expect(sheet()).not.toBeNull()
  })
})

describe('the half-sheet, with the dock', () => {
  beforeEach(() => {
    give()
  })

  it('is not in the page while shut: nothing has aria-modal', () => {
    render(BottomBar)
    flushSync()
    expect(sheet()).toBeNull()
    expect(document.querySelector('[aria-modal="true"]')).toBeNull()
  })

  it('opens when the dock raises a group: a modal dialog named for the group, with its pages', () => {
    render(BottomBar)
    flushSync()
    navSheet.raise('Admin')
    flushSync()
    expect(sheet()).not.toBeNull()
    expect(sheet()!.getAttribute('aria-modal')).toBe('true')
    expect(sheet()!.textContent).toContain('Admin')
    expect(rows()).toEqual(['Settings', 'Fleet', 'Entities', 'Run setup…'])
    expect(bar()).toBeNull()
  })

  it('shows the group raised last when a second group replaces the first', () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    navSheet.raise('Investigate')
    flushSync()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(sheet()!.textContent).toContain('Investigate')
    expect(rows()).toEqual(['Metrics', 'Audit log'])
  })

  it('a page row goes to the page and closes the sheet, taking its history entry away', async () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    back.mockClear()
    await fireEvent.click([...document.querySelectorAll<HTMLElement>('.sheet-item')].find((b) => b.textContent!.includes('Fleet'))!)
    flushSync()
    expect(appState.view).toBe('fleet')
    expect(navSheet.open).toBeNull()
    expect(sheet()).toBeNull()
    expect(back).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[aria-modal="true"]')).toBeNull()
  })

  it('"Run setup…" starts the wizard and closes the sheet', async () => {
    const launch = vi.spyOn(wizardState, 'launch').mockImplementation(() => {})
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    await fireEvent.click([...document.querySelectorAll<HTMLElement>('.sheet-item')].find((b) => b.textContent!.includes('Run setup'))!)
    flushSync()
    expect(launch).toHaveBeenCalledTimes(1)
    expect(navSheet.open).toBeNull()
    expect(sheet()).toBeNull()
  })

  it('Esc closes it', async () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    await fireEvent.keyDown(window, { key: 'Escape' })
    flushSync()
    expect(navSheet.open).toBeNull()
    expect(sheet()).toBeNull()
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('the close button and the scrim close it', async () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    await fireEvent.click(document.querySelector('.close')!)
    flushSync()
    expect(sheet()).toBeNull()
    navSheet.raise('Admin')
    flushSync()
    await fireEvent.click(document.querySelector('.scrim')!)
    flushSync()
    expect(sheet()).toBeNull()
    expect(navSheet.open).toBeNull()
  })

  it('Back closes it, and does not take a second entry away', () => {
    render(BottomBar)
    navSheet.raise('Admin')
    flushSync()
    back.mockClear()
    popstate()
    expect(navSheet.open).toBeNull()
    expect(sheet()).toBeNull()
    expect(back).not.toHaveBeenCalled()
  })

  it('one Back closes it however many groups were raised', () => {
    render(BottomBar)
    const before = window.history.length
    navSheet.raise('Admin')
    navSheet.raise('Investigate')
    navSheet.raise('Admin')
    flushSync()
    expect(window.history.length).toBe(before + 1)
    popstate()
    expect(navSheet.open).toBeNull()
    expect(sheet()).toBeNull()
  })
})

describe('the dock and the sheet together', () => {
  it('a press on a group with several pages in the dock opens the sheet; Back closes it and the dock follows', async () => {
    give()
    render(BottomBar)
    render(await loadDock())
    flushSync()
    expect(sheet()).toBeNull()
    await fireEvent.click(narrowBtn('Admin'))
    flushSync()
    expect(sheet()).not.toBeNull()
    expect(narrowBtn('Admin').getAttribute('aria-expanded')).toBe('true')
    popstate()
    expect(sheet()).toBeNull()
    expect(narrowBtn('Admin').getAttribute('aria-expanded')).toBe('false')
  })

  it('a press on a group with one page goes there and raises no sheet', async () => {
    give()
    render(BottomBar)
    render(await loadDock())
    flushSync()
    await fireEvent.click(narrowBtn('Detect'))
    flushSync()
    expect(appState.view).toBe('flags')
    expect(sheet()).toBeNull()
  })

  it('picking a page in the sheet closes it and the dock follows', async () => {
    give()
    render(BottomBar)
    render(await loadDock())
    flushSync()
    await fireEvent.click(narrowBtn('Investigate'))
    flushSync()
    await fireEvent.click([...document.querySelectorAll<HTMLElement>('.sheet-item')].find((b) => b.textContent!.includes('Metrics'))!)
    flushSync()
    expect(appState.view).toBe('metrics')
    expect(sheet()).toBeNull()
    expect(narrowBtn('Investigate').getAttribute('aria-expanded')).toBe('false')
    expect(narrowBtn('Investigate').getAttribute('aria-current')).toBe('page')
  })
})
