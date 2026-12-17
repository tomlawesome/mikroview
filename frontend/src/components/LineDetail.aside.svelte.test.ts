// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 13c: LineDetail in `aside` mode, on its own (ruling Part 2 (b), (c)). Written from the spec alone.
// Names the builder provides:
//   LineDetail.svelte  props { event, deviceName, onClose, mode: 'sheet' | 'aside' }
//   aside mode         <aside aria-label="Line detail"> (a landmark, not a dialog: no scrim, no aria-modal, no trap);
//                      its heading is the one h1-h6 inside it, tabindex="-1", and takes focus when it mounts;
//                      the panel root carries class `line-detail`; one `[role=status]` inside it says what is shown
//                      (it names the line's source address) and changes when the event prop changes;
//                      Escape with focus inside, or the Close button (aria-label "Close"), calls onClose;
//                      a new event prop replaces the content and does not move focus.
// The shared rows (.row .k / .v, click-to-filter buttons) are the sheet's, so a value filters without closing.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Component } from 'svelte'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { appState } from '../lib/state.svelte'
import { emptyFilters, type FirewallEvent } from '../lib/types'
import { firewallEvent } from '../lib/testing/fixtures'

const found = import.meta.glob<{ default: Component<any> }>('./LineDetail.svelte')
async function load() {
  const f = found['./LineDetail.svelte']
  if (!f) throw new Error('LineDetail.svelte does not exist yet')
  return (await f()).default
}

function ev(over: Partial<FirewallEvent> = {}): FirewallEvent {
  return firewallEvent({
    id: 1,
    time: '2026-09-12T10:56:00.123Z',
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    srcIp: '203.0.113.10',
    srcPort: 51000,
    dstIp: '192.0.2.5',
    dstPort: 443,
    protocol: 'tcp',
    action: 'accept',
    ruleLabel: 'in-wan',
    chain: 'input',
    raw: 'input: in:ether1 src-mac aa:bb',
    ...over,
  })
}

async function mount(event = ev(), onClose = () => {}) {
  const LineDetail = await load()
  const view = render(LineDetail, { props: { mode: 'aside', event, deviceName: 'router1', onClose } })
  return { ...view, aside: view.getByRole('complementary', { name: 'Line detail' }) }
}
const headingOf = (el: HTMLElement) => el.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6')

afterEach(() => {
  cleanup()
  appState.filters = emptyFilters()
})

describe('LineDetail aside: a landmark, not a dialog (#1697 13c)', () => {
  it('is an <aside> labelled "Line detail" with the pane class', async () => {
    const { aside } = await mount()
    expect(aside.tagName).toBe('ASIDE')
    expect(aside.getAttribute('aria-label')).toBe('Line detail')
    expect(aside.classList.contains('line-detail') || !!aside.closest('.line-detail')).toBe(true)
  })

  it('has no dialog, no aria-modal, no scrim', async () => {
    const { container } = await mount()
    expect(container.querySelector('[role=dialog]')).toBeNull()
    expect(container.querySelector('[aria-modal]')).toBeNull()
    expect(container.querySelector('.scrim')).toBeNull()
  })

  it('does not trap Tab', async () => {
    const { aside } = await mount()
    const items = [...aside.querySelectorAll<HTMLElement>('button:not([disabled])')]
    const last = items[items.length - 1]
    last.focus()
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    last.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
  })

  it('shows the line: time to the millisecond, action, ports, protocol, device, chain, rule, as logged', async () => {
    const { aside } = await mount()
    const t = aside.textContent ?? ''
    expect(t).toContain('.123')
    expect(t).toContain('accept')
    expect(t).toContain('203.0.113.10')
    expect(t).toContain('51000')
    expect(t).toContain('192.0.2.5')
    expect(t).toContain('443')
    expect(t).toMatch(/tcp/i)
    expect(t).toContain('router1')
    expect(t).toContain('input')
    expect(t).toContain('in-wan')
    expect(t).toContain('input: in:ether1 src-mac aa:bb')
  })

  it('keeps what the sheet knows: source MAC, NAT, and the copy button', async () => {
    const { aside } = await mount(ev({ srcMac: 'AA:BB:CC:DD:EE:FF', natIp: '198.51.100.7', natPort: 4000 }))
    const t = aside.textContent ?? ''
    expect(t).toContain('AA:BB:CC:DD:EE:FF')
    expect(t).toContain('198.51.100.7:4000')
    expect(aside.querySelector('.natlookup')).toBeTruthy()
    expect(aside.querySelectorAll('button[aria-label^="Copy"], .copy-btn, [title^="Copy"]').length).toBeGreaterThan(0)
  })
})

describe('LineDetail aside: focus and status (#1697 13c)', () => {
  it('moves focus to the heading on open; the heading is tabindex -1', async () => {
    const { aside } = await mount()
    const h = headingOf(aside)
    expect(h).not.toBeNull()
    expect(h!.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(h)
  })

  it('Escape with focus in the panel calls onClose', async () => {
    const onClose = vi.fn()
    const { aside } = await mount(ev(), onClose)
    await fireEvent.keyDown(headingOf(aside)!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Close calls onClose', async () => {
    const onClose = vi.fn()
    const { getByRole } = await mount(ev(), onClose)
    await fireEvent.click(getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a second line replaces the content, leaves focus where it was, and the status names it', async () => {
    const { aside, rerender } = await mount()
    const status = aside.querySelector('[role=status]') as HTMLElement
    expect(status).not.toBeNull()
    const before = status.textContent
    const other = aside.querySelector<HTMLElement>('button.v')!
    other.focus()
    await rerender({ event: ev({ id: 2, srcIp: '198.51.100.99', sourceIp: '198.51.100.99', raw: 'second line' }) })
    flushSync()
    expect(aside.textContent).toContain('second line')
    expect(aside.textContent).not.toContain('input: in:ether1')
    expect(document.activeElement).toBe(other)
    expect(status.textContent).not.toBe(before)
    expect(status.textContent).toContain('198.51.100.99')
  })

  it('a click-to-filter value filters and does not close the panel', async () => {
    const onClose = vi.fn()
    const { aside } = await mount(ev(), onClose)
    const dev = [...aside.querySelectorAll<HTMLElement>('.row')].find((r) => r.querySelector('.k')?.textContent?.trim() === 'Device')!
    await fireEvent.click(dev.querySelector('button.v')!)
    expect(appState.filters.device).toBe('router1')
    expect(onClose).not.toHaveBeenCalled()
  })
})
