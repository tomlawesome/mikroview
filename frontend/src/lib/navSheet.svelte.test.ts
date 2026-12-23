// SPDX-License-Identifier: AGPL-3.0-only
//
// #1802, from the specification alone: `navSheet` is the phone half-sheet's state, shared by the bottom bar and the
// theme's dock. `open` is the raised group's name or null; `raise(name)` opens it; `close()` shuts it. One pushed history
// entry per open sheet: a second group replaces it, and closing the sheet any way but the browser's own Back takes the
// entry away. That Back closes the sheet is read in BottomBar.themeDock.svelte.test.ts, where the sheet is drawn.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushSync } from 'svelte'
import { navSheet } from './navSheet.svelte'

let back: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  // jsdom does not drive session history here: a close that takes the entry away calls back(), and the stub leaves the
  // page as a Back would, with no sheet entry
  back = vi.spyOn(window.history, 'back').mockImplementation(() => window.history.replaceState(null, '', '/'))
  window.history.replaceState(null, '', '/')
  navSheet.close()
  back.mockClear()
  window.history.replaceState(null, '', '/')
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('navSheet', () => {
  it('is shut at the start', () => {
    expect(navSheet.open).toBeNull()
  })

  it('raise(name) opens that group and pushes one history entry', () => {
    const before = window.history.length
    navSheet.raise('Admin')
    expect(navSheet.open).toBe('Admin')
    expect(window.history.length).toBe(before + 1)
    expect(window.history.state?.mvSheet).toBe('Admin')
  })

  it('a second group replaces the open one, and does not push another entry', () => {
    navSheet.raise('Admin')
    const after = window.history.length
    navSheet.raise('Investigate')
    expect(navSheet.open).toBe('Investigate')
    expect(window.history.length).toBe(after)
    expect(window.history.state?.mvSheet).toBe('Investigate')
    navSheet.raise('Admin')
    expect(navSheet.open).toBe('Admin')
    expect(window.history.length).toBe(after)
  })

  it('the same group raised again stays open and pushes nothing', () => {
    navSheet.raise('Admin')
    const after = window.history.length
    navSheet.raise('Admin')
    expect(navSheet.open).toBe('Admin')
    expect(window.history.length).toBe(after)
  })

  it('close() shuts it and takes its history entry away, once', () => {
    navSheet.raise('Admin')
    navSheet.raise('Investigate')
    navSheet.close()
    expect(navSheet.open).toBeNull()
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('close() with no sheet open does nothing, and takes no entry away', () => {
    navSheet.close()
    expect(navSheet.open).toBeNull()
    expect(back).not.toHaveBeenCalled()
  })

  it('a sheet raised after one was closed gets an entry of its own', () => {
    navSheet.raise('Admin')
    navSheet.close()
    const before = window.history.length
    navSheet.raise('Detect')
    expect(navSheet.open).toBe('Detect')
    expect(window.history.length).toBe(before + 1)
    expect(window.history.state?.mvSheet).toBe('Detect')
  })

  it('is one state for every reader: `open` is reactive', () => {
    const seen: (string | null)[] = []
    const stop = $effect.root(() => {
      $effect(() => {
        seen.push(navSheet.open)
      })
    })
    flushSync()
    navSheet.raise('Admin')
    flushSync()
    navSheet.close()
    flushSync()
    stop()
    expect(seen).toEqual([null, 'Admin', null])
  })
})
