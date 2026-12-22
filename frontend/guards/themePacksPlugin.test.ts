// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, #1765 (M4), spec 1763 section 1 and section 12 ruling 5a: frontend/themePacks.ts imports the pack's
// vite door behind a guard; its plug-in answers `virtual:theme-packs` with `packs = [pack]`, the stand-in with
// `packs = []`. The door is the installed package's (@glass/mikroview/vite), or, when MV_PACK_SOURCE is set (only
// scripts/skin-app-tests.sh sets it), that folder's vite.ts. Harness: the file as it is, copied into a folder of its own,
// run in a plain Node process, with a made-up package folder (or source folder) built beside it. Exports (contract
// section 7 rule 2): packVite ({ default, precacheIgnore, cacheOnUse }), packsAvailable, themeFilesRule.

// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const FILE = resolve(import.meta.dirname, '../themePacks.ts')
const PKG_DIR = 'node_modules/@glass/mikroview'
const PKG = { name: '@glass/mikroview', version: '0.0.0', type: 'module', exports: { './vite': './dist/vite/index.js' } }
const DOOR = 'export default () => ({ name: "pack", resolveId: (id) => (id === "virtual:theme-packs" ? "\\0" + id : undefined), load: (id) => (id === "\\0virtual:theme-packs" ? "export const packs = [{ id: \'made-up\' }];\\n" : undefined) })\nexport const precacheIgnore = []\nexport const cacheOnUse = /(?!)/\n'
let tmp = ''
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = ''
})

/** A folder of its own holding a copy of the file under test and, when given, a package folder at node_modules. */
function app(pkg?: object): string {
  tmp = mkdtempSync(join(tmpdir(), 'mv-theme-packs-'))
  if (existsSync(FILE)) copyFileSync(FILE, join(tmp, 'themePacks.ts'))
  if (pkg) {
    mkdirSync(join(tmp, PKG_DIR), { recursive: true })
    writeFileSync(join(tmp, PKG_DIR, 'package.json'), JSON.stringify(pkg))
  }
  return tmp
}

/** The package folder's door file, `dist/vite/index.js`, with this content. */
function door(dir: string, source: string) {
  mkdirSync(join(dir, PKG_DIR, 'dist/vite'), { recursive: true })
  writeFileSync(join(dir, PKG_DIR, 'dist/vite/index.js'), source)
}

/** Run `code` in a plain Node process in `dir`, with the pack environment cleared and `env` laid over it. */
function run(dir: string, code: string, env: Record<string, string> = {}) {
  const env0: Record<string, string | undefined> = { ...process.env }
  delete env0.GLASS_REQUIRED
  delete env0.MV_PACK_SOURCE
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8', env: { ...env0, ...env } })
}

const failing = (what: string) => `import('./themePacks.ts').then(${what}, (e) => { console.error(e.message); process.exit(3) })`

/** What the plug-in's module for `virtual:theme-packs` says, or the error. */
function virtualSource(dir: string, env: Record<string, string> = {}) {
  return run(
    dir,
    failing(`async (m) => {
      const made = m.packVite.default()
      const plugin = Array.isArray(made) ? made.find((p) => p.resolveId) : made
      const id = await plugin.resolveId('virtual:theme-packs')
      if (!id) { console.log('unresolved'); return }
      console.log('SRC<<' + (await plugin.load(id)) + '>>')
    }`),
    env,
  )
}

function load(dir: string, env: Record<string, string> = {}) {
  return run(dir, failing(`(m) => console.log('available=' + m.packsAvailable)`), env)
}

