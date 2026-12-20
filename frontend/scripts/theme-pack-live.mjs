// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (spec 1763 sections 4 and 11, rules 5 and 6): the installed theme packs' live legs. A pack carries
// `live/legs.json` ({ id, default, variants: { <name>: { label, suite } }, traits }) and its own scenarios
// (`live/live-*.mjs`) and set-up (`live/setup.mjs`). Packs are found through the optional dependencies whose
// package.json has `"mikroview": { "live": "live/" }`, and nowhere else: since #1765 no pack lives in this tree.
//
// As a module: packs(), find(id), resolveLeg(value). As a command, plain lines for the shell, no JSON:
//   ids               the installed packs' ids, one a line
//   resolve <leg>     the id; `pack` is the one installed pack; exit 2 naming MV_THEME_LEG otherwise
//   variants <id>     name<TAB>suite<TAB>label, the default first
//   scripts <id>      the pack's scenarios, absolute paths
//   setup <id>        the pack's live/setup.mjs, an absolute path

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** A pack's live folder, read: its legs.json with the folder it sits in. */
function readLive(dir) {
  const file = join(dir, 'legs.json')
  if (!existsSync(file)) return null
  const legs = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof legs.id !== 'string' || !legs.variants || !(legs.default in legs.variants)) {
    throw new Error(`${file}: needs an id, variants and a default that is one of them`)
  }
  return { ...legs, dir }
}

/** The live folders of the optional dependencies that declare one. */
function packageLiveDirs() {
  const pkg = JSON.parse(readFileSync(join(FRONTEND, 'package.json'), 'utf8'))
  const dirs = []
  for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
    const root = join(FRONTEND, 'node_modules', name)
    const file = join(root, 'package.json')
    if (!existsSync(file)) continue
    const live = JSON.parse(readFileSync(file, 'utf8')).mikroview?.live
    if (typeof live === 'string') dirs.push(resolve(root, live))
  }
  return dirs
}

/** Every installed pack's leg data, each id once (the first found wins). */
export function packs() {
  const seen = new Map()
  for (const dir of packageLiveDirs()) {
    const p = readLive(dir)
    if (p && !seen.has(p.id)) seen.set(p.id, p)
  }
  return [...seen.values()]
}

/** The pack with this id, or null. */
export function find(id) {
  return packs().find((p) => p.id === id) ?? null
}

/** MV_THEME_LEG's value as a pack: `pack` means the one installed pack. Throws, naming the variable, otherwise. */
export function resolveLeg(value) {
  const all = packs()
  const ids = all.map((p) => p.id)
  const have = ids.length ? `installed: ${ids.join(', ')}` : 'none is installed'
  if (value === 'pack') {
    if (all.length === 1) return all[0]
    throw new Error(`MV_THEME_LEG=pack needs exactly one installed theme pack (${have})`)
  }
  const p = all.find((x) => x.id === value)
  if (!p) throw new Error(`MV_THEME_LEG must be unset, 'pack' or an installed theme pack's id (${have}), got '${value}'`)
  return p
}

/** The variants, the default first: [name, { label, suite }]. */
export function variants(p) {
  const rest = Object.entries(p.variants).filter(([n]) => n !== p.default)
  return [[p.default, p.variants[p.default]], ...rest]
}

/** The pack's scenarios (live-*.mjs), absolute, in name order. */
export function scripts(p) {
  return readdirSync(p.dir)
    .filter((f) => /^live-.*\.mjs$/.test(f))
    .sort()
    .map((f) => join(p.dir, f))
}

/** The pack's set-up script, absolute. */
export const setupPath = (p) => join(p.dir, 'setup.mjs')

function main([cmd, arg]) {
  const one = () => {
    const p = find(arg)
    if (!p) {
      console.error(`theme-pack-live: no installed theme pack has the id '${arg}'`)
      process.exit(2)
    }
    return p
  }
  switch (cmd) {
    case 'ids':
      for (const p of packs()) console.log(p.id)
      return
    case 'resolve':
      try {
        console.log(resolveLeg(arg).id)
      } catch (e) {
        console.error(`theme-pack-live: ${e.message}`)
        process.exit(2)
      }
      return
    case 'variants':
      for (const [name, v] of variants(one())) console.log(`${name}\t${v.suite}\t${v.label}`)
      return
    case 'scripts':
      for (const f of scripts(one())) console.log(f)
      return
    case 'setup':
      console.log(setupPath(one()))
      return
    default:
      console.error('usage: theme-pack-live.mjs ids | resolve <leg> | variants <id> | scripts <id> | setup <id>')
      process.exit(2)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
