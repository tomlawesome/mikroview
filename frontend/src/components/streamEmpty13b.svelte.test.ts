// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 13b, "The empty Stream": written from the specification alone (/tmp/glass-plan/step-13b.md and
// part 4 of the extras ruling).
//
// When the buffer holds lines and the filter hides them all, LiveTable's `.empty` reads, in every theme and on the
// phone's card list as well as the table:
//   - role="status" (kept; the other readings keep what they have);
//   - a heading, "No lines match";
//   - a sentence built from the filter chips (buildFilterChips): "Nothing held in the last 40 min has source nas and
//     port 8291. Still following: a line that matches will arrive here." The duration is the whisper's ringHolds
//     (said "40 min" here, where the whisper says "40 m"); the terms read "label value", joined "a", "a and b",
//     "a, b and c" (no comma before the "and"); the last clause says "Held: ..." instead of "Still following: ..."
//     when the view is held (appState.autoscroll off, or appState.paused on);
//   - one button, "clear the filter", that clears every filter (appState.filters back to emptyFilters()) and moves
//     focus to the filter box.
// Names the builder must provide (the tests look for these):
//   - `.empty` holds an <h*> heading, a `<p>` sentence and a <button> named "clear the filter";
//   - the filter box is the one `input.fbtype` (FilterBar's existing class); focus lands on it.
// Every other empty reading is pinned word for word below, as it is today.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import type { ClientEvent } from '../lib/types'
import { emptyFilters } from '../lib/types'
import { formatTime } from '../lib/format'
import { clientEvent } from '../lib/testing/fixtures'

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

// dynamic, after the polyfills: a static import of lib/viewport.svelte would run before them
const { appState } = await import('../lib/state.svelte')
const { authState } = await import('../lib/auth.svelte')
const { viewportState } = await import('../lib/viewport.svelte')
const { wizardState } = await import('../lib/wizard.svelte')
const { default: LiveTable } = await import('./LiveTable.svelte')

const MIN = 60_000
let nextId = 1
function line(raw: string, receivedAt: number, over: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: nextId++,
    time: '2026-08-08T12:00:00Z',
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'input',
    raw,
    receivedAt,
    ...over,
  })
}

/** A buffer that reaches back 40 minutes: two lines, oldest first. */
function holdForty() {
  const now = Date.now()
  appState.events = [line('old', now - 40 * MIN), line('new', now)]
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
  viewportState.isMobile = false
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  viewportState.isMobile = false
})

const flat = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const emptyOf = (c: HTMLElement) => c.querySelector('.empty') as HTMLElement | null
const sentenceOf = (c: HTMLElement) => flat(emptyOf(c)?.querySelector('p')?.textContent)
const headingOf = (c: HTMLElement) => emptyOf(c)?.querySelector('h1, h2, h3, h4, h5, h6') ?? null
const buttonOf = (c: HTMLElement) =>
  [...(emptyOf(c)?.querySelectorAll('button') ?? [])].find((b) => flat(b.textContent) === 'clear the filter') ?? null

function mount() {
  const r = render(LiveTable, {})
  flushSync()
  return r
}

