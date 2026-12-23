// SPDX-License-Identifier: AGPL-3.0-only
//
// ai/mikroview#1794 (item 6), ai/glass#23: scripts/pack-override.mjs keeps `install`, `verify` and `commit`, and
// `fetch` is gone. The three commands run against a made-up frontend/node_modules and a directory holding what a
// pack's pipeline shares (engine.tgz, mikroview.tgz, manifest.json). What matters is that every fault fails and none
// leaves the published pack in use.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

const SCRIPT = resolve(import.meta.dirname, 'pack-override.mjs')
const COMMIT = 'c'.repeat(40)
let root

const put = (path, text) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}
const json = (o) => JSON.stringify(o)
const sha = (b) => createHash('sha256').update(b).digest('hex')

/** A packed file, as npm makes one: everything under `package/`. */
function packed(name, version, { deps, link } = {}) {
  const dir = mkdtempSync(join(root, 'pack-'))
  mkdirSync(join(dir, 'package'))
  writeFileSync(join(dir, 'package/package.json'), json({ name, version, dependencies: deps }))
  writeFileSync(join(dir, 'package/index.js'), `export default 'unreleased ${name}'`)
  if (link) symlinkSync('/etc/hostname', join(dir, 'package/link'))
  return execFileSync('tar', ['-czf', '-', '-C', dir, 'package'])
}

/** What the pack's pipeline shares, written to <root>/got. */
function share({ engine, skin } = {}) {
  engine ??= packed('@glass/engine', '0.3.0')
  skin ??= packed('@glass/mikroview', '0.3.0', { deps: { '@glass/engine': '0.3.0' } })
  const manifest = {
    commit: COMMIT,
    pipeline: '77',
    packages: [
      { file: 'engine.tgz', name: '@glass/engine', version: '0.3.0', sha256: sha(engine) },
      { file: 'mikroview.tgz', name: '@glass/mikroview', version: '0.3.0', sha256: sha(skin) },
    ],
  }
  put('got/engine.tgz', engine)
  put('got/mikroview.tgz', skin)
  put('got/manifest.json', json(manifest))
}

const run = (cmd, dir = 'got') =>
  new Promise((done) => {
    execFile(process.execPath, [SCRIPT, cmd, dir], { cwd: root, env: process.env }, (e, out, err) =>
      done({ code: e ? e.code : 0, out, err }))
  })
const fails = async (cmd, message) => {
  const r = await run(cmd)
  assert.equal(r.code, 1, r.out + r.err)
  assert.match(r.err, message)
}
const passes = async (cmd) => {
  const r = await run(cmd)
  assert.equal(r.code, 0, r.err)
  return r.out
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pack-override-'))
  // what `npm ci` left: the published pack
  for (const n of ['engine', 'mikroview']) {
    put(`frontend/node_modules/@glass/${n}/package.json`, json({ name: `@glass/${n}`, version: '0.2.0' }))
    put(`frontend/node_modules/@glass/${n}/old.js`, 'published')
  }
  share()
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

test('installs, replaces both packages, prints both versions and the commit, and verifies', async () => {
  const out = await passes('install')
  assert.match(out, /@\w+\/mikroview: 0\.2\.0 from the lock, replaced by the packed 0\.3\.0/)
  assert.match(out, /@\w+\/engine 0\.3\.0\n {2}@\w+\/mikroview 0\.3\.0\n {2}source commit c{40}\n/)
  assert.match(readFileSync(join(root, 'frontend/node_modules/@glass/mikroview/index.js'), 'utf8'), /unreleased/)
  assert.throws(() => readFileSync(join(root, 'frontend/node_modules/@glass/engine/old.js')))
  assert.equal(await passes('commit'), `${COMMIT}\n`)
  await passes('verify')
})

test('fetch is not a command: it is refused as unknown and touches nothing', async () => {
  const r = await run('fetch')
  assert.notEqual(r.code, 0, r.out)
  assert.match(r.err, /fetch|unknown|usage/i)
  assert.equal(readFileSync(join(root, 'frontend/node_modules/@glass/mikroview/old.js'), 'utf8'), 'published')
  assert.doesNotMatch(readFileSync(SCRIPT, 'utf8'), /\bfetch\b/)
})

test('install fails when a file holds another version than the manifest says', async () => {
  share({ skin: packed('@glass/mikroview', '0.2.0', { deps: { '@glass/engine': '0.3.0' } }) })
  await fails('install', /mikroview\.tgz holds @\w+\/mikroview 0\.2\.0/)
})

test('install fails on an engine the pack did not ask for, a dependency outside the lock, and a symlink', async () => {
  const cases = [
    [{ deps: { '@glass/engine': '0.2.0' } }, /the pack wants @\w+\/engine 0\.2\.0/],
    [{ deps: { '@glass/engine': '0.3.0', 'left-out': '1.0.0' } }, /depends on left-out/],
    [{ deps: { '@glass/engine': '0.3.0' }, link: true }, /link is not a plain file/],
  ]
  for (const [options, message] of cases) {
    share({ skin: packed('@glass/mikroview', '0.3.0', options) })
    await fails('install', message)
  }
})

test('install fails when npm ci left no pack to replace, or there is no manifest', async () => {
  rmSync(join(root, 'got/manifest.json'))
  await fails('install', /manifest\.json/)
  share()
  rmSync(join(root, 'frontend/node_modules/@glass/'), { recursive: true })
  await fails('install', /no installed @\w+\/mikroview/)
})

test('verify fails when the published pack is in place, or one installed file changed', async () => {
  await fails('verify', /is not the packed file's contents/)
  await passes('install')
  put('frontend/node_modules/@glass/mikroview/index.js', 'edited')
  await fails('verify', /@\w+\/mikroview is not the packed file's contents/)
})
