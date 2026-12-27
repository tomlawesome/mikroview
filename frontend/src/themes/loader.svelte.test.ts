// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663: a theme's chunk loads when the theme is applied, and only then.
// Written from the issue text alone, with a theme that exists only in
// tests ("tt", named "Testy"). What is checked is what a caller sees: the
// load calls, what <ThemeHost> draws (the backdrop, the notice), the
// attribute on <html> and what the preferences store holds.
//
// Names picked where the issue gives none: Theme.load (the lazy import),
// themes/ThemeHost.svelte (mounts the backdrop once, shows the notice),
// applyTheme() in lib/theme.svelte.ts as the one way a theme is applied.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import { render } from '@testing-library/svelte'

const chunk = vi.hoisted(() => ({ load: vi.fn(), loadB: vi.fn() }))

vi.mock('./index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./index')>()
  return {
    ...actual,
    THEMES: [
      ...actual.THEMES,
      { id: 'tt', name: 'Testy', ready: true, themeColor: '#123456', load: chunk.load },
      { id: 'tu', name: 'Tutu', ready: true, themeColor: '#654321', load: chunk.loadB },
    ],
  }
})

vi.mock('../lib/api', () => ({
  fetchMyPreferences: vi.fn(),
  saveMyPreferences: vi.fn(),
}))

import { fetchMyPreferences, saveMyPreferences } from '../lib/api'
import { preferencesState } from '../lib/preferences.svelte'
import { applyTheme, setTheme } from '../lib/theme.svelte'
import { themeLoader } from './loader.svelte'
import { counts, resetCounts } from './testTheme/counts'
import { testParts } from './testTheme'
import ThemeHost from './ThemeHost.svelte'

const attr = () => document.documentElement.getAttribute('data-theme')
const backdrops = () => document.querySelectorAll('[data-testid="tt-backdrop"]').length
const notice = () => document.body.textContent ?? ''
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    flushSync()
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  chunk.load.mockResolvedValue({ default: testParts })
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  preferencesState.reset()
  localStorage.clear()
  resetCounts()
  document.documentElement.removeAttribute('data-theme')
})

describe('the chunk is requested only when the theme is applied', () => {
  it('Atlas II: nothing is fetched and nothing extra is mounted', async () => {
    render(ThemeHost)
    applyTheme('atlas')
    applyTheme(undefined)
    await preferencesState.ensureLoaded()
    await settle()
    expect(chunk.load).not.toHaveBeenCalled()
    expect(backdrops()).toBe(0)
    expect(notice()).not.toMatch(/could not be loaded/)
  })

  it('a theme with no chunk (water, a pack entry before it has one) loads nothing', async () => {
    render(ThemeHost)
    applyTheme('water')
    await settle()
    expect(chunk.load).not.toHaveBeenCalled()
    expect(backdrops()).toBe(0)
  })

  it('applying the theme requests its chunk once, however often it is applied', async () => {
    render(ThemeHost)
    applyTheme('tt')
    applyTheme('tt')
    await settle()
    applyTheme('tt')
    await settle()
    expect(chunk.load).toHaveBeenCalledTimes(1)
  })

  it('a stored choice found when the record loads requests the chunk', async () => {
    vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: { uiTheme: 'tt' } })
    render(ThemeHost)
    await preferencesState.ensureLoaded()
    await settle()
    expect(chunk.load).toHaveBeenCalledTimes(1)
    expect(backdrops()).toBe(1)
  })
})

describe('the backdrop', () => {
  it('mounts once behind the app and unmounts when the theme changes away', async () => {
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(backdrops()).toBe(1)
    expect(counts.backdropMounted).toBe(1)

    applyTheme('tt')
    await settle()
    expect(counts.backdropMounted).toBe(1)

    applyTheme('atlas')
    await settle()
    expect(backdrops()).toBe(0)
    expect(counts.backdropDestroyed).toBe(1)
  })

  it('comes back, from the loaded chunk, when the theme is chosen again', async () => {
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    applyTheme('atlas')
    await settle()
    applyTheme('tt')
    await settle()
    expect(backdrops()).toBe(1)
    expect(counts.backdropMounted).toBe(2)
    expect(chunk.load).toHaveBeenCalledTimes(1)
  })

  it('is not there while the chunk is still loading', async () => {
    let release!: (v: { default: typeof testParts }) => void
    chunk.load.mockReturnValue(new Promise((r) => (release = r)))
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(backdrops()).toBe(0)
    release({ default: testParts })
    await settle()
    expect(backdrops()).toBe(1)
  })
})

