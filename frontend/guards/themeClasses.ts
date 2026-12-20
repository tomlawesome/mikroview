// SPDX-License-Identifier: AGPL-3.0-only
//
// #1765 (spec 1763 section 12, ruling 3d): the part of the class guard a theme pack's own tests use. It went into the
// pack folder in M3 and comes back here with the switch to the package; the guard's sweep of every theme
// (themeTreeProblems) is in guards/themeTree.ts.
//
// #1663 point 7: the class guard. A theme's stylesheet (src/themes/<id>/*.css)
// may name only classes some scene component has, and every rule sits under
// [data-theme="<id>"]. A made-up class would style nothing and never say so.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const IDENT = String.raw`-?[_a-zA-Z][\w-]*`

/** Every file under `dir` ending in `ext`, at any depth. */
export function walk(dir: string, ext: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, ext, out)
    else if (name.endsWith(ext)) out.push(p)
  }
  return out
}

/** The classes the scene components (src/components/*.svelte) use: in class
 * attributes, class: directives and their own style selectors. */
export function sceneClassNames(root: string): Set<string> {
  const names = new Set<string>()
  const add = (s: string) => {
    for (const m of s.matchAll(new RegExp(IDENT, 'g'))) names.add(m[0])
  }
  // #1765: the scene components alone. The parts a pack draws instead -- the rate strip, the Topography layers -- are in
  // the package now, with their own classes, and the pack checks its own stylesheets against them.
  for (const file of walk(join(root, 'src', 'components'), '.svelte')) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/\bclass\s*=\s*"([^"]*)"/g)) add(m[1].replace(/\{[^}]*\}/g, ' '))
    for (const m of src.matchAll(/\bclass\s*=\s*\{([^}]*)\}/g)) {
      for (const q of m[1].matchAll(/['"`]([^'"`]*)['"`]/g)) add(q[1])
    }
    for (const m of src.matchAll(/\bclass:(-?[_a-zA-Z][\w-]*)/g)) names.add(m[1])
    for (const m of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
      const css = m[1].replace(/\/\*[\s\S]*?\*\//g, '')
      for (const c of css.matchAll(new RegExp(String.raw`\.(${IDENT})`, 'g'))) names.add(c[1])
    }
  }
  return names
}

interface Rule {
  selector: string
}

// Style rules of a stylesheet, descending into @media/@supports/@layer.
function rulesOf(css: string): Rule[] {
  const out: Rule[] = []
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const head = css.slice(i, open).trim()
    // matching close brace
    let depth = 1
    let j = open + 1
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') depth--
      j++
    }
    const body = css.slice(open + 1, j - 1)
    if (head.startsWith('@')) {
      if (/^@(media|supports|layer|container)\b/.test(head)) out.push(...rulesOf(body))
    } else if (head) {
      out.push({ selector: head })
    }
    i = j
  }
  return out
}

/** One line per problem; empty when the stylesheet is clean. */
export function themeStyleProblems(id: string, css: string, classes: Set<string>): string[] {
  const problems: string[] = []
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  // #1711, #1765: an engine's own stylesheets scope on its root mark; everything in this tree is a theme, and scopes on
  // the app's data-theme. A pack's engine sheets are in the package, checked there.
  const scope = new RegExp(String.raw`^\[data-theme=["']${id.replace(/[^\w-]/g, '')}["']\]`)
  const scopeText = `[data-theme="${id}"]`
  for (const { selector } of rulesOf(clean)) {
    for (const part of selector.split(',').map((s) => s.trim())) {
      if (!scope.test(part)) {
        problems.push(`${id}: rule "${part}" is not under ${scopeText}`)
        continue
      }
      const bare = part.replace(/\[[^\]]*\]/g, '').replace(/(["'])[\s\S]*?\1/g, '')
      for (const m of bare.matchAll(new RegExp(String.raw`\.(${IDENT})`, 'g'))) {
        if (!classes.has(m[1])) problems.push(`${id}: no scene component has the class "${m[1]}" (in "${part}")`)
      }
    }
  }
  return problems
}
