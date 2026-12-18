// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
//
// #1680 points 4 and 8, the app's half (ai/glass ADR-0003, #8 amendment), restored for M4 (#1765): the theme pack's
// backdrop files and its thumbnail sheet stay out of the service worker's precache, and are cached on first use
// instead. It builds *this app* and reads *this app's* output, so it stays here rather than moving into the package.
// How the backdrops themselves are built (each its own file under 4 KB gzipped, none inside another) is the pack's
// half, proven on its own fixture build.
//
// Which files those are is the pack's own statement, read from its Vite door's `precacheIgnore` rather than written
// out here, so the guard stays true when the pack's file names change.
//
// The first-use rule is checked against the worker's real route, not against the worker's text: the earlier version
// of this guard matched any occurrence of the backdrop prefix anywhere in sw.js, which a comment or an unrelated
// string would have satisfied (review finding X-T1, 2026-12-13). Here the route's own pattern is lifted out of the
// built worker and asked about a file the build actually produced.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packsAvailable, packVite } from '../themePacks.ts'

const root = resolve(import.meta.dirname, '..')
let out = ''
const read = (rel: string) => readFileSync(join(out, rel), 'utf8')

/** The pack's own globs, as one RegExp over a built file's path. A `*` stands for anything but a slash. */
const packFile = new RegExp(`^(?:${packVite.precacheIgnore.map((g) => g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})$`)

/** Every built file, as a path relative to the build's root. */
function built(at = out): string[] {
  return readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? built(join(at, e.name)) : [relative(out, join(at, e.name))]))
}

beforeAll(() => {
  if (!packsAvailable) return // no pack installed: it adds no file, so there is nothing to keep out of the precache
  out = mkdtempSync(join(tmpdir(), 'mv-pack-build-'))
  const env = { ...process.env, NODE_ENV: 'production' }
  const r = spawnSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, encoding: 'utf8', timeout: 280_000, env })
  if (r.status !== 0) throw new Error(`the build failed: ${r.stdout}${r.stderr}`)
}, 300_000)

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true })
})

describe.skipIf(!packsAvailable)('the precache (#1680 points 4 and 8)', () => {
  const precache = () => [...read('sw.js').matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1].split('?')[0])

  it('has the app shell', () => {
    expect(precache().length).toBeGreaterThan(3)
  })

  it('the build produced the files this is about', () => {
    const files = built().filter((f) => packFile.test(f))
    expect(files.length, 'the pack added no file it asks to be kept out of the precache').toBeGreaterThan(0)
    expect(files.some((f) => f.endsWith('.js')), 'none of them is a script').toBe(true)
  })

  it('holds no file the pack asks to be kept out of it', () => {
    expect(precache().filter((u) => packFile.test(u))).toEqual([])
  })

  it('each of those files is cached on first use instead: the worker\'s own route matches it', () => {
    // The route as the worker got it: registerRoute(<pattern>, new CacheFirst(... "theme-files" ...)).
    const sw = read('sw.js')
    const route = /registerRoute\((\/(?:\\.|\[[^\]]*\]|[^/\\])+\/[gimsuy]*)\s*,\s*new [\w$.]*CacheFirst/.exec(sw)
    expect(route, 'the built worker has no CacheFirst route to check').toBeTruthy()
    const body = route![1]
    const pattern = new RegExp(body.slice(1, body.lastIndexOf('/')), body.slice(body.lastIndexOf('/') + 1))
    const unmatched = built().filter((f) => packFile.test(f) && !pattern.test(`https://mikroview.example/${f}`))
    expect(unmatched, 'the pack\'s files the worker would not cache on first use').toEqual([])
  })
})
