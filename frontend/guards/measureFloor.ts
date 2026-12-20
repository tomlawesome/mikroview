// SPDX-License-Identifier: AGPL-3.0-only

// Pure functions behind the measure-floor guard (#1780): the scanner, the
// comparison with the baseline, and the baseline update. The sibling of
// tokenFloor.ts, and kept separate from it: the colour ratchet is at zero,
// this one reached its floor by a sweep that counted in the thousands, and
// one shared baseline would churn on every sweep commit. Both block.
//
// The central rule: an offence is a literal value for which a token exists.
// `padding: 8px` is one (--space-8 holds 8px); `padding: 84px` is not, since
// a guard demanding a token for it would be asking for one that should not
// exist. The values each category has a token for are read from the scales
// block of app.css, never restated here.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blank, closeParen, dropCalls, lineOf, stripComments, styleRegions, type FileKind } from './tokenFloor.js'

export type { FileKind }
export type Measures = { space: number; radius: number; stroke: number; text: number; tracking: number; motion: number }
export type MeasureBaseline = Record<string, Measures>
export type MeasureOffence = { line: number; what: keyof Measures; text: string }
export type MeasureScan = Measures & { lines: MeasureOffence[] }

const CATS: (keyof Measures)[] = ['space', 'radius', 'stroke', 'text', 'tracking', 'motion']

// Canonical form of a length or time: unit and number, durations in ms.
function canon(raw: string): string | null {
  const m = /^(\d*\.?\d+)(px|em|ms|s|%)$/i.exec(raw)
  if (!m) return null
  const n = parseFloat(m[1])
  const unit = m[2].toLowerCase()
  if (unit === 's') return `${Math.round(n * 1000 * 1e6) / 1e6}ms`
  return `${n}${unit}`
}

// The values each category has a token for, read from app.css.
function loadTokens(): Record<keyof Measures, Set<string>> {
  const app = readFileSync(join(import.meta.dirname, '..', 'src', 'app.css'), 'utf8')
  const from = app.indexOf('The scales')
  if (from === -1) throw new Error('measureFloor: no "The scales" block in app.css')
  const end = app.indexOf('\n}', from)
  const scales = app.slice(from, end === -1 ? undefined : end)
  const out = Object.fromEntries(CATS.map((c) => [c, new Set<string>()])) as Record<keyof Measures, Set<string>>
  const re = /^\s*--(space|radius|stroke|text|tracking|motion)-[\w-]+:\s*([^;\s]+)\s*;/gm
  for (let m = re.exec(scales); m; m = re.exec(scales)) {
    const v = canon(m[2])
    if (v) out[m[1] as keyof Measures].add(v)
  }
  return out
}

let tokens: Record<keyof Measures, Set<string>> | undefined

// The fluid functions, plus the easing functions, whose arguments are
// comma-separated and so must go before a value is split on commas.
const EASING_OR_FLUID = /var|env|clamp|calc|min|max|cubic-bezier|steps|linear/

const SIDES = '(-(top|right|bottom|left|block|inline)(-(start|end))?)?'
const SPACE_PROP = new RegExp(`^((margin|padding)${SIDES}|gap|row-gap|column-gap)$`)
const RADIUS_PROP = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/
const STROKE_LONGHAND = new RegExp(`^(border${SIDES}-width|outline-width)$`)
const STROKE_SHORTHAND = new RegExp(`^(border${SIDES}|outline)$`)

// Remove @keyframes bodies (newlines kept): their values are one animation's
// own character. A declaration after one is untouched.
function dropKeyframes(s: string): string {
  const re = /@(?:-[a-z]+-)?keyframes\b[^{;]*\{/gi
  let out = ''
  let i = 0
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index < i) continue
    let depth = 1
    let j = m.index + m[0].length
    for (; j < s.length && depth > 0; j++) {
      if (s[j] === '{') depth++
      else if (s[j] === '}') depth--
    }
    out += s.slice(i, m.index) + blank(s.slice(m.index, j))
    i = j
    re.lastIndex = j
  }
  return out + s.slice(i)
}