describe('the filtered-empty reading: heading, sentence, button (#1697 13b)', () => {
  it('is a status with a heading "No lines match", one sentence and one button', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = mount()
    const empty = emptyOf(container)
    expect(empty).not.toBeNull()
    // the live region is the heading line only (review: short text, changing on meaningful change)
    expect(headingOf(container)?.closest('[role]')?.getAttribute('role')).toBe('status')
    expect(empty?.querySelector('p')?.closest('[role=status]')).toBeNull()
    expect(empty?.querySelector('button')?.closest('[role=status]')).toBeNull()
    expect(flat(headingOf(container)?.textContent)).toBe('No lines match')
    expect(empty?.querySelectorAll('p').length).toBe(1)
    expect(empty?.querySelectorAll('button').length).toBe(1)
    expect(buttonOf(container)).not.toBeNull()
  })

  it('no longer says the one-line "No events match the current filters."', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = mount()
    expect(emptyOf(container)?.textContent).not.toContain('No events match the current filters.')
  })

  it('one term reads "has port 8291."', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toBe(
      'Nothing held in the last 40 min has port 8291. Still following: a line that matches will arrive here.',
    )
  })

  it('two terms read "has source nas and port 8291."', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), srcQuery: 'nas', port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toBe(
      'Nothing held in the last 40 min has source nas and port 8291. Still following: a line that matches will arrive here.',
    )
  })

  it('many terms read "has action drop, source nas and port 8291." in the chips\' order', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), action: 'drop', srcQuery: 'nas', port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toBe(
      'Nothing held in the last 40 min has action drop, source nas and port 8291. Still following: a line that matches will arrive here.',
    )
  })

  it('four terms join the same way: commas, then "and" before the last', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), action: 'drop', chain: 'forward', srcQuery: 'nas', port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toContain('has action drop, chain forward, source nas and port 8291.')
  })

  it('the terms are set in bold, the way the mock-up has them', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), srcQuery: 'nas', port: '8291' }
    const { container } = mount()
    const bold = [...(emptyOf(container)?.querySelectorAll('p b') ?? [])].map((b) => flat(b.textContent))
    expect(bold).toContain('40 min')
    expect(bold).toContain('nas')
    expect(bold).toContain('8291')
  })

  it('names the duration the buffer holds: 25 min when it reaches back 25 minutes', () => {
    const now = Date.now()
    appState.events = [line('old', now - 25 * MIN), line('new', now)]
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toContain('Nothing held in the last 25 min has port 8291.')
  })

  it('says "Still following" while the view follows', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = mount()
    expect(sentenceOf(container)).toContain('Still following: a line that matches will arrive here.')
    expect(sentenceOf(container)).not.toContain('Held:')
  })

  it('says "Held:" and not "Still following" when following is off', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    appState.autoscroll = false
    const { container } = mount()
    expect(sentenceOf(container)).toContain('Held:')
    expect(sentenceOf(container)).not.toContain('Still following')
    expect(sentenceOf(container)).toContain('Nothing held in the last 40 min has port 8291.')
  })

  it('says "Held:" and not "Still following" when the view is paused', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    appState.paused = true
    const { container } = mount()
    expect(sentenceOf(container)).toContain('Held:')
    expect(sentenceOf(container)).not.toContain('Still following')
  })

  it('shows no heading or button when the filter is not what empties the table', () => {
    appState.events = []
    appState.devices = [
      { id: 'r1', name: 'router1', configured: true, status: 'live', lastSeen: null, sourceIp: '192.0.2.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    const { container } = mount()
    expect(headingOf(container)).toBeNull()
    expect(buttonOf(container)).toBeNull()
  })

  it('a failed fetch outranks it, as before', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    appState.fetchFailed = true
    const { container } = mount()
    expect(container.querySelector('.failure-line')).not.toBeNull()
    expect(buttonOf(container)).toBeNull()
  })
})

describe('"clear the filter" (#1697 13b)', () => {
  it('clears every filter and brings the rows back', async () => {
    holdForty()
    appState.filters = {
      ...emptyFilters(),
      device: 'nope',
      action: 'drop',
      protocol: 'udp',
      chain: 'output',
      interface: 'ether9',
      srcQuery: 'nas',
      dstQuery: 'web',
      port: '8291',
      rule: 'no-such-rule',
    }
    const { container } = mount()
    expect(container.querySelectorAll('.row').length).toBe(0)
    await fireEvent.click(buttonOf(container) as HTMLElement)
    flushSync()
    expect(appState.filters).toEqual(emptyFilters())
    expect(emptyOf(container)).toBeNull()
    expect(container.querySelectorAll('.row').length).toBe(2)
  })

  it('moves focus to the filter box', async () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const box = document.createElement('input')
    box.className = 'fbtype'
    document.body.appendChild(box)
    const { container } = mount()
    expect(document.activeElement).not.toBe(box)
    await fireEvent.click(buttonOf(container) as HTMLElement)
    flushSync()
    expect(document.activeElement).toBe(box)
  })

  it('does not move focus when the empty state appears', () => {
    holdForty()
    const box = document.createElement('input')
    box.className = 'fbtype'
    document.body.appendChild(box)
    const other = document.createElement('button')
    document.body.appendChild(other)
    other.focus()
    const r = mount()
    appState.filters = { ...emptyFilters(), port: '8291' }
    flushSync()
    expect(emptyOf(r.container)).not.toBeNull()
    expect(document.activeElement).toBe(other)
  })
})

