// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ai/glass#33: when the browser tab dies, a scenario ends on an uncaught
// "Target crashed" error. live-browser.mjs must say so on one RESULT line
// and exit 3, so nobody reads it as a failed check. Throwaway scripts import
// the real module; no browser is started.

const MODULE = join(import.meta.dirname, '..', 'scripts', 'live-browser.mjs')
const CRASH_LINE = 'RESULT: FAIL (the browser tab crashed; this is not a failed check)'

// Each test starts up to five Node processes, over a second each on a busy
// host, so the usual 5 s is too short.
vi.setConfig({ testTimeout: 60_000 })

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'crashed-tab-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
function runScript(body: string) {
  const file = join(dir, `s${n++}.mjs`)
  writeFileSync(file, `import * as lb from ${JSON.stringify(MODULE)}\nconst { check, done, reportCrashedTab } = lb\n${body}\n`)
  const r = spawnSync(process.execPath, [file], {
    env: { PATH: process.env.PATH, MV_URL: 'https://192.0.2.1:1', MV_USER: 'admin', MV_PASS: 'not-a-real-password' },
    encoding: 'utf8',
    timeout: 60000,
  })
  const results = r.stdout.split('\n').filter((l) => l.startsWith('RESULT: '))
  return { code: r.status, out: r.stdout, err: r.stderr, results }
}

function noTrace(r: { out: string; err: string }) {
  for (const s of [r.out, r.err]) {
    expect(s).not.toMatch(/\n\s+at /)
    expect(s).not.toContain('Target crashed')
  }
}

describe('reportCrashedTab', () => {
  const probe = (expr: string) => {
    const r = runScript(`console.log('ANSWER ' + JSON.stringify(${expr}))`)
    return /ANSWER (.*)/.exec(r.out)?.[1]
  }
  it('is true for the two crash messages, any case', () => {
    expect(probe(`reportCrashedTab(new Error('page.click: Target crashed'))`)).toBe('true')
    expect(probe(`reportCrashedTab(new Error('Page crashed'))`)).toBe('true')
    expect(probe(`reportCrashedTab(new Error('TARGET CRASHED'))`)).toBe('true')
    expect(probe(`reportCrashedTab(new Error('page crashed!'))`)).toBe('true')
  })
  it('finds the message down the cause chain', () => {
    expect(probe(`reportCrashedTab(new Error('outer', { cause: new Error('mid', { cause: new Error('Target crashed') }) }))`)).toBe('true')
  })
  it('is false for other errors', () => {
    expect(probe(`reportCrashedTab(new Error('timeout 30000ms exceeded'))`)).toBe('false')
    expect(probe(`reportCrashedTab(new Error('x', { cause: new Error('y') }))`)).toBe('false')
  })
  it('copes with undefined, null, strings and a cause loop', () => {
    expect(probe(`reportCrashedTab(undefined)`)).toBe('false')
    expect(probe(`reportCrashedTab(null)`)).toBe('false')
    expect(probe(`reportCrashedTab('some text')`)).toBe('false')
    expect(probe(`(() => { const a = new Error('a'); const b = new Error('b', { cause: a }); a.cause = b; return reportCrashedTab(a) })()`)).toBe('false')
    expect(probe(`(() => { const a = new Error('a'); const b = new Error('Target crashed', { cause: a }); a.cause = b; return reportCrashedTab(a) })()`)).toBe('true')
  })
})

describe('a script that ends on a crashed-tab error', () => {
  it('top-level throw: one RESULT line, exit 3, no stack trace', () => {
    const r = runScript(`throw new Error('page.click: Target crashed')`)
    expect(r.results).toEqual([CRASH_LINE])
    expect(r.code).toBe(3)
    noTrace(r)
  })
  it('unhandled rejection: the same', () => {
    const r = runScript(`await Promise.reject(new Error('Page crashed'))`)
    expect(r.results).toEqual([CRASH_LINE])
    expect(r.code).toBe(3)
    noTrace(r)
  })
  it('unhandled rejection from a floating promise: the same', () => {
    const r = runScript(`Promise.reject(new Error('Target crashed')); await new Promise((res) => setTimeout(res, 2000))`)
    expect(r.results).toEqual([CRASH_LINE])
    expect(r.code).toBe(3)
    noTrace(r)
  })
  it('crash in a cause: recognised', () => {
    const r = runScript(`throw new Error('step failed', { cause: new Error('Target crashed') })`)
    expect(r.results).toEqual([CRASH_LINE])
    expect(r.code).toBe(3)
  })
  it('after one failed check: says "1 check had already failed"', () => {
    const r = runScript(`check(false, 'one')\nthrow new Error('Target crashed')`)
    expect(r.results).toEqual(['RESULT: FAIL (the browser tab crashed; 1 check had already failed)'])
    expect(r.code).toBe(3)
    noTrace(r)
  })
  it('after three failed checks: says "3 checks had already failed"', () => {
    const r = runScript(`check(false, 'a'); check(true, 'safe: b'); check(false, 'c'); check(false, 'd')\nthrow new Error('Target crashed')`)
    expect(r.results).toEqual(['RESULT: FAIL (the browser tab crashed; 3 checks had already failed)'])
    expect(r.code).toBe(3)
  })
})

describe('any other uncaught error', () => {
  it('top-level throw: stack trace on stderr, exit 1, no RESULT line', () => {
    const r = runScript(`throw new Error('selector not found')`)
    expect(r.code).toBe(1)
    expect(r.results).toEqual([])
    expect(r.err).toContain('selector not found')
    expect(r.err).toMatch(/\n\s+at /)
  })
  it('unhandled rejection: the same', () => {
    const r = runScript(`await Promise.reject(new Error('timeout 30000ms exceeded'))`)
    expect(r.code).toBe(1)
    expect(r.results).toEqual([])
    expect(r.err).toContain('timeout 30000ms exceeded')
  })
})

describe('a script that catches the crash and calls done()', () => {
  it('behaves as today: its own verdict, exit 1 after a failed check', () => {
    const r = runScript(
      `try { throw new Error('Target crashed') } catch { check(false, 'tab died') }\nawait done()`,
    )
    expect(r.results).toEqual(['RESULT: FAIL'])
    expect(r.code).toBe(1)
  })
  it('exit 0 and PASS when nothing failed', () => {
    const r = runScript(`try { throw new Error('Target crashed') } catch {}\nawait done()`)
    expect(r.results).toEqual(['RESULT: PASS'])
    expect(r.code).toBe(0)
  })
})
