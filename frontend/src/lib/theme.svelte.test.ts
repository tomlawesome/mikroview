// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: selecting and remembering a theme. Written from the issue text
// alone. What is checked is what a user or caller sees: the attribute on
// <html>, the content of <meta name="theme-color">, what is in
// localStorage, and what was sent to the preferences API.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const chunk = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../themes/index', async (orig) => {
  const m = await orig<typeof import('../themes/index')>()
  return { ...m, THEMES: [...m.THEMES, { id: 'tc', name: 'Chunky', ready: true, themeColor: '#abcdef', load: chunk.load }] }
})
vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn(),
  saveMyPreferences: vi.fn(),
}))

import { fetchMyPreferences, saveMyPreferences } from './api'
import { preferencesState } from './preferences.svelte'
import { applyTheme, clearTheme, setTheme } from './theme.svelte'
import { THEMES } from '../themes/index'

const KEY = 'mikroview.theme'
const TODAY = '#2f6fe0'

const attr = () => document.documentElement.getAttribute('data-theme')
const meta = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content')
const colorOf = (id: string) => THEMES.find((t) => t.id === id)!.themeColor

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  preferencesState.reset()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove())
  const m = document.createElement('meta')
  m.setAttribute('name', 'theme-color')
  m.setAttribute('content', TODAY)
  document.head.appendChild(m)
})

// #1780 6a: the default theme is an attribute like any other. Applying it, or
// anything that resolves to it (absent, unknown, non-string), sets
// data-theme="atlas"; the attribute is never removed by the app. A MISSING
// attribute (before boot.js, or after a test clears it) still resolves to
// Atlas. Before 6a these assertions read "no attribute".
describe('applyTheme: selecting', () => {
  it('sets data-theme for a registered id other than atlas, even one not ready', () => {
    applyTheme('water')
    expect(attr()).toBe('water')
  })

  it('sets data-theme="atlas" for atlas', () => {
    applyTheme('atlas')
    expect(attr()).toBe('atlas')
  })

  it('sets data-theme="atlas" when the value is absent', () => {
    applyTheme(undefined)
    expect(attr()).toBe('atlas')
  })

  it('sets data-theme="atlas" for an id the registry does not have', () => {
    applyTheme('teal')
    expect(attr()).toBe('atlas')
  })

  it.each([[7], [null], [{ id: 'water' }], [true], [['water']]])('sets data-theme="atlas" for the non-string value %j', (v) => {
    applyTheme(v)
    expect(attr()).toBe('atlas')
  })

  it('replaces an attribute left by an earlier theme with atlas when the new value is the default or unknown', () => {
    for (const v of ['atlas', undefined, 'teal', 7, null]) {
      applyTheme('water')
      expect(attr()).toBe('water')
      applyTheme(v)
      expect(attr()).toBe('atlas')
    }
  })

  it('replaces an attribute set before the app started (by boot.js) with atlas when the record says nothing', () => {
    document.documentElement.setAttribute('data-theme', 'water')
    applyTheme(undefined)
    expect(attr()).toBe('atlas')
  })

  // Spec point 5: no attribute at all still means Atlas, not an error. It is
  // the state before boot.js runs. Selecting the default from there sets it.
  it('a missing attribute is Atlas: applying atlas from it does not throw and sets atlas', () => {
    expect(attr()).toBeNull()
    expect(() => applyTheme('atlas')).not.toThrow()
    expect(attr()).toBe('atlas')
  })
})

describe('applyTheme: theme-color', () => {
  it('sets the meta to the entry themeColor', () => {
    applyTheme('water')
    expect(meta()).toBe(colorOf('water'))
  })

  it('restores today\'s value for the default and for anything unknown', () => {
    for (const v of ['atlas', undefined, 'teal', 7, null]) {
      applyTheme('water')
      applyTheme(v)
      expect(meta()).toBe(TODAY)
    }
  })

  it('leaves the page on today\'s value when applying the default from the start', () => {
    applyTheme('atlas')
    expect(meta()).toBe(TODAY)
  })
})

describe('applyTheme: the local copy', () => {
  it('writes the applied id under mikroview.theme', () => {
    applyTheme('water')
    expect(localStorage.getItem(KEY)).toBe('water')
  })

  it('removes the copy when the theme is the default, or the value resolves to it', () => {
    for (const v of ['atlas', undefined, 'teal', 7, null]) {
      localStorage.setItem(KEY, 'water')
      applyTheme(v)
      expect(localStorage.getItem(KEY)).toBeNull()
    }
  })

  it('does not throw when storage is unavailable', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const rem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied')
    })
    try {
      expect(() => applyTheme('water')).not.toThrow()
      expect(attr()).toBe('water')
      expect(() => applyTheme('atlas')).not.toThrow()
      expect(attr()).toBe('atlas')
    } finally {
      get.mockRestore()
      set.mockRestore()
      rem.mockRestore()
    }
  })
})