describe('the phone card list says the same words (#1697 13b)', () => {
  it('has the heading, the sentence and the button', async () => {
    viewportState.isMobile = true
    holdForty()
    appState.filters = { ...emptyFilters(), srcQuery: 'nas', port: '8291' }
    const { container } = mount()
    expect(container.querySelector('.card-mobile, .body')).not.toBeNull()
    expect(headingOf(container)?.closest('[role]')?.getAttribute('role')).toBe('status')
    expect(flat(headingOf(container)?.textContent)).toBe('No lines match')
    expect(sentenceOf(container)).toBe(
      'Nothing held in the last 40 min has source nas and port 8291. Still following: a line that matches will arrive here.',
    )
    const box = document.createElement('input')
    box.className = 'fbtype'
    document.body.appendChild(box)
    await fireEvent.click(buttonOf(container) as HTMLElement)
    flushSync()
    expect(appState.filters).toEqual(emptyFilters())
    expect(document.activeElement).toBe(box)
  })
})

// The other readings keep their words, order and plain (role-less) `.empty` box. Pinned as they are at e1f4774fb.
describe('the other empty readings are word for word what they were (#1697 13b)', () => {
  const only = (c: HTMLElement) => {
    const e = emptyOf(c)
    expect(e).not.toBeNull()
    expect(e?.getAttribute('role')).toBeNull()
    expect(e?.querySelector('h1, h2, h3, h4, h5, h6, button')).toBeNull()
    return flat(e?.textContent)
  }
  const oneDevice = () => {
    appState.devices = [
      { id: 'r1', name: 'router1', configured: true, status: 'live', lastSeen: null, sourceIp: '192.0.2.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
  }

  it('waiting: "Waiting for events…"', () => {
    oneDevice()
    expect(only(mount().container)).toBe('Waiting for events…')
  })

  it('first run, admin', () => {
    authState.role = 'admin'
    expect(only(mount().container)).toBe(
      'No devices have sent anything yet — your account menu ▸ Run setup… to point a router at MikroView.',
    )
  })

  it('first run, viewer', () => {
    authState.role = 'user'
    expect(only(mount().container)).toBe('No devices have sent anything yet. Ask an administrator to run setup.')
  })

  it('wiped here', () => {
    const wiped = Date.UTC(2026, 7, 8, 12, 34, 56)
    appState.wipedAt = wiped
    oneDevice()
    expect(only(mount().container)).toBe(
      `Nothing since ${formatTime(new Date(wiped).toISOString())} — wiped here, by you · the server's ring still holds every line`,
    )
  })

  it('wiped outranks first run and waiting', () => {
    appState.wipedAt = Date.UTC(2026, 7, 8, 12, 34, 56)
    authState.role = 'admin'
    expect(only(mount().container)).toMatch(/^Nothing since .* — wiped here, by you/)
  })

  it('failed: the shared failure line, with its words', () => {
    appState.fetchFailed = true
    const { container } = mount()
    const f = container.querySelector('.failure-line')
    expect(flat(f?.textContent)).toContain('Could not load events from the server — this is not a confirmed empty result.')
    expect(f?.getAttribute('role')).toBe('alert')
    expect(container.querySelector('.empty')).toBeNull()
  })

  it('failed outranks wiped and first run', () => {
    appState.fetchFailed = true
    appState.wipedAt = Date.now()
    authState.role = 'admin'
    const { container } = mount()
    expect(container.querySelector('.failure-line')).not.toBeNull()
    expect(container.querySelector('.empty')).toBeNull()
  })

  it('still loading: ghost rows, no text', () => {
    appState.initialLoadDone = false
    const { container } = mount()
    expect(container.querySelector('.ghost-rows')).not.toBeNull()
    expect(container.querySelector('.empty')).toBeNull()
  })

  it('a message handed in by the caller replaces the reading, as it did', () => {
    holdForty()
    appState.filters = { ...emptyFilters(), port: '8291' }
    const { container } = render(LiveTable, { props: { emptyMessage: 'Nothing here.' } })
    flushSync()
    expect(only(container)).toBe('Nothing here.')
  })

  it('the same words on the phone card list', () => {
    viewportState.isMobile = true
    oneDevice()
    expect(only(mount().container)).toBe('Waiting for events…')
    cleanup()
    appState.wipedAt = Date.UTC(2026, 7, 8, 12, 34, 56)
    expect(only(mount().container)).toMatch(/^Nothing since .* — wiped here, by you · the server's ring still holds every line$/)
    cleanup()
    appState.wipedAt = null
    appState.devices = []
    authState.role = 'user'
    expect(only(mount().container)).toBe('No devices have sent anything yet. Ask an administrator to run setup.')
  })
})
