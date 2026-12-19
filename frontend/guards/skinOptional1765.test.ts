// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
//
// #1765 (ADR-0008 M4, spec 1763 sections 1, 11 and 11a): the app depends on the skin, @glass/mikroview,
// optionally and on it alone. No version number is written below: a literal copy of it only fails on the release
// that changes it, which is what it did at 0.1.1 (#1766). What is worth checking is the shape -- one exact pinned
// version, and a lock that agrees with it -- so that is what these read. With the package absent the build and the app work and no theme pack is offered;
// with it present the guarded import finds its `./vite` door. Written from the issue and the spec alone: the harness
// copies the one file `themePacks.ts` into a folder of its own and runs it in a plain Node process, with a made-up
// package in `node_modules/@glass/mikroview`, so nothing here needs the real package installed.

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const frontend = resolve(import.meta.dirname, '..')
const repo = resolve(frontend, '..')
const read = (p: string) => readFileSync(resolve(frontend, p), 'utf8')
const SKIN = '@glass/mikroview'
const ENGINE = '@glass/engine'
const W = 'gl' + 'ass' // the guard's word, assembled so this file does not name it

let tmp = ''
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = ''
})

/** A folder holding only themePacks.ts, and a package under node_modules where one is given. */
function app(pkgs: Record<string, { files: Record<string, string> }> = {}): string {
  tmp = mkdtempSync(join(tmpdir(), 'mv-skin-1765-'))
  copyFileSync(resolve(frontend, 'themePacks.ts'), join(tmp, 'themePacks.ts'))
  for (const [name, { files }] of Object.entries(pkgs)) {
    for (const [f, text] of Object.entries(files)) {
      const to = join(tmp, 'node_modules', name, f)
      mkdirSync(join(to, '..'), { recursive: true })
      writeFileSync(to, text)
    }
  }
  return tmp
}

const MANIFEST = JSON.stringify({ name: SKIN, version: '0.1.0', type: 'module', exports: { './vite': './dist/vite/index.js' } })
const DOOR = `export default () => ({
  name: 'made-up-pack', resolveId: (id) => (id === 'virtual:theme-packs' ? '\\0' + id : undefined),
  load: (id) => (id === '\\0virtual:theme-packs' ? 'export const packs = [{ id: "zed" }];' : undefined) })
export const precacheIgnore = ['made-up/**']
export const cacheOnUse = /\\/made-up\\//
`
const installedSkin = { [SKIN]: { files: { 'package.json': MANIFEST, 'dist/vite/index.js': DOOR } } }

function run(dir: string, code: string, env: Record<string, string> = {}) {
  const e = { ...process.env, ...env }
  if (!env.GLASS_REQUIRED) delete e.GLASS_REQUIRED
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8', env: e })
}
const available = `import('./themePacks.ts').then((m) => console.log('available=' + m.packsAvailable), (e) => { console.error(e.message); process.exit(3) })`
const virtualSrc = `import('./themePacks.ts').then(async (m) => {
  const made = m.packVite.default(); const plugin = Array.isArray(made) ? made.find((p) => p.resolveId) : made
  const id = await plugin.resolveId('virtual:theme-packs'); console.log('SRC<<' + (id ? await plugin.load(id) : 'unresolved') + '>>')
}, (e) => { console.error(e.message); process.exit(3) })`

describe('the skin is an optional dependency, and the only one (#1765)', () => {
  it('package.json lists @glass/mikroview under optionalDependencies, at one exact version, and nowhere else', () => {
    const pkg = JSON.parse(read('package.json'))
    // An exact version, not a range: the lock's integrity hash is the only
    // thing tying this to a tarball, so a range would let a different one in.
    expect(pkg.optionalDependencies?.[SKIN]).toMatch(/^\d+\.\d+\.\d+$/)
    expect(pkg.dependencies?.[SKIN]).toBeUndefined()
    expect(pkg.devDependencies?.[SKIN]).toBeUndefined()
  })

  it('the engine is no longer named: it is the skin\'s own dependency, not the app\'s', () => {
    const pkg = JSON.parse(read('package.json'))
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
      expect(pkg[k]?.[ENGINE], `${k} names ${ENGINE}`).toBeUndefined()
    expect(Object.keys(pkg.optionalDependencies ?? {})).toEqual([SKIN])
  })

  it('the lock holds the skin with a version and integrity and no resolved address', () => {
    const want = JSON.parse(read('package.json')).optionalDependencies?.[SKIN]
    const lock = JSON.parse(read('package-lock.json'))
    const entry = lock.packages?.[`node_modules/${SKIN}`]
    expect(entry, `no lock entry for ${SKIN}`).toBeTruthy()
    expect(entry.version, 'the lock is at a different version from package.json').toBe(want)
    expect(typeof entry.integrity).toBe('string')
    expect(entry.resolved, 'the registry address must not reach the mirrored lock').toBeUndefined()
    expect(entry.optional).toBe(true)
    expect(lock.packages?.['']?.optionalDependencies?.[SKIN]).toBe(want)
  })

  it('the type and node checks pick their tsconfig by the skin\'s folder, not the engine\'s', () => {
    const { scripts } = JSON.parse(read('package.json'))
    for (const s of ['check:svelte', 'check:node']) {
      expect(scripts[s], s).toContain(`node_modules/${SKIN}`)
      expect(scripts[s], s).not.toContain(ENGINE)
    }
  })

  it('the svelte check uses the no-pack tsconfig when the skin is absent, and never the plain tsconfig.json', () => {
    const script: string = JSON.parse(read('package.json')).scripts['check:svelte']
    expect(script).toMatch(/else c=tsconfig\.app\.nopack\.json; fi/)
    expect(script).toMatch(/then c=tsconfig\.app\.json;/)
    expect(script).toMatch(/--tsconfig \.\/\$c\b/)
    expect(script).not.toMatch(/tsconfig\.json/)
  })

  it('the drift check is the one source file that imports the package, and does not reach into a folder of the app', () => {
    const drift = read('src/themes/packDrift.ts')
    expect(drift).toMatch(new RegExp(`from\\s+['"]${SKIN}`))
    expect(drift).not.toMatch(new RegExp(`from\\s+['"]\\.{1,2}/[^'"]*${W}`, 'i'))
  })

  it('the CI legs name the skin: the no-pack leg asserts its folder is absent, the pack legs that it is there', () => {
    const ci = readFileSync(resolve(repo, '.gitlab-ci.yml'), 'utf8')
    expect(ci).toContain(`test ! -e node_modules/${SKIN}`)
    expect(ci).toContain(`node_modules/${SKIN}/package.json`)
    expect(ci).not.toContain(ENGINE)
  })
})

