// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { compare, scan, updateBaseline, type Baseline, type FileKind } from './tokenFloor.js'

// #1661: every colour and font a component uses comes from a token.
// Unit cases for the scanner, the comparison and the update first, then
// the one test that walks frontend/src. The ratchet: guards/token-floor-
// baseline.json lists files not yet converted and may only shrink; see
// tokenFloor.ts. Update it with `npm run token-floor:update`.

const colours = (text: string, kind: FileKind = 'css') => scan(text, kind).colour
const fonts = (text: string, kind: FileKind = 'css') => scan(text, kind).font
const styled = (decl: string) => `<style>\n  .a { ${decl} }\n</style>`

describe('token floor scanner: counted', () => {
  const colourCases: [string, string, FileKind][] = [
    ['a short hex colour', 'a { color: #fff; }', 'css'],
    ['a six-digit hex colour', 'a { color: #2f6fe0; }', 'css'],
    ['an eight-digit hex colour', 'a { color: #2f6fe0cc; }', 'css'],
    ['a hex colour in a markup attribute', '<path fill="#abc" />', 'svelte'],
    ['a hex colour in a TypeScript string', "const c = '#1f5fb8'", 'ts'],
    ['rgba()', 'a { background: rgba(0, 0, 0, 0.4); }', 'css'],
    ['hsl()', 'a { color: hsl(210 50% 40%); }', 'css'],
    ['a named colour as a value', 'a { color: white; }', 'css'],
    ['a named colour in a style block', styled('color: white;'), 'svelte'],
    ['a named colour as an SVG paint attribute', '<line stroke="black" />', 'svelte'],
    ['a named colour inside a border shorthand', 'a { border: 1px solid red; }', 'css'],
  ]
  for (const [name, text, kind] of colourCases) {
    it(`counts ${name}`, () => expect(colours(text, kind)).toBe(1))
  }

  it('counts a colour function with a number beside a script value', () =>
    expect(colours('const p = `rgba(0, 0, 0, ${a})`', 'ts')).toBe(1))
  it('counts hsl() with a unit', () => expect(colours('a { color: hsl(210deg 50% 40%); }')).toBe(1))
  it('counts gradient stops that start a line', () =>
    expect(colours('a {\n  background: linear-gradient(\n    #170a12 0%,\n    #fff\n  );\n}')).toBe(2))
  it('counts a hex colour on the line after its property', () => expect(colours('a {\n  color:\n    #add;\n}')).toBe(1))
  it('counts named colours in a background-image', () =>
    expect(colours('a { background-image: linear-gradient(red, blue); }')).toBe(2))
  it('counts a named colour given to a custom property', () => expect(colours(styled('--edge: white;'), 'svelte')).toBe(1))

  it('counts font-family naming a family', () => expect(fonts('a { font-family: Georgia, serif; }')).toBe(1))
  it('counts a font shorthand naming a family', () => expect(fonts('a { font: 12px/1.4 monospace; }')).toBe(1))
  it('counts a canvas font assignment', () => expect(fonts("ctx.font = '12px monospace'", 'ts')).toBe(1))
})

