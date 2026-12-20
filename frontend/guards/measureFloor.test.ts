// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import {
  compareMeasures,
  scanMeasures,
  updateMeasureBaseline,
  type MeasureBaseline,
  type Measures,
} from './measureFloor.js'

// #1780: the measurement ratchet. A literal is an offence only when a token
// holds that value (`padding: 8px` yes, `padding: 84px` no). Cases are
// written from SPEC.md alone. Unit cases for the scanner, the comparison and
// the update; one test that reads the token declarations from app.css so a
// hard-coded second copy would be caught drifting.

type Cat = keyof Measures
const CATS: Cat[] = ['space', 'radius', 'stroke', 'text', 'tracking', 'motion']
const zero = (): Measures => ({ space: 0, radius: 0, stroke: 0, text: 0, tracking: 0, motion: 0 })
const m = (o: Partial<Measures>): Measures => ({ ...zero(), ...o })

const css = (text: string) => scanMeasures(text, 'css')
const styled = (decl: string) => `<style>\n  .a { ${decl} }\n</style>`
const total = (decl: string) => Object.values(css(`a { ${decl} }`)).filter((v) => typeof v === 'number').reduce((a, b) => a + b, 0)

describe('measure floor scanner: counted, per category', () => {
  // [category, property, a value with a token, a value with no token]
  const cases: [Cat, string, string, string][] = [
    ['space', 'padding', '8px', '84px'],
    ['space', 'margin', '12px', '37px'],
    ['space', 'gap', '24px', '25px'],
    ['space', 'row-gap', '6px', '30px'],
    ['space', 'column-gap', '16px', '17px'],
    ['space', 'padding-top', '10px', '26px'],
    ['space', 'margin-left', '20px', '19px'],
    ['radius', 'border-radius', '4px', '9px'],
    ['radius', 'border-top-left-radius', '16px', '14px'],
    ['radius', 'border-radius', '999px', '998px'],
    ['stroke', 'border-width', '1px', '3px'],
    ['stroke', 'outline-width', '2px', '4px'],
    ['stroke', 'border-top-width', '2px', '5px'],
    ['text', 'font-size', '12px', '17px'],
    ['text', 'font-size', '9.5px', '9.6px'],
    ['text', 'font-size', '13.5px', '13.6px'],
    ['tracking', 'letter-spacing', '0.04em', '0.07em'],
    ['tracking', 'letter-spacing', '0.12em', '0.13em'],
    ['motion', 'transition-duration', '150ms', '151ms'],
    ['motion', 'animation-duration', '300ms', '310ms'],
  ]
  for (const [cat, prop, hit, miss] of cases) {
    it(`counts ${prop}: ${hit} as ${cat}, because a token holds it`, () => {
      const r = css(`a { ${prop}: ${hit}; }`)
      expect(r[cat]).toBe(1)
      for (const other of CATS.filter((c) => c !== cat)) expect(r[other], other).toBe(0)
    })
    it(`does not count ${prop}: ${miss}, because no token holds it`, () => {
      expect(css(`a { ${prop}: ${miss}; }`)).toMatchObject(zero())
    })
  }

  it('counts padding: 8px and not padding: 84px (the central rule)', () => {
    expect(css('a { padding: 8px; }').space).toBe(1)
    expect(css('a { padding: 84px; }').space).toBe(0)
  })
  it('counts a scanned value in each category in one file', () => {
    const r = css(
      'a { padding: 8px; border-radius: 4px; border-width: 1px; font-size: 12px; letter-spacing: 0.05em; transition-duration: 200ms; }',
    )
    expect(r).toMatchObject({ space: 1, radius: 1, stroke: 1, text: 1, tracking: 1, motion: 1 })
  })
  it('counts the same offence twice when it appears in two declarations', () => {
    expect(css('a { padding: 8px; } b { padding: 8px; }').space).toBe(2)
  })
  it('counts only the tokened literal in a shorthand holding one of each', () => {
    expect(css('a { padding: 8px 84px; }').space).toBe(1)
  })
  it('counts a tokened literal followed by !important', () => {
    expect(css('a { padding: 8px !important; }').space).toBe(1)
  })
  it('counts the width in a border shorthand as stroke', () => {
    const r = css('a { border: 1px solid var(--line); }')
    expect(r.stroke).toBe(1)
    expect(r.space).toBe(0)
  })
  it('counts the width in an outline shorthand as stroke', () => {
    expect(css('a { outline: 2px solid var(--focus); }').stroke).toBe(1)
  })
  it('does not count a border shorthand width that has no token', () => {
    expect(css('a { border: 3px solid var(--line); }').stroke).toBe(0)
  })
  it('counts the duration in a transition shorthand as motion', () => {
    expect(css('a { transition: opacity 150ms ease; }').motion).toBe(1)
  })
  // The font shorthand carries a size, and earlier sweeps covered only the
  // font-size longhand, so 139 sizes sat in shorthands the guard could not see.
  it('counts the size in a font shorthand as text', () => {
    expect(css('a { font: 700 10px var(--font-mono); }').text).toBe(1)
  })
  it('counts the size in a font shorthand written with a line-height', () => {
    expect(css('a { font: 700 10px/1.2 var(--font-mono); }').text).toBe(1)
  })
  it('does not count a font shorthand size that has no token', () => {
    expect(css('a { font: 700 21px var(--font-mono); }').text).toBe(0)
  })
  it('does not count a px line-height behind a tokenised font size', () => {
    expect(css('a { font: 700 var(--text-100)/14px var(--font-mono); }').text).toBe(0)
  })
  it('does not count a unitless line-height behind a tokenised font size', () => {
    expect(css('a { font: var(--text-100)/1.5 var(--font-mono); }').text).toBe(0)
  })
  it('does not count a font shorthand keyword, which has no size', () => {
    expect(css('a { font: inherit; }').text).toBe(0)
  })

  // A tokenised duration still fills the duration slot, so a literal after it
  // is a delay. Counting it as a duration flagged AuthScreen.svelte, where
  // `animation: fade var(--motion-220) var(--ease-out) 120ms backwards` has a
  // correctly tokenised duration and a 120ms delay that is out of scope.
  it('does not count a literal delay that follows a tokenised duration', () => {
    expect(css('a { animation: fade var(--motion-220) var(--ease-out) 120ms backwards; }').motion).toBe(0)
    expect(css('a { transition: opacity var(--motion-150) 300ms; }').motion).toBe(0)
  })
  it('still counts a literal duration that follows a non-motion token', () => {
    expect(css('a { transition: var(--prop-name) 150ms ease; }').motion).toBe(1)
  })

  // An easing function's own arguments are comma-separated, so the value has
  // to lose them before it is split into comma items -- otherwise
  // `cubic-bezier(0.4, 0, 0.2, 1)` makes four items and a delay stranded in
  // the last one reads as that item's duration. The same class of bug as the
  // delay above, found by review rather than by the guard this time.
  it('does not split a value on the commas inside an easing function', () => {
    expect(css('a { transition: opacity var(--motion-150) cubic-bezier(0.4, 0, 0.2, 1) 300ms; }').motion).toBe(0)
    expect(css('a { animation: fade var(--motion-220) steps(4, end) 120ms; }').motion).toBe(0)
    expect(css('a { transition: opacity var(--motion-150) linear(0, 0.5, 1) 300ms; }').motion).toBe(0)
  })
  it('still counts a literal duration beside an easing function', () => {
    expect(css('a { transition: opacity 150ms cubic-bezier(0.4, 0, 0.2, 1); }').motion).toBe(1)
    expect(css('a { transition: opacity 150ms linear; }').motion).toBe(1)
  })

  // CSS property names are case-insensitive, so the scanner's must be too.
  it('counts a literal under an uppercase property name', () => {
    expect(css('a { PADDING: 8px; }').space).toBe(1)
    expect(css('a { Border-Radius: 4px; }').radius).toBe(1)
  })
  it('counts the duration in an animation shorthand as motion', () => {
    expect(css('a { animation: fade 200ms ease-out; }').motion).toBe(1)
  })
  it('counts each duration in a comma-separated transition list', () => {
    expect(css('a { transition: opacity 150ms ease, transform 200ms ease; }').motion).toBe(2)
  })
  it('does not count an animation duration with no token', () => {
    expect(css('a { animation: spin 1s linear infinite; }').motion).toBe(0)
  })
  it('counts a duration written as 0.15s the same as 150ms (against --motion-150)', () => {
    expect(css('a { transition-duration: 0.15s; }').motion).toBe(1)
    expect(css('a { transition-duration: 150ms; }').motion).toBe(1)
    expect(css('a { transition: opacity 0.15s ease; }').motion).toBe(1)
    expect(css('a { animation-duration: 0.3s; }').motion).toBe(1)
  })
  it('does not count 0.151s, which is 151ms and has no token', () => {
    expect(css('a { transition-duration: 0.151s; }').motion).toBe(0)
  })
  it('counts a tokened literal in a svelte style block', () => {
    expect(scanMeasures(styled('padding: 8px;'), 'svelte').space).toBe(1)
  })
  it('counts a tokened literal in a svelte style="" attribute', () => {
    expect(scanMeasures('<div style="padding: 8px">x</div>', 'svelte').space).toBe(1)
  })
  it('does not count an untokened literal in a svelte style block', () => {
    expect(scanMeasures(styled('padding: 84px;'), 'svelte').space).toBe(0)
  })
  // The spec excludes percentages, but that exclusion is about spacing, where a
  // percentage is a layout relationship rather than a step. border-radius: 50%
  // is the opposite case: --radius-circle holds exactly that value, the app
  // uses it 24 times, and it is one of the things a round theme would retune.
  // The rule "an offence is a literal for which a token exists" wins here.
  it('counts border-radius: 50%, which --radius-circle holds', () => {
    expect(css('a { border-radius: 50%; }').radius).toBe(1)
  })
  it('still does not count a percentage radius with no token', () => {
    expect(css('a { border-radius: 40%; }').radius).toBe(0)
  })
  it('does not count a percentage in a spacing property', () => {
    expect(css('a { padding: 50%; }').space).toBe(0)
  })
  it('counts a declaration that follows a keyframes block', () => {
    const t = '@keyframes k { from { opacity: 0 } to { opacity: 1 } }\na { padding: 8px; }'
    expect(css(t).space).toBe(1)
  })
})

