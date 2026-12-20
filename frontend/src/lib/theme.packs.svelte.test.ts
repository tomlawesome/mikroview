// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec sections 1 and 3 (lib/theme.svelte.ts): a test pack whose `install` returns spies. onThemeApplied
// runs after each switch of the document, the fall back to the default included; onSignOut on clearTheme. A stored id no
// registry entry has falls back to the default.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ load: vi.fn(), runtime: { onThemeApplied: vi.fn(), onSignOut: vi.fn(), onSearch: vi.fn() } }))
vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn(() => new Promise(() => {})),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))
vi.mock('virtual:theme-packs', () => ({
  packs: [{ id: 'tp', name: 'Test pack', themeColor: '#345678', install: () => h.runtime, load: h.load }],
}))

type ThemeMod = typeof import('./theme.svelte')
let theme: ThemeMod
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  h.load.mockReset()
  h.load.mockResolvedValue({ default: {} })
  for (const f of Object.values(h.runtime)) f.mockReset()
  const packs = await import('../themes/packs')
  theme = await import('./theme.svelte')
  packs.installPacks()
})
afterEach(() => vi.restoreAllMocks())

describe('a pack\'s theme is chosen like any other', () => {
  it('applies it: the attribute, the colour from the pack, and onThemeApplied with its id', async () => {
    const meta = document.createElement('meta')
    meta.setAttribute('name', 'theme-color')
    meta.setAttribute('content', '#000000')
    document.head.appendChild(meta)
    try {
      await theme.applyTheme('tp')
      expect(meta.getAttribute('content')).toBe('#345678')
    } finally {
      meta.remove()
    }
    expect(document.documentElement.getAttribute('data-theme')).toBe('tp')
    expect(h.runtime.onThemeApplied).toHaveBeenCalledTimes(1)
    expect(h.runtime.onThemeApplied).toHaveBeenCalledWith('tp')
  })

  it('onThemeApplied runs for the switch back to the default too', async () => {
    await theme.applyTheme('tp')
    h.runtime.onThemeApplied.mockClear()
    await theme.applyTheme('atlas')
    expect(h.runtime.onThemeApplied).toHaveBeenCalledWith('atlas')
  })

  it('onThemeApplied does not run before the chunk has landed (the document has not switched)', async () => {
    let release!: (v: { default: object }) => void
    h.load.mockReturnValue(new Promise((r) => (release = r)))
    const p = theme.applyTheme('tp')
    await flush()
    expect(h.runtime.onThemeApplied).not.toHaveBeenCalled()
    release({ default: {} })
    await p
    expect(h.runtime.onThemeApplied).toHaveBeenCalledWith('tp')
  })

  it('a failed chunk falls back to the default and onThemeApplied hears the default\'s id', async () => {
    h.load.mockRejectedValue(new Error('offline'))
    await theme.applyTheme('tp')
    // #1780 6a: the fall back (showAtlas, #1663) sets the default's attribute rather than removing it
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
    expect(h.runtime.onThemeApplied).toHaveBeenCalledWith('atlas')
    expect(h.runtime.onThemeApplied).not.toHaveBeenCalledWith('tp')
  })
})

describe('sign-out', () => {
  it('clearTheme calls onSignOut once, and the document is back on the default', async () => {
    await theme.applyTheme('tp')
    h.runtime.onSignOut.mockClear()
    theme.clearTheme()
    await flush()
    expect(h.runtime.onSignOut).toHaveBeenCalledTimes(1)
    // #1780 6a: sign-out leaves data-theme="atlas", not no attribute
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
  })
})

describe('a stored id the registry does not have', () => {
  it.each(['quartz', 'constructor', 'nope'])('%s falls back to the default theme', async (id) => {
    await theme.applyTheme(id)
    // #1780 6a: the default is shown as data-theme="atlas"
    expect(document.documentElement.getAttribute('data-theme')).toBe('atlas')
    expect(theme.themeState.chosen).toBe('atlas')
    expect(localStorage.getItem('mikroview.theme')).toBeNull()
  })
})
