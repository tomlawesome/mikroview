// SPDX-License-Identifier: AGPL-3.0-only
//
// #1761, #1764, #1765: the theme packs this build has (contract section 1, section 7 rule 2). A pack is optional
// (ai/glass ADR-0002 and its amendments; owner answer Q2a): a build from the public source has none and runs with the
// built-in themes only. The pack's Vite door is imported with a guarded dynamic import, shared by vite.config.ts and
// vitest.config.ts; its plug-in answers `virtual:theme-packs` with `packs = [pack]`. Since M4 that door is the
// published skin's (@glass/mikroview/vite), never a folder of this tree. The pack counts as missing only when the
// import fails with "module not found" and no @glass/mikroview folder is reachable from here (Node's lookup: each
// node_modules up the tree). Any other error, or a "not found" while the folder is there (a broken install: no dist, a
// nested import missing), is thrown again, so a broken install never passes for a missing one. Missing, a stand-in
// answers `virtual:theme-packs` with `packs = []`, the service-worker values are an empty list and a pattern that
// matches nothing, and GLASS_REQUIRED (any non-empty value) fails the build instead.
//
// MV_PACK_SOURCE (spec 1763 section 12 ruling 5a) points at a checkout of the skin's own source, copied in by
// scripts/skin-app-tests.sh: the door is then that folder's vite.ts, so a run has one copy of the pack rather than the
// source and the installed package side by side. Only that script sets it.
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Plugin } from 'vite'

type PackVite = {
  default: () => Plugin | Plugin[]
  precacheIgnore: string[]
  cacheOnUse: RegExp
}

const PACKAGE = '@glass/mikroview'

/** The @glass/mikroview folder reachable from this file, as Node looks for a package, or null. */
function packageFolder(): string | null {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const folder = join(dir, 'node_modules', ...PACKAGE.split('/'))
    if (existsSync(join(folder, 'package.json'))) return folder
    if (dirname(dir) === dir) return null
  }
}

// The pack's door, as a specifier held in a variable: a literal would be bundled into the config with its own imports
// hoisted out of this guard (Vite bundles its config file), so the package's absence would fail the config before the
// catch. A source checkout, where one is given, wins: it is the same pack, unpacked.
const SOURCE = process.env.MV_PACK_SOURCE
const DOOR = SOURCE ? pathToFileURL(resolve(SOURCE, 'vite.ts')).href : `${PACKAGE}/vite`

let found = true
export const packVite: PackVite = await import(/* @vite-ignore */ DOOR).catch((e: { code?: string }) => {
  // Node's code, or the CommonJS one where a tool loads this file through require (knip does)
  if (e.code !== 'ERR_MODULE_NOT_FOUND' && e.code !== 'MODULE_NOT_FOUND') throw e
  if (SOURCE || packageFolder()) throw e
  if (process.env.GLASS_REQUIRED) throw new Error(`GLASS_REQUIRED is set but ${PACKAGE} is not installed`)
  found = false
  return {
    default: (): Plugin => ({
      name: 'theme-packs-absent',
      resolveId: (id: string) => (id === 'virtual:theme-packs' ? '\0' + id : undefined),
      load: (id: string) => (id === '\0virtual:theme-packs' ? 'export const packs = [];\n' : undefined),
    }),
    precacheIgnore: [],
    cacheOnUse: /(?!)/,
  }
})

/**
 * #1782: the folder whose stylesheets the token gate (themeTokens.ts) reads: the MV_PACK_SOURCE folder when that is set,
 * else the package folder the lookup above found, else null (no pack).
 */
export const packDir: string | null = SOURCE ? resolve(SOURCE) : packageFolder()

/** Whether the pack resolved here (the same answer `virtual:theme-packs` gives the app: a list of one, or none). */
export const packsAvailable: boolean = found

/**
 * The service worker's cache-on-first-use rule: a theme's files (assets/theme-*) and the pack's (its plug-in's
 * cacheOnUse). Workbox matches a RegExp against the whole address (url.href), so each branch is anchored at the
 * start of the path, after the origin: /x/assets/theme-y is not a theme file.
 */
export const themeFilesRule = new RegExp(`^https?://[^/]+(?:/assets/theme-[^/]+$|${packVite.cacheOnUse.source})`)
