// SPDX-License-Identifier: AGPL-3.0-only
//
// #1780 step 6a made Atlas an addressable theme; #1782 (step 6b) takes `:root` out of its block. app.css's first rule is
// the Atlas II token block, listed `[data-theme="atlas"], [data-theme="water"], [data-void]`: custom properties only,
// matching nothing a pack's page is, so a pack inherits no token from it. water wears the block by name until it has one
// of its own. `[data-void]` stays (the sign-in door and the one scene drawn on the fixed ground keep Atlas's exact
// colours whatever theme is active, #645). Directly after it, a rule of its own, `:root, [data-void]`, holds the seven
// ordinary declarations every theme shares. A text check on the source, as bgVeil.test.ts does: nothing in jsdom
// resolves a stylesheet's custom properties.

// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(resolve(__dirname, '..', 'src'), 'app.css'), 'utf8')

// The first two rules in the file (comments stripped): selector list and declarations of each.
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
function ruleAt(from: number): { selectors: string[]; decls: [string, string][]; end: number } {
  const open = stripped.indexOf('{', from)
  const close = stripped.indexOf('}', open)
  const selectors = stripped
    .slice(from, open)
    .split(',')
    .map((s) => s.trim().replace(/\s+/g, ' '))
  const decls = stripped
    .slice(open + 1, close)
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const i = d.indexOf(':')
      return [d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, ' ')] as [string, string]
    })
  return { selectors, decls, end: close + 1 }
}
const first = ruleAt(0)
const second = ruleAt(first.end)

describe('app.css first block: the Atlas block (#1780 6a, #1782)', () => {
  it('is the Atlas block: it carries Atlas\'s token values', () => {
    expect(first.decls.map(([n]) => n)).toContain('--bg-veil')
  })

  it('lists atlas, water and void as its selectors, and :root only at zero specificity (#1784)', () => {
    expect(first.selectors).toEqual(['[data-theme="atlas"]', ':where(:root)', '[data-theme="water"]', '[data-void]'])
    expect(first.selectors).not.toContain(':root')
  })

  it('declares custom properties only, each name once', () => {
    const names = first.decls.map(([n]) => n)
    expect(names.length).toBeGreaterThan(100)
    expect(names.filter((n) => !n.startsWith('--'))).toEqual([])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('app.css second block: what every theme shares (#1782)', () => {
  it('lists :root and [data-void], and nothing else', () => {
    expect(second.selectors).toEqual([':root', '[data-void]'])
  })

  it('holds exactly the seven ordinary declarations, with their values, and no custom property', () => {
    expect([...second.decls].sort()).toEqual(
      [
        ['color-scheme', 'dark'],
        ['color', 'var(--fg)'],
        ['background', 'var(--bg)'],
        ['font-synthesis', 'none'],
        ['text-rendering', 'optimizeLegibility'],
        ['-webkit-font-smoothing', 'antialiased'],
        ['-moz-osx-font-smoothing', 'grayscale'],
      ].sort(),
    )
    expect(second.decls.filter(([n]) => n.startsWith('--'))).toEqual([])
  })
})