describe('token floor scanner: not counted', () => {
  const notColour: [string, string, FileKind][] = [
    ['an issue number in a // comment', '// see #659\nconst a = 1', 'ts'],
    ['an issue number in a block comment', '/* #1660 */ a { margin: 0 }', 'css'],
    ['an issue number in an HTML comment', '<!-- #492 -->\n<p>x</p>', 'svelte'],
    ['white-space', 'a { white-space: nowrap; }', 'css'],
    ['transparent', 'a { color: transparent; background: transparent; }', 'css'],
    ['currentColor', 'a { color: currentColor; }', 'css'],
    ['fill none', '<path fill="none" />', 'svelte'],
    ['color inherit', 'a { color: inherit; }', 'css'],
    ['rgb() built from a variable', 'a { color: rgb(var(--ink-rgb) / 0.5); }', 'css'],
    ['color-mix()', 'a { color: color-mix(in srgb, var(--a) 20%, transparent); }', 'css'],
    ['a url(#id) reference', 'a { fill: url(#grad); }', 'css'],
    ['a url(#id) that looks like hex', 'a { fill: url(#add); }', 'css'],
    ['an in-page href', '<a href="#main-content">skip</a>', 'svelte'],
    ['an in-page href that looks like hex', '<a href="#fade">skip</a>', 'svelte'],
    ['an id selector', '#app {\n  margin: 0;\n}', 'css'],
    ['an id selector that looks like hex', '#bad,\n#add .x {\n  margin: 0;\n}', 'css'],
    ['an HTML entity', '<p>a &#8212; b &#x2014; c</p>', 'svelte'],
    ['a hex-looking run inside a number', 'a { margin: 0; --n: #1234567; }', 'css'],
    ['a hex-looking run inside a word', "const s = 'a#abcdefg'", 'ts'],
    ['a class named red', '.red { margin: 0 }', 'css'],
    ['a variable named red', 'a { color: var(--red); border-color: var(--whiteList); }', 'css'],
    ['an identifier named whiteList', 'const whiteList = ["a"]\nconst red = 1', 'ts'],
    ['a colour worked out in script', 'const p = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`', 'ts'],
    ['a call to a helper named rgb', 'const a = rgb(INKS.now); const b = rgb(pick(k > 0.3 ? ALL : FALL))\nfunction rgb(h: string) {}', 'ts'],
    ['a named colour in a TypeScript string', "const c = 'red'; const o = { color: 'white' }", 'ts'],
    ['a named colour in script of a component', '<script>\n  const o = { color: "white" }\n</script>', 'svelte'],
  ]
  for (const [name, text, kind] of notColour) {
    it(`does not count ${name}`, () => expect(colours(text, kind)).toBe(0))
  }

  const notFont: [string, string, FileKind][] = [
    ['font-family from a variable', 'a { font-family: var(--font-mono); }', 'css'],
    ['font inherit', 'a { font: inherit; }', 'css'],
    ['a font shorthand using a variable', 'a { font: 600 12px/1.2 var(--font-mono); }', 'css'],
    ['font-family inherit', 'a { font-family: inherit; }', 'css'],
    ['font-size and font-weight', 'a { font-size: 12px; font-weight: 600; }', 'css'],
    ['a canvas font from variables', 'ctx.font = `${size}px ${family}`', 'ts'],
  ]
  for (const [name, text, kind] of notFont) {
    it(`does not count ${name}`, () => expect(fonts(text, kind)).toBe(0))
  }

  it('reports the offending line', () => {
    expect(scan('a {\n  margin: 0;\n  color: #fff;\n}', 'css').lines).toEqual([
      { line: 3, what: 'colour', text: 'color: #fff;' },
    ])
  })
})

describe('token floor comparison', () => {
  const base: Baseline = { 'lib/a.svelte': { colour: 3, font: 1 } }
  it('fails a file that is not listed and holds a literal', () => {
    const f = compare(base, { ...base, 'lib/new.svelte': { colour: 1, font: 0 } })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('lib/new.svelte')
    expect(f[0]).toContain('not on the baseline')
  })
  it('fails a listed file whose count rose', () => {
    const f = compare(base, { 'lib/a.svelte': { colour: 4, font: 1 } })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('rose')
  })
  it('fails a listed file whose count fell and the list was not updated', () => {
    const f = compare(base, { 'lib/a.svelte': { colour: 2, font: 1 } })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('token-floor:update')
  })
  it('fails a listed file that reached zero and the list was not updated', () => {
    expect(compare(base, {})).toHaveLength(1)
    expect(compare(base, { 'lib/a.svelte': { colour: 0, font: 0 } })).toHaveLength(1)
  })
  it('fails a rise in one count even when the other fell', () => {
    const f = compare(base, { 'lib/a.svelte': { colour: 2, font: 2 } })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('rose')
  })
  it('passes an exact match', () => {
    expect(compare(base, { 'lib/a.svelte': { colour: 3, font: 1 } })).toEqual([])
  })
})