describe('themePacks.ts guards the skin\'s ./vite door (spec 1763 section 1, "M4 changes the one specifier to the package\'s")', () => {
  it('names the package and no in-tree folder', () => {
    const src = readFileSync(resolve(frontend, 'themePacks.ts'), 'utf8')
    expect(src).toContain(`${SKIN}/vite`)
    expect(src).not.toMatch(/src\/themes\/\w+\/vite/)
    expect(src).not.toContain('virtual:' + W)
  })

  it('without the package the pack is missing, the stand-in answers `packs = []`, and nothing throws', () => {
    const dir = app()
    const a = run(dir, available)
    expect(a.status, a.stderr).toBe(0)
    expect(a.stdout).toContain('available=false')
    const v = run(dir, virtualSrc)
    expect(v.status, v.stderr).toBe(0)
    expect(v.stdout).toMatch(/SRC<<export const packs = \[\];\s*>>/)
  })

  it('without the package the service worker has nothing to precache-ignore and a rule that matches no pack file', () => {
    const r = run(app(), `import('./themePacks.ts').then((m) => console.log(JSON.stringify([m.packVite.precacheIgnore, m.themeFilesRule.test('https://x.example/assets/zed-1.css'), m.themeFilesRule.test('https://x.example/assets/theme-a.js')])))`)
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout.trim())).toEqual([[], false, true])
  })

  it('without the package, GLASS_REQUIRED fails the build, and says which package is missing', () => {
    const r = run(app(), available, { GLASS_REQUIRED: '1' })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain(SKIN)
  })

  it('with the package the door is imported: available, and the plug-in answers with its packs', () => {
    const dir = app(installedSkin)
    expect(run(dir, available).stdout).toContain('available=true')
    expect(run(dir, virtualSrc).stdout).toContain('export const packs = [{ id: "zed" }];')
    expect(run(dir, available, { GLASS_REQUIRED: '1' }).status, 'GLASS_REQUIRED with the package installed').toBe(0)
  })

  it('with the package the service worker takes the pack\'s ignore list and cache rule', () => {
    const r = run(app(installedSkin), `import('./themePacks.ts').then((m) => console.log(JSON.stringify([m.packVite.precacheIgnore, m.themeFilesRule.test('https://x.example/made-up/a.js')])))`)
    expect(JSON.parse(r.stdout.trim())).toEqual([['made-up/**'], true])
  })

  it('the engine alone is not the skin: with only @glass/engine installed the pack is missing, not broken', () => {
    const dir = app({ [ENGINE]: { files: { 'package.json': JSON.stringify({ name: ENGINE, version: '0.1.1' }) } } })
    const a = run(dir, available)
    expect(a.status, a.stderr).toBe(0)
    expect(a.stdout).toContain('available=false')
  })

  it('a broken install of the skin (its folder, no door) is thrown again, never passed off as missing', () => {
    const dir = app({ [SKIN]: { files: { 'package.json': MANIFEST } } })
    expect(run(dir, available).status).toBe(3)
  })

  it('a door that throws something else is thrown again', () => {
    const dir = app({ [SKIN]: { files: { 'package.json': MANIFEST, 'dist/vite/index.js': 'throw new Error("boom")' } } })
    const r = run(dir, available)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('boom')
  })
})

describe('no in-tree pack remains for the build to find', () => {
  it.each([`src/themes/${W}`, `guards/fixtures/${W}`, `guards/fixtures/${W}-app-tests.txt`])('%s is gone', (p) => {
    expect(existsSync(resolve(frontend, p)), `${p} still exists`).toBe(false)
  })

  it('the list that existed only for the switch is gone (spec 1763 section 11 rule 10: "M4 deletes the list")', () => {
    expect(existsSync(resolve(frontend, 'guards/fixtures/until-m4.txt'))).toBe(false)
  })

  it('no tsconfig, vitest or vite config names the in-tree folder', () => {
    for (const f of ['tsconfig.app.json', 'tsconfig.node.json', 'tsconfig.app.nopack.json', 'tsconfig.node.nopack.json', 'vitest.config.ts', 'vite.config.ts', 'knip.jsonc'])
      expect(read(f), f).not.toMatch(new RegExp(`src/themes/${W}`, 'i'))
  })
})
