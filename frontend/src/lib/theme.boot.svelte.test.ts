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
})
