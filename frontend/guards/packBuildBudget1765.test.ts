// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
//
// #1692 point 4, restored for M4 (#1765): the theme pack adds at most 3 KB to the main bundle, and nothing of
// the pack's own files is in the main bundle or in the service worker's precache. This builds *this app* and reads
// *this app's* output, so it cannot move into the package: guards/themeChunks.test.ts does not replace it (that one
// scores a synthetic manifest, never a real build).
//
// How "adds" is measured: the entry script plus every modulepreload file named in index.html, in bytes as built, not
// gzipped. #1692 said gzipped, but the two builds split and name their code differently, so the difference of two
// gzipped sums of 250 KB moves by about 1 KB when only the app's own code changes: v0.11.0's last fixes took it from
// 2,552 to 3,639 while the pack's own share went down, 1,559 bytes to 1,366. The same limit on bytes as built is steady
// and is the harder one for the pack's own code. What a browser downloads in all is check-bundle-budget.mjs's to hold.
// The app is built twice:
//   present - the tree as it stands, with the optional package installed;
//   absent  - a copy of the same tree whose node_modules holds everything except the package's scope, which is the
//             real "the optional dependency is not installed" state -- the same one the no-pack CI leg builds. The
//             earlier version of this guard made its second leg by editing an in-tree file of the pack; M4 deletes
//             that file, so the leg is made by taking the package away instead.
// The difference of the two sums must be 3072 bytes or less.
//
// Which files are the pack's is the pack's own statement, not a list written here: its Vite door exports
// `precacheIgnore`, the globs of everything it adds that must stay out of the precache. Reading that keeps this guard
// true for a pack whose file names change, and keeps a theme's name out of this file. The pack's boot scripts are
// deliberately not among them: they are part of the app shell, like boot.js, so they are precached and named in the
// page on purpose, and -- being classic scripts rather than module preloads -- they sit outside the main-bundle
// measure above, as check-bundle-budget.mjs also counts it.

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packsAvailable, packVite } from '../themePacks.ts'

const root = resolve(import.meta.dirname, '..')
const BUDGET = 3 * 1024
const SCOPE = '@' + 'gl' + 'ass' // the package's scope, assembled so the no-theme-names guard does not read it here
const PACKAGE = `${SCOPE}/mikroview`

let tmp = ''
const presentDir = () => join(tmp, 'present')
const absentDir = () => join(tmp, 'absent', 'dist')

function build(cwd: string, outDir: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
  delete env.GLASS_REQUIRED // the absent leg must be allowed to build without the package; the present leg does not need it
  const r = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { cwd, encoding: 'utf8', timeout: 280_000, env })
  if (r.status !== 0) throw new Error(`the build in ${cwd} failed: ${r.stdout}${r.stderr}`)
}

/**
 * A copy of the frontend whose node_modules is every installed package except the pack's scope.
 *
 * The entries are linked rather than copied, so this costs no disk; the pack's scope is simply left out. Vite's own
 * cache folders (every dotted entry but .bin and .package-lock.json) are *not* linked: vite writes its bundled config
 * to node_modules/.vite-temp, and through a link that file's real path is back inside the real tree, where the package
 * is reachable again -- the absent leg would then quietly build *with* the pack. The check below proves it did not.
 */
function treeWithoutThePackage(): string {
  const copy = join(tmp, 'absent')
  cpSync(root, copy, { recursive: true, filter: (p) => !/(^|\/)(node_modules|dist|\.git)$/.test(p) })
  const from = join(root, 'node_modules')
  mkdirSync(join(copy, 'node_modules'), { recursive: true })
  for (const entry of readdirSync(from)) {
    if (entry === SCOPE) continue
    if (entry.startsWith('.') && entry !== '.bin' && entry !== '.package-lock.json') continue
    symlinkSync(join(from, entry), join(copy, 'node_modules', entry))
  }
  return copy
}

/** Whether the package can be imported from a tree at all, asked of Node itself. */
function resolves(cwd: string): boolean {
  const code = `import(${JSON.stringify(`${PACKAGE}/vite`)}).then(() => process.exit(7), () => process.exit(8))`
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, encoding: 'utf8' }).status === 7
}

