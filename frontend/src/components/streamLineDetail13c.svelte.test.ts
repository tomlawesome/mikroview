// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 13c, "Line detail in Stream": LiveTable with the Line detail panel, written from the spec alone (/tmp/1697-notes.md,
// Part 2 (a)-(c), "One addition to decision 7", 13c; owner answer 32a: the side panel is Glass only).
//
// The applied theme's parts are themeLoader.parts. `{ lineDetail: 'aside' }` is Glass's; undefined is Atlas II.
// Names the builder provides:
//   LiveTable    when the theme asks for 'aside' and viewportState.isMobile is false, a chosen row opens
//                <aside aria-label="Line detail"> (class `line-detail`) beside `.table-wrap`; otherwise the sheet
//                (role=dialog "Event detail"), as today. Choosing a row sets appState.autoscroll false.
//   the time cell  `.time-btn` of the chosen row carries aria-expanded="true" and aria-controls (the aside's id); other
//                time cells carry no aria-expanded. Enter or Space on it chooses the row.
//   the panel    heading (h1-h6, tabindex -1) takes focus on open; Escape inside it, and its Close button, close it and
//                focus the chosen row's `.time-btn`, or the table's first row's `.time-btn` if that row left the buffer;
//                its `[role=status]` names the source address of the line shown; `.row` rows inside it as in the sheet;
//                "Open flags on this source" lists the open flags on the line's source, each an `a` link; none shown
//                when the source has none.
// Not tested here (the builder checks them live): the 560 px scene-width fallback, keyboard walk, cut counter, long
// tasks, the 540 x 860 look.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { emptyFilters, type ClientEvent } from '../lib/types'
import { clientEvent, flag } from '../lib/testing/fixtures'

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

const { appState } = await import('../lib/state.svelte')
const { authState } = await import('../lib/auth.svelte')
const { viewportState } = await import('../lib/viewport.svelte')
const { flagsState } = await import('../lib/flags.svelte')
const { themeLoader } = await import('../themes/loader.svelte')
const { default: LiveTable } = await import('./LiveTable.svelte')

let nextId = 1
function line(raw: string, over: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: nextId++,
    time: '2026-08-08T12:00:00Z',
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    srcIp: '203.0.113.10',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'input',
    raw,
    receivedAt: Date.now(),
    ...over,
  })
}

const ASIDE = { lineDetail: 'aside' } as unknown as NonNullable<typeof themeLoader.parts>

function setThree() {
  appState.events = [
    line('first line', { srcIp: '203.0.113.11', sourceIp: '203.0.113.11' }),
    line('second line', { srcIp: '203.0.113.12', sourceIp: '203.0.113.12' }),
    line('third line', { srcIp: '203.0.113.13', sourceIp: '203.0.113.13' }),
  ]
}

beforeEach(() => {
  appState.autoscroll = true
  appState.paused = false
  appState.events = []
  appState.filters = emptyFilters()
  appState.frozenPool = null
  appState.fetchFailed = false
  appState.initialLoadDone = true
  appState.devices = []
  appState.wipedAt = null
  authState.role = ''
  flagsState.list = []
  viewportState.isMobile = false
  themeLoader.parts = ASIDE
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  viewportState.isMobile = false
  themeLoader.parts = undefined
})

function mount() {
  const r = render(LiveTable, {})
  flushSync()
  return r
}
const timeBtns = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.row .time-btn')]
const asideOf = (c: HTMLElement) => c.ownerDocument.querySelector<HTMLElement>('aside[aria-label="Line detail"]')
const headingOf = (el: HTMLElement) => el.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6')
const dialogOf = () => document.querySelector('[role=dialog]')
// the table lists newest first or oldest first; find the cell by the row's text
function timeBtnOf(c: HTMLElement, raw: string) {
  const row = [...c.querySelectorAll<HTMLElement>('.row')].find((r) => r.getAttribute('title')?.includes(raw))
  if (!row) throw new Error(`no row for ${raw}`)
  return row.querySelector<HTMLElement>('.time-btn')!
}
async function choose(c: HTMLElement, raw: string) {
  const b = timeBtnOf(c, raw)
  b.focus()
  await fireEvent.keyDown(b, { key: 'Enter' })
  flushSync()
  return b
}