describe('a chunk that fails to load', () => {
  beforeEach(() => {
    chunk.load.mockRejectedValue(new Error('Failed to fetch dynamically imported module'))
  })

  it('says so and shows Atlas II for the session', async () => {
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(notice()).toContain('Testy could not be loaded. Showing Atlas II.')
    // #1780 6a: showAtlas (#1663) sets data-theme="atlas" instead of removing the attribute
    expect(attr()).toBe('atlas')
    expect(backdrops()).toBe(0)
  })

  it('does not change the stored choice', async () => {
    await preferencesState.ensureLoaded()
    render(ThemeHost)
    await setTheme('tt')
    await settle()
    await preferencesState.flush()
    expect(preferencesState.get('uiTheme')).toBe('tt')
    for (const call of vi.mocked(saveMyPreferences).mock.calls) {
      expect((call[0] as { prefs: Record<string, unknown> }).prefs.uiTheme).not.toBe('atlas')
    }
  })

  it('shows no notice, and nothing else changes, for a theme that loads', async () => {
    chunk.load.mockResolvedValue({ default: testParts })
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(notice()).not.toMatch(/could not be loaded/)
  })

  it('the notice goes when a theme that does load is chosen', async () => {
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    applyTheme('atlas')
    await settle()
    expect(notice()).not.toMatch(/could not be loaded/)
  })
})

// ---- #1704: two-phase stage then switch ----

// The loader as the ruling specifies it: select(id, shown, commit, onFail) and `holding`.
const staged = themeLoader

const hold = () => {
  let release!: (v: { default: typeof testParts }) => void
  let fail!: (e: Error) => void
  const p = new Promise<{ default: typeof testParts }>((res, rej) => {
    release = res
    fail = rej
  })
  return { p, release, fail }
}
const backdropCount = backdrops

describe('while the chunk loads the old theme stays applied (#1704)', () => {
  beforeEach(() => {
    staged.reset()
    chunk.loadB.mockResolvedValue({ default: testParts })
  })

  it('the attribute is the old theme\'s until the chunk lands', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    render(ThemeHost)
    applyTheme('water')
    expect(attr()).toBe('water')
    applyTheme('tt')
    await settle()
    expect(attr()).toBe('water')
    expect(localStorage.getItem('mikroview.theme')).toBe('tt')
    h.release({ default: testParts })
    await settle()
    expect(attr()).toBe('tt')
  })

  it('attribute and backdrop arrive together', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(attr()).toBeNull()
    expect(backdropCount()).toBe(0)
    h.release({ default: testParts })
    flushSync()
    await Promise.resolve()
    await Promise.resolve()
    // one tick: whenever the attribute is the theme's, its backdrop is mounted
    flushSync()
    expect(attr() === 'tt').toBe(backdropCount() === 1)
    expect(attr()).toBe('tt')
    expect(backdropCount()).toBe(1)
    expect(staged.parts).toBe(testParts)
  })

  it('a chunk already loaded this session switches synchronously, both ways', async () => {
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    applyTheme('atlas')
    expect(attr()).toBe('atlas') // #1780 6a: the default is an attribute value
    applyTheme('tt')
    expect(attr()).toBe('tt') // no await: no loading window
    expect(staged.loading).toBe(false)
    expect(staged.parts).toBe(testParts)
  })

  it('a failed load from a loaded theme goes to Atlas II with the notice, and the choice is kept', async () => {
    chunk.loadB.mockRejectedValue(new Error('offline'))
    await preferencesState.ensureLoaded()
    render(ThemeHost)
    applyTheme('tt')
    await settle()
    expect(attr()).toBe('tt')
    await setTheme('tu')
    await settle()
    await preferencesState.flush()
    expect(attr()).toBe('atlas') // #1780 6a: the fall back sets atlas
    expect(notice()).toContain('Tutu could not be loaded. Showing Atlas II.')
    expect(backdrops()).toBe(0)
    expect(preferencesState.get('uiTheme')).toBe('tu')
  })

  it('a failed load from a theme with no chunk goes to Atlas II with the notice', async () => {
    chunk.load.mockRejectedValue(new Error('offline'))
    render(ThemeHost)
    applyTheme('water')
    applyTheme('tt')
    await settle()
    expect(attr()).toBe('atlas') // #1780 6a: the fall back sets atlas
    expect(notice()).toContain('Testy could not be loaded. Showing Atlas II.')
  })
})