describe('measure floor scanner: not counted', () => {
  const notCounted: [string, string][] = [
    ['a bare 0', 'padding: 0'],
    ['0px', 'margin: 0px'],
    ['0s', 'transition-duration: 0s'],
    ['0ms', 'animation-duration: 0ms'],
    ['0 in a gap', 'gap: 0'],
    ['auto', 'margin: auto'],
    ['auto beside a tokened literal on another side only when it is auto', 'margin: 0 auto'],
    ['a percentage', 'padding: 50%'],
    ['a negative value', 'margin: -8px'],
    ['a negative value in a longhand', 'margin-left: -12px'],
    ['a negative letter-spacing', 'letter-spacing: -0.04em'],
    ['clamp()', 'padding: clamp(8px, 2vw, 16px)'],
    ['calc()', 'padding: calc(8px + 4px)'],
    ['calc() holding a var', 'gap: calc(var(--space-8) + 8px)'],
    ['min()', 'gap: min(8px, 2vw)'],
    ['max()', 'margin: max(8px, 1vw)'],
    ['clamp() in font-size', 'font-size: clamp(12px, 1vw, 16px)'],
    ['clamp() in letter-spacing', 'letter-spacing: clamp(0.04em, 0.1vw, 0.12em)'],
    ['clamp() in border-radius', 'border-radius: clamp(4px, 1vw, 8px)'],
    ['a nested calc() inside clamp()', 'gap: clamp(8px, calc(8px + 1vw), 16px)'],
    ['a value already written as var(--space-8)', 'padding: var(--space-8)'],
    ['a var() with a fallback', 'padding: var(--pad, 8px)'],
    ['a duration given as a var()', 'transition-duration: var(--motion-150)'],
    ['transition-delay', 'transition-delay: 150ms'],
    ['animation-delay', 'animation-delay: 0.3s'],
    ['the delay (second time) in a transition shorthand', 'transition: opacity 0s ease 300ms'],
    ['the delay in an animation shorthand', 'animation: fade 1s ease 200ms'],
    ['width', 'width: 8px'],
    ['height', 'height: 12px'],
    ['min-width', 'min-width: 16px'],
    ['top', 'top: 8px'],
    ['right', 'right: 8px'],
    ['bottom', 'bottom: 8px'],
    ['left', 'left: 8px'],
    ['transform', 'transform: translateX(8px)'],
    ['clip-path', 'clip-path: inset(4px)'],
    ['mask', 'mask: radial-gradient(circle 8px, black, transparent)'],
    ['grid-template-columns', 'grid-template-columns: 8px 1fr'],
    ['grid-template', 'grid-template: 8px / 12px'],
    ['opacity', 'opacity: 1'],
    ['box-shadow geometry', 'box-shadow: 0 2px 8px var(--shade)'],
    ['a custom property declaration', '--pad: 8px'],
    ['a different property that merely ends in a counted name', 'text-indent: 8px'],
  ]
  for (const [name, decl] of notCounted) {
    it(`does not count ${name}`, () => expect(total(decl)).toBe(0))
  }

  it('does not count anything in a block comment', () => {
    expect(css('/* padding: 8px; */ a { margin: 0 }')).toMatchObject(zero())
  })
  it('does not count anything in a multi-line comment', () => {
    expect(css('a {\n  /* was:\n     padding: 8px;\n     gap: 12px; */\n  margin: 0;\n}')).toMatchObject(zero())
  })
  it('does not count anything in an HTML comment in a svelte file', () => {
    expect(scanMeasures('<!-- <div style="padding: 8px"> -->\n<p>x</p>', 'svelte')).toMatchObject(zero())
  })
  it('does not count a comment inside a svelte style block', () => {
    expect(scanMeasures(styled('/* padding: 8px; */ margin: 0;'), 'svelte')).toMatchObject(zero())
  })
  it('does not count markup text outside a style block or attribute', () => {
    expect(scanMeasures('<p>padding: 8px; gap: 12px;</p>', 'svelte')).toMatchObject(zero())
  })
  it('does not count a svelte script block', () => {
    expect(scanMeasures('<script>\n  const s = { padding: "8px", gap: 12 }\n</script>\n<p>x</p>', 'svelte')).toMatchObject(zero())
  })
  it('does not count a CSS-looking string in a TypeScript file', () => {
    expect(scanMeasures("const css = 'padding: 8px; font-size: 12px'", 'ts')).toMatchObject(zero())
  })
  it('does not count a .test. file body, which is TypeScript holding CSS strings', () => {
    const body = "import { it } from 'vitest'\nit('x', () => { const t = 'a { padding: 8px; border-radius: 4px }' })"
    expect(scanMeasures(body, 'ts')).toMatchObject(zero())
  })
  it('does not count a @keyframes body', () => {
    const t = '@keyframes pulse {\n  from { padding: 8px; letter-spacing: 0.04em }\n  50% { gap: 12px }\n  to { border-radius: 4px; transition-duration: 150ms }\n}'
    expect(css(t)).toMatchObject(zero())
  })
  it('does not count a @keyframes body in a svelte style block', () => {
    expect(scanMeasures(styled('') + '\n<style>\n@keyframes k { to { padding: 8px } }\n</style>', 'svelte').space).toBe(0)
  })
  it('does not count a vendor-prefixed @-webkit-keyframes body', () => {
    expect(css('@-webkit-keyframes k { to { padding: 8px } }').space).toBe(0)
  })

  it('reads the real Deck.svelte gap and letter-spacing, both interpolating against 658px, as clean', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'components', 'Deck.svelte'), 'utf8')
    const gap = src.match(/^\s*gap:\s*clamp\([^;]*658px[^;]*;/m)
    const spacing = src.match(/^\s*letter-spacing:\s*clamp\([^;]*658px[^;]*;/m)
    expect(gap, 'the Deck gap clamp is still in the file').not.toBeNull()
    expect(spacing, 'the Deck letter-spacing clamp is still in the file').not.toBeNull()
    const r = scanMeasures(styled(gap![0] + spacing![0]), 'svelte')
    expect(r.space).toBe(0)
    expect(r.tracking).toBe(0)
  })
  it('keeps a clamp clean even when an end value equals a token', () => {
    // 10px and 18px are both spacing tokens; 0.12em is a tracking token.
    expect(css('a { gap: clamp(10px, calc(10px + (100cqh - 658px) * 0.0784), 18px); }').space).toBe(0)
    expect(css('a { letter-spacing: clamp(0.12em, calc(0.12em + (100cqh - 658px) * 0.00588), 0.18em); }').tracking).toBe(0)
  })
})

