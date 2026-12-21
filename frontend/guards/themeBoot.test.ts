// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: public/boot.js, the blocking script that sets data-theme from the
// local copy before the first paint. index.html's link to it is tested in
// src/themeBootLink.test.ts, which needs the DOM. The script's text is run against a fake document and storage with node:vm
// (not new Function, which guards/injection-sinks.test.ts forbids in src).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..')
const BOOT = () => readFileSync(resolve(ROOT, 'public/boot.js'), 'utf8')

interface Fake {
  attrs: Record<string, string>
  setCalls: number
}

// Runs boot.js with the given `localStorage` and returns what it did to
// <html>. Names the script could reach are passed in as parameters, so it
// sees the fake whether it uses a bare global or window.*.
function run(storage: unknown): Fake {
  const fake: Fake = { attrs: {}, setCalls: 0 }
  const document = {
    documentElement: {
      setAttribute(k: string, v: string) {
        fake.setCalls++
        fake.attrs[k] = v
      },
      getAttribute: (k: string) => fake.attrs[k] ?? null,
      removeAttribute(k: string) {
        delete fake.attrs[k]
      },
    },
  }
  const win = { document, localStorage: storage }
  runInNewContext(BOOT(), { window: win, document, localStorage: storage, self: win, globalThis: win })
  return fake
}

const store = (value: string | null) => ({
  getItem: (k: string) => (k === 'mikroview.theme' ? value : null),
})

describe('public/boot.js', () => {
  it.each([['water'], ['atlas-2'], ['a'], ['a' + 'b'.repeat(31)]])('sets data-theme for a stored id %s', (id) => {
    expect(run(store(id)).attrs['data-theme']).toBe(id)
  })

  // #1780 6a: the attribute is always set. A stored id-shaped id is used;
  // anything else (nothing stored, not id-shaped, storage unreadable) gives
  // the default, `atlas`. It was "set nothing" before 6a.
  it('sets atlas when nothing is stored', () => {
    const r = run(store(null))
    expect(r.attrs['data-theme']).toBe('atlas')
    expect(r.setCalls).toBe(1)
  })

  it('still sets a stored id-shaped id, not atlas', () => {
    expect(run(store('water')).attrs['data-theme']).toBe('water')
  })

  it('sets atlas for a stored atlas', () => {
    expect(run(store('atlas')).attrs['data-theme']).toBe('atlas')
  })

  it.each([
    ['upper case', 'Water'],
    ['a space', 'wa ter'],
    ['33 characters', 'a'.repeat(33)],
    ['starts with a digit', '1water'],
    ['starts with a hyphen', '-water'],
    ['empty', ''],
    ['markup', '"><script>'],
  ])('sets atlas for a stored value that is not id-shaped: %s', (_name, value) => {
    const r = run(store(value))
    expect(r.attrs['data-theme']).toBe('atlas')
    expect(r.setCalls).toBe(1)
  })

  it('does not throw out of the script when storage throws on access, and still sets atlas', () => {
    const throwing = {
      getItem() {
        throw new Error('denied')
      },
    }
    expect(() => run(throwing)).not.toThrow()
    expect(run(throwing).attrs['data-theme']).toBe('atlas')
  })

  it('does not throw when reaching localStorage itself throws', () => {
    const win = {
      get localStorage(): never {
        throw new Error('denied')
      },
    }
    const document = { documentElement: { setAttribute() {} } }
    expect(() => runInNewContext(BOOT(), { window: win, document, self: win, globalThis: win })).not.toThrow()
  })
})
