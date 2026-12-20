// SPDX-License-Identifier: AGPL-3.0-only
//
// #1722: the Stream table renders and layers every row on each repaint. Ruling (2026-12-14, #1714 ruling 2): render
// skipping, `content-visibility: auto` with `contain-intrinsic-size` on the rows, in LiveTable.svelte and
// EventRow.svelte only; no list windowing (it would change Ctrl+F and the scrollbar).
//
// jsdom applies no stylesheet and does no layout (test.css is off), so, as LiveTable.svelte.test.ts does, the CSS
// claims are read from the component source (`?raw`); what jsdom can show (every row stays in the DOM, no windowing)
// is shown on a mount. The browser half (skipped rows, layer count) is frontend/scripts/live-stream-rowskip.mjs.
//
// Row heights as drawn today: Atlas II 9px + 9px padding, 14px * 1.4 line, 1px rule = 38.6px. contain-intrinsic-size
// must match it, or the scrollbar jumps as rows come into view. A pack's own row size is its own test's (#1764).
import { beforeEach, describe, expect, it } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { emptyFilters } from '../lib/types'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { groupModeState } from '../lib/groupMode.svelte'
import { flagsState } from '../lib/flags.svelte'
import { COLUMNS, columnState } from '../lib/columns.svelte'
import { clientEvent } from '../lib/testing/fixtures'
import liveTableSource from './LiveTable.svelte?raw'
import eventRowSource from './EventRow.svelte?raw'

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

const { default: LiveTable } = await import('./LiveTable.svelte')

/** The `<style>` text of a component. */
const styleOf = (src: string) => src.slice(src.indexOf('<style>') + 7)

/** [selector, body] of each rule in `css` whose selector matches `sel` (comments stripped; flat rules only). */
function rules(css: string, sel: RegExp): Array<[string, string]> {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Array<[string, string]> = []
  for (const m of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim()
    if (sel.test(selector)) out.push([selector, m[2]])
  }
  return out
}

const bothSources = [
  ['EventRow.svelte', eventRowSource],
  ['LiveTable.svelte', liveTableSource],
] as const
const pxIn = (decl: string) => [...decl.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]))

/** The base `.row` rules (no theme, no state), in EventRow and LiveTable alike. */
const baseRow = () =>
  bothSources.flatMap(([, src]) => rules(styleOf(src), /^(?::global\()?\.row\)?$/).map((r) => r[1])).join(';')

describe('Stream rows skip rendering offscreen (#1722)', () => {
  it('the row is a box that content-visibility can act on, not display: contents', () => {
    // content-visibility has no effect on an element that generates no box; `.row` is `display: contents` today
    // (the shared flat grid, #729), so the row has to become a box (a subgrid row, say) for skipping to apply
    const body = baseRow()
    expect(body).not.toMatch(/display:\s*contents/)
  })

  it('the row carries content-visibility: auto', () => {
    expect(baseRow()).toMatch(/content-visibility:\s*auto\b/)
  })

  it('no rule turns skipping off or hides rows outright', () => {
    for (const [, src] of bothSources)
      expect(styleOf(src)).not.toMatch(/content-visibility:\s*(visible|hidden)/)
  })

  it('Atlas II: contain-intrinsic-size is the row height as drawn (about 38.6px)', () => {
    const decl = baseRow().match(/contain-intrinsic-(?:block-)?(?:size|height):[^;]*/g)?.join(' ') ?? ''
    expect(decl, 'a contain-intrinsic-size declaration on .row').not.toBe('')
    const px = pxIn(decl)
    expect(px.length).toBeGreaterThan(0)
    // 37..41: the height (a width of any size beside it is allowed in the two-value form)
    expect(px.some((v) => v >= 37 && v <= 41)).toBe(true)
  })

  it('the intrinsic size is the "auto" form, so a row that has been seen keeps its measured height', () => {
    expect(baseRow()).toMatch(/contain-intrinsic-(?:block-)?(?:size|height):[^;]*\bauto\b/)
  })
})

describe('the sticky Time and Rule cells are unchanged (#1722)', () => {
  const cellRule = (cls: string) =>
    rules(styleOf(eventRowSource), new RegExp(`^\\.(?:cell\\.)?${cls}$`)).map((r) => r[1]).join(';')

  it('Time stays sticky at the left edge, Rule at the right, above their neighbours', () => {
    const time = cellRule('time')
    expect(time).toMatch(/position:\s*sticky/)
    expect(time).toMatch(/left:\s*0/)
    expect(time).toMatch(/z-index:\s*1/)
    const rule = cellRule('rule')
    expect(rule).toMatch(/position:\s*sticky/)
    expect(rule).toMatch(/right:\s*0/)
    expect(rule).toMatch(/z-index:\s*1/)
  })

  it('the fix adds no layer hint of its own to rows or cells (will-change, translateZ, backdrop-filter)', () => {
    for (const [, src] of bothSources) {
      const css = styleOf(src)
      for (const [sel, body] of rules(css, /\.(row|cell|time|rule)\b/))
        expect(body, sel).not.toMatch(/will-change|translate3d|translateZ|backdrop-filter/)
    }
  })
})

describe('no list windowing: Ctrl+F, selection and the scrollbar keep working (#1722)', () => {
  beforeEach(() => {
    appState.autoscroll = true
    appState.paused = false
    appState.filters = emptyFilters()
    appState.frozenPool = null
    appState.fetchFailed = false
    appState.initialLoadDone = true
    appState.devices = []
    appState.wipedAt = null
    authState.role = ''
    groupModeState.enabled = false
    flagsState.list = []
    columnState.visible = Object.fromEntries(COLUMNS.map((c) => [c.key, true]))
  })

  it('every row is in the DOM, each with its Time cell, and none is a spacer or placeholder', () => {
    const n = 120
    appState.events = Array.from({ length: n }, (_, i) =>
      clientEvent({ id: i + 1, time: '2026-08-08T12:00:00Z', deviceId: 'router1', sourceIp: '203.0.113.10', raw: `skip-${i}` }),
    )
    const { container, unmount } = render(LiveTable)
    flushSync()
    const rows = container.querySelectorAll('.row')
    expect(rows.length).toBe(n)
    for (const row of rows) {
      expect(row.querySelector('.cell.time')).not.toBeNull()
      expect(row.textContent).toContain('router1') // Ctrl+F finds text in any row: it is in the document
      expect(row.hasAttribute('hidden')).toBe(false)
      expect((row as HTMLElement).style.display).not.toBe('none')
    }
    unmount()
  })

  it('the cells of a row are inside the row element, so skipping the row skips them', () => {
    appState.events = [clientEvent({ id: 1, time: '2026-08-08T12:00:00Z', deviceId: 'router1', raw: 'nest' })]
    const { container, unmount } = render(LiveTable)
    flushSync()
    const row = container.querySelector('.row')!
    expect(row.querySelectorAll(':scope > .cell').length).toBe(columnState.visibleColumns.length)
    unmount()
  })
})
