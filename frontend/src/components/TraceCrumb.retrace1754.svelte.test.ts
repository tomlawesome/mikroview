// SPDX-License-Identifier: AGPL-3.0-only

// #1754: re-tracing from the trace list with the keyboard (pick another
// row with the arrow keys, then Enter) must not strand the keyboard. The
// list stays on screen, or focus comes back to the chosen row once the
// new answer lands, and the next ArrowDown moves on to the following row.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync, tick } from 'svelte'

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchTrace: vi.fn(),
}))
import { fetchTrace, type TraceResponse } from '../lib/api'
import { mapTraceState } from '../lib/mapTrace.svelte'
import type { FirewallEvent } from '../lib/types'
import TraceCrumb from './TraceCrumb.svelte'

function ev(id: number): FirewallEvent {
  return {
    id,
    time: `2026-09-09T22:0${id}:31Z`,
    deviceId: 'rb5009',
    sourceIp: '192.0.2.1',
    action: 'drop',
    ruleLabel: '17',
    ruleName: '#17 default drop',
    chain: 'forward',
    inInterface: 'vlan-iot',
    outInterface: 'bridge-lan',
    protocol: 'tcp',
    srcIp: '192.0.2.10',
    dstIp: '192.0.2.20',
    dstPort: 445,
    srcHostName: 'iot-1',
    dstHostName: 'lan-1',
    raw: '',
  } as FirewallEvent
}

const lineEvents = [ev(1), ev(2), ev(3), ev(4)]

function answer(tracedId: number): TraceResponse {
  return {
    found: true,
    verdict: 'refused',
    event: lineEvents.find((e) => e.id === tracedId)!,
    like: 3,
    srcSeen: 0,
    dstReached: 0,
    sameLine: lineEvents,
    sameMinute: [],
    sameMinuteTotal: 0,
  } as TraceResponse
}

const picker = (c: HTMLElement) => c.querySelector('.picker')
const rows = (c: HTMLElement) => [...c.querySelectorAll<HTMLButtonElement>('.picker .row')]

// The component's own markup has no theme switch; the data-theme
// attribute is what theme CSS keys on, so the flow is run under each (a
// pack's own half sits in its folder; #1764).
describe.each(['default', 'quartz'])('keyboard re-trace from the trace list (#1754), theme %s', (theme) => {
  beforeEach(() => {
    document.documentElement.dataset.theme = theme
    vi.mocked(fetchTrace).mockReset()
  })
  afterEach(() => {
    mapTraceState.clear()
    delete document.documentElement.dataset.theme
  })

  it('keeps the arrow keys moving through the list after Enter on another row', async () => {
    vi.mocked(fetchTrace).mockResolvedValueOnce(answer(1))
    const { container } = render(TraceCrumb)
    await mapTraceState.open({ event: 1 }, { openList: true })
    await tick()
    flushSync()
    expect(rows(container)).toHaveLength(4)
    expect(document.activeElement).toBe(rows(container)[0])

    // Down to the second row, then Enter (a button's Enter is a click).
    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows(container)[1])

    let land!: (r: TraceResponse) => void
    vi.mocked(fetchTrace).mockReturnValueOnce(new Promise<TraceResponse>((r) => (land = r)))
    await fireEvent.click(document.activeElement!)
    flushSync()
    expect(mapTraceState.loading).toBe(true)

    // While the new answer loads, either the list is still on screen with
    // focus inside it, or focus is parked somewhere that is put right below.
    const stillThere = picker(container) !== null
    if (stillThere) expect(picker(container)!.contains(document.activeElement)).toBe(true)

    land(answer(2))
    await tick()
    await tick()
    flushSync()
    expect(mapTraceState.loading).toBe(false)

    // The answer is in: focus is on the chosen row, inside the list.
    expect(picker(container)).not.toBeNull()
    const after = rows(container)
    expect(document.activeElement).toBe(after[1])

    // And the next ArrowDown moves to the following row.
    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows(container)[2])
  })
})
