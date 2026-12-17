// SPDX-License-Identifier: AGPL-3.0-only
//
// #1529 part 2: the one browser slug rule, the same as Go's routeros
// slugLabel. The case table is the one the Go test
// (internal/routeros/prefixrule_1529_test.go) reads, so the two sides
// cannot drift apart without one of the tests failing.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { MAX_LOG_PREFIX, MAX_SLUG, slugLabel } from './slug'

interface Row {
  text: string
  budget: number
  slug: string
}

// import.meta.url as a string: `new URL(..)` at module level is not a file
// URL under jsdom, while the string always is.
const here = dirname(fileURLToPath(import.meta.url))
const rows: Row[] = JSON.parse(
  readFileSync(resolve(here, '../../../internal/routeros/testdata/slug_label_cases.json'), 'utf8'),
)

describe('the shared slug table is the real one (#1529)', () => {
  it('has the rows the contract names', () => {
    // A table that lost its rows would let the loop below pass on nothing.
    expect(rows.length).toBeGreaterThanOrEqual(12)
    expect(rows).toContainEqual({ text: 'Block SSH brute force from WAN', budget: 12, slug: 'block-ssh-br' })
    expect(rows).toContainEqual({ text: 'x', budget: 0, slug: '' })
  })
})

describe('slugLabel gives what Go slugLabel gives (#1529)', () => {
  for (const r of rows) {
    it(`${JSON.stringify(r.text)} / ${r.budget} -> ${JSON.stringify(r.slug)}`, () => {
      expect(slugLabel(r.text, r.budget)).toBe(r.slug)
    })
  }
})

describe('the budgets (#1529)', () => {
  it('a whole log-prefix is 15 characters and the slug 12 of them', () => {
    expect(MAX_LOG_PREFIX).toBe(15)
    expect(MAX_SLUG).toBe(12)
  })
})
