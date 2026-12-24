// SPDX-License-Identifier: AGPL-3.0-only

// Pure functions behind the token-floor guard (#1661): the scanner, the
// comparison with the baseline, and the baseline update. No file access
// here; tokenFloor.test.ts does the walking. The pattern is a ratchet over
// a baseline file (as ESLint's bulk suppressions and Betterer do): the
// counts may only go down.

export type FileKind = 'svelte' | 'ts' | 'css'
export type Counts = { colour: number; font: number }
export type Baseline = Record<string, Counts>
export type Offence = { line: number; what: 'colour' | 'font'; text: string }
export type ScanResult = Counts & { lines: Offence[] }

// CSS named colours, minus transparent and currentcolor (not literals).
const NAMED = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
    'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
    'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
    'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
    'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise ' +
    'mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab ' +
    'orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
    'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown ' +
    'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan ' +
    'teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
)

// Properties whose value may hold a colour.
const COLOUR_PROP =
  /^(--[a-z0-9-]+|color|background|background-color|background-image|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|fill|stroke|stop-color|flood-color|lighting-color|caret-color|accent-color|text-decoration(-color)?|column-rule(-color)?|box-shadow|text-shadow)$/
const SVG_PAINT_ATTR = /(?<![\w:-])(fill|stroke|stop-color|flood-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const COLOUR_FN = /(?<![\w-])(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(|(?<![\w-])color\(\s*(?=(?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65)\b)/g

export const blank = (s: string) => s.replace(/[^\n]/g, ' ')

// Comments become spaces (newlines kept so line numbers hold).
export function stripComments(text: string, kind: FileKind): string {
  let out = text.replace(/\/\*[\s\S]*?\*\//g, blank)
  if (kind !== 'css') {
    out = out.replace(/<!--[\s\S]*?-->/g, blank)
    out = out.replace(/(^|[\s;{}(,])\/\/.*$/gm, (m, p: string) => p + blank(m.slice(p.length)))
  }
  return out
}

// Index of the paren closing the one opened just before `from`.
export function closeParen(s: string, from: number): number {
  let depth = 1
  for (let i = from; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')' && --depth === 0) return i
  }
  return s.length
}

// Remove every balanced `name(...)` call whose name is in `names`.
export function dropCalls(s: string, names: RegExp): string {
  let out = ''
  let i = 0
  const re = new RegExp(`(?<![\\w-])(?:${names.source})\\(`, 'g')
  for (let m = re.exec(s); m; m = re.exec(s)) {
    out += s.slice(i, m.index) + ' '
    i = closeParen(s, m.index + m[0].length) + 1
    re.lastIndex = i
  }
  return out + s.slice(i)
}

// Svelte: keep only the text where CSS declarations live (<style> blocks
// and style="" attributes); everything else is blanked.
export function styleRegions(text: string, kind: FileKind): string {
  if (kind === 'css') return text
  if (kind === 'ts') return ''
  const keep = new Array<boolean>(text.length).fill(false)
  const mark = (re: RegExp, group: number) => {
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index + m[0].indexOf(m[group])
      for (let k = start; k < start + m[group].length; k++) keep[k] = true
    }
  }
  mark(/<style\b[^>]*>([\s\S]*?)<\/style>/g, 1)
  mark(/\bstyle\s*=\s*"([^"]*)"/g, 1)
  mark(/\bstyle\s*=\s*'([^']*)'/g, 1)
  return text.replace(/[^\n]/g, (c, i: number) => (keep[i] ? c : ' '))
}

export function lineOf(text: string, index: number): number {
  let n = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

const WORDS = /[a-z][a-z-]*/gi

function namedColourIn(value: string): number {
  const v = dropCalls(value, /var|url|env|attr/)
  let n = 0
  for (const w of v.match(WORDS) ?? []) if (NAMED.has(w.toLowerCase())) n++
  return n
}

const FONT_KEYWORDS = new Set(
  'inherit initial unset revert normal italic oblique bold bolder lighter small-caps xx-small x-small small medium large x-large xx-large xxx-large larger smaller ultra-condensed extra-condensed condensed semi-condensed semi-expanded expanded extra-expanded ultra-expanded'.split(
    ' ',
  ),
)

// Does a font value (family list or shorthand) name a family?
function namesFamily(value: string, shorthand: boolean): boolean {
  let v = dropCalls(value, /var|env/)
  v = v.replace(/\$\{[^}]*\}(px|em|rem|pt)?/g, ' ').replace(/!important/gi, ' ')
  if (shorthand) {
    v = v.replace(/\d*\.?\d+(px|em|rem|%|pt|ex|ch|vw|vh|vmin|vmax|cqw|cqi)?(\s*\/\s*\d*\.?\d+(px|em|rem|%|pt)?)?/gi, ' ')
  }
  v = v.replace(/[,'"`;+/()]/g, ' ')
  return v.split(/\s+/).some((w) => w !== '' && !FONT_KEYWORDS.has(w.toLowerCase()))
}

export function scan(text: string, kind: FileKind): ScanResult {
  const src = stripComments(text, kind)
  const lines: Offence[] = []
  let colour = 0
  let font = 0
  const hit = (what: 'colour' | 'font', index: number) => {
    if (what === 'colour') colour++
    else font++
    const line = lineOf(src, index)
    lines.push({ line, what, text: src.split('\n')[line - 1].trim() })
  }

  // Hex colours: whole token of 3, 4, 6 or 8 digits.
  const hexRe = /(?<![\w&#-])#([0-9a-fA-F]+)(?![\w-])/g
  for (let m = hexRe.exec(src); m; m = hexRe.exec(src)) {
    if (![3, 4, 6, 8].includes(m[1].length)) continue
    const before = src.slice(Math.max(0, m.index - 30), m.index)
    if (/(url\(\s*["']?|href\s*=\s*["']?|xlink:href\s*=\s*["']?|\bfor\s*=\s*["']?)$/.test(before)) continue
    const lineStart = src.lastIndexOf('\n', m.index - 1) + 1
    const prefix = src.slice(lineStart, m.index)
    const after = src.slice(m.index + m[0].length, src.indexOf('\n', m.index) === -1 ? undefined : src.indexOf('\n', m.index))
    // An id selector (`#app {`, `#a, #b {`): selector text before it, more selector after.
    // Not when the statement so far is a declaration's value carried onto a
    // new line (`color:` then the hex, or a gradient stop inside open parens).
    const stmt = src.slice(Math.max(...[';', '{', '}', '>'].map((c) => src.lastIndexOf(c, m.index))) + 1, m.index)
    const inValue = /:\s/.test(stmt) || stmt.split('(').length > stmt.split(')').length
    if (!inValue && /^[^:;(){}'"`=]*$/.test(prefix) && /^\s*[,{.:[>+~#\w*]/.test(after)) continue
    hit('colour', m.index)
  }

  // Colour functions with no var() in their arguments.
  COLOUR_FN.lastIndex = 0
  for (let m = COLOUR_FN.exec(src); m; m = COLOUR_FN.exec(src)) {
    const end = closeParen(src, m.index + m[0].length)
    const args = src.slice(m.index + m[0].length, end)
    // Built from a token, or from script values (`rgb(${r},${g},${b})`, or a
    // call to a helper of the same name, `rgb(hex)`): not a literal. A literal
    // has a number in it and no word but a unit.
    const plain = args.replace(/\$\{[^}]*\}/g, '')
    const computed = !/\d/.test(plain) || /[a-z_$]/i.test(plain.replace(/(?<![a-z_$])(deg|grad|rad|turn|none)\b/gi, ''))
    if (!/var\(/.test(args) && !computed) hit('colour', m.index)
  }

  // Named colours: SVG paint attributes (markup), and colour properties in style context.
  if (kind === 'svelte') {
    SVG_PAINT_ATTR.lastIndex = 0
    for (let m = SVG_PAINT_ATTR.exec(src); m; m = SVG_PAINT_ATTR.exec(src)) {
      const val = (m[2] ?? m[3] ?? '').trim().toLowerCase()
      if (NAMED.has(val)) hit('colour', m.index)
    }
    const dirRe = /\bstyle:([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    for (let m = dirRe.exec(src); m; m = dirRe.exec(src)) {
      if (COLOUR_PROP.test(m[1])) for (let k = namedColourIn(m[2] ?? m[3] ?? ''); k > 0; k--) hit('colour', m.index)
    }
  }
  const style = styleRegions(src, kind)
  const declRe = /(?<![\w.#:-])([a-z-][a-z0-9-]*)\s*:\s*([^;}"{\n]*)/g
  for (let m = declRe.exec(style); m; m = declRe.exec(style)) {
    const prop = m[1].toLowerCase()
    if (COLOUR_PROP.test(prop)) {
      for (let k = namedColourIn(m[2]); k > 0; k--) hit('colour', m.index)
    } else if (prop === 'font' && namesFamily(m[2], true)) hit('font', m.index)
  }

  // Font families: font-family anywhere (declaration or attribute), and canvas .font =.
  const ffRe = /(?<![\w-])font-family\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^;}"\n]*))/g
  for (let m = ffRe.exec(src); m; m = ffRe.exec(src)) {
    const val = m[1] ?? m[2] ?? m[3] ?? ''
    if (namesFamily(val, false)) hit('font', m.index)
  }
  if (kind !== 'css') {
    const canvasRe = /\.font\s*=\s*(["'`][^\n]*)/g
    for (let m = canvasRe.exec(src); m; m = canvasRe.exec(src)) {
      if (namesFamily(m[1], true)) hit('font', m.index)
    }
  }
  lines.sort((a, b) => a.line - b.line)
  return { colour, font, lines }
}

const total = (c: Counts) => c.colour + c.font
const show = (c: Counts) => `${c.colour} colour, ${c.font} font`
const UPDATE = 'npm run token-floor:update'

// Failures of the actual counts against the baseline. `actual` lists every
// scanned file with a nonzero count.
export function compare(baseline: Baseline, actual: Baseline): string[] {
  const out: string[] = []
  for (const path of Object.keys(actual).sort()) {
    const a = actual[path]
    if (total(a) === 0) continue
    const b = baseline[path]
    if (!b) {
      out.push(`${path}: not on the baseline but holds ${show(a)} literal(s); take them from a token in app.css or src/themes/`)
    } else if (a.colour > b.colour || a.font > b.font) {
      out.push(`${path}: count rose from ${show(b)} to ${show(a)}; use a token instead`)
    }
  }
  for (const path of Object.keys(baseline).sort()) {
    const b = baseline[path]
    const a = actual[path] ?? { colour: 0, font: 0 }
    const raised = a.colour > b.colour || a.font > b.font
    if (!raised && (a.colour < b.colour || a.font < b.font)) {
      out.push(
        total(a) === 0
          ? `${path}: now has no literals but is still on the baseline; run \`${UPDATE}\``
          : `${path}: count fell from ${show(b)} to ${show(a)} but the baseline was not updated; run \`${UPDATE}\``,
      )
    }
  }
  return out
}

// New baseline from the old one and the tree. Lowers counts and drops
// files that reach zero; refuses to add a file or raise a count.
export function updateBaseline(
  old: Baseline,
  actual: Baseline,
): { baseline: Baseline; refusals: string[] } {
  const refusals: string[] = []
  const baseline: Baseline = {}
  for (const path of Object.keys(actual).sort()) {
    const a = actual[path]
    if (total(a) === 0) continue
    const b = old[path]
    if (!b) {
      refusals.push(`${path}: refusing to add a file to the baseline (${show(a)})`)
    } else if (a.colour > b.colour || a.font > b.font) {
      refusals.push(`${path}: refusing to raise a count from ${show(b)} to ${show(a)}`)
    } else {
      baseline[path] = { colour: a.colour, font: a.font }
    }
  }
  return { baseline: refusals.length ? old : baseline, refusals }
}