describe('preferences load corrects the page', () => {
  it('applies a stored uiTheme of water, with its theme-color and local copy', async () => {
    vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: { uiTheme: 'water' } })
    await preferencesState.ensureLoaded()
    expect(attr()).toBe('water')
    expect(meta()).toBe(colorOf('water'))
    expect(localStorage.getItem(KEY)).toBe('water')
  })

  it('sets atlas and removes the local copy when the record has no uiTheme', async () => {
    document.documentElement.setAttribute('data-theme', 'water')
    localStorage.setItem(KEY, 'water')
    await preferencesState.ensureLoaded()
    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(meta()).toBe(TODAY)
  })

  it.each([['atlas'], ['teal'], [7], [null], [{ a: 1 }]])('sets atlas (and drops the local copy) for a stored uiTheme of %j', async (v) => {
    document.documentElement.setAttribute('data-theme', 'water')
    localStorage.setItem(KEY, 'water')
    vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: { uiTheme: v } })
    await preferencesState.ensureLoaded()
    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(meta()).toBe(TODAY)
  })
})

describe('a failed preferences load changes nothing (#1660, point 8)', () => {
  beforeEach(() => {
    document.documentElement.setAttribute('data-theme', 'water')
    localStorage.setItem(KEY, 'water')
    vi.mocked(fetchMyPreferences).mockRejectedValueOnce(new Error('network down'))
  })

  const attempt = () => preferencesState.ensureLoaded().catch(() => {})

  it('leaves the attribute and the local copy as they were', async () => {
    await attempt()
    expect(attr()).toBe('water')
    expect(localStorage.getItem(KEY)).toBe('water')
  })

  it('a later success with no uiTheme sets atlas and removes the local copy', async () => {
    await attempt()
    vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
    await attempt()
    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a later success with uiTheme water keeps both', async () => {
    await attempt()
    vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: { uiTheme: 'water' } })
    await attempt()
    expect(attr()).toBe('water')
    expect(localStorage.getItem(KEY)).toBe('water')
  })
})

describe('setTheme: changing', () => {
  beforeEach(async () => {
    await preferencesState.ensureLoaded()
    vi.mocked(saveMyPreferences).mockClear()
  })

  it('applies at once, with no reload, and keeps the local copy', async () => {
    const p = setTheme('water')
    expect(p).toBeInstanceOf(Promise)
    await p
    expect(attr()).toBe('water')
    expect(meta()).toBe(colorOf('water'))
    expect(localStorage.getItem(KEY)).toBe('water')
  })

  it('saves uiTheme through the preferences store', async () => {
    await setTheme('water')
    await preferencesState.flush()
    expect(preferencesState.get('uiTheme')).toBe('water')
    expect(saveMyPreferences).toHaveBeenCalledTimes(1)
    expect(vi.mocked(saveMyPreferences).mock.calls[0][0]).toEqual({ version: 1, prefs: { uiTheme: 'water' } })
  })

  it('setting the default stores atlas, sets data-theme="atlas" and removes the local copy', async () => {
    await setTheme('water')
    await preferencesState.flush()
    vi.mocked(saveMyPreferences).mockClear()

    await setTheme('atlas')
    await preferencesState.flush()

    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(meta()).toBe(TODAY)
    expect(preferencesState.get('uiTheme')).toBe('atlas')
    expect(vi.mocked(saveMyPreferences).mock.calls[0][0]).toEqual({ version: 1, prefs: { uiTheme: 'atlas' } })
  })
})

describe('clearTheme: signing out', () => {
  it('leaves data-theme="atlas", removes the local copy and restores the theme-color', () => {
    applyTheme('water')
    clearTheme()
    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(meta()).toBe(TODAY)
  })

  it('is harmless when nothing was applied', () => {
    expect(() => clearTheme()).not.toThrow()
    expect(attr()).toBe('atlas')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('does not send anything to the preferences API', () => {
    applyTheme('water')
    clearTheme()
    expect(saveMyPreferences).not.toHaveBeenCalled()
  })
})

describe('applyTheme: a theme with a chunk (#1704)', () => {
  it('writes the local copy at once and the attribute and colour when the chunk lands', async () => {
    let release!: (v: { default: object }) => void
    chunk.load.mockReturnValue(new Promise((r) => (release = r)))
    applyTheme('tc')
    expect(localStorage.getItem(KEY)).toBe('tc')
    expect(attr()).toBeNull()
    expect(meta()).toBe(TODAY)
    release({ default: {} })
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(attr()).toBe('tc')
    expect(meta()).toBe('#abcdef')
  })
})
