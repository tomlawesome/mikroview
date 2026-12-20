// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
//
// #1765 (ADR-0008 section 4, spec 1763 sections 4 and 11 rules 5 and 6, section 12 rule 1): the live leg runs the
// scenarios the installed package ships, not copies in this tree. A pack is found through the optional dependencies whose
// package.json carries `"mikroview": { "live": "live/" }`; the "until M4" search of src/themes/*/live is gone. The
// harness copies scripts/theme-pack-live.mjs into a made-up frontend folder holding a made-up package, plus a decoy
// in-tree pack that must be ignored, and runs it as the shell does.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPTS = import.meta.dirname
const SKIN = '@glass/mikroview'
let tmp = ''
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = ''
})

const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text))
}
const legs = (id) => ({
  id,
  default: 'plain',
  variants: { plain: { label: 'plain leg', suite: 'all' }, tinted: { label: 'tinted leg', suite: 'theme' } },
  traits: {},
})

/** A frontend folder with the script, package.json, the skin installed, and an in-tree decoy pack. */
function frontend({ optional = { [SKIN]: '0.1.0' }, installed = true, decoy = true } = {}) {
  tmp = mkdtempSync(join(tmpdir(), 'mv-live-1765-'))
  mkdirSync(join(tmp, 'scripts'), { recursive: true })
  copyFileSync(join(SCRIPTS, 'theme-pack-live.mjs'), join(tmp, 'scripts/theme-pack-live.mjs'))
  put(join(tmp, 'package.json'), { name: 'frontend', optionalDependencies: optional })
  if (installed) {
    const root = join(tmp, 'node_modules', SKIN)
    put(join(root, 'package.json'), { name: SKIN, version: '0.1.0', mikroview: { live: 'live/' } })
    put(join(root, 'live/legs.json'), legs('zed'))
    put(join(root, 'live/live-b.mjs'), '')
    put(join(root, 'live/live-a.mjs'), '')
    put(join(root, 'live/helpers.mjs'), '')
    put(join(root, 'live/setup.mjs'), '')
  }
  if (decoy) {
    put(join(tmp, 'src/themes/decoy/live/legs.json'), legs('decoy'))
    put(join(tmp, 'src/themes/decoy/live/live-decoy.mjs'), '')
    put(join(tmp, 'src/themes/decoy/live/setup.mjs'), '')
  }
  return tmp
}
const cli = (dir, ...args) => spawnSync(process.execPath, [join(dir, 'scripts/theme-pack-live.mjs'), ...args], { cwd: dir, encoding: 'utf8' })

describe('the live leg finds packs in the installed package only (#1765)', () => {
  it('ids lists the installed package\'s pack and ignores a pack left in the source tree', () => {
    const r = cli(frontend(), 'ids')
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim().split('\n')).toEqual(['zed'])
  })

  it('scripts are the package\'s live-*.mjs, absolute, in name order, none from this tree', () => {
    const dir = frontend()
    const r = cli(dir, 'scripts', 'zed')
    expect(r.status, r.stderr).toBe(0)
    const live = join(dir, 'node_modules', SKIN, 'live')
    expect(r.stdout.trim().split('\n')).toEqual([join(live, 'live-a.mjs'), join(live, 'live-b.mjs')])
    expect(cli(dir, 'setup', 'zed').stdout.trim()).toBe(join(live, 'setup.mjs'))
  })

  it('a pack that is only in the source tree is not installed: exit 2', () => {
    const dir = frontend()
    for (const args of [['scripts', 'decoy'], ['setup', 'decoy'], ['variants', 'decoy'], ['resolve', 'decoy']]) {
      const r = cli(dir, ...args)
      expect(r.status, args.join(' ')).toBe(2)
    }
  })

  it('without the package no pack is installed, whatever the source tree holds: `pack` exits 2 naming MV_THEME_LEG', () => {
    const dir = frontend({ installed: false })
    expect(cli(dir, 'ids').stdout.trim()).toBe('')
    const r = cli(dir, 'resolve', 'pack')
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('MV_THEME_LEG')
  })

  it('a package that is installed but not listed as an optional dependency is not a pack', () => {
    expect(cli(frontend({ optional: {} }), 'ids').stdout.trim()).toBe('')
  })

  it('resolve pack gives the one installed pack, variants the default first as name, suite, label', () => {
    const dir = frontend()
    expect(cli(dir, 'resolve', 'pack').stdout.trim()).toBe('zed')
    expect(cli(dir, 'variants', 'zed').stdout.trim().split('\n')).toEqual(['plain\tall\tplain leg', 'tinted\ttheme\ttinted leg'])
  })
})

describe('the scripts and the shell run what the package ships (#1765)', () => {
  const sh = readFileSync(resolve(SCRIPTS, '../../scripts/run-scenarios.sh'), 'utf8')

  it('run-scenarios.sh asks theme-pack-live.mjs for the scripts and the set-up, and searches no folder of this tree for a pack', () => {
    expect(sh).toContain('theme-pack-live.mjs')
    expect(sh).toMatch(/theme-pack-live\.mjs"?\s+scripts/)
    expect(sh).not.toMatch(/src\/themes\//)
  })

  it('theme-pack-live.mjs has no in-tree search', () => {
    const src = readFileSync(join(SCRIPTS, 'theme-pack-live.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/src['"]?,\s*['"]themes|src\/themes/)
    expect(src).toContain('optionalDependencies')
    expect(src).toContain('mikroview')
  })
})