describe('measure floor tokens come from app.css', () => {
  const APP = readFileSync(join(import.meta.dirname, '..', 'src', 'app.css'), 'utf8')
  const SCALES = APP.slice(APP.indexOf('The scales'))
  const prop: Record<Cat, string> = {
    space: 'padding',
    radius: 'border-radius',
    stroke: 'border-width',
    text: 'font-size',
    tracking: 'letter-spacing',
    motion: 'transition-duration',
  }
  const decl = /^\s*--(space|radius|stroke|text|tracking|motion)-([\w-]+):\s*([0-9.]+)(px|em|ms)\s*;/gm
  const tokens = [...SCALES.matchAll(decl)].map((t) => ({ cat: t[1] as Cat, name: t[2], value: t[3] + t[4] }))

  it('finds a token in every category (so the checks below are not empty)', () => {
    for (const c of CATS) expect(tokens.filter((t) => t.cat === c).length, c).toBeGreaterThan(0)
  })
  it('counts every value any token in app.css holds, in that token\'s category', () => {
    const missed = tokens.filter((t) => css(`a { ${prop[t.cat]}: ${t.value}; }`)[t.cat] !== 1).map((t) => `--${t.cat}-${t.name}: ${t.value}`)
    expect(missed).toEqual([])
  })
  it('does not count a value no token in app.css holds, found by searching around the real ones', () => {
    const wrong: string[] = []
    for (const c of CATS) {
      const mine = tokens.filter((t) => t.cat === c)
      const unit = mine[0].value.replace(/[0-9.]/g, '')
      const held = new Set(mine.map((t) => parseFloat(t.value)))
      // Candidates: every value one step off a token, and a spread of round numbers.
      const step = unit === 'em' ? 0.001 : unit === 'ms' ? 1 : 0.1
      const cands = new Set<number>()
      for (const v of held) { cands.add(+(v + step).toFixed(3)); cands.add(+(v - step).toFixed(3)) }
      for (let n = 1; n <= 40; n++) cands.add(unit === 'em' ? n / 100 : unit === 'ms' ? n * 10 : n)
      for (const v of cands) {
        if (held.has(v) || v <= 0) continue
        if (css(`a { ${prop[c]}: ${v}${unit}; }`)[c] !== 0) wrong.push(`${c}: ${v}${unit}`)
      }
    }
    expect(wrong).toEqual([])
  })
  it('compares durations in milliseconds against every motion token', () => {
    const motion = tokens.filter((t) => t.cat === 'motion')
    expect(motion.length).toBeGreaterThan(0)
    for (const t of motion) {
      const secs = `${parseFloat(t.value) / 1000}s`
      expect(css(`a { transition-duration: ${secs}; }`).motion, `${t.name} as ${secs}`).toBe(1)
    }
  })
})