describe('ThemeLoader.select(id, shown, commit, onFail) (#1704)', () => {
  beforeEach(() => {
    staged.reset()
    chunk.loadB.mockResolvedValue({ default: testParts })
  })

  it('no chunk: commit at once, parts cleared', () => {
    const commit = vi.fn()
    staged.select('water', 'atlas', commit, vi.fn())
    expect(commit).toHaveBeenCalledWith('water')
    expect(staged.parts).toBeUndefined()
    expect(staged.loading).toBe(false)
  })

  it('not loaded: nothing is committed or cleared until it lands; parts come first, in the same tick', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    const commit = vi.fn(() => {
      partsAtCommit = staged.parts
    })
    let partsAtCommit: unknown
    staged.select('tt', 'atlas', commit, vi.fn())
    await settle()
    expect(commit).not.toHaveBeenCalled()
    expect(staged.loading).toBe(true)
    h.release({ default: testParts })
    await settle()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith('tt')
    expect(partsAtCommit).toBe(testParts)
    expect(staged.loading).toBe(false)
  })

  it('does not clear the parts of the theme already showing while the next loads', async () => {
    staged.select('tt', 'atlas', vi.fn(), vi.fn())
    await settle()
    const h = hold()
    chunk.loadB.mockReturnValue(h.p)
    staged.select('tu', 'tt', vi.fn(), vi.fn())
    await settle()
    expect(staged.parts).toBe(testParts)
    expect(staged.loading).toBe(true)
  })

  it('holding: true while loading and the wanted theme is the one shown (page load); false mid-session', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    staged.select('tt', 'tt', vi.fn(), vi.fn())
    await settle()
    expect(staged.loading).toBe(true)
    expect(staged.holding).toBe(true)
    h.release({ default: testParts })
    await settle()
    expect(staged.holding).toBe(false)

    staged.reset()
    const h2 = hold()
    chunk.load.mockReturnValue(h2.p)
    staged.select('tt', 'atlas', vi.fn(), vi.fn())
    await settle()
    expect(staged.loading).toBe(true)
    expect(staged.holding).toBe(false)
  })

  it('a superseded load is kept but switches nothing', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    const commit = vi.fn()
    staged.select('tt', 'atlas', commit, vi.fn())
    staged.select('water', 'atlas', commit, vi.fn())
    expect(commit).toHaveBeenCalledTimes(1)
    h.release({ default: testParts })
    await settle()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).not.toHaveBeenCalledWith('tt')
    expect(staged.parts).toBeUndefined()
    expect(staged.loading).toBe(false)
    const again = vi.fn()
    staged.select('tt', 'water', again, vi.fn())
    expect(again).toHaveBeenCalledWith('tt') // kept: switches at once
    expect(chunk.load).toHaveBeenCalledTimes(1)
  })

  it('loaded already: commit before select returns', async () => {
    staged.select('tt', 'atlas', vi.fn(), vi.fn())
    await settle()
    const commit = vi.fn()
    staged.select('tt', 'atlas', commit, vi.fn())
    expect(commit).toHaveBeenCalledWith('tt')
  })

  it('failure: onFail runs, commit does not, loading and holding clear, failedName set', async () => {
    const h = hold()
    chunk.load.mockReturnValue(h.p)
    const commit = vi.fn()
    const onFail = vi.fn()
    staged.select('tt', 'tt', commit, onFail)
    h.fail(new Error('offline'))
    await settle()
    expect(onFail).toHaveBeenCalledTimes(1)
    expect(commit).not.toHaveBeenCalled()
    expect(staged.loading).toBe(false)
    expect(staged.holding).toBe(false)
    expect(staged.failedName).toBe('Testy')
  })
})
