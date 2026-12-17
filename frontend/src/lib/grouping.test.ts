// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import {
  flagsBySource,
  drawerEvents,
  groupEvents,
  groupKeyOf,
  hiddenInDrawer,
  maxDrawerEvents,
} from './grouping'
import type { FirewallEvent, Flag } from './types'
import { firewallEvent, flag as flagFixture } from './testing/fixtures'

let nextId = 1
function ev(over: Partial<FirewallEvent> = {}): FirewallEvent {
  return firewallEvent({
    id: nextId++,
    time: '2026-08-13T10:00:00Z',
    deviceId: 'r1',
    sourceIp: '127.0.0.1',
    action: 'drop',
    ruleLabel: 'input-def',
    chain: 'input',
    srcIp: '192.0.2.4',
    dstIp: '203.0.113.9',
    dstPort: 3389,
    protocol: 'TCP',
    ...over,
  })
}

describe('the golden group', () => {
  it('collapses exact repeats', () => {
    const groups = groupEvents([ev(), ev(), ev()])
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(3)
  })

  // Source, destination and port are all part of identity -- any two of
  // the three tells you little, so none of them may be merged across.
  it.each([
    ['source', { srcIp: '192.0.2.7' }],
    ['destination', { dstIp: '198.51.100.1' }],
    ['port', { dstPort: 5900 }],
    ['protocol', { protocol: 'UDP' }],
    ['action', { action: 'accept' as const }],
  ])('never merges across a different %s', (_what, diff) => {
    const groups = groupEvents([ev(), ev(diff)])
    expect(groups).toHaveLength(2)
  })

  // A port sweep is several groups, not one -- collapsing it would drop
  // the port, which is exactly what the constraint forbids.
  it('keeps a port sweep as one group per port', () => {
    const groups = groupEvents([ev({ dstPort: 3389 }), ev({ dstPort: 5900 }), ev({ dstPort: 23 })])
    expect(groups).toHaveLength(3)
  })

  it('treats a missing port as its own identity, not as a wildcard', () => {
    const groups = groupEvents([ev({ dstPort: undefined }), ev({ dstPort: 22 })])
    expect(groups).toHaveLength(2)
    expect(groupKeyOf(ev({ dstPort: undefined }))).not.toBe(groupKeyOf(ev({ dstPort: 22 })))
  })
})

describe('rule and chain are how it was handled, not what happened', () => {
  it('does not split a group when only the rule differs', () => {
    const groups = groupEvents([ev({ ruleLabel: 'input-def' }), ev({ ruleLabel: 'invalid' })])
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
  })

  // Worth surfacing rather than hiding: the same traffic matching two
  // rules usually means a rule-ordering surprise.
  it('reports every rule it saw', () => {
    const groups = groupEvents([ev({ ruleLabel: 'a' }), ev({ ruleLabel: 'b' }), ev({ ruleLabel: 'a' })])
    expect(groups[0].rules).toEqual(['a', 'b'])
  })
})

describe('ordering', () => {
  // The count climbs in place; the row does not jump down the screen
  // every time it is hit again.
  it('anchors a group at its first occurrence', () => {
    const first = ev({ srcIp: '192.0.2.2' })
    const second = ev({ srcIp: '192.0.2.3' })
    const groups = groupEvents([first, second, ev({ srcIp: '192.0.2.2' })])
    expect(groups.map((g) => g.head.srcIp)).toEqual(['192.0.2.2', '192.0.2.3'])
    expect(groups[0].count).toBe(2)
  })

  it('accounts for every event it was given', () => {
    const events = [ev(), ev({ dstPort: 22 }), ev(), ev({ srcIp: '192.0.2.5' }), ev({ dstPort: 22 })]
    const total = groupEvents(events).reduce((n, g) => n + g.count, 0)
    expect(total).toBe(events.length)
  })
})

describe('the drawer', () => {
  it('shows the most recent members, newest first', () => {
    const events = Array.from({ length: 5 }, (_, i) => ev({ id: 100 + i }))
    const [group] = groupEvents(events)
    expect(drawerEvents(group).map((e) => e.id)).toEqual([104, 103, 102, 101, 100])
  })

  it('caps what it renders, and says how many it is not showing', () => {
    const events = Array.from({ length: 400 }, () => ev())
    const [group] = groupEvents(events)
    expect(drawerEvents(group)).toHaveLength(maxDrawerEvents)
    expect(hiddenInDrawer(group)).toBe(400 - maxDrawerEvents)
  })

  it('hides nothing when the group fits', () => {
    const [group] = groupEvents([ev(), ev()])
    expect(hiddenInDrawer(group)).toBe(0)
  })
})

function flag(over: Partial<Flag> = {}): Flag {
  return flagFixture({
    id: `f${nextId++}`,
    type: 'port_scan',
    target: '192.0.2.4',
    detail: '',
    count: 1,
    firstSeen: '2026-08-13T10:00:00Z',
    lastSeen: '2026-08-13T10:00:00Z',
    cleared: false,
    ...over,
  })
}

describe('the flag marker', () => {
  it('marks sources with an active flag, and not cleared ones', () => {
    const bySource = flagsBySource([
      flag({ target: '192.0.2.4', cleared: false }),
      flag({ target: '192.0.2.7', cleared: true }),
    ])
    expect(bySource.has('192.0.2.4')).toBe(true)
    expect(bySource.has('192.0.2.7')).toBe(false)
  })

  it('understands a target carrying a port suffix', () => {
    expect(flagsBySource([flag({ target: '192.0.2.4 -> port 22' })]).has('192.0.2.4')).toBe(true)
  })

  // #1519: a non-IP target is still a key of its own text -- the map
  // users that key by rule label are right, and must stay so when the
  // target parser is unified.
  it('keys a non-IP target by its own text', () => {
    const bySource = flagsBySource([flag({ type: 'rule_spike', target: 'wan-block-scan' })])
    expect(bySource.get('wan-block-scan')).toHaveLength(1)
  })
})