describe('measure floor comparison', () => {
  const base: MeasureBaseline = { 'lib/a.svelte': m({ space: 3, text: 1 }) }
  it('fails a listed file whose count rose, naming the file', () => {
    const f = compareMeasures(base, { 'lib/a.svelte': m({ space: 4, text: 1 }) })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('lib/a.svelte')
    expect(f[0]).toContain('rose')
  })
  it('reports a rise in any one category', () => {
    for (const c of CATS) {
      const b: MeasureBaseline = { 'lib/a.svelte': m({ [c]: 2 }) }
      const f = compareMeasures(b, { 'lib/a.svelte': m({ [c]: 3 }) })
      expect(f, c).toHaveLength(1)
      expect(f[0]).toContain('rose')
    }
  })
  it('fails a file not on the baseline that holds offences', () => {
    const f = compareMeasures(base, { ...base, 'lib/new.svelte': m({ radius: 1 }) })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('lib/new.svelte')
    expect(f[0]).toContain('not on the baseline')
  })
  it('ignores a file not on the baseline that holds no offences', () => {
    expect(compareMeasures(base, { ...base, 'lib/clean.svelte': zero() })).toEqual([])
  })
  it('fails a count that fell and the baseline was not updated, naming the update command', () => {
    const f = compareMeasures(base, { 'lib/a.svelte': m({ space: 2, text: 1 }) })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('lib/a.svelte')
    expect(f[0]).toContain('measure-floor:update')
  })
  it('fails a listed file that reached zero, or vanished, and the baseline was not updated', () => {
    expect(compareMeasures(base, {})).toHaveLength(1)
    expect(compareMeasures(base, { 'lib/a.svelte': zero() })).toHaveLength(1)
    expect(compareMeasures(base, {})[0]).toContain('measure-floor:update')
  })
  it('reports a rise, not a fall, when one category rose and another fell', () => {
    const f = compareMeasures(base, { 'lib/a.svelte': m({ space: 2, text: 2 }) })
    expect(f).toHaveLength(1)
    expect(f[0]).toContain('rose')
  })
  it('produces nothing for a file whose counts are unchanged', () => {
    expect(compareMeasures(base, { 'lib/a.svelte': m({ space: 3, text: 1 }) })).toEqual([])
  })
  it('produces nothing for an empty baseline and an empty tree', () => {
    expect(compareMeasures({}, {})).toEqual([])
  })
  it('sorts output by path whatever order the input has', () => {
    const b: MeasureBaseline = { 'z.svelte': m({ space: 1 }), 'a.svelte': m({ space: 1 }), 'm.svelte': m({ space: 1 }) }
    const actual: MeasureBaseline = { 'z.svelte': m({ space: 2 }), 'm.svelte': m({ space: 2 }), 'a.svelte': m({ space: 2 }) }
    const f = compareMeasures(b, actual)
    expect(f.map((s) => s.slice(0, s.indexOf(':')))).toEqual(['a.svelte', 'm.svelte', 'z.svelte'])
  })
  it('sorts rises, new files and falls together by path', () => {
    const b: MeasureBaseline = { 'b.svelte': m({ space: 2 }), 'z.svelte': m({ space: 1 }) }
    const actual: MeasureBaseline = { 'z.svelte': m({ space: 2 }), 'b.svelte': m({ space: 1 }), 'a.svelte': m({ text: 1 }) }
    const f = compareMeasures(b, actual)
    expect(f.map((s) => s.slice(0, s.indexOf(':')))).toEqual(['a.svelte', 'b.svelte', 'z.svelte'])
  })
  it('returns the same output on a second call (stable)', () => {
    const actual = { 'lib/a.svelte': m({ space: 9 }), 'lib/n.svelte': m({ text: 1 }) }
    expect(compareMeasures(base, actual)).toEqual(compareMeasures(base, actual))
  })
  it('never throws, on any mix of empty, zero and missing entries', () => {
    expect(() => compareMeasures({}, { 'x.svelte': zero() })).not.toThrow()
    expect(() => compareMeasures({ 'x.svelte': zero() }, {})).not.toThrow()
    expect(() => compareMeasures({ 'x.svelte': m({ motion: 1 }) }, { 'y.svelte': m({ motion: 1 }) })).not.toThrow()
    expect(Array.isArray(compareMeasures(base, { 'lib/a.svelte': m({ space: 99 }) }))).toBe(true)
  })
  it('names the measurement update command, so it cannot be mistaken for the colour one', () => {
    const f = compareMeasures(base, {})
    expect(f[0]).not.toContain('token-floor:update')
  })
})

