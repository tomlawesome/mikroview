// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// #1661: the colours that used to live in TypeScript are tokens in
// app.css, holding exactly the value they replaced so Atlas II does not
// change. Node-side for the same reason as injection-sinks.test.ts.

const css = readFileSync(join(__dirname, '..', 'src', 'app.css'), 'utf8')

const TOKENS: Record<string, string> = {
  '--lane-lan': '#3987e5',
  '--lane-srv': '#199e70',
  '--lane-guest': '#d76a9e',
  '--lane-iot': '#c98500',
  '--flag-hostile': '#ff5470',
  '--flag-scan': '#ff9e64',
  '--flag-outbound': '#f072c8',
  '--flag-repeat': '#e0765a',
  '--flag-surge': '#e8b05a',
  '--flag-presence': '#b8c56a',
  '--flag-custom': '#9db8e8',
}

function valuesOf(name: string): string[] {
  const re = new RegExp(`(?:^|[\\s;{])${name}\\s*:\\s*([^;}]+)`, 'g')
  return [...css.matchAll(re)].map((m) => m[1].trim().toLowerCase())
}

describe('script-held colours are tokens in app.css (#1661)', () => {
  for (const [name, hex] of Object.entries(TOKENS)) {
    it(`${name} is defined as ${hex}`, () => {
      const found = valuesOf(name)
      expect(found.length).toBeGreaterThan(0)
      expect(found).toContain(hex)
    })
  }
})
