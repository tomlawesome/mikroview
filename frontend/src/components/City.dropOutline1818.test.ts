// SPDX-License-Identifier: AGPL-3.0-only
// #1818: the word "dropped" at the router is outlined like the other
// words drawn over the city. jsdom has no layout, so this reads
// City.svelte's own CSS and works out what wins for each element.
import { describe, expect, it } from 'vitest'
import source from './City.svelte?raw'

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

function effective(classes: string[], props: string[]): Record<string, string | undefined> {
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
  const res: Record<string, string | undefined> = {}
  for (const p of props) for (const h of hits) if (h.decl[p]) res[p] = h.decl[p]
  return res
}

const OUTLINE = ['stroke', 'stroke-width', 'paint-order', 'stroke-linejoin']
const WANT = { stroke: 'var(--bg)', 'stroke-width': '3.4px', 'paint-order': 'stroke', 'stroke-linejoin': 'round' }

describe('"dropped" at the router is outlined (#1818)', () => {
  it('the three outlined words still carry the outline', () => {
    for (const c of ['door-t', 'note-t', 'ghost-t']) expect(effective([c], OUTLINE)).toEqual(WANT)
  })

  it('drop-t has the same outline as door-t', () => {
    expect(effective(['drop-t'], OUTLINE)).toEqual(WANT)
    expect(effective(['drop-t'], OUTLINE)).toEqual(effective(['door-t'], OUTLINE))
  })

  it('the alarm variant has it too', () => {
    expect(effective(['drop-t', 'alarm-t'], OUTLINE)).toEqual(WANT)
  })

  it('the element is still drawn with the drop-t class, alarm variant on dl.alarm', () => {
    expect(source).toMatch(/class="drop-t" class:alarm-t=\{dl\.alarm\}/)
  })
})

describe('colours are unchanged (#1818)', () => {
  it('drop-t is --drop, the alarm variant --alarm', () => {
    expect(effective(['drop-t'], ['fill']).fill).toBe('var(--drop)')
    expect(effective(['drop-t', 'alarm-t'], ['fill']).fill).toBe('var(--alarm)')
  })

  it('the other words keep their colours', () => {
    expect(effective(['door-t'], ['fill']).fill).toBe('var(--fg-dim)')
    expect(effective(['note-t'], ['fill']).fill).toBe('var(--fg-dim)')
    expect(effective(['ghost-t'], ['fill']).fill).toBe('var(--fg-dim)')
  })

  it('drop-t keeps its font', () => {
    expect(effective(['drop-t'], ['font']).font).toBe('600 var(--text-95) var(--font-mono)')
  })
})
