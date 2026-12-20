// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), spec sections 3 and 6: the shared components of "surfaces and small slots" -- Entities,
// Fleet, LogEveryRule, EngineRoom, SceneBar -- name no theme: every branch reads an option or a layer of the applied
// theme's parts, never an id. Chunk 3's done-check is `rg -i glass` over its shared files finding only comments (which
// chunk 5 rewords), so comments are stripped here and what is left must not name it. `break-glass` is the industry's
// term and stays (section 5 point 2). RateStrip and rateLevel moved out of the app (section 6), into the pack.

// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '..', 'src')
const read = (f: string) => readFileSync(join(SRC, f), 'utf8')

const FILES = [
  'components/Entities.svelte',
  'components/Fleet.svelte',
  'components/LogEveryRule.svelte',
  'components/EngineRoom.svelte',
  'components/SceneBar.svelte',
]

/** The file without its comments: HTML, block and line comments (a line comment starts a line or follows a space). */
function code(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

describe('the surfaces and small-slot components name no theme (#1764)', () => {
  for (const f of FILES) {
    it(`${f}: no branch on a theme's id or on the chosen theme`, () => {
      const c = code(read(f))
      expect(c).not.toMatch(/themeState\.(id|chosen)\s*[!=]==?\s*['"]/)
      expect(c).not.toMatch(/['"]\w+['"]\s*[!=]==?\s*themeState\.(id|chosen)/)
    })
  }

  it('the options are read from the applied theme\'s parts', () => {
    const all = FILES.map((f) => code(read(f))).join('\n')
    expect(all).toMatch(/parts\??\.surfaces/)
    expect(code(read('components/SceneBar.svelte'))).toMatch(/parts\??\.sceneHeading/)
    expect(code(read('components/SceneBar.svelte'))).toMatch(/layer\(\s*['"]bar\.mark['"]\s*\)/)
    expect(code(read('components/Entities.svelte'))).toMatch(/layer\(\s*['"]device\.rate['"]\s*\)/)
    expect(code(read('components/Fleet.svelte'))).toMatch(/layer\(\s*['"]device\.rate['"]\s*\)/)
  })
})

describe('RateStrip and rateLevel move out of the app (#1764)', () => {
  it('RateStrip.svelte and rateLevel.ts are not in the app tree at all (the pack ships them; spec section 9)', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        // pack-source is the skin's own copy, fetched for the app-test run and git-ignored: not the app's
        if (e.name === 'pack-source') return []
        return e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]
      })
    const names = files(SRC).map((f) => f.slice(SRC.length + 1))
    expect(names.filter((f) => /(^|\/)(RateStrip\.svelte|rateLevel\.ts)$/.test(f))).toEqual([])
  })

  it('ratePerSecond stays in lib/fleet.ts: the app computes the rate', () => {
    expect(code(read('lib/fleet.ts'))).toMatch(/export function ratePerSecond/)
  })

  it('lib/fleet.ts no longer exports rateLevel, and no shared file imports either', () => {
    expect(code(read('lib/fleet.ts'))).not.toMatch(/\brateLevel\b/)
    for (const f of FILES) expect(code(read(f))).not.toMatch(/\b(RateStrip|rateLevel)\b/)
  })

  it('the shared stylesheet-free components keep Atlas II\'s own words for the rate line', () => {
    expect(code(read('components/Fleet.svelte'))).toContain('events/s now')
  })
})
