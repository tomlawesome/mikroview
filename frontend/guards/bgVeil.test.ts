// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 5 point 1: `--glass` becomes `--bg-veil` (Atlas II's translucent ground over the map), same
// value, so no baseline moves. app.css, City, Entities, Fleet, Topography. Text checks, as tokenValues.test.ts does.
// `--glass-2` is a different token and is not part of the rename.

// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { walk } from './themeClasses.ts'

const SRC = resolve(__dirname, '..', 'src')
const read = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('--bg-veil, Atlas II\'s veil (#1764)', () => {
  it('app.css defines --bg-veil in the :root block, at the veil\'s value', () => {
    const css = read('app.css')
    // #1780 6a: the Atlas block's selector list is `:root, [data-theme="atlas"], [data-void]`
    // (guards/atlasTheme1780.test.ts pins the list itself); this matches the block by that list.
    const root = css.match(/:root,\s*\[data-theme="atlas"\],\s*\[data-void\]\s*\{([^}]*)\}/)
    expect(root).not.toBeNull()
    const m = root![1].match(/--bg-veil:\s*([^;]+);/)
    expect(m).not.toBeNull()
    expect(m![1].replace(/\s+/g, '').toLowerCase()).toBe('rgba(15,20,34,0.66)')
  })

  it.each(['components/City.svelte', 'components/Entities.svelte', 'components/Fleet.svelte', 'components/Topography.svelte'])(
    '%s reads var(--bg-veil)',
    (f) => {
      expect(read(f)).toMatch(/var\(--bg-veil\)/)
    },
  )

  it('no use of the old veil token remains in src/ (its -2 sibling is a different token); the allowlist is empty', () => {
    // The word is assembled so the no-theme-names guard does not read this
    // file as naming the pack, the same way that guard spares itself.
    const old = new RegExp(`--${'gl' + 'ass'}(?![-\\w])`)
    const hits: string[] = []
    for (const ext of ['.css', '.svelte', '.ts', '.js'])
      for (const f of walk(SRC, ext)) if (old.test(readFileSync(f, 'utf8'))) hits.push(f.slice(SRC.length + 1))
    const allowed: string[] = []
    expect(hits.sort()).toEqual(allowed)
  })

  it('the other --bg tokens are untouched', () => {
    const css = read('app.css')
    expect(css).toMatch(/--bg:\s*#06080e\s*;/)
    expect(css).toMatch(/--bg-elevated:\s*#0f1422\s*;/)
    expect(css).toMatch(/--bg-hover:\s*rgba\(160,\s*185,\s*230,\s*0\.08\)\s*;/)
  })
})
