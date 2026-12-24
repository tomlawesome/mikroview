// SPDX-License-Identifier: AGPL-3.0-only
//
// #1780 step 6a (spec: note on the issue): Atlas becomes an addressable
// theme. app.css's first block, which carries Atlas's values, gets
// [data-theme="atlas"] in its selector list. `:root` stays (6b removes it,
// and that later change must be a deletion from this known list) and
// `[data-void]` stays (the sign-in door and the one scene drawn on the fixed
// ground keep Atlas's exact colours whatever theme is active, #645).
// A text check on the source, as bgVeil.test.ts does: nothing in jsdom
// resolves a stylesheet's custom properties.

// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(resolve(__dirname, '..', 'src'), 'app.css'), 'utf8')

// The selector list of the first rule in the file (comments stripped).
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
const open = stripped.indexOf('{')
const selectors = stripped
  .slice(0, open)
  .split(',')
  .map((s) => s.trim())
const body = stripped.slice(open + 1, stripped.indexOf('}', open))

describe('app.css first block: the Atlas block (#1780 6a)', () => {
  it('is the Atlas block: it carries Atlas\'s token values', () => {
    expect(body).toMatch(/--bg-veil:/)
  })

  it('lists :root, [data-theme="atlas"] and [data-void] as its selectors, and nothing else', () => {
    expect(selectors).toEqual(expect.arrayContaining([':root', '[data-theme="atlas"]', '[data-void]']))
    expect(selectors).toHaveLength(3)
  })
})
