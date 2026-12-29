// SPDX-License-Identifier: AGPL-3.0-only
// #1818: the land beyond the river has its own optional token.
import { describe, expect, it } from 'vitest'
import { cam } from './project'
import { riverScene } from './river'
import type { River } from './types'
import riverSource from './river.ts?raw'
import citySource from '../../components/City.svelte?raw'
import { readFileSync } from 'node:fs'

const appCss = readFileSync('src/app.css', 'utf8')

const river: River = {
  bankN: [
    [-170, 12],
    [-80, -26],
    [20, -52],
    [140, -68],
  ],
  bankF: [
    [-170, -12],
    [-80, -50],
    [20, -76],
    [140, -92],
  ],
  width: 24,
}

const scene = riverScene(cam(0, -30, 6), river)
const FAR = 'var(--city-far-bank, var(--city-ground))'

describe('the far bank fill (#1818)', () => {
  it('is one fill, with its own token that falls back to the ground', () => {
    expect(scene.filter((p) => p.fill === FAR)).toHaveLength(1)
  })

  it('no other paint in the scene uses --city-ground', () => {
    const others = scene.filter((p) => p.fill !== FAR)
    for (const p of others) expect(JSON.stringify(p)).not.toContain('city-ground')
  })

  it('leaves the water fills as they were', () => {
    const fills = scene.map((p) => p.fill).filter(Boolean)
    expect(fills).toContain('var(--city-river-fill)')
    expect(fills).toContain('var(--accent)')
  })
})

describe('what must not change (#1818)', () => {
  it('river.ts names --city-ground only as the far bank fallback', () => {
    const all = riverSource.match(/--city-ground/g) ?? []
    const inFallback = riverSource.match(/var\(--city-far-bank, var\(--city-ground\)\)/g) ?? []
    expect(all.length).toBe(1)
    expect(inFallback.length).toBe(1)
  })

  it('City.svelte keeps its own solid --city-ground fill', () => {
    expect(citySource).toContain("const VOID = 'var(--city-ground)'")
    expect(citySource.match(/--city-ground/g)).toHaveLength(1)
    expect(citySource).not.toContain('--city-far-bank')
  })

  it('the token is optional: app.css does not define it, and still defines the ground', () => {
    expect(appCss).not.toContain('--city-far-bank')
    expect(appCss).toMatch(/--city-ground:/)
  })
})
