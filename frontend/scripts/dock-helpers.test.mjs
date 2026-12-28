// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
// #1837: `make fidelity` (tests/fidelity/screens.mjs) takes the dock helpers from live-dock.mjs, which starts
// nothing and checks no MV_* setting; live-browser.mjs (which ends the process when MV_URL is unset) re-exports
// the same functions so no scenario changes. Each import runs in a child node, since an import that ends the
// process would otherwise end the test run.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const scripts = import.meta.dirname
const frontend = resolve(scripts, '..')
const dock = resolve(scripts, 'live-dock.mjs')
const browser = resolve(scripts, 'live-browser.mjs')
const screens = resolve(frontend, 'tests/fidelity/screens.mjs')
const NAMES = ['dockOut', 'dockAway', 'clickPlace']

function runNode(code, extra = {}, { unsetMv = true } = {}) {
  const env = { ...process.env }
  if (unsetMv) for (const k of Object.keys(env)) if (k.startsWith('MV_')) delete env[k]
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: frontend, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60000,
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

// Every file reachable from `start` through relative import specifiers, static or dynamic.
function reachable(start) {
  const seen = new Set()
  const todo = [start]
  while (todo.length) {
    const f = todo.pop()
    if (seen.has(f) || !existsSync(f)) continue
    seen.add(f)
    const src = readFileSync(f, 'utf8')
    const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bimport\s+)['"`](\.{1,2}\/[^'"`]+)['"`]/g
    for (const m of src.matchAll(re)) todo.push(resolve(dirname(f), m[1]))
  }
  return seen
}

describe('live-dock.mjs', () => {
  it('exists', () => {
    expect(existsSync(dock)).toBe(true)
  })

  it('imports with every MV_* variable unset, exports the three helpers and ends nothing', () => {
    const r = runNode(`const m = await import(${JSON.stringify(dock)})
console.log(JSON.stringify(NAMES.map((n) => typeof m[n])))`.replace('NAMES', JSON.stringify(NAMES)))
    expect(r.err).not.toMatch(/MV_URL/)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.out.trim().split('\n').pop())).toEqual(['function', 'function', 'function'])
  })

  it('does not reach live-browser.mjs', () => {
    expect(existsSync(dock)).toBe(true)
    expect([...reachable(dock)]).not.toContain(browser)
  })
})

describe('live-browser.mjs', () => {
  it('still exports the very same function objects', () => {
    const r = runNode(
      `const a = await import(${JSON.stringify(dock)})
const b = await import(${JSON.stringify(browser)})
console.log(JSON.stringify(${JSON.stringify(NAMES)}.map((n) => typeof a[n] === 'function' && a[n] === b[n])))`,
      { MV_URL: 'http://127.0.0.1:9', MV_USER: 'u', MV_PASS: 'p' },
    )
    expect(r.status).toBe(0)
    expect(JSON.parse(r.out.trim().split('\n').pop())).toEqual([true, true, true])
  })
})

describe('tests/fidelity/screens.mjs', () => {
  it('imports each helper it calls from live-dock.mjs', () => {
    const src = readFileSync(screens, 'utf8')
    const line = src.match(/^import \{([^}]*)\} from '\.\.\/\.\.\/scripts\/live-dock\.mjs'$/m)
    const imported = (line?.[1] ?? '').split(',').map((n) => n.trim())
    const called = NAMES.filter((n) => new RegExp(`\\b${n}\\(`).test(src))
    expect(called.length).toBeGreaterThan(0)
    expect(imported).toEqual(expect.arrayContaining(called))
  })

  it('does not import live-browser.mjs, directly or through another module', () => {
    expect([...reachable(screens)]).not.toContain(browser)
  })
})
