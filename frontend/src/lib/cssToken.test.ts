// SPDX-License-Identifier: AGPL-3.0-only
//
// #1661: script that needs a colour's value itself (canvas, colour
// mixing) reads the token through cssToken(name): the computed value on
// the document root, trimmed, read at call time, '' when unset.

import { afterEach, describe, expect, it } from 'vitest'
import { cssToken, voidSurface } from './cssToken'

const root = () => document.documentElement

afterEach(() => {
  root().style.removeProperty('--test-token')
  root().style.removeProperty('--test-other')
})

describe('cssToken', () => {
  it('returns the value of the custom property on the document root, trimmed', () => {
    root().style.setProperty('--test-token', '  #3987e5  ')
    expect(cssToken('--test-token')).toBe('#3987e5')
  })

  it('reads at call time, so a change is picked up', () => {
    root().style.setProperty('--test-token', '#111111')
    expect(cssToken('--test-token')).toBe('#111111')
    root().style.setProperty('--test-token', '#222222')
    expect(cssToken('--test-token')).toBe('#222222')
  })

  it('returns an empty string for a token that is not set, with no fallback colour', () => {
    expect(cssToken('--test-other')).toBe('')
  })

  it('reads from a given surface instead of the root', () => {
    root().style.setProperty('--test-token', '#111111')
    const el = document.createElement('div')
    el.style.setProperty('--test-token', '#abcdef')
    document.body.appendChild(el)
    expect(cssToken('--test-token', el)).toBe('#abcdef')
    expect(cssToken('--test-token')).toBe('#111111')
    el.remove()
  })
})

describe('voidSurface (#1662, #645)', () => {
  it('is a hidden, aria-hidden [data-void] element in the document, made once and kept', () => {
    const a = voidSurface()
    expect(a.isConnected).toBe(true)
    expect(a.hasAttribute('data-void')).toBe(true)
    expect(a.hidden).toBe(true)
    expect(a.getAttribute('aria-hidden')).toBe('true')
    expect(voidSurface()).toBe(a)
  })

  it('is made again if it has been removed', () => {
    const a = voidSurface()
    a.remove()
    const b = voidSurface()
    expect(b).not.toBe(a)
    expect(b.isConnected).toBe(true)
  })
})
