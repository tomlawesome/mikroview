// SPDX-License-Identifier: AGPL-3.0-only
//
// ai/glass#23: puts a theme pack that is not released yet over the locked one, for scripts/pack-check.sh. Run from
// the repository root.
//
//   node scripts/pack-override.mjs install <dir>   replace the two installed packages under frontend/node_modules
//   node scripts/pack-override.mjs verify <dir>    fail unless what is installed is exactly those files' contents
//   node scripts/pack-override.mjs commit <dir>    print the pack's source commit
//
// <dir> holds engine.tgz, mikroview.tgz and manifest.json, as the pack's pipeline wrote them. Everything read is
// checked against a fixed pattern and nothing goes through a shell. Every fault exits 1: a run must never fall back to
// the published pack.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const ENGINE = '@glass/engine'
const SKIN = '@glass/mikroview'
const FILES = { 'engine.tgz': ENGINE, 'mikroview.tgz': SKIN }
const MODULES = 'frontend/node_modules'

const must = (ok, message) => {
  if (!ok) throw new Error(message)
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** The manifest in <dir>, every field checked, with the two files' hashes confirmed. */
function manifest(dir) {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  must(typeof m.commit === 'string' && /^[0-9a-f]{40}$/.test(m.commit), 'the manifest names no commit')
  must(Array.isArray(m.packages) && m.packages.length === 2, 'the manifest does not name two packages')
  for (const [file, name] of Object.entries(FILES)) {
    const p = m.packages.find((x) => x?.file === file)
    must(p && p.name === name, `the manifest does not give ${file} as ${name}`)
    must(typeof p.version === 'string' && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(p.version), `${file}: malformed version`)
    must(sha256(readFileSync(join(dir, file))) === p.sha256, `${file} is not the file the manifest describes (SHA-256)`)
  }
  return m
}

/** Unpacks <dir>/<file> beside the installed packages and hands its folder to `use`; the scratch folder always goes. */
function unpacked(dir, file, use) {
  const scratch = mkdtempSync(join(MODULES, '.pack-override-'))
  try {
    execFileSync('tar', ['-xzf', join(dir, file), '-C', scratch])
    return use(join(scratch, 'package'))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** Every file under a folder as "path hash", sorted. A packed npm package holds plain files and folders only. */
function listing(root, under = '') {
  const lines = []
  for (const name of readdirSync(join(root, under)).sort()) {
    const path = join(under, name)
    const stat = lstatSync(join(root, path))
    if (stat.isDirectory()) lines.push(...listing(root, path))
    else {
      must(stat.isFile(), `${path} is not a plain file`)
      lines.push(`${path} ${sha256(readFileSync(join(root, path)))}`)
    }
  }
  return lines
}

const readPkg = (folder) => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))

function install(dir) {
  const m = manifest(dir)
  must(existsSync(join(MODULES, SKIN, 'package.json')), `no installed ${SKIN} to replace: run npm ci in frontend/ first`)
  for (const { file, name, version } of m.packages) {
    unpacked(dir, file, (folder) => {
      const pkg = readPkg(folder)
      must(pkg.name === name && pkg.version === version, `${file} holds ${pkg.name} ${pkg.version}, not ${name} ${version}`)
      listing(folder) // refuses anything but plain files, before any of it is put in place
      const target = join(MODULES, name)
      const was = existsSync(target) ? readPkg(target).version : 'nothing'
      rmSync(target, { recursive: true, force: true })
      renameSync(folder, target)
      console.log(`${name}: ${was} from the lock, replaced by the packed ${version}`)
    })
  }
  // Only the two files are replaced, so whatever else the pack needs has to be in this tree's lock already.
  for (const [dep, wants] of Object.entries(readPkg(join(MODULES, SKIN)).dependencies ?? {})) {
    must(existsSync(join(MODULES, dep, 'package.json')), `the pack depends on ${dep}, which this tree's lock does not install`)
    if (dep === ENGINE) must(readPkg(join(MODULES, dep)).version === wants, `the pack wants ${ENGINE} ${wants}`)
  }
}

function verify(dir) {
  const m = manifest(dir)
  for (const { file, name } of m.packages) {
    const target = join(MODULES, name)
    must(existsSync(target), `${name} is not installed`)
    const same = unpacked(dir, file, (folder) => listing(folder).join('\n')) === listing(target).join('\n')
    must(same, `the installed ${name} is not the packed file's contents`)
    must(!existsSync(join(MODULES, SKIN, 'node_modules', name)), `a second ${name} sits under ${SKIN}`)
  }
  console.log('Theme pack under test, checked file by file against the packed files:')
  for (const { name } of m.packages) console.log(`  ${name} ${readPkg(join(MODULES, name)).version}`)
  console.log(`  source commit ${m.commit}`)
}

function main([cmd, dir]) {
  must(dir, 'usage: pack-override.mjs install|verify|commit <dir>')
  switch (cmd) {
    case 'install':
      install(dir)
      verify(dir)
      return
    case 'verify':
      verify(dir)
      return
    case 'commit':
      console.log(manifest(dir).commit)
      return
    default:
      throw new Error(`no such command: ${cmd}`)
  }
}

try {
  main(process.argv.slice(2))
} catch (e) {
  console.error(`pack-override: ${e.message}`)
  process.exit(1)
}