describe('themePacks.ts', () => {
  it('exists', () => {
    expect(existsSync(FILE)).toBe(true)
  })

  it('without the package: the stand-in answers virtual:theme-packs with an empty list', () => {
    const r = virtualSource(app())
    expect(r.status, r.stderr).toBe(0)
    const src = /SRC<<([\s\S]*)>>/.exec(r.stdout)?.[1] ?? r.stdout
    expect(src).toMatch(/export const packs\s*=\s*\[\s*\]/)
  })

  it('without the package and with GLASS_REQUIRED set: it fails', () => {
    const r = run(app(), failing(`() => console.log('loaded')`), { GLASS_REQUIRED: '1' })
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('GLASS_REQUIRED')
  })

  it('without the package: packsAvailable is false, the plug-in answers only virtual:theme-packs, and the service-worker values match nothing', () => {
    const r = run(
      app(),
      failing(`async (m) => {
        const made = m.packVite.default()
        const plugin = Array.isArray(made) ? made[0] : made
        console.log('available=' + m.packsAvailable, 'other=' + (await plugin.resolveId('virtual:something-else')), 'fn=' + (typeof plugin.resolveId) + (typeof plugin.load))
        console.log('rule=' + (m.themeFilesRule instanceof RegExp), 'pre=' + JSON.stringify(m.packVite.precacheIgnore))
      }`),
    )
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('available=false')
    expect(r.stdout).toContain('other=undefined')
    expect(r.stdout).toContain('fn=functionfunction')
    expect(r.stdout).toContain('rule=true')
    expect(r.stdout).toContain('pre=[]')
  })

  it('the package folder without its files (a broken install): it fails, it does not build without the pack', () => {
    const r = virtualSource(app(PKG))
    expect(r.status).toBe(3)
  })

  it('a nested import of the plug-in missing (the folder is there): it fails too', () => {
    const dir = app(PKG)
    door(dir, "export * from './gone.js'\n")
    const r = load(dir)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('gone.js')
  })

  it('a whole package: packsAvailable is true and virtual:theme-packs is the package\'s own answer', () => {
    const dir = app(PKG)
    door(dir, DOOR)
    const r = load(dir)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('available=true')
    const v = virtualSource(dir)
    expect(v.status, v.stderr).toBe(0)
    expect(v.stdout).toContain("id: 'made-up'")
  })

  // #1782: `packDir` is where the pack's stylesheets are, for the build's token check (themeTokens.ts): the
  // MV_PACK_SOURCE folder when that is set, else the package folder the lookup found, else null.
  describe('packDir (#1782)', () => {
    const dirOf = (dir: string, env: Record<string, string> = {}) => {
      const r = run(dir, failing(`(m) => console.log('packDir=' + JSON.stringify(m.packDir))`), env)
      expect(r.status, r.stderr).toBe(0)
      return JSON.parse(/packDir=(.*)/.exec(r.stdout)![1]) as string | null
    }

    it('is null without the package', () => {
      expect(dirOf(app())).toBeNull()
    })

    it('ends with node_modules/@glass/mikroview with the package, and is an absolute path', () => {
      const dir = app(PKG)
      door(dir, DOOR)
      const got = dirOf(dir)
      expect(got).not.toBeNull()
      expect(isAbsolute(got!)).toBe(true)
      expect(got!.split('\\').join('/').endsWith('node_modules/@glass/mikroview')).toBe(true)
    })

    it('is the source folder under MV_PACK_SOURCE, with or without a package installed', () => {
      const src = mkdtempSync(join(tmpdir(), 'mv-theme-pack-source-'))
      try {
        writeFileSync(join(src, 'vite.ts'), DOOR)
        expect(dirOf(app(), { MV_PACK_SOURCE: src })).toBe(resolve(src))
        const dir = app(PKG)
        door(dir, "throw new Error('the installed package was read')\n")
        expect(dirOf(dir, { MV_PACK_SOURCE: src })).toBe(resolve(src))
      } finally {
        rmSync(src, { recursive: true, force: true })
      }
    })

    it('resolves a relative MV_PACK_SOURCE against the working folder', () => {
      const dir = app()
      mkdirSync(join(dir, 'pack-src'))
      writeFileSync(join(dir, 'pack-src', 'vite.ts'), DOOR)
      expect(dirOf(dir, { MV_PACK_SOURCE: 'pack-src' })).toBe(resolve(dir, 'pack-src'))
    })
  })

  describe('MV_PACK_SOURCE (a checkout of the skin\'s own source, spec 1763 section 12 ruling 5a)', () => {
    function source(content?: string): string {
      const src = mkdtempSync(join(tmpdir(), 'mv-theme-pack-source-'))
      if (content !== undefined) writeFileSync(join(src, 'vite.ts'), content)
      return src
    }

    it('the door is that folder\'s vite.ts, with no package installed', () => {
      const src = source(DOOR)
      try {
        const r = load(app(), { MV_PACK_SOURCE: src })
        expect(r.status, r.stderr).toBe(0)
        expect(r.stdout).toContain('available=true')
      } finally {
        rmSync(src, { recursive: true, force: true })
      }
    })

    it('it wins over an installed package: the package\'s door is not read', () => {
      const src = source(DOOR)
      try {
        const dir = app(PKG)
        door(dir, "throw new Error('the installed package was read')\n")
        const r = load(dir, { MV_PACK_SOURCE: src })
        expect(r.status, r.stderr).toBe(0)
        expect(r.stdout).toContain('available=true')
      } finally {
        rmSync(src, { recursive: true, force: true })
      }
    })

    it('a folder without a vite.ts fails; it never falls back to the stand-in', () => {
      const src = source()
      try {
        const r = load(app(), { MV_PACK_SOURCE: src })
        expect(r.status).toBe(3)
      } finally {
        rmSync(src, { recursive: true, force: true })
      }
    })
  })
})
