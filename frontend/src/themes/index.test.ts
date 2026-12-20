// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: the theme registry. Written from the issue's "Names" section.

import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, pickableThemes, resolveTheme, THEMES } from './index'

describe('THEMES', () => {
  it('lists atlas (ready) and water (not ready), each with id, name, ready and themeColor', () => {
    const ids = THEMES.map((t) => t.id)
    expect(ids).toEqual(['atlas', 'water'])
    expect(THEMES).toHaveLength(2)
    for (const t of THEMES) {
      expect(typeof t.id).toBe('string')
      expect(typeof t.name).toBe('string')
      expect(t.name.length).toBeGreaterThan(0)
      expect(typeof t.ready).toBe('boolean')
      expect(typeof t.themeColor).toBe('string')
      expect(t.themeColor.length).toBeGreaterThan(0)
    }
    expect(THEMES.find((t) => t.id === 'atlas')?.ready).toBe(true)
    expect(THEMES.find((t) => t.id === 'atlas')?.load).toBeUndefined()
    expect(THEMES.find((t) => t.id === 'water')?.ready).toBe(false)
  })

  it('keeps atlas on the theme-color the page ships with today', () => {
    expect(THEMES.find((t) => t.id === 'atlas')?.themeColor).toBe('#2f6fe0')
  })
})

describe('display names', () => {
  it('names the default theme "Atlas II"', () => {
    expect(THEMES.find((t) => t.id === 'atlas')?.name).toBe('Atlas II')
  })
})

describe('DEFAULT_THEME', () => {
  it('is atlas', () => {
    expect(DEFAULT_THEME).toBe('atlas')
  })
})

describe('pickableThemes', () => {
  it('offers the ready built-in themes only: atlas', () => {
    expect(pickableThemes().map((t) => t.id)).toEqual(['atlas'])
  })

  it('does not offer water, which is not ready', () => {
    expect(pickableThemes().some((t) => t.id === 'water')).toBe(false)
  })
})

describe('resolveTheme', () => {
  it('returns a registered id unchanged', () => {
    expect(resolveTheme('atlas')).toBe('atlas')
    expect(resolveTheme('water')).toBe('water')
  })

  it('returns atlas for an id the registry does not have', () => {
    expect(resolveTheme('teal')).toBe('atlas')
    expect(resolveTheme('quartz')).toBe('atlas')
    expect(resolveTheme('')).toBe('atlas')
    expect(resolveTheme('Water')).toBe('atlas')
  })

  it('returns atlas for absent and non-string values', () => {
    expect(resolveTheme(undefined)).toBe('atlas')
    expect(resolveTheme(null)).toBe('atlas')
    expect(resolveTheme(7)).toBe('atlas')
    expect(resolveTheme(true)).toBe('atlas')
    expect(resolveTheme({ id: 'water' })).toBe('atlas')
    expect(resolveTheme(['water'])).toBe('atlas')
  })
})