describe('measure floor baseline update', () => {
  const old: MeasureBaseline = {
    'lib/a.svelte': m({ space: 3, text: 1 }),
    'lib/b.svelte': m({ radius: 2 }),
  }
  it('lowers a count', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 1, text: 1 }), 'lib/b.svelte': m({ radius: 2 }) })
    expect(r.refusals).toEqual([])
    expect(r.baseline['lib/a.svelte']).toEqual(m({ space: 1, text: 1 }))
    expect(r.baseline['lib/b.svelte']).toEqual(m({ radius: 2 }))
  })
  it('lowers one category while another stays', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 3, text: 0 }), 'lib/b.svelte': m({ radius: 2 }) })
    expect(r.refusals).toEqual([])
    expect(r.baseline['lib/a.svelte']).toEqual(m({ space: 3 }))
  })
  it('drops a file at zero', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 3, text: 1 }) })
    expect(r.refusals).toEqual([])
    expect(Object.keys(r.baseline)).toEqual(['lib/a.svelte'])
  })
  it('drops a file listed with all-zero counts', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 3, text: 1 }), 'lib/b.svelte': zero() })
    expect(Object.keys(r.baseline)).toEqual(['lib/a.svelte'])
  })
  it('leaves an unchanged baseline unchanged, with no refusals', () => {
    const r = updateMeasureBaseline(old, old)
    expect(r.refusals).toEqual([])
    expect(r.baseline).toEqual(old)
  })
  it('refuses to raise a count and returns the old baseline unchanged', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 4, text: 1 }), 'lib/b.svelte': m({ radius: 2 }) })
    expect(r.refusals).toHaveLength(1)
    expect(r.refusals[0]).toContain('lib/a.svelte')
    expect(r.baseline).toEqual(old)
  })
  it('refuses a rise in one category even when another fell', () => {
    const r = updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 1, text: 2 }), 'lib/b.svelte': m({ radius: 2 }) })
    expect(r.refusals).toHaveLength(1)
    expect(r.baseline).toEqual(old)
  })
  it('refuses to add a file and returns the old baseline unchanged', () => {
    const r = updateMeasureBaseline(old, { ...old, 'lib/c.svelte': m({ motion: 1 }) })
    expect(r.refusals).toHaveLength(1)
    expect(r.refusals[0]).toContain('lib/c.svelte')
    expect(r.baseline).toEqual(old)
  })
  it('does not refuse a file not on the baseline that holds no offences', () => {
    const r = updateMeasureBaseline(old, { ...old, 'lib/c.svelte': zero() })
    expect(r.refusals).toEqual([])
    expect(r.baseline).toEqual(old)
  })
  it('does not mutate the baseline it was given', () => {
    const copy = JSON.parse(JSON.stringify(old))
    updateMeasureBaseline(old, { 'lib/a.svelte': m({ space: 1 }) })
    expect(old).toEqual(copy)
  })
})

