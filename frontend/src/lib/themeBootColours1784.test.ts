// SPDX-License-Identifier: AGPL-3.0-only
//
// #1784 L6: whatever theme id is saved, the page has a full set of colours before the app loads. boot.js runs first
// and puts the saved id on <html>; app.css (the only stylesheet there is at that point) gives each id its tokens.
// This runs the real boot.js in jsdom against a saved id, loads the real app.css, and asks which of the tokens app.css
// lists resolve on <html>. It tests what the user gets, not how: a fix may stop boot.js setting an id this install
// lacks, or give app.css a fallback, and either passes.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requiredTokens } from '../../themeTokens'

const ROOT = resolve(__dirname, '../..')
const appCss = readFileSync(resolve(ROOT, 'src/app.css'), 'utf8')
const bootJs = readFileSync(resolve(ROOT, 'public/boot.js'), 'utf8')
const required = requiredTokens(appCss)

/** The tokens app.css declares in a rule that matches <html> as it now is. */
function resolvedTokens(): Set<string> {
  const style = document.createElement('style')
  style.textContent = appCss
  document.head.appendChild(style)
  const found = new Set<string>()
  const html = document.documentElement
  for (const rule of Array.from(style.sheet?.cssRules ?? [])) {
    const r = rule as CSSStyleRule
    if (typeof r.selectorText !== 'string') continue
    let hit = false
    try {
      hit = html.matches(r.selectorText)
    } catch {
      continue
    }
    if (!hit) continue
    for (let i = 0; i < r.style.length; i++) {
      const name = r.style[i]
      if (name.startsWith('--') && r.style.getPropertyValue(name).trim() !== '') found.add(name)
    }
  }
  style.remove()
  return found
}

function boot(saved: string | null) {
  if (saved === null) localStorage.removeItem('mikroview.theme')
  else localStorage.setItem('mikroview.theme', saved)
  runInNewContext(bootJs, { window, document })
}

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme')
  localStorage.clear()
})
afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  localStorage.clear()
})

describe('the page has every colour token before the app loads (#1784 L6)', () => {
  it('has a list of tokens to check', () => {
    expect(required.length).toBeGreaterThan(0)
  })

  it.each([
    ['a theme pack that is no longer installed', 'gone-pack'],
    ['an id with digits and hyphens nobody installed', 'x-9'],
    ['junk', '"><script>'],
    ['an empty string', ''],
    ['nothing saved', null],
  ])('%s: every token resolves', (_name, saved) => {
    boot(saved)
    const have = resolvedTokens()
    expect(required.filter((t) => !have.has(t))).toEqual([])
  })

  it.each([['atlas'], ['water']])('a saved id this install has (%s) is applied at once, and its tokens resolve', (id) => {
    boot(id)
    expect(document.documentElement.getAttribute('data-theme')).toBe(id)
    const have = resolvedTokens()
    expect(required.filter((t) => !have.has(t))).toEqual([])
  })
})
