// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: index.html links public/boot.js as a blocking script, and carries
// no inline script or style. The script itself is tested in
// guards/themeBoot.test.ts.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..')

describe('index.html', () => {
  const html = () => readFileSync(resolve(ROOT, 'index.html'), 'utf8')
  const doc = () => new DOMParser().parseFromString(html(), 'text/html')

  it('links /boot.js as a blocking script in <head>, before the module script', () => {
    const d = doc()
    const link = d.head.querySelector('script[src="/boot.js"]')
    expect(link).not.toBeNull()
    expect(link!.hasAttribute('defer')).toBe(false)
    expect(link!.hasAttribute('async')).toBe(false)
    expect(link!.getAttribute('type')).not.toBe('module')

    const text = html()
    const bootAt = text.indexOf('/boot.js')
    const moduleAt = text.indexOf('src="/src/main.ts"')
    expect(bootAt).toBeGreaterThan(-1)
    expect(moduleAt).toBeGreaterThan(bootAt)
  })

  it('has no inline script and no inline style', () => {
    const d = doc()
    for (const s of Array.from(d.querySelectorAll('script'))) {
      expect(s.getAttribute('src')).toBeTruthy()
      expect((s.textContent ?? '').trim()).toBe('')
    }
    expect(d.querySelectorAll('style')).toHaveLength(0)
    expect(d.querySelectorAll('[style]')).toHaveLength(0)
  })
})
