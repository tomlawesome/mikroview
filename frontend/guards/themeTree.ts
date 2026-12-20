// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663 point 7: the class guard's sweep. Every theme's stylesheet (src/themes/<id>/*.css) against the scene
// components, with the helpers of ./themeClasses.ts (#1765: back here with the switch to the published pack; a pack's
// own stylesheets are checked in its package).

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sceneClassNames, themeStyleProblems, walk } from './themeClasses.ts'

/** Every src/themes/<id>/*.css against the scene components. */
export function themeTreeProblems(root: string): string[] {
  const dir = join(root, 'src', 'themes')
  if (!existsSync(dir)) return []
  const classes = sceneClassNames(root)
  const problems: string[] = []
  for (const id of readdirSync(dir)) {
    if (!statSync(join(dir, id)).isDirectory()) continue
    for (const file of walk(join(dir, id), '.css')) {
      for (const p of themeStyleProblems(id, readFileSync(file, 'utf8'), classes)) problems.push(`${file}: ${p}`)
    }
  }
  return problems
}
