// SPDX-License-Identifier: AGPL-3.0-only
//
// #1529 part 1: one browser decoder for mikroview's "<CODE>|<label>|" log
// prefix, the same rule as Go's routeros.stripPrefix. The case table is the
// one the Go test (internal/routeros/prefix_1529_test.go) reads, so the two
// sides cannot drift apart without one of the tests failing.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import { decodeLogPrefix, LOG_PREFIX_ACTIONS, logPrefixSlug } from './fall.svelte'
import { routerLookupState, ruleLabelFromLogPrefix } from './routerLookup.svelte'

interface Row {
  prefix: string
  decodes: boolean
  action?: string
  label?: string
}

// import.meta.url as a string: `new URL(..)` at module level is not a file
// URL under jsdom, while the string always is.
const here = dirname(fileURLToPath(import.meta.url))
const rows: Row[] = JSON.parse(
  readFileSync(resolve(here, '../../../internal/routeros/testdata/log_prefix_cases.json'), 'utf8'),
)

describe('the shared case table is the real one (#1529)', () => {
  it('has the rows the contract names, decoding and not', () => {
    // A table that lost its rows would let every loop below pass on nothing.
    expect(rows.length).toBeGreaterThanOrEqual(18)
    expect(rows.filter((r) => r.decodes).length).toBeGreaterThanOrEqual(9)
    expect(rows.filter((r) => !r.decodes).length).toBeGreaterThanOrEqual(8)
    const d = rows.find((r) => r.prefix === 'D|a|b|')
    expect(d).toEqual({ prefix: 'D|a|b|', decodes: true, action: 'drop', label: 'a' })
  })
})

describe('LOG_PREFIX_ACTIONS is the one definition of the action codes (#1529)', () => {
  it('has exactly A D R L M N, with the six action strings', () => {
    expect({ ...LOG_PREFIX_ACTIONS }).toEqual({
      A: 'accept',
      D: 'drop',
      R: 'reject',
      L: 'log',
      M: 'marked',
      N: 'natted',
    })
  })
})

describe('decodeLogPrefix gives what Go stripPrefix gives (#1529)', () => {
  for (const r of rows) {
    it(`${JSON.stringify(r.prefix)} -> ${r.decodes ? `${r.action} / ${JSON.stringify(r.label)}` : 'null'}`, () => {
      const got = decodeLogPrefix(r.prefix)
      if (r.decodes) expect(got).toEqual({ action: r.action, label: r.label })
      else expect(got).toBeNull()
    })
  }
})

describe('logPrefixSlug is the label, or "" when there is none (#1529)', () => {
  for (const r of rows) {
    it(`${JSON.stringify(r.prefix)}`, () => {
      expect(logPrefixSlug(r.prefix)).toBe(r.decodes ? r.label : '')
    })
  }
  it('still reads undefined as no slug', () => {
    expect(logPrefixSlug(undefined)).toBe('')
  })
})

describe('ruleLabelFromLogPrefix is the label, or null when there is none (#1529)', () => {
  for (const r of rows) {
    const want = r.decodes && r.label !== '' ? r.label : null
    it(`${JSON.stringify(r.prefix)} -> ${JSON.stringify(want)}`, () => {
      expect(ruleLabelFromLogPrefix(r.prefix)).toBe(want)
    })
  }
  it('D|a|b| gives a, not a|b (the old slice(2, -1) answer)', () => {
    expect(ruleLabelFromLogPrefix('D|a|b|')).toBe('a')
  })
})

// prefixMatchesLabel is not exported; openRule filters the rules table with
// it, so a stubbed table drives it. The two cases are the fault itself:
// the label an event carries is Go's "a", never "a|b".
describe('the rules popover joins a prefix to an event label by the same decode (#1529)', () => {
  const rect = new DOMRect(1, 1, 1, 1)
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
  }
  const rule = (logPrefix: string) => ({
    ordinal: 1,
    comment: '',
    chain: 'forward',
    action: 'drop',
    srcAddressList: '',
    logPrefix,
    log: true,
  })
  const stubTable = (prefixes: string[]) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ available: true, rules: prefixes.map(rule) }), { status: 200 })),
    )

  afterEach(() => {
    vi.unstubAllGlobals()
    routerLookupState.close()
  })

  it('a rule whose prefix is D|a|b| is matched by label a', async () => {
    stubTable(['D|a|b|', 'A|other|'])
    routerLookupState.openRule('rb5009', 'a', rect)
    await settle()
    expect(routerLookupState.error).toBeNull()
    expect(routerLookupState.rules.map((r) => r.logPrefix)).toEqual(['D|a|b|'])
  })

  it('and not by label a|b, which no event can carry', async () => {
    stubTable(['D|a|b|', 'A|other|'])
    routerLookupState.openRule('rb5009', 'a|b', rect)
    await settle()
    expect(routerLookupState.error).toBeNull()
    expect(routerLookupState.rules).toEqual([])
  })
})

describe('the action codes are spelled out once in the front end (#1529)', () => {
  const srcDir = resolve(here, '..')
  const owner = join('lib', 'fall.svelte.ts')

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      return statSync(p).isDirectory() ? walk(p) : [p]
    })
  }

  const sources = walk(srcDir)
    .map((p) => relative(srcDir, p))
    .filter((p) => /\.(ts|svelte)$/.test(p) && !/\.(test|spec)\./.test(p))

  it('the walk finds the real source tree, including the one allowed file', () => {
    expect(sources.length).toBeGreaterThan(50)
    expect(sources).toContain(owner)
    expect(sources).toContain(join('lib', 'routerLookup.svelte.ts'))
  })

  it('the literal ADRLMN is in no non-test source file other than lib/fall.svelte.ts', () => {
    const offenders = sources.filter((p) => p !== owner && readFileSync(join(srcDir, p), 'utf8').includes('ADRLMN'))
    expect(offenders).toEqual([])
  })
})