describe('aside under a theme that asks for it (#1697 13c)', () => {
  it('opens <aside aria-label="Line detail"> and no dialog, no scrim', async () => {
    setThree()
    const { container } = mount()
    expect(asideOf(container)).toBeNull()
    await choose(container, 'second line')
    const aside = asideOf(container)!
    expect(aside).not.toBeNull()
    expect(aside.textContent).toContain('second line')
    expect(dialogOf()).toBeNull()
    expect(document.querySelector('.scrim')).toBeNull()
    expect(document.querySelector('.line-detail')).not.toBeNull()
  })

  it('sets aria-expanded and aria-controls on the chosen time cell only', async () => {
    setThree()
    const { container } = mount()
    const btn = await choose(container, 'second line')
    const aside = asideOf(container)!
    expect(aside.id).not.toBe('')
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    expect(btn.getAttribute('aria-controls')).toBe(aside.id)
    for (const other of timeBtns(container).filter((b) => b !== btn)) {
      expect(other.hasAttribute('aria-expanded')).toBe(false)
      expect(other.hasAttribute('aria-controls')).toBe(false)
    }
  })

  it('moves focus to the heading on open', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    const h = headingOf(asideOf(container)!)!
    expect(h.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(h)
  })

  it('Escape with focus in the panel closes it and returns focus to the time cell', async () => {
    setThree()
    const { container } = mount()
    const btn = await choose(container, 'second line')
    await fireEvent.keyDown(headingOf(asideOf(container)!)!, { key: 'Escape' })
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(document.activeElement).toBe(btn)
    expect(btn.hasAttribute('aria-expanded')).toBe(false)
  })

  it('Close closes it and returns focus to the time cell', async () => {
    setThree()
    const { container } = mount()
    const btn = await choose(container, 'second line')
    await fireEvent.click(asideOf(container)!.querySelector('button[aria-label="Close"]')!)
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(document.activeElement).toBe(btn)
  })

  it('choosing a second row replaces the content without moving focus, and the status speaks', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    const status = asideOf(container)!.querySelector('[role=status]') as HTMLElement
    const before = status.textContent
    const second = await choose(container, 'third line')
    const aside = asideOf(container)!
    expect(aside.textContent).toContain('third line')
    expect(aside.textContent).not.toContain('second line')
    expect(document.activeElement).toBe(second)
    expect(status.textContent).not.toBe(before)
    expect(status.textContent).toContain('203.0.113.13')
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expect(timeBtnOf(container, 'second line').hasAttribute('aria-expanded')).toBe(false)
  })

  it('a row that leaves the buffer keeps the panel showing its line; Escape then focuses the first row', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    appState.events = appState.events.filter((e) => e.raw !== 'second line')
    flushSync()
    const aside = asideOf(container)!
    expect(aside).not.toBeNull()
    expect(aside.textContent).toContain('second line')
    expect(timeBtns(container).some((b) => b.getAttribute('aria-expanded') === 'true')).toBe(false)
    await fireEvent.keyDown(headingOf(aside)!, { key: 'Escape' })
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(document.activeElement).toBe(timeBtns(container)[0])
  })

  it('turns following off when a line is chosen', async () => {
    setThree()
    const { container } = mount()
    expect(appState.autoscroll).toBe(true)
    await choose(container, 'second line')
    expect(appState.autoscroll).toBe(false)
  })

  it('does not hold the stream: new lines still arrive in the table while open', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    expect(appState.streamHeld).toBe(false)
    expect(appState.paused).toBe(false)
  })

  it('lists open flags on the line\'s source as links, and none when there are none', async () => {
    setThree()
    flagsState.list = [flag({ id: 'f-9', target: '203.0.113.12' })]
    const { container } = mount()
    await choose(container, 'second line')
    const aside = asideOf(container)!
    expect(aside.textContent).toContain('Open flags on this source')
    expect(aside.querySelectorAll('a').length).toBeGreaterThan(0)
    await choose(container, 'third line')
    expect(asideOf(container)!.textContent).not.toContain('Open flags on this source')
  })

  it('a click-to-filter value in the panel filters and keeps the panel open', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    const aside = asideOf(container)!
    const chain = [...aside.querySelectorAll<HTMLElement>('.row')].find((r) => r.querySelector('.k')?.textContent?.trim() === 'Chain')!
    await fireEvent.click(chain.querySelector('button.v')!)
    flushSync()
    expect(appState.filters.chain).toBe('input')
    expect(asideOf(container)).not.toBeNull()
  })
})

