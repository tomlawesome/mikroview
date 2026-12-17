// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573, contract section 1: a dark first frame. The page must not be
// white while the app's own stylesheet loads, and the CSP
// (default-src 'self') rules out an inline style, so index.html links a
// same-origin /boot.css that paints the root the app's own background.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const html = readFileSync(resolve(root, 'index.html'), 'utf8')

function bootCSS(): string {
  return readFileSync(resolve(root, 'public/boot.css'), 'utf8')
}

describe('index.html carries a dark first frame without inline style (#1573)', () => {
  it('links /boot.css as a stylesheet before the module script', () => {
    const link = html.search(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']\/boot\.css["'][^>]*>|<link\b[^>]*href=["']\/boot\.css["'][^>]*rel=["']stylesheet["'][^>]*>/)
    const script = html.search(/<script\b[^>]*type=["']module["']/)
    expect(link).toBeGreaterThanOrEqual(0)
    expect(script).toBeGreaterThanOrEqual(0)
    expect(link).toBeLessThan(script)
  })

  it('has no inline <style> and no style= attribute (the CSP refuses both)', () => {
    expect(html).not.toMatch(/<style[\s>]/i)
    expect(html).not.toMatch(/\sstyle\s*=/i)
  })
})

describe('boot.css paints the root the app background (#1573)', () => {
  it('sets html background to #06080e', () => {
    const css = bootCSS()
    const rule = css.match(/(?:^|[}\s,])html\s*(?:,[^{]*)?\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    expect(rule![1]).toMatch(/background(?:-color)?\s*:\s*#06080e\b/i)
  })

  it('is the same value as --bg in the app stylesheet', () => {
    const app = readFileSync(resolve(root, 'src/app.css'), 'utf8')
    const bg = app.match(/--bg:\s*(#[0-9a-fA-F]{3,8})\s*;/)
    expect(bg).not.toBeNull()
    expect(bootCSS().toLowerCase()).toContain(bg![1].toLowerCase())
  })
})