const SRC = join(import.meta.dirname, '..', 'src')
const BASELINE = join(import.meta.dirname, 'measure-floor-baseline.json')

// The same file set the colour floor walks (themes/ and app.css excluded:
// that is where the tokens are declared), without .test. files.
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

// BLOCKING, like the colour floor (#1780). It was written to report and pass
// until the counts proved stable, but run the way CI runs it that output goes
// nowhere: a plain `vitest run` prints no console.warn, so the reporting stage
// would have reported to nobody. The baseline is what makes blocking safe --
// it holds today's counts, so nothing fails now and only a rise does.
describe('measure floor over frontend/src', () => {
  it('finds no measurement literal that a token covers beyond the baseline', () => {
    const actual: MeasureBaseline = {}
    const where: Record<string, string[]> = {}
    for (const path of scanned(SRC)) {
      const rel = relative(SRC, path).split(sep).join('/')
      const kind = path.endsWith('.svelte') ? 'svelte' : path.endsWith('.css') ? 'css' : 'ts'
      const { lines, ...counts } = scanMeasures(readFileSync(path, 'utf8'), kind)
      if (Object.values(counts).reduce((a, b) => a + b, 0) === 0) continue
      actual[rel] = counts
      where[rel] = lines.map((l) => `    ${rel}:${l.line} ${l.what}: ${l.text}`)
    }
    const sorted = (b: MeasureBaseline): MeasureBaseline =>
      Object.fromEntries(Object.entries(b).sort(([a], [b2]) => (a < b2 ? -1 : a > b2 ? 1 : 0)))

    if (process.env.MEASURE_FLOOR_UPDATE === '1') {
      // An empty baseline is the not-yet-filled state: the first run seeds it
      // from the tree. After that it may only shrink.
      const old: MeasureBaseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {}
      const { baseline, refusals } = updateMeasureBaseline(Object.keys(old).length === 0 ? actual : old, actual)
      expect(refusals, 'the baseline update was refused').toEqual([])
      writeFileSync(BASELINE, JSON.stringify(sorted(baseline), null, 2) + '\n')
      return
    }

    const baseline: MeasureBaseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
    // The offending lines go in the failure beside each finding, so the
    // message names the declarations and not only the file. Five per file:
    // enough to see the shape, short enough to read.
    const failures = compareMeasures(baseline, actual).flatMap((f) => [
      f,
      ...(where[f.slice(0, f.indexOf(':'))] ?? []).slice(0, 5),
    ])
    expect(
      failures,
      'Take these measurements from a token in src/app.css (#1780). ' +
        'If a count fell, run `npm run measure-floor:update`; the list never grows.',
    ).toEqual([])
  })
})
