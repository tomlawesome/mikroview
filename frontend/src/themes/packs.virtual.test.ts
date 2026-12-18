// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 1: `virtual:theme-packs` exports `packs: readonly ThemePack[]`, empty when the pack's package
// is not installed, listing the one pack when it is. This runs through vitest's own plug-in, so it sees the answer the app
// gets.

import { describe, expect, it } from 'vitest'
import { packs } from 'virtual:theme-packs'
import { THEMES } from './index'

// Whether a pack's package is installed here: one of package.json's optional dependencies has a folder reachable from
// this tree (the test vitest.config.ts makes, by folder).
async function installed(): Promise<boolean> {
  try {
    const { existsSync, readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'))
    const names = Object.keys(manifest.optionalDependencies ?? {})
    for (let d = import.meta.dirname; ; d = dirname(d)) {
      if (names.some((n) => existsSync(join(d, 'node_modules', n, 'package.json')))) return true
      if (dirname(d) === d) return false
    }
  } catch {
    return false
  }
}

describe('virtual:theme-packs', () => {
  it('is an array of packs, each with the descriptor\'s fields', () => {
    expect(Array.isArray(packs)).toBe(true)
    for (const p of packs) {
      expect(p.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
      expect(typeof p.name).toBe('string')
      expect(typeof p.themeColor).toBe('string')
      expect(typeof p.install).toBe('function')
      expect(typeof p.load).toBe('function')
    }
  })

  it('is empty without the package, and lists one pack with it', async () => {
    if (await installed()) {
      expect(packs).toHaveLength(1)
    } else {
      expect(packs).toEqual([])
    }
  })

  it('the registry\'s themes are the built-in ones plus exactly these packs', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['atlas', 'water', ...packs.map((p) => p.id)])
  })
})
