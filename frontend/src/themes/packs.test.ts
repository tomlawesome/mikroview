// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 1: installPacks() calls each pack's install(buildHost(pack.id)) once and keeps the
// runtimes; packHooks.applied(id) / signOut() / search(s) fan out to them. A runtime that throws is caught and logged.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  fetchMyPreferences: vi.fn(() => new Promise(() => {})),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))
const listed = vi.hoisted(() => ({ packs: [] as unknown[] }))
vi.mock('virtual:theme-packs', () => ({
  get packs() {
    return listed.packs
  },
}))

const mk = (id: string, install: (h: unknown) => unknown) => ({ id, name: id, themeColor: '#101010', install, load: async () => ({ default: {} }) })

async function fresh(packs: unknown[]) {
  listed.packs = packs
  vi.resetModules()
  return import('./packs')
}
beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => {
  vi.restoreAllMocks()
  listed.packs = []
})

describe('installPacks', () => {
  it('installs each pack once, with a host built for its id', async () => {
    const seen: unknown[] = []
    const a = vi.fn((h: unknown) => void seen.push(h))
    const b = vi.fn((h: unknown) => void seen.push(h))
    const m = await fresh([mk('aaa', a), mk('bbb', b)])
    m.installPacks()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    const { buildHost } = await import('./host')
    expect(Object.keys(seen[0] as object).sort()).toEqual(Object.keys(buildHost('aaa')).sort())
    expect(Object.isFrozen(seen[0])).toBe(true)
  })

  it('with no pack it installs nothing and the hooks are no-ops', async () => {
    const m = await fresh([])
    expect(() => {
      m.installPacks()
      m.packHooks.applied('atlas')
      m.packHooks.signOut()
      m.packHooks.search('?a=1')
    }).not.toThrow()
  })
})

describe('packHooks', () => {
  it('fan out to every runtime, with their arguments', async () => {
    const r1 = { onThemeApplied: vi.fn(), onSignOut: vi.fn(), onSearch: vi.fn() }
    const r2 = { onThemeApplied: vi.fn(), onSignOut: vi.fn(), onSearch: vi.fn() }
    const m = await fresh([mk('aaa', () => r1), mk('bbb', () => r2)])
    m.installPacks()
    m.packHooks.applied('zed')
    m.packHooks.signOut()
    m.packHooks.search('?quartz=1')
    for (const r of [r1, r2]) {
      expect(r.onThemeApplied).toHaveBeenCalledWith('zed')
      expect(r.onSignOut).toHaveBeenCalledTimes(1)
      expect(r.onSearch).toHaveBeenCalledWith('?quartz=1')
    }
  })

  it('every member of a runtime is optional, and a pack may return nothing', async () => {
    const only = { onSignOut: vi.fn() }
    const m = await fresh([mk('aaa', () => only), mk('bbb', () => undefined), mk('ccc', () => ({}))])
    m.installPacks()
    expect(() => {
      m.packHooks.applied('x')
      m.packHooks.search('')
      m.packHooks.signOut()
    }).not.toThrow()
    expect(only.onSignOut).toHaveBeenCalledTimes(1)
  })

  it('a runtime that throws is caught and logged, and the others still hear it', async () => {
    const bad = {
      onThemeApplied: vi.fn(() => {
        throw new Error('boom')
      }),
      onSignOut: vi.fn(() => {
        throw new Error('boom')
      }),
      onSearch: vi.fn(() => {
        throw new Error('boom')
      }),
    }
    const good = { onThemeApplied: vi.fn(), onSignOut: vi.fn(), onSearch: vi.fn() }
    const m = await fresh([mk('aaa', () => bad), mk('bbb', () => good)])
    m.installPacks()
    expect(() => {
      m.packHooks.applied('q')
      m.packHooks.signOut()
      m.packHooks.search('?q')
    }).not.toThrow()
    expect(good.onThemeApplied).toHaveBeenCalledWith('q')
    expect(good.onSignOut).toHaveBeenCalledTimes(1)
    expect(good.onSearch).toHaveBeenCalledWith('?q')
    expect(console.error).toHaveBeenCalled()
  })
})
