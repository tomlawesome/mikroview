// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import type { Component } from 'svelte'
import { render } from '@testing-library/svelte'
import { expectFocusInside, expectTabWraps, focusedTrigger } from './dialogKit'
import type { FirewallEvent } from '../lib/types'
import { firewallEvent } from '../lib/testing/fixtures'

function makeEvent(overrides: Partial<FirewallEvent> = {}): FirewallEvent {
  return firewallEvent({
    id: 1,
    time: '2026-09-12T10:56:00Z',
    deviceId: 'router1',
    sourceIp: '203.0.113.10',
    action: 'natted',
    ruleLabel: 'nat-out',
    chain: 'srcnat',
    raw: 'srcnat: in:bridge-lan out:ether1',
    ...overrides,
  })
}

// #1697 step 13c: EventDetailSheet's tests, unchanged in what they check, run against LineDetail in `sheet` mode (the
// old file stays as it is). LineDetail takes a `mode` prop, 'sheet' | 'aside'. LineDetail.svelte does not exist yet;
// the glob lets this file fail by name instead of failing to compile.
const found = import.meta.glob<{ default: Component<any> }>('./LineDetail.svelte')
async function load() {
  const f = found['./LineDetail.svelte']
  if (!f) throw new Error('LineDetail.svelte does not exist yet')
  return (await f()).default
}
const LineDetail = await load().catch(() => null as unknown as Component<any>)
const rend = (props: Record<string, unknown>) => {
  if (!LineDetail) throw new Error('LineDetail.svelte does not exist yet')
  return render(LineDetail, { props: { mode: 'sheet', ...props } })
}

// #1151: every row in the sheet is a flex box with
// `justify-content: space-between` -- a key on the left, the value on
// the right. That holds only while the row has exactly two children, and
// NAT had three (value, lookup button, key), which parked its value in
// the middle of the row while every other value sat on the right edge.
describe('LineDetail sheet NAT row (#1151)', () => {
  it('keeps the NAT value and its lookup trigger together in one .v-group', () => {
    const { container } = rend({
        event: makeEvent({ natIp: '203.0.113.7', natPort: 51512 }),
        deviceName: 'router1',
        onClose: () => {},
      })

    const natRow = [...container.querySelectorAll('.row')].find(
      (row) => row.querySelector('.k')?.textContent?.trim() === 'NAT',
    )
    expect(natRow).toBeTruthy()
    expect(natRow?.children.length).toBe(2)

    const group = natRow?.querySelector('.v-group')
    expect(group?.querySelector('.v.accent')?.textContent).toContain('203.0.113.7:51512')
    expect(group?.querySelector('.natlookup')).toBeTruthy()
  })

  it('lays every other row out the same way -- two children, value last', () => {
    const { container } = rend({
        event: makeEvent({ srcIp: '192.0.2.2', dstIp: '203.0.113.5', dstPort: 443, natIp: '203.0.113.7' }),
        deviceName: 'router1',
        onClose: () => {},
      })

    for (const row of container.querySelectorAll('.row')) {
      expect(row.children.length, `${row.querySelector('.k')?.textContent} row`).toBe(2)
    }
  })
})

// #1539 C3 (decision 19a): an aria-modal dialog owns focus -- it moves in
// on open, Tab wraps inside it, and closing hands focus back to what
// opened it.
describe('LineDetail sheet owns focus (#1539 C3)', () => {
  function mount() {
    const trigger = focusedTrigger()
    const view = rend({ event: makeEvent(), deviceName: 'router1', onClose: () => {} })
    return { trigger, view, sheet: view.getByRole('dialog', { name: 'Event detail' }) }
  }

  it('moves focus inside on open and wraps Tab and Shift+Tab at its ends', () => {
    const { trigger, sheet } = mount()
    expectFocusInside(sheet)
    expectTabWraps(sheet)
    trigger.remove()
  })

  it('hands focus back to the trigger when it closes', () => {
    const { trigger, view, sheet } = mount()
    sheet.querySelector<HTMLElement>('button.close')!.focus()
    expect(document.activeElement).not.toBe(trigger)
    view.unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})
