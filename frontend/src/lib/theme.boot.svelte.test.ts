// SPDX-License-Identifier: AGPL-3.0-only
//
// #1704: a saved choice that names a theme with a chunk (boot.js has put the
// attribute on the document) starts that chunk's load when the theme module
// starts, without waiting for the preferences record, and holds the scenes
// back (`holding`) until it lands.

import { afterEach, describe, expect, it, vi } from 'vitest'

const chunk = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../themes/index', async (orig) => {
  const m = await orig<typeof import('../themes/index')>()
  return { ...m, THEMES: [...m.THEMES, { id: 'tb', name: 'Booty', ready: true, themeColor: '#123456', load: chunk.load }] }
})
vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn(() => new Promise(() => {})), // the record never arrives
  saveMyPreferences: vi.fn(),
}))

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  vi.resetModules()
})

describe('theme module start with a saved choice', () => {
  it('requests the chunk from the boot attribute, holding until it lands, with no preferences record', async () => {
    let release!: (v: { default: object }) => void
    chunk.load.mockReset()
    chunk.load.mockReturnValue(new Promise((r) => (release = r)))
    document.documentElement.setAttribute('data-theme', 'tb')
    vi.resetModules()
    const { themeLoader } = await import('../themes/loader.svelte')
    await import('./theme.svelte')
    expect(chunk.load).toHaveBeenCalledTimes(1)
    expect(themeLoader.loading).toBe(true)
    expect(themeLoader.holding).toBe(true)
    release({ default: {} })
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(themeLoader.loading).toBe(false)
    expect(themeLoader.holding).toBe(false)
    expect(document.documentElement.getAttribute('data-theme')).toBe('tb')
  })

  it('requests nothing when the boot attribute names no theme with a chunk', async () => {
    chunk.load.mockReset()
    vi.resetModules()
    await import('./theme.svelte')
    expect(chunk.load).not.toHaveBeenCalled()
  })

  // #1782 (F2): the attribute boot.js left is written back to what the registry resolves, so a stored id this build
  // does not have never leaves the page without a token block. The local copy is not touched.
  describe('the document attribute at start (#1782)', () => {
    const KEY = 'mikroview.theme'
    const start = async (attribute: string | null) => {
      localStorage.clear()
      localStorage.setItem(KEY, 'stored-copy')
      const set = vi.spyOn(Storage.prototype, 'setItem')
      const remove = vi.spyOn(Storage.prototype, 'removeItem')
      const clear = vi.spyOn(Storage.prototype, 'clear')
      if (attribute !== null) document.documentElement.setAttribute('data-theme', attribute)
      vi.resetModules()
      await import('./theme.svelte')
      const writes = set.mock.calls.length + remove.mock.calls.length + clear.mock.calls.length
      vi.restoreAllMocks()
      return writes
    }

    it('an unregistered id becomes atlas, and nothing is written to localStorage', async () => {
      expect(await start('not-a-registered-theme')).toBe(0)
      expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
      expect(localStorage.getItem(KEY)).toBe('stored-copy')
    })

    it('no attribute becomes atlas, and nothing is written to localStorage', async () => {
      expect(await start(null)).toBe(0)
      expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
      expect(localStorage.getItem(KEY)).toBe('stored-copy')
    })

    it('a registered id is left as it is, and nothing is written to localStorage', async () => {
      expect(await start('water')).toBe(0)
      expect(document.documentElement.getAttribute('data-theme')).toBe('water')
      expect(localStorage.getItem(KEY)).toBe('stored-copy')
    })
  })
})