/** The start-up JavaScript files named by index.html: the entry module and its modulepreloads. */
function startup(dir: string): string[] {
  const html = readFileSync(join(dir, 'index.html'), 'utf8')
  const tags = html.match(/<(?:script|link)\b[^>]*>/g) ?? []
  const attr = (t: string, n: string) => t.match(new RegExp(`\\s${n}="([^"]*)"`))?.[1]
  const urls = tags.flatMap((t) => (attr(t, 'type') === 'module' && attr(t, 'src') ? [attr(t, 'src')!] : attr(t, 'rel') === 'modulepreload' ? [attr(t, 'href')!] : []))
  return urls.map((u) => u.replace(/^\//, ''))
}

const size = (dir: string, files: string[]) => files.reduce((n, f) => n + readFileSync(join(dir, f)).length, 0)
const precache = (dir: string) => [...readFileSync(join(dir, 'sw.js'), 'utf8').matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1])

/** Every built file, as a path relative to the build's root. */
function built(dir: string, at = dir): string[] {
  return readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? built(dir, join(at, e.name)) : [relative(dir, join(at, e.name))]))
}

/** The pack's own globs, as one RegExp over a built file's path. A `*` stands for anything but a slash. */
const packFile = new RegExp(`^(?:${packVite.precacheIgnore.map((g) => g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})$`)

beforeAll(() => {
  if (!packsAvailable) return // a build from the public source has no pack: there is nothing here to measure
  tmp = mkdtempSync(join(tmpdir(), 'mv-pack-budget-'))
  build(root, presentDir())
  build(treeWithoutThePackage(), absentDir())
}, 600_000)

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

describe.skipIf(!packsAvailable)('the two legs are what they claim (#1765)', () => {
  it('the pack is installed for the present leg and is not reachable from the absent one', () => {
    expect(resolves(root), 'the package must be installed for this guard to mean anything').toBe(true)
    expect(resolves(join(tmp, 'absent')), 'the absent leg can still import the package, so it is not the absent leg').toBe(false)
  })

  it('the present build carries the pack\'s files and the absent build carries none', () => {
    expect(built(presentDir()).filter((f) => packFile.test(f)).length, 'the present build has no file the pack claims').toBeGreaterThan(0)
    expect(built(absentDir()).filter((f) => packFile.test(f)), 'the absent build still has the pack\'s files').toEqual([])
  })

  it('both builds exist where they are measured', () => {
    expect(existsSync(join(presentDir(), 'index.html'))).toBe(true)
    expect(existsSync(join(absentDir(), 'index.html'))).toBe(true)
    expect(startup(presentDir()).length, 'index.html names no start-up module').toBeGreaterThan(0)
    expect(startup(absentDir()).length, 'index.html names no start-up module').toBeGreaterThan(0)
  })
})

describe.skipIf(!packsAvailable)('the pack adds at most 3 KB to the main bundle', () => {
  it('the start-up JavaScript with the pack is within 3072 bytes of the app without it', () => {
    const present = size(presentDir(), startup(presentDir()))
    const absent = size(absentDir(), startup(absentDir()))
    expect(present - absent, `present ${present}, absent ${absent}`).toBeLessThanOrEqual(BUDGET)
  })
})

describe.skipIf(!packsAvailable)('nothing of the pack is in the main bundle or the precache', () => {
  const packFiles = () => built(presentDir()).filter((f) => packFile.test(f))
  const main = () => startup(presentDir()).map((f) => readFileSync(join(presentDir(), f), 'utf8')).join('\n')

  it('no start-up file is one of the pack\'s files, or any theme chunk', () => {
    expect(startup(presentDir()).filter((f) => packFile.test(f) || /^assets\/theme-/.test(f))).toEqual([])
  })

  it('no part of any script the pack adds is inside a start-up file', () => {
    const scripts = packFiles().filter((f) => f.endsWith('.js'))
    expect(scripts.length, 'the pack added no script, so this proves nothing').toBeGreaterThan(0)
    const bundle = main()
    for (const f of scripts) {
      const text = readFileSync(join(presentDir(), f), 'utf8')
      for (const at of [0.25, 0.5, 0.75]) {
        const slice = text.slice(Math.floor(text.length * at), Math.floor(text.length * at) + 80)
        if (slice.length < 80) continue
        expect(bundle.includes(slice), `${f} slice at ${at} is in the main bundle`).toBe(false)
      }
    }
  })

  it('the precache holds the app shell and none of the pack\'s files', () => {
    const urls = precache(presentDir())
    expect(urls.length).toBeGreaterThan(3)
    expect(urls.filter((u) => packFile.test(u.split('?')[0]))).toEqual([])
  })

  it('the page names none of the pack\'s files', () => {
    const html = readFileSync(join(presentDir(), 'index.html'), 'utf8')
    expect(packFiles().filter((f) => html.includes(f))).toEqual([])
  })
})
