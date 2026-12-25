// SPDX-License-Identifier: AGPL-3.0-only
// #1818: the unplanned card's first line is drawn in the face the card is
// sized for (plateW: 9.5 px monospace). jsdom has no layout, so this reads
// the component's own CSS and works out what rule wins for the element.
import { describe, expect, it } from 'vitest'
import source from './Topography.svelte?raw'
import { readFileSync } from 'node:fs'

const appCss = readFileSync('src/app.css', 'utf8')

type Rule = { sel: string[]; decl: Record<string, string>; order: number }

function rules(): Rule[] {
  const m = source.match(/<style[^>]*>([\s\S]*)<\/style>/)
  const css = (m ? m[1] : '').replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Rule[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let r: RegExpExecArray | null
  let order = 0
  while ((r = re.exec(css))) {
    const decl: Record<string, string> = {}
    for (const d of r[2].split(';')) {
      const i = d.indexOf(':')
      if (i > 0) decl[d.slice(0, i).trim()] = d.slice(i + 1).trim()
    }
    out.push({ sel: r[1].split(',').map((s) => s.trim()), decl, order: order++ })
  }
  return out
}

function token(name: string): string {
  const m = appCss.match(new RegExp(`${name}:\\s*([^;]+);`))
  return m ? m[1].trim() : ''
}

// size and family the cascade gives an element with these classes
function effective(classes: string[]): { size?: string; family?: string } {
  const hits: { spec: number; order: number; decl: Record<string, string> }[] = []
  for (const rule of rules()) {
    for (const sel of rule.sel) {
      const last = sel.split(/[\s>+~]+/).pop() ?? ''
      if (!/^(\.[\w-]+)+$/.test(last)) continue
      const need = last.split('.').filter(Boolean)
      if (need.every((c) => classes.includes(c))) hits.push({ spec: need.length, order: rule.order, decl: rule.decl })
    }
  }
  hits.sort((a, b) => a.spec - b.spec || a.order - b.order)
  let size: string | undefined
  let family: string | undefined
  for (const h of hits) {
    if (h.decl['font-size']) size = h.decl['font-size']
    if (h.decl['font-family']) family = h.decl['font-family']
    const f = h.decl['font']
    if (f) {
      const sm = f.match(/(?:^|\s)(var\(--text-\d+\)|[\d.]+px)(?:\/\S+)?\s+(.+)$/)
      if (sm) {
        size = sm[1]
        family = sm[2]
      }
    }
  }
  const resolve = (v?: string) => {
    if (!v) return v
    const t = v.match(/^var\((--[\w-]+)\)$/)
    return t ? token(t[1]) : v
  }
  return { size: resolve(size), family: resolve(family) }
}

function classesOf(textTag: RegExp): string[] {
  const m = source.match(textTag)
  expect(m, 'text element found in Topography.svelte').not.toBeNull()
  const cls = (m![1].match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean)
  expect(m![1]).not.toMatch(/style=/)
  return cls
}

const MONO = token('--font-mono')

describe('the unplanned card draws in the face it is sized for (#1818)', () => {
  it('has a mono face and a 9.5 px size to compare against', () => {
    expect(MONO).toContain('monospace')
    expect(token('--text-95')).toBe('9.5px')
  })

  it('first line: 9.5 px monospace', () => {
    const e = effective(classesOf(/<text([^>]*)>\{line1\}<\/text>/))
    expect(e.size).toBe('9.5px')
    expect(e.family).toBe(MONO)
  })

  it('first line keeps the alarm colour class', () => {
    expect(classesOf(/<text([^>]*)>\{line1\}<\/text>/)).toContain('alarm-t')
  })

  it('second line keeps its look: 9 px monospace', () => {
    const e = effective(classesOf(/<text([^>]*)>\{line2\}<\/text>/))
    expect(e.size).toBe('9px')
    expect(e.family).toBe(MONO)
  })
})

describe('other users of alarm-t keep their font (#1818)', () => {
  it('the class on its own sets no face and no size', () => {
    expect(effective(['alarm-t'])).toEqual({ size: undefined, family: undefined })
  })

  it('the trace chip verdict and call head are not given a font by the class', () => {
    expect(classesOf(/<text([^>]*)>\{call\.head\}<\/text>/)).toEqual(['alarm-t'])
    const chip = effective(classesOf(/<text([^>]*)>\{traceChip\.verdict\}<\/text>/))
    expect(chip.family).toBeUndefined()
  })
})
