// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663 points 2 and 8: a theme's chunk stays out of the main bundle and out
// of the service worker's precache (it is cached on first use instead, see
// the runtimeCaching rule in vite.config.ts). A theme chunk is a
// dynamic-entry item of Vite's build manifest whose src is under
// src/themes/<id>/.

interface Item {
  file: string
  src?: string
  isEntry?: boolean
  isDynamicEntry?: boolean
  imports?: string[]
  css?: string[]
  assets?: string[]
}

const THEME_SRC = /^src\/themes\/[^/]+\//

/** One line per problem; empty when the build keeps its promise. */
export function themeChunkProblems(manifest: Record<string, Item>, precache: string[]): string[] {
  const problems: string[] = []
  const chunks = Object.entries(manifest).filter(([k, v]) => v.isDynamicEntry && THEME_SRC.test(v.src ?? k))
  const themeKeys = new Set(chunks.map(([k]) => k))

  // Static reachability from the entries: reaching a theme chunk puts it in the main bundle.
  const seen = new Set<string>()
  const visit = (key: string, from: string) => {
    if (themeKeys.has(key)) problems.push(`${from} imports the theme chunk ${key} statically`)
    if (seen.has(key)) return
    seen.add(key)
    for (const next of manifest[key]?.imports ?? []) visit(next, key)
  }
  for (const [key, item] of Object.entries(manifest)) if (item.isEntry) visit(key, key)

  const files = new Set<string>()
  for (const [, c] of chunks) for (const f of [c.file, ...(c.css ?? []), ...(c.assets ?? [])]) files.add(f)
  for (const url of precache) {
    const path = url.split('?')[0]
    if (files.has(path)) problems.push(`the precache holds ${path}, a theme chunk file`)
  }
  return problems
}