describe('token floor baseline update', () => {
  const old: Baseline = {
    'lib/a.svelte': { colour: 3, font: 1 },
    'lib/b.svelte': { colour: 2, font: 0 },
  }
  it('lowers a count', () => {
    const r = updateBaseline(old, { 'lib/a.svelte': { colour: 1, font: 1 }, 'lib/b.svelte': { colour: 2, font: 0 } })
    expect(r.refusals).toEqual([])
    expect(r.baseline['lib/a.svelte']).toEqual({ colour: 1, font: 1 })
  })
  it('drops a file at zero', () => {
    const r = updateBaseline(old, { 'lib/a.svelte': { colour: 3, font: 1 } })
    expect(r.refusals).toEqual([])
    expect(Object.keys(r.baseline)).toEqual(['lib/a.svelte'])
  })
  it('refuses to raise a count', () => {
    const r = updateBaseline(old, { 'lib/a.svelte': { colour: 4, font: 1 }, 'lib/b.svelte': { colour: 2, font: 0 } })
    expect(r.refusals).toHaveLength(1)
    expect(r.baseline).toEqual(old)
  })
  it('refuses to add a file', () => {
    const r = updateBaseline(old, { ...old, 'lib/c.svelte': { colour: 1, font: 0 } })
    expect(r.refusals).toHaveLength(1)
    expect(r.baseline).toEqual(old)
  })
})

const SRC = join(import.meta.dirname, '..', 'src')
const BASELINE = join(import.meta.dirname, 'token-floor-baseline.json')

function scanned(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const rel = relative(SRC, path).split(sep).join('/')
    if (rel === 'themes' || rel === 'app.css') continue
    if (statSync(path).isDirectory()) {
      scanned(path, acc)
    } else if (/\.(svelte|ts|css)$/.test(name) && !/\.(test|spec)\.ts$/.test(name)) {
      acc.push(path)
    }
  }
  return acc
}

describe('token floor over frontend/src', () => {
  it('has no colour or font that does not come from a token, beyond the baseline', () => {
    const actual: Baseline = {}
    const where: Record<string, string[]> = {}
    for (const path of scanned(SRC)) {
      const rel = relative(SRC, path).split(sep).join('/')
      const kind = path.endsWith('.svelte') ? 'svelte' : path.endsWith('.css') ? 'css' : 'ts'
      const r = scan(readFileSync(path, 'utf8'), kind)
      if (r.colour + r.font === 0) continue
      actual[rel] = { colour: r.colour, font: r.font }
      where[rel] = r.lines.map((l) => `    ${rel}:${l.line} ${l.what}: ${l.text}`)
    }
    const sorted = (b: Baseline): Baseline => Object.fromEntries(Object.entries(b).sort(([a], [b2]) => (a < b2 ? -1 : a > b2 ? 1 : 0)))

    if (process.env.TOKEN_FLOOR_UPDATE === '1') {
      // The first run creates the file; after that it may only shrink.
      const old: Baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : actual
      const { baseline, refusals } = updateBaseline(old, actual)
      expect(refusals, 'the baseline update was refused').toEqual([])
      writeFileSync(BASELINE, JSON.stringify(sorted(baseline), null, 2) + '\n')
      return
    }

    const baseline: Baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
    const failures = compare(baseline, actual).flatMap((f) => {
      const lines = where[f.slice(0, f.indexOf(':'))] ?? []
      return [f, ...lines.slice(0, 5)]
    })
    expect(
      failures,
      'Take colours and fonts from a token in src/app.css or src/themes/ (#1661). ' +
        'If a count fell, run `npm run token-floor:update`; the list never grows.',
    ).toEqual([])
  })
})