export function scanMeasures(text: string, kind: FileKind): MeasureScan {
  tokens ??= loadTokens()
  const held = tokens
  const src = dropKeyframes(styleRegions(stripComments(text, kind), kind))
  const counts: Measures = { space: 0, radius: 0, stroke: 0, text: 0, tracking: 0, motion: 0 }
  const lines: MeasureOffence[] = []
  const srcLines = src.split('\n')
  const count = (cat: keyof Measures, words: string[], index: number) => {
    for (const w of words) {
      const v = canon(w)
      if (v && held[cat].has(v)) {
        counts[cat]++
        const line = lineOf(src, index)
        lines.push({ line, what: cat, text: srcLines[line - 1].trim() })
      }
    }
  }
  const words = (s: string) => s.replace(/!important/gi, ' ').split(/\s+/).filter(Boolean)

  // Case-insensitive because CSS property names are: `PADDING: 8px` is the
  // same declaration, and prop is lowercased below. No uppercase property is
  // in the tree today, so this is the floor not being able to rot that way.
  const declRe = /(?<![\w.#:-])([a-z-][a-z0-9-]*)\s*:\s*([^;}"{]*)/gi
  for (let m = declRe.exec(src); m; m = declRe.exec(src)) {
    const prop = m[1].toLowerCase()
    // Fluid relationships and tokens already used are not literals.
    const value = dropCalls(m[2], /var|env|clamp|calc|min|max/)
    if (SPACE_PROP.test(prop)) count('space', words(value), m.index)
    else if (RADIUS_PROP.test(prop)) count('radius', words(value), m.index)
    else if (STROKE_LONGHAND.test(prop) || STROKE_SHORTHAND.test(prop)) count('stroke', words(value), m.index)
    else if (prop === 'font-size') count('text', words(value), m.index)
    else if (prop === 'font') {
      // The shorthand carries a size too, and it is the FIRST length in the
      // value: `font: 700 10px/1.2 var(--font-mono)`. Anything after the slash
      // is a line-height, which is not a type size and is out of scope.
      //
      // Marked before var() is stripped, for the same reason as the durations
      // below: with a tokenised size, `font: var(--text-100)/14px ...` would
      // otherwise offer the line-height as the first surviving length.
      const marked = m[2].replace(/var\(\s*--text-[^)]*\)/gi, ' \u0000 ')
      const first = words(dropCalls(marked, /var|env|clamp|calc|min|max/).replace(/\//g, ' / '))
        .find((w) => w === '\u0000' || /^[\d.]+(px|rem|em)$/i.test(w) || w === '/')
      if (first && first !== '\u0000' && first !== '/') count('text', [first], m.index)
    }
    else if (prop === 'letter-spacing') count('tracking', words(value), m.index)
    else if (prop === 'transition-duration' || prop === 'animation-duration') {
      count('motion', words(value.replace(/,/g, ' ')), m.index)
    } else if (prop === 'transition' || prop === 'animation') {
      // Per comma item, the first time value is the duration; a second is a delay.
      //
      // The duration slot can already be filled by a token, and `value` has had
      // every var() stripped above, so the position has to be worked out before
      // that happens. `animation: fade var(--motion-220) var(--ease-out) 120ms`
      // is a tokenised duration followed by a 120ms DELAY; reading the first
      // surviving literal as the duration counted that delay as an offence.
      //
      // The easing functions go with the fluid ones, because their arguments
      // are comma-separated too: `cubic-bezier(0.4, 0, 0.2, 1)` would split
      // this value into four items, and a delay stranded in the last one
      // would read as that item's duration. An easing keyword is left alone;
      // only the call form is dropped, so `150ms linear` still counts.
      const marked = m[2].replace(/var\(\s*--motion-[^)]*\)/gi, ' \u0000 ')
      for (const item of dropCalls(marked, EASING_OR_FLUID).split(',')) {
        const first = words(item).find((w) => w === '\u0000' || /^[\d.]+m?s$/i.test(w))
        if (first && first !== '\u0000') count('motion', [first], m.index)
      }
    }
  }
  lines.sort((a, b) => a.line - b.line)
  return { ...counts, lines }
}

const total = (c: Measures) => CATS.reduce((n, k) => n + c[k], 0)
const zero = (): Measures => ({ space: 0, radius: 0, stroke: 0, text: 0, tracking: 0, motion: 0 })
const raised = (a: Measures, b: Measures) => CATS.some((k) => a[k] > b[k])
const fell = (a: Measures, b: Measures) => CATS.some((k) => a[k] < b[k])
const show = (c: Measures) => CATS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${k}`).join(', ') || '0'
const UPDATE = 'npm run measure-floor:update'

// Findings of the actual counts against the baseline, sorted by path. Never
// throws: a finding is returned, and the caller decides what it costs. The
// walker in the test file fails the build on any.
export function compareMeasures(baseline: MeasureBaseline, actual: MeasureBaseline): string[] {
  const out: [string, string][] = []
  for (const path of new Set([...Object.keys(actual), ...Object.keys(baseline)])) {
    const a = actual[path] ?? zero()
    const b = baseline[path]
    if (!b) {
      if (total(a) > 0) {
        out.push([path, `${path}: not on the baseline but holds ${show(a)} measurement literal(s) that a token in app.css covers; use the token`])
      }
    } else if (raised(a, b)) {
      out.push([path, `${path}: count rose from ${show(b)} to ${show(a)}; use a token instead`])
    } else if (fell(a, b)) {
      out.push([
        path,
        total(a) === 0
          ? `${path}: now has no measurement literals but is still on the baseline; run \`${UPDATE}\``
          : `${path}: count fell from ${show(b)} to ${show(a)} but the baseline was not updated; run \`${UPDATE}\``,
      ])
    }
  }
  return out.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map(([, msg]) => msg)
}

// New baseline from the old one and the tree. Lowers counts and drops files
// that reach zero; refuses to add a file or raise a count.
export function updateMeasureBaseline(
  old: MeasureBaseline,
  actual: MeasureBaseline,
): { baseline: MeasureBaseline; refusals: string[] } {
  const refusals: string[] = []
  const baseline: MeasureBaseline = {}
  for (const path of Object.keys(actual).sort()) {
    const a = actual[path]
    if (total(a) === 0) continue
    const b = old[path]
    if (!b) {
      refusals.push(`${path}: refusing to add a file to the baseline (${show(a)})`)
    } else if (raised(a, b)) {
      refusals.push(`${path}: refusing to raise a count from ${show(b)} to ${show(a)}`)
    } else {
      baseline[path] = { ...a }
    }
  }
  return { baseline: refusals.length ? old : baseline, refusals }
}
