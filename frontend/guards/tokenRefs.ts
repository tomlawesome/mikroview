// SPDX-License-Identifier: AGPL-3.0-only

// Pure functions behind the token-reference guard (#1781). A var() naming a
// token nothing declares, with no fallback, makes the browser drop the whole
// declaration, and no build, type check or unit test sees it. No file access
// here; tokenRefs.test.ts does the walking.
//
// It proves a name is declared somewhere, not that it is in scope where it
// is read.

import { closeParen, stripComments, styleRegions, type FileKind } from './tokenFloor.js'

// `prefix`: the name is finished by interpolation (`var(--ink-${x})`,
// `var(--ink-{x})`), and `name` is the fixed part before it.
export type TokenRef = { name: string; line: number; fallback: boolean; prefix: boolean }
export type SourceFile = { path: string; text: string; kind: FileKind }

export function collect(text: string, kind: FileKind): { declared: Set<string>; references: TokenRef[] } {
  const src = stripComments(text, kind)

  const declared = new Set<string>()
  const declare = (from: string, re: RegExp) => {
    for (const m of from.matchAll(re)) declared.add(m[1])
  }
  declare(styleRegions(src, kind), /(?<![\w-])(--[\w-]+)\s*:/g)
  if (kind === 'svelte') declare(src, /(?<![\w-])style:(--[\w-]+)/g)
  if (kind !== 'css') declare(src, /\.setProperty\(\s*["'`](--[\w-]+)["'`]/g)

  const references: TokenRef[] = []
  // Lines are counted on from the last match: starting again from the top for
  // each one took over 20 s in CI on the largest components.
  let line = 1
  let at = 0
  for (const m of src.matchAll(/(?<![\w-])var\(\s*(--[\w-]*)/g)) {
    const end = m.index + m[0].length
    for (; at < m.index; at++) if (src.charCodeAt(at) === 10) line++
    references.push({
      name: m[1],
      line,
      fallback: hasComma(src.slice(end, closeParen(src, end))),
      prefix: /^\$?\{/.test(src.slice(end, end + 2)),
    })
  }
  return { declared, references }
}

// Is there a comma outside every bracket? One inside an interpolated name
// (`var(--ink-${pick(a, b)})`) does not start a fallback.
function hasComma(s: string): boolean {
  let depth = 0
  for (const c of s) {
    if ('({['.includes(c)) depth++
    else if (')}]'.includes(c)) depth--
    else if (c === ',' && depth === 0) return true
  }
  return false
}

// One message per reference that has no fallback and names nothing declared
// in any of the files.
export function unresolved(files: SourceFile[]): string[] {
  const read = files.map((f) => ({ path: f.path, ...collect(f.text, f.kind) }))
  const declared = new Set(read.flatMap((f) => [...f.declared]))
  const known = (r: TokenRef) =>
    r.fallback || (r.prefix ? [...declared].some((d) => d.startsWith(r.name)) : declared.has(r.name))
  return read.flatMap((f) =>
    f.references
      .filter((r) => !known(r))
      .map((r) =>
        r.prefix
          ? `${f.path}:${r.line}: no declared token starts with ${r.name}`
          : `${f.path}:${r.line}: ${r.name} is not declared anywhere`,
      ),
  )
}
