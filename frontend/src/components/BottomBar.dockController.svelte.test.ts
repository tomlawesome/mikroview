// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 2 (contract 1763 section 3): the bar at 700 px and under is the dock when the applied theme's parts carry
// a dock controller. BottomBar imports no dock module. Written from the contract alone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchFlags: vi.fn(async () => ({ flags: [], timeSeries: [] })),
  clearFlag: vi.fn(),
  clearAllFlags: vi.fn(),
  clearFlagPermanent: vi.fn(),
  logout: vi.fn(),
}))

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { themeLoader } from '../themes/loader.svelte'
import type { ThemeParts } from '../themes/parts'
import { spyDock, type SpyDock } from '../themes/testTheme/dockSpies.svelte'
import TestDockTucked from '../themes/testTheme/TestDockTucked.svelte'
import { flag as flagFixture } from '../lib/testing/fixtures'
import BottomBar from './BottomBar.svelte'
import RailIcon from './RailIcon.svelte'

let dock: SpyDock
const give = (withTucked = false) => {
  themeLoader.parts = {
    dock: dock as unknown as ThemeParts['dock'],
    ...(withTucked ? { layers: { 'dock.tucked': TestDockTucked } } : {}),
  } as ThemeParts
}
const nav = () => document.querySelector<HTMLElement>('nav.bottom-bar')!
const blob = () => document.querySelector<HTMLElement>('[data-dock-blob]')
const placeBtn = () => [...nav().querySelectorAll<HTMLElement>(':scope > button')].at(-1)!
const svg = (e: Element | null | undefined) => (e?.querySelector('svg') ? new XMLSerializer().serializeToString(e.querySelector('svg')!) : '')

beforeEach(() => {
  dock = spyDock('map')
  themeLoader.reset()
  appState.view = 'live'
  authState.state = 'authenticated'
  authState.role = 'admin'
  flagsState.list = []
  window.history.replaceState(null, '', '/')
})
afterEach(() => themeLoader.reset())

describe('attach and fit', () => {
  it('gives the controller the nav and the blob once, and releases on unmount', () => {
    give()
    const { unmount } = render(BottomBar)
    flushSync()
    expect(dock.attach).toHaveBeenCalledTimes(1)
    const [n, b] = dock.attach.mock.calls[0]
    expect(n).toBe(nav())
    expect(b).toBe(blob())
    expect(dock.release).not.toHaveBeenCalled()
    unmount()
    expect(dock.release).toHaveBeenCalledTimes(1)
  })

  it('runs fit on a change of place', () => {
    give()
    render(BottomBar)
    flushSync()
    const before = dock.fit.mock.calls.length
    appState.view = 'flags'
    flushSync()
    expect(dock.fit.mock.calls.length).toBeGreaterThan(before)
  })

  it('with no dock in the parts: no attach, no fit, no blob, no place', () => {
    themeLoader.parts = {}
    render(BottomBar)
    flushSync()
    appState.view = 'flags'
    flushSync()
    expect(dock.attach).not.toHaveBeenCalled()
    expect(dock.fit).not.toHaveBeenCalled()
    expect(blob()).toBeNull()
    expect(nav().querySelector('.dock-place')).toBeNull()
  })

  it('touches no dock state of its own', () => {
    give()
    render(BottomBar)
    flushSync()
    expect(document.documentElement.hasAttribute('data-dock-state')).toBe(false)
  })
})

describe('the controller\'s place', () => {
  it('is the last button, named place.name, aria-controls place.pane, drawing place.icon', () => {
    give()
    render(BottomBar)
    flushSync()
    const b = placeBtn()
    expect(b.getAttribute('aria-label')).toBe('Test pane')
    expect(b.getAttribute('aria-controls')).toBe('tt-pane')
    expect(b.classList.contains('dock-place')).toBe(true)
    expect(svg(b.querySelector('.icon-slot'))).not.toBe('')
    const ref = render(RailIcon, { name: 'map' })
    expect(svg(b.querySelector('.icon-slot'))).toBe(svg(ref.container))
  })

  it('a click calls togglePane, once; aria-expanded follows paneOpen', async () => {
    give()
    render(BottomBar)
    flushSync()
    expect(placeBtn().getAttribute('aria-expanded')).toBe('false')
    await fireEvent.click(placeBtn())
    flushSync()
    expect(dock.togglePane).toHaveBeenCalledTimes(1)
    expect(placeBtn().getAttribute('aria-expanded')).toBe('true')
    dock.setOpen(false)
    flushSync()
    expect(placeBtn().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('structure the controller needs, and layer dock.tucked', () => {
  it('blob (aria-hidden), count, badge on the group count, and the lozenge', () => {
    give()
    flagsState.list = [flagFixture({ id: '1', cleared: false })] as typeof flagsState.list
    render(BottomBar)
    flushSync()
    expect(blob()!.getAttribute('aria-hidden')).toBe('true')
    expect(blob()!.querySelector('[data-dock-count]')!.textContent).toBe(String(flagsState.activeCount))
    expect(nav().querySelector('[data-dock-badge]')).not.toBeNull()
    expect(document.querySelectorAll('[data-dock-loz]').length).toBe(1)
  })

  it('the blob shows the current group\'s icon and dock.tucked never mounts here (top dock only)', () => {
    give(true)
    render(BottomBar)
    flushSync()
    expect(svg(blob())).not.toBe('')
    expect(document.querySelectorAll('[data-test-layer="dock.tucked"]').length).toBe(0)
  })
})
