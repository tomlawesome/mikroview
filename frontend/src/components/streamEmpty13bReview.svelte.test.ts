// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 13b review fixes: no terms means the old reading; focus after "clear the filter" never lands on <body>.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { emptyFilters } from '../lib/types'
import { clientEvent } from '../lib/testing/fixtures'

if (!window.matchMedia) {
  window.matchMedia = ((query: string) =>
    ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList)
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
const { appState } = await import('../lib/state.svelte')
const { viewportState } = await import('../lib/viewport.svelte')
const { default: LiveTable } = await import('./LiveTable.svelte')

beforeEach(() => {
  appState.autoscroll = true
  appState.paused = false
  appState.filters = emptyFilters()
  appState.fetchFailed = false
  appState.initialLoadDone = true
  appState.devices = []
  appState.wipedAt = null
  viewportState.isMobile = false
  const now = Date.now()
  appState.events = [clientEvent({ id: 1, receivedAt: now - 5 * 60_000 }), clientEvent({ id: 2, receivedAt: now })]
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  viewportState.isMobile = false
})

describe('review fixes (#1697 13b)', () => {
  it('with nothing to name (regex flag, no pattern) it is the old reading: no heading, no button', () => {
    // every line hidden by something that is not a chip
    appState.filters = { ...emptyFilters(), ruleRegex: true } as typeof appState.filters
    appState.events = []
    appState.devices = []
    // a buffer that holds lines, but a view that shows none and has no terms
    appState.events = [clientEvent({ id: 1, receivedAt: Date.now() })]
    const { container } = render(LiveTable, { props: { events: [] } })
    flushSync()
    const e = container.querySelector('.empty')
    expect(e?.textContent?.trim()).toBe('No events match the current filters.')
    expect(e?.querySelector('h1,h2,h3,h4,h5,h6,button')).toBeNull()
    expect(e?.getAttribute('role')).toBeNull()
  })

  it('on the phone with no filter box, focus goes to the drawer button, never body', async () => {
    viewportState.isMobile = true
    appState.filters = { ...emptyFilters(), port: '8291' }
    const trigger = document.createElement('button')
    trigger.className = 'trigger'
    const row = document.createElement('div')
    row.className = 'mobile-row'
    row.appendChild(trigger)
    document.body.appendChild(row)
    const { container } = render(LiveTable, {})
    flushSync()
    const btn = [...container.querySelectorAll('.empty button')].find((b) => b.textContent?.trim() === 'clear the filter')
    await fireEvent.click(btn as HTMLElement)
    flushSync()
    expect(document.activeElement).toBe(trigger)
  })

  it('with no box and no drawer button, focus still leaves body (the page heading)', async () => {
    appState.filters = { ...emptyFilters(), port: '8291' }
    const h = document.createElement('h1')
    h.textContent = 'Stream'
    document.body.appendChild(h)
    const { container } = render(LiveTable, {})
    flushSync()
    await fireEvent.click(container.querySelector('.empty button') as HTMLElement)
    flushSync()
    expect(document.activeElement).toBe(h)
  })

  it('a filter the server applied (empty buffer, a rule term) reads as filtered-empty, not "Waiting for events…"', async () => {
    appState.events = []
    appState.filters = { ...emptyFilters(), rule: 'no-such-rule-zz' }
    const { container } = render(LiveTable, {})
    flushSync()
    const e = container.querySelector('.empty')
    expect(e?.querySelector('h2')?.textContent?.trim()).toBe('No lines match')
    expect(e?.querySelector('p')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Nothing held has rule no-such-rule-zz. Still following: a line that matches will arrive here.',
    )
    expect(e?.textContent).not.toContain('Waiting for events')
    await fireEvent.click(e?.querySelector('button') as HTMLElement)
    flushSync()
    expect(appState.filters).toEqual(emptyFilters())
  })

  it('an empty buffer with no filter term still waits', () => {
    appState.events = []
    appState.devices = [{ id: 'r1', name: 'router1', configured: true, status: 'live', lastSeen: null, sourceIp: '192.0.2.1', eventCount: 0 }] as unknown as (typeof appState)['devices']
    const { container } = render(LiveTable, {})
    flushSync()
    expect(container.querySelector('.empty')?.textContent?.trim()).toBe('Waiting for events…')
  })
})
