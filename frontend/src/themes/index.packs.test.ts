// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 1: the registry is built from the packs `virtual:theme-packs` lists. `THEMES = [...built-in,
// ...packs]`, a pack's `load` used as it is; no pack entry of the app's own; a pack whose id clashes with a built-in
// theme is dropped; a stored id the registry does not have resolves to the default.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const load = vi.fn(async () => ({ default: {} }))
const pack = (over: Record<string, unknown> = {}) => ({
  id: 'zed',
  name: 'Zed',
  themeColor: '#102030',
  install: () => undefined,
  load,
  ...over,
})
const listed = vi.hoisted(() => ({ packs: [] as unknown[] }))
vi.mock('virtual:theme-packs', () => ({
  get packs() {
    return listed.packs
  },
}))

async function registry(packs: unknown[]) {
  listed.packs = packs
  vi.resetModules()
  return import('./index')
}
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => {
  vi.restoreAllMocks()
  listed.packs = []
  vi.resetModules()
})

describe('with no pack', () => {
  it('has Atlas II and Water only: no pack entry of the app\'s own', async () => {
    const m = await registry([])
    expect(m.THEMES.map((t) => t.id)).toEqual(['atlas', 'water'])
    expect(m.pickableThemes().map((t) => t.id)).toEqual(['atlas'])
  })

  it('a stored pack id resolves to the default', async () => {
    const m = await registry([])
    expect(m.resolveTheme('quartz')).toBe('atlas')
  })
})

describe('with a pack', () => {
  it('lists it after the built-in themes, ready, with its name, colour and its own load', async () => {
    const m = await registry([pack()])
    expect(m.THEMES.map((t) => t.id)).toEqual(['atlas', 'water', 'zed'])
    const t = m.THEMES.find((x) => x.id === 'zed')!
    expect(t.name).toBe('Zed')
    expect(t.themeColor).toBe('#102030')
    expect(t.ready).toBe(true)
    expect(t.load).toBe(load)
    expect(m.pickableThemes().map((x) => x.id)).toEqual(['atlas', 'zed'])
  })

  it('carries chipCase and startAltitude to the registry entry', async () => {
    const m = await registry([pack({ chipCase: 'sentence', startAltitude: 'services' })])
    const t = m.THEMES.find((x) => x.id === 'zed') as { chipCase?: string; startAltitude?: string }
    expect(t.chipCase).toBe('sentence')
    expect(t.startAltitude).toBe('services')
  })

  it('leaves them off the entry of a pack that does not set them, and off Atlas II', async () => {
    const m = await registry([pack()])
    const t = m.THEMES.find((x) => x.id === 'zed') as { chipCase?: string; startAltitude?: string }
    expect(t.chipCase).toBeUndefined()
    expect(t.startAltitude).toBeUndefined()
    expect((m.THEMES.find((x) => x.id === 'atlas') as { chipCase?: string }).chipCase).toBeUndefined()
  })

  it('a stored id of a listed pack resolves to itself; an unknown one to the default', async () => {
    const m = await registry([pack()])
    expect(m.resolveTheme('zed')).toBe('zed')
    expect(m.resolveTheme('quartz')).toBe('atlas')
    expect(m.resolveTheme('nope')).toBe('atlas')
  })

  it.each(['atlas', 'water'])('one whose id clashes with the built-in %s is dropped, the built-in unchanged', async (id) => {
    const m = await registry([pack({ id, name: 'Impostor', themeColor: '#000000' }), pack()])
    expect(m.THEMES.filter((t) => t.id === id)).toHaveLength(1)
    expect(m.THEMES.find((t) => t.id === id)!.name).not.toBe('Impostor')
    expect(m.THEMES.some((t) => t.id === 'zed')).toBe(true)
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('one that repeats an earlier pack\'s id is dropped (the first kept), with one console.error', async () => {
    const m = await registry([pack({ name: 'First' }), pack({ name: 'Second' })])
    expect(m.THEMES.filter((t) => t.id === 'zed')).toHaveLength(1)
    expect(m.THEMES.find((t) => t.id === 'zed')!.name).toBe('First')
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('a good pack logs nothing', async () => {
    await registry([pack()])
    expect(console.error).not.toHaveBeenCalled()
  })

  it.each(['Zed', '1zed', 'z_ed', '', 'a'.repeat(33)])('one whose id is not id-shaped (%s) is dropped', async (id) => {
    const m = await registry([pack({ id })])
    expect(m.THEMES.map((t) => t.id)).toEqual(['atlas', 'water'])
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('shownTheme follows the document attribute through a pack\'s entry', async () => {
    const m = await registry([pack()])
    document.documentElement.setAttribute('data-theme', 'zed')
    expect(m.shownTheme().id).toBe('zed')
    document.documentElement.removeAttribute('data-theme')
  })
})
