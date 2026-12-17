// SPDX-License-Identifier: AGPL-3.0-only
// #1520: source scan -- one request path, one clipboard, one blob idiom.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const src = join(__dirname, '..')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}
const isTest = (p: string) => /\.test\.ts$|\/testing\//.test(p)
const code = (p: string) =>
  readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n')
const rel = (p: string) => relative(src, p)

describe('one path (#1520)', () => {
  it('no raw fetch( in lib or components outside api.ts', () => {
    const files = [...walk(join(src, 'lib')), ...walk(join(src, 'components'))].filter(
      (p) => /\.(ts|svelte)$/.test(p) && !isTest(p) && !p.endsWith('/lib/api.ts'),
    )
    const bad = files.filter((p) => /(^|[^\w.])fetch\(/.test(code(p))).map(rel)
    expect(bad).toEqual([])
  })

  it('navigator.clipboard appears only in lib/clipboard.ts', () => {
    const bad = walk(src)
      .filter((p) => /\.(ts|svelte)$/.test(p) && !isTest(p) && !p.endsWith('/lib/clipboard.ts'))
      .filter((p) => code(p).includes('navigator.clipboard'))
      .map(rel)
    expect(bad).toEqual([])
  })

  it('export.ts has a single blob-download idiom', () => {
    const c = code(join(src, 'lib/export.ts'))
    expect(c.match(/URL\.createObjectURL/g)?.length ?? 0).toBe(1)
    expect(c).toContain('saveBlob')
  })
})
