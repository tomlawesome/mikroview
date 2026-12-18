// SPDX-License-Identifier: AGPL-3.0-only
//
// #1765 (ADR-0008 M4): the app depends on the skin optionally. Without @glass/mikroview the registry holds the built-in
// themes alone and the picker offers none of the skin's; with it, the skin is one more theme, ready to pick, and its
// stored id resolves to itself. Runs through vitest's own plug-in, so it sees the answer the app gets. Which of the two
// cases runs depends on the install, so each is guarded by whether the package's folder is reachable from here; the
// pack leg (the package installed) is the one that runs the second.

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, pickableThemes, resolveTheme, THEMES } from './index'

// a stored theme id of a skin that is not installed: the registry knows no such theme
const GONE_ID = 'skin-not-installed'
const BUILT_IN = ['atlas', 'water']
const present = (() => {
  for (let d = import.meta.dirname; ; d = dirname(d)) {
    if (existsSync(join(d, 'node_modules/@glass/mikroview/package.json'))) return true
    if (dirname(d) === d) return false
  }
})()

describe.skipIf(present)('without @glass/mikroview', () => {
  it('the registry is the built-in themes only, and a stored id of a skin that is not there resolves to the default', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['atlas', 'water'])
    expect(pickableThemes().map((t) => t.id)).toEqual(['atlas'])
    expect(resolveTheme(GONE_ID)).toBe(DEFAULT_THEME)
  })
})

describe.runIf(present)('with @glass/mikroview', () => {
  it('the skin is a theme: listed after the built-in ones, ready, with a name, a colour and a lazy chunk', () => {
    expect(THEMES.map((x) => x.id).slice(0, BUILT_IN.length)).toEqual(BUILT_IN)
    expect(THEMES).toHaveLength(BUILT_IN.length + 1)
    const t = THEMES[BUILT_IN.length]
    const SKIN_ID = t.id
    expect(t!.ready).toBe(true)
    expect(t!.name.length).toBeGreaterThan(0)
    expect(t!.themeColor).toMatch(/^#[0-9a-f]{3,8}$/i)
    expect(typeof t!.load).toBe('function')
    expect(pickableThemes().map((x) => x.id)).toContain(SKIN_ID)
    expect(resolveTheme(SKIN_ID)).toBe(SKIN_ID)
  })

  it('its chunk loads, and is a ThemeParts', async () => {
    const parts = (await THEMES[BUILT_IN.length].load!()).default
    expect(parts && typeof parts).toBe('object')
  })
})
