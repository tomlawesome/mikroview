// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 4: after setting data-theme, boot.js calls `window.themeBoot[id]` only when it is an OWN
// property of themeBoot and a function. The own-property test matters: `constructor` is a valid id. boot.css's second rule
// becomes `html[data-theme]:not([data-theme="atlas"]) { background: var(--boot-ground, #06080e) }` (the :not() is #1780 6a).
// Same harness as themeBoot.test.ts (node:vm).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const ROOT = resolve(__dirname, '..')
const BOOT = () => readFileSync(resolve(ROOT, 'public/boot.js'), 'utf8')

function run(stored: string | null, themeBoot?: unknown) {
  const attrs: Record<string, string> = {}
  const document = {
    documentElement: {
      setAttribute: (k: string, v: string) => void (attrs[k] = v),
      getAttribute: (k: string) => attrs[k] ?? null,
      removeAttribute: (k: string) => void delete attrs[k],
    },
  }
  const localStorage = { getItem: (k: string) => (k === 'mikroview.theme' ? stored : null) }
  const win: Record<string, unknown> = { document, localStorage }
  if (themeBoot !== undefined) win.themeBoot = themeBoot
  expect(() => runInNewContext(BOOT(), { ...win, window: win, self: win, globalThis: win })).not.toThrow()
  return attrs
}

describe('boot.js and window.themeBoot', () => {
  it('calls themeBoot.<id> once for a stored id that is its own function, after setting data-theme', () => {
    const order: string[] = []
    let attrAtCall: string | undefined
    const test = vi.fn(() => void order.push('call'))
    // the spy reads the attribute through the shared object: set first, then called
    const attrs: Record<string, string> = {}
    const document = { documentElement: { setAttribute: (k: string, v: string) => void ((attrs[k] = v), order.push('set')) } }
    const win = { document, localStorage: { getItem: () => 'test' }, themeBoot: { test: () => ((attrAtCall = attrs['data-theme']), test()) } }
    runInNewContext(BOOT(), { ...win, window: win, self: win, globalThis: win })
    expect(test).toHaveBeenCalledTimes(1)
    // Two sets, not one: #1780 step 6a puts the default on first, then the
    // stored id over it. What matters is unchanged -- the attribute is the
    // stored id by the time the pack's function runs, asserted below.
    expect(order).toEqual(['set', 'set', 'call'])
    expect(attrAtCall).toBe('test')
  })

  it('calls only the stored id\'s own function, not the others', () => {
    const a = vi.fn()
    const b = vi.fn()
    run('aaa', { aaa: a, bbb: b })
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })

  it('no themeBoot: sets the attribute and throws nothing', () => {
    expect(run('test')['data-theme']).toBe('test')
  })

  it('a stored constructor sets the attribute and calls nothing, with an empty themeBoot', () => {
    expect(run('constructor', {})['data-theme']).toBe('constructor')
  })

  it('a stored constructor does not call an inherited function of that name', () => {
    const inherited = vi.fn()
    const proto = { constructor: inherited }
    const themeBoot = Object.create(proto)
    expect(run('constructor', themeBoot)['data-theme']).toBe('constructor')
    expect(inherited).not.toHaveBeenCalled()
  })

  it.each(['valueof', 'tostring', 'isprototypeof'])('an id (%s) that is only inherited by a plain object is not called', (id) => {
    const inherited = vi.fn()
    const themeBoot = Object.create({ [id]: inherited })
    run(id, themeBoot)
    expect(inherited).not.toHaveBeenCalled()
  })

  it('an own property that is not a function is ignored', () => {
    expect(run('test', { test: 5 })['data-theme']).toBe('test')
    expect(run('test', { test: 'x' })['data-theme']).toBe('test')
  })

  it('a themeBoot function that throws does not escape the script', () => {
    const themeBoot = {
      test: () => {
        throw new Error('boom')
      },
    }
    expect(run('test', themeBoot)['data-theme']).toBe('test')
  })

  it('calls nothing for a stored value that is not id-shaped', () => {
    const f = vi.fn()
    run('Test', { Test: f })
    run('', { '': f })
    expect(f).not.toHaveBeenCalled()
  })

  it('storage that throws on the theme does not throw out of the script, and no themeBoot function is called', () => {
    const f = vi.fn()
    const throwing = {
      getItem() {
        throw new Error('denied')
      },
    }
    const document = { documentElement: { setAttribute() {} } }
    const win = { document, localStorage: throwing, themeBoot: { test: f } }
    expect(() => runInNewContext(BOOT(), { ...win, window: win, self: win, globalThis: win })).not.toThrow()
    expect(f).not.toHaveBeenCalled()
  })
})

describe('boot.css', () => {
  const css = () => readFileSync(resolve(ROOT, 'public/boot.css'), 'utf8')
  // #1780 6a: boot.js now sets data-theme under Atlas too. The themed rule
  // must therefore EXCLUDE Atlas: it is (0,1,1) against app.css's (0,1,0),
  // so left unscoped it would beat `background: var(--bg)` on <html> for the
  // whole life of an Atlas page, not just the first frame -- confirmed in a
  // browser. A text-level check here, because jsdom does not load boot.css
  // (it is a linked file).
  const rules = () =>
    [...css().replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => [m[1].trim(), m[2].trim().replace(/\s+/g, ' ')])

  it('boot.js leaves a data-theme on a page with nothing stored, so Atlas has one too', () => {
    expect(run(null)['data-theme']).toBe('atlas')
  })

  it('the themed rule does not match Atlas, so app.css keeps painting the root there', () => {
    const themed = rules().find((r) => r[0].startsWith('html[data-theme]'))!
    expect(themed[0]).toBe('html[data-theme]:not([data-theme="atlas"])')
  })

  it('the second rule paints any other themed page with --boot-ground, falling back to the void', () => {
    const all = rules()
    expect(all).toHaveLength(2)
    expect(all[1][1]).toMatch(/^background:\s*var\(--boot-ground,\s*#06080e\);?$/)
    const plain = all.find((r) => r[0] === 'html')![1].match(/background:\s*(#[0-9a-f]{3,8})\s*;?/i)![1].toLowerCase()
    expect(plain).toBe('#06080e')
    // nothing in boot.css sets --boot-ground itself
    expect(css()).not.toMatch(/--boot-ground\s*:/)
  })
})
