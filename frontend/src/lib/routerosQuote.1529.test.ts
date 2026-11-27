// SPDX-License-Identifier: AGPL-3.0-only
//
// #1529 part 1: one browser helper for RouterOS double-quoted strings,
// tested with the same cases as Go's routeros.QuoteScriptString
// (internal/routeros/prefix_1529_test.go reads the same JSON file). The
// table's `out` is what Go returns: the escaped text with no surrounding
// quotes, so escapeScript must equal it and quoteScript is it in quotes.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { escapeScript, quoteScript } from './routerosQuote'
import { quoteScript as quoteScriptFromWizardTune } from './wizardTune'

interface Row {
  in: string
  out: string
}

// import.meta.url as a string: `new URL(..)` at module level is not a file
// URL under jsdom, while the string always is.
const here = dirname(fileURLToPath(import.meta.url))
const read = (name: string) => readFileSync(resolve(here, name), 'utf8')
const rows: Row[] = JSON.parse(read('../../../internal/routeros/testdata/quote_script_cases.json'))

describe('the shared quoting table is the real one (#1529)', () => {
  it('has the rows the contract names, including the dangerous ones', () => {
    expect(rows.length).toBeGreaterThanOrEqual(9)
    const byIn = new Map(rows.map((r) => [r.in, r.out]))
    expect(byIn.get('$[/system reset]')).toBe('\\$[/system reset]')
    expect(byIn.get('a\\b')).toBe('a\\\\b')
    expect(byIn.get('')).toBe('')
  })
})

describe('escapeScript and quoteScript give what Go QuoteScriptString gives (#1529)', () => {
  for (const r of rows) {
    it(`${JSON.stringify(r.in)}`, () => {
      expect(escapeScript(r.in)).toBe(r.out)
      expect(quoteScript(r.in)).toBe('"' + r.out + '"')
      expect(quoteScript(r.in)).toBe('"' + escapeScript(r.in) + '"')
    })
  }
})

describe('there is one quoting helper (#1529)', () => {
  it('wizardTune re-exports the same quoteScript function', () => {
    expect(quoteScriptFromWizardTune).toBe(quoteScript)
  })

  for (const file of ['./wizardTune.ts', './compose.ts']) {
    it(`${file} has no escaping code of its own`, () => {
      // The three-step replace chain is the helper's body; a copy of it
      // anywhere else is the duplicate this issue removes.
      expect(read(file)).not.toMatch(/\.replace\(\/\\\$\/g/)
    })
  }

  it('compose.ts no longer defines quoteRouterOS and takes escapeScript from the helper', () => {
    const src = read('./compose.ts')
    expect(src).not.toMatch(/function quoteRouterOS/)
    expect(src).toMatch(/from '\.\/routerosQuote'/)
  })
})
