// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663 points 2 and 8: a theme's chunk stays out of the main bundle and
// out of the service worker's precache, and is cached on first use.
// Written from the issue alone. Names picked, in guards/themeChunks.ts
// (not yet written):
//   themeChunkProblems(manifest, precache) -> string[]
//     manifest: Vite's build manifest (.vite/manifest.json, as an object);
//     precache: the URLs the generated worker precaches.
//   A theme chunk is a dynamic-entry manifest item whose src is under src/themes/<id>/.
// Plus vite.config.ts, which must give the worker a runtime-cache rule for
// theme files (cache on first use).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { themeChunkProblems } from './themeChunks.js'

type Item = { file: string; src?: string; isEntry?: boolean; isDynamicEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[]; assets?: string[] }

const manifest = (over: Record<string, Item> = {}): Record<string, Item> => ({
  'index.html': { file: 'assets/index-aaa.js', src: 'index.html', isEntry: true, imports: ['_vendor.js'], dynamicImports: ['src/themes/tt/index.ts'], css: ['assets/index-aaa.css'] },
  '_vendor.js': { file: 'assets/vendor-bbb.js' },
  'src/themes/tt/index.ts': { file: 'assets/tt-ccc.js', src: 'src/themes/tt/index.ts', isDynamicEntry: true, css: ['assets/tt-ccc.css'], assets: ['assets/tt-font-ddd.woff2'] },
  ...over,
})

const goodPrecache = ['index.html', 'assets/index-aaa.js', 'assets/index-aaa.css', 'assets/vendor-bbb.js', 'favicon.svg']

describe('themeChunkProblems', () => {
  it('passes when the theme chunk is lazy and not precached', () => {
    expect(themeChunkProblems(manifest(), goodPrecache)).toEqual([])
  })

  it('fails when the precache holds the theme chunk', () => {
    const p = themeChunkProblems(manifest(), [...goodPrecache, 'assets/tt-ccc.js'])
    expect(p.join('\n')).toContain('assets/tt-ccc.js')
  })

  it('fails when the precache holds the theme chunk\'s stylesheet or asset', () => {
    expect(themeChunkProblems(manifest(), [...goodPrecache, 'assets/tt-ccc.css']).length).toBeGreaterThan(0)
    expect(themeChunkProblems(manifest(), [...goodPrecache, 'assets/tt-font-ddd.woff2']).length).toBeGreaterThan(0)
  })

  it('accepts a precache URL carrying a revision query', () => {
    expect(themeChunkProblems(manifest(), [...goodPrecache, 'assets/tt-ccc.js?__WB_REVISION__=abc']).length).toBeGreaterThan(0)
  })

  it('fails when the entry imports the theme chunk statically', () => {
    const m = manifest({
      'index.html': { file: 'assets/index-aaa.js', src: 'index.html', isEntry: true, imports: ['_vendor.js', 'src/themes/tt/index.ts'] },
    })
    expect(themeChunkProblems(m, goodPrecache).length).toBeGreaterThan(0)
  })

  it('fails when the theme chunk is reached statically through another chunk', () => {
    const m = manifest({
      '_vendor.js': { file: 'assets/vendor-bbb.js', imports: ['src/themes/tt/index.ts'] },
    })
    expect(themeChunkProblems(m, goodPrecache).length).toBeGreaterThan(0)
  })

  it('a theme\'s stylesheet folded into the main stylesheet is not a theme chunk file: only chunk files count', () => {
    expect(themeChunkProblems(manifest(), ['assets/index-aaa.css', ...goodPrecache])).toEqual([])
  })
})

describe('vite.config.ts', () => {
  const config = readFileSync(resolve(__dirname, '..', 'vite.config.ts'), 'utf8')

  it('gives the worker a runtime caching rule for theme files, filled on first use', () => {
    expect(config).toMatch(/runtimeCaching[\s\S]{0,800}theme/i)
    expect(config).toMatch(/runtimeCaching[\s\S]{0,800}(CacheFirst|StaleWhileRevalidate)/)
  })
})
