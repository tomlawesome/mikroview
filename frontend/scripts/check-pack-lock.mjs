// SPDX-License-Identifier: AGPL-3.0-only
//
// #1761 (the theme pack's ADR-0002), #1764: fails when package-lock.json holds a `resolved` entry for a theme pack,
// one of package.json's optional dependencies. A pack's lock entry is a version and an integrity hash only: the
// address it was fetched from must not reach this publicly mirrored file. Relock with
// `omit-lockfile-registry-resolved=true` in npm's user configuration.
// Usage: node scripts/check-pack-lock.mjs [package-lock.json]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The theme packs: package.json's optional dependencies, and the packages they bring with them (#1765 -- since the
 * switch to the published pack the engine arrives under it, and its address must not reach this lock either).
 */
export const PACKS = (() => {
  const read = (f) => JSON.parse(readFileSync(join(import.meta.dirname, '..', f), 'utf8'))
  const direct = Object.keys(read('package.json').optionalDependencies ?? {})
  let under = []
  try {
    const lock = read('package-lock.json')
    under = direct.flatMap((name) => Object.keys(lock.packages?.[`node_modules/${name}`]?.dependencies ?? {}))
  } catch {
    // no lock to read: the direct dependencies are the whole list
  }
  return [...new Set([...direct, ...under])]
})()

/** The lock's entries for a pack that carry a `resolved` address, as "path -> address". */
export function packResolved(lock, packs = PACKS) {
  const isPack = (path) => packs.some((name) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
  return Object.entries(lock.packages ?? {})
    .filter(([path, entry]) => isPack(path) && entry && entry.resolved !== undefined)
    .map(([path, entry]) => `${path} -> ${entry.resolved}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] ?? fileURLToPath(new URL('../package-lock.json', import.meta.url))
  const bad = packResolved(JSON.parse(readFileSync(file, 'utf8')))
  if (bad.length) {
    console.error(`${file}: a resolved entry for a theme pack (${PACKS.join(', ')}):\n  ${bad.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`${file}: no resolved entry for a theme pack (${PACKS.join(', ')})`)
}
