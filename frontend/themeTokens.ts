// SPDX-License-Identifier: AGPL-3.0-only
//
// #1782: Atlas stops being the floor. A theme no longer inherits tokens from `:root`, so every theme declares the whole
// set itself. The set is not written down anywhere: it is the custom properties of the one rule in app.css that is a
// base rule for `atlas`, read from the file each time. This file reads app.css and a theme's stylesheets and checks the
// second against the first (the rule is theme-pack contract section 1, "Tokens"; the exact reading is section 4 of the
// #1782 specification). `packTokenGate` runs that check at the start of every vite build and dev start, and fails it:
// a page with undeclared tokens renders without anything else noticing.
//
// Imports only node modules and a type from vite, so the config can load it before anything is built.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

export interface Sheet {
  path: string
  text: string
}
export interface TokenFailure {
  /** The id; '' when the pack names none. */
  theme: string
  /** '' for no-block. */
  token: string
  kind: 'no-block' | 'missing' | 'empty' | 'dangling'
  message: string
}

interface Rule {
  selectors: string[]
  decls: Array<{ name: string; value: string }>
}

const ID = /^[a-z][a-z0-9-]{0,31}$/
const BASE = /^(?:html|:root)?\[\s*data-theme\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))\s*\]$/
const NO_VALUE = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer'])
const LIST_LIMIT = 20

/** The index just past the string that opens at `i` (a quote). */
function skipString(s: string, i: number): number {
  const q = s[i]
  let j = i + 1
  while (j < s.length && s[j] !== q) j += s[j] === '\\' ? 2 : 1
  return j + 1
}

/** The index just past the block whose `{` is at `i`. */
function skipBlock(s: string, i: number): number {
  let depth = 0
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (c === '"' || c === "'") j = skipString(s, j) - 1
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return j + 1
  }
  return s.length
}

/** Split on `sep` where the nesting of () and [] is zero and outside strings. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"' || c === "'") i = skipString(s, i) - 1
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === sep && depth === 0) {
      out.push(s.slice(from, i))
      from = i + 1
    }
  }
  out.push(s.slice(from))
  return out
}

/** The declarations of a rule's body: nested blocks are dropped, each ends the statement it closes. */
function declarations(body: string): Rule['decls'] {
  let flat = ''
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '"' || c === "'") {
      const end = skipString(body, i)
      flat += body.slice(i, end)
      i = end - 1
    } else if (c === '{') {
      i = skipBlock(body, i) - 1
      flat += ';'
    } else flat += c
  }
  const decls: Rule['decls'] = []
  for (const part of splitTop(flat, ';')) {
    const at = part.indexOf(':')
    if (at < 0) continue
    const name = part.slice(0, at).trim()
    if (!name.startsWith('--')) continue
    decls.push({ name, value: part.slice(at + 1).replace(/!important\s*$/i, '').trim() })
  }
  return decls
}

/** The style rules at brace depth 0, comments removed; at-rules (with or without a block) are skipped. */
function topLevelRules(css: string): Rule[] {
  const s = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: Rule[] = []
  let from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"' || c === "'") i = skipString(s, i) - 1
    else if (c === ';') from = i + 1
    else if (c === '{') {
      const prelude = s.slice(from, i).trim()
      const end = skipBlock(s, i)
      if (!prelude.startsWith('@')) {
        rules.push({
          selectors: splitTop(prelude, ',').map((x) => x.trim().replace(/\s+/g, ' ')),
          decls: declarations(s.slice(i + 1, end - 1)),
        })
      }
      i = end - 1
      from = end
    }
  }
  return rules
}

/** The id a selector is the base selector for, or null. */
function baseId(selector: string): string | null {
  const m = BASE.exec(selector)
  return m ? (m[1] ?? m[2] ?? m[3]) : null
}

const isBaseFor = (rule: Rule, id: string) => rule.selectors.some((s) => baseId(s) === id)

/** The custom properties of the one rule that is a base rule for atlas, in source order, each once. */
export function requiredTokens(appCss: string): string[] {
  const found = topLevelRules(appCss).filter((r) => isBaseFor(r, 'atlas'))
  if (found.length !== 1) throw new Error(`app.css must hold exactly one [data-theme="atlas"] base rule, found ${found.length}`)
  const names = [...new Set(found[0].decls.map((d) => d.name))]
  if (names.length === 0) throw new Error('the [data-theme="atlas"] rule in app.css declares no custom property')
  return names
}