// Review of 13c: choosing a line turns following off but does not hold the stream, so the filtered-empty sentence must
// not say "Held" (LiveTable read `!appState.autoscroll` alone). Held is a pause or a held stream, not a line chosen.
describe('the filtered-empty reading with a line chosen (#1697 13c review)', () => {
  const sentence = (c: HTMLElement) => (c.querySelector('.empty p')?.textContent ?? '').replace(/\s+/g, ' ')

  it('uses the following wording, not "Held", when a line is chosen and the stream is not held', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    expect(appState.autoscroll).toBe(false)
    expect(appState.streamHeld).toBe(false)
    appState.filters = { ...emptyFilters(), port: '8291' } // a value that matches no row
    flushSync()
    expect(container.querySelector('.empty')).not.toBeNull()
    expect(asideOf(container)).not.toBeNull()
    expect(sentence(container)).toContain('Still following: a line that matches will arrive here.')
    expect(sentence(container)).not.toContain('Held:')
  })

  it('still says "Held" when the stream is paused with a line chosen', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    appState.paused = true
    appState.filters = { ...emptyFilters(), port: '8291' }
    flushSync()
    expect(sentence(container)).toContain('Held: a line that matches will arrive here.')
  })
})

describe('the way in and the table\'s own filters stay as they are (#1697 13c)', () => {
  it('only the time cell opens a line: clicking other cells or the row does not', async () => {
    setThree()
    const { container } = mount()
    const row = container.querySelector<HTMLElement>('.row')!
    await fireEvent.click(row)
    await fireEvent.mouseUp(row)
    const action = row.querySelector<HTMLElement>('.cell.action')!
    await fireEvent.click(action)
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(dialogOf()).toBeNull()
  })

  it('click-to-filter in the table works with the panel open', async () => {
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    const dev = container.querySelector<HTMLElement>('.row .device-btn')!
    await fireEvent.keyDown(dev, { key: 'Enter' })
    flushSync()
    expect(appState.filters.device).toBe('router1')
    expect(asideOf(container)).not.toBeNull()
  })
})

describe('the sheet where the side panel does not apply (#1697 13c; owner 32a)', () => {
  it('Atlas II (no lineDetail) opens the sheet, as today, and leaves following alone', async () => {
    themeLoader.parts = undefined
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    expect(asideOf(container)).toBeNull()
    expect(dialogOf()?.getAttribute('aria-label')).toBe('Event detail')
    expect(timeBtnOf(container, 'second line').hasAttribute('aria-expanded')).toBe(false)
    expect(appState.autoscroll).toBe(true)
  })

  it('a theme with parts but no lineDetail opens the sheet', async () => {
    themeLoader.parts = {} as NonNullable<typeof themeLoader.parts>
    setThree()
    const { container } = mount()
    await choose(container, 'second line')
    expect(asideOf(container)).toBeNull()
    expect(dialogOf()).not.toBeNull()
  })

  it('at a narrow width (isMobile) the sheet opens, not the aside, even under an aside theme', async () => {
    viewportState.isMobile = true
    setThree()
    const { container } = mount()
    const card = container.querySelectorAll<HTMLElement>('button.card')[0]
    expect(card).toBeTruthy()
    await fireEvent.click(card)
    flushSync()
    expect(asideOf(container)).toBeNull()
    expect(dialogOf()?.getAttribute('aria-label')).toBe('Event detail')
  })
})