/** The custom properties of the top-level rules whose selector list is exactly :root (the scales), in source order. */
export function floorTokens(appCss: string): string[] {
  const names = topLevelRules(appCss)
    .filter((r) => r.selectors.length === 1 && r.selectors[0] === ':root')
    .flatMap((r) => r.decls.map((d) => d.name))
  return [...new Set(names)]
}

/** The ids that are id-shaped and have a base rule in the sheets, sorted, each once. */
export function themeIds(sheets: Sheet[]): string[] {
  const ids = new Set<string>()
  for (const sheet of sheets) {
    for (const rule of topLevelRules(sheet.text)) {
      for (const sel of rule.selectors) {
        const id = baseId(sel)
        if (id !== null && ID.test(id)) ids.add(id)
      }
    }
  }
  return [...ids].sort()
}

/** The names a value points at with a var() that has no fallback, in order of appearance, each once. */
function bareReferences(value: string): string[] {
  const out: string[] = []
  const open = /var\(\s*(--[^\s,)]*)/g
  for (let m = open.exec(value); m; m = open.exec(value)) {
    let depth = 1
    let fallback = false
    for (let i = open.lastIndex; i < value.length && depth > 0; i++) {
      const c = value[i]
      if (c === '(') depth++
      else if (c === ')') depth--
      else if (c === ',' && depth === 1) {
        fallback = true
        break
      }
    }
    if (!fallback && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** Section 4 of the specification: what is wrong with theme `id`'s block in these sheets, if anything. */
export function checkTheme(required: string[], floor: string[], sheets: Sheet[], id: string): TokenFailure[] {
  const base = new Map<string, string>()
  let any = false
  for (const sheet of sheets) {
    for (const rule of topLevelRules(sheet.text)) {
      if (!isBaseFor(rule, id)) continue
      any = true
      for (const d of rule.decls) base.set(d.name, d.value)
    }
  }
  if (!any) return [{ theme: id, token: '', kind: 'no-block', message: `theme "${id}": no [data-theme="${id}"] block` }]
  const out: TokenFailure[] = []
  const fail = (token: string, kind: TokenFailure['kind'], what: string) =>
    out.push({ theme: id, token, kind, message: `theme "${id}": ${token} ${what}` })
  for (const token of required) {
    const value = base.get(token)
    if (value === undefined) fail(token, 'missing', 'is not declared')
    else if (value === '' || NO_VALUE.has(value.toLowerCase())) fail(token, 'empty', 'has no value')
    else {
      for (const n of bareReferences(value)) {
        if (!base.has(n) && !floor.includes(n)) fail(token, 'dangling', `points at ${n}, which the block does not declare`)
      }
    }
  }
  return out
}

/** Every *.css under `dir`, text included, sorted by its path relative to `dir`. Throws when `dir` does not exist. */
export function readSheets(dir: string): Sheet[] {
  const sheets: Sheet[] = []
  const walk = (abs: string, rel: string) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name)
      const here = rel ? `${rel}/${entry.name}` : entry.name
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(path, { throwIfNoEntry: false })?.isDirectory())
      if (isDir) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(path, here)
      } else if (entry.name.endsWith('.css') && entry.name !== '.css') {
        sheets.push({ path: here, text: readFileSync(path, 'utf8') })
      }
    }
  }
  walk(dir, '')
  return sheets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** Every theme a pack's sheets name, each checked against the rule in app.css. */
export function checkPack(appCss: string, sheets: Sheet[]): TokenFailure[] {
  const ids = themeIds(sheets)
  if (ids.length === 0) {
    return [{ theme: '', token: '', kind: 'no-block', message: 'the pack\'s stylesheets hold no [data-theme="<id>"] block' }]
  }
  const required = requiredTokens(appCss)
  const floor = floorTokens(appCss)
  return ids.flatMap((id) => checkTheme(required, floor, sheets, id))
}

/** A plug-in that stops a build (or a dev start) when the pack at `packDir` does not meet the rule. Null: no pack. */
export function packTokenGate(o: { appCss: string; packDir: string | null }): Plugin {
  return {
    name: 'theme-token-gate',
    buildStart() {
      if (o.packDir === null) return
      const failures = checkPack(readFileSync(o.appCss, 'utf8'), readSheets(o.packDir))
      if (failures.length === 0) return
      const lines = [
        `theme pack at ${o.packDir} does not meet the token rule (theme-pack contract, section 1, Tokens):`,
        ...failures.slice(0, LIST_LIMIT).map((f) => f.message),
      ]
      if (failures.length > LIST_LIMIT) lines.push(`and ${failures.length - LIST_LIMIT} more`)
      throw new Error(lines.join('\n'))
    },
  }
}
