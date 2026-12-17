// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { appState } from './state.svelte'
import { zonesState } from './zones.svelte'
import { tunnelsState, type TunnelInterface } from './tunnels.svelte'
import type { ClientEvent } from './types'
import { setHomeNetworks } from './format'
import { clientEvent } from './testing/fixtures'

// A buffered event, as appState holds one -- receivedAt is the client
// stamp appendLive adds, so a bare FirewallEvent is not one.
function event(overrides: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: 1,
    time: '2026-01-01T00:00:00Z',
    receivedAt: 0,
    deviceId: 'router1',
    sourceIp: '10.0.0.1',
    action: 'accept',
    ruleLabel: 'r',
    chain: 'forward',
    raw: '',
    ...overrides,
  })
}

// A pushed tunnel interface, as tunnelsState holds one per device.
function tunnel(iface: string, kind: 'wg' | 'ppp' = 'wg', apiState: TunnelInterface['apiState'] = 'up'): TunnelInterface {
  return { iface, routerId: 'router1', kind, apiState, peers: [], lastHeard: null }
}

beforeEach(() => {
  appState.events = []
  zonesState.pushed = []
  // The lane row now consults the tunnel tables (#877), so a leftover
  // tunnel would quietly drop a lane from an unrelated test.
  tunnelsState.byDevice = new Map()
})

describe('zonesState per-device WAN (#850)', () => {
  it('excludes neither device\'s WAN when two routers carry different WAN names', () => {
    // router1's WAN is ether1, router2's is sfp-sfpplus1 -- the seed-
    // demo shape the issue was filed from. Pooling every device's
    // events together, as the old single wanInterface did, would let
    // whichever name has more hits win and draw the other as a lane.
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.10' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.11' }),
      event({ id: 4, deviceId: 'router1', inInterface: 'bridge1', srcIp: '192.168.1.5' }),
      event({ id: 5, deviceId: 'router2', inInterface: 'sfp-sfpplus1', srcIp: '198.51.100.7' }),
      event({ id: 6, deviceId: 'router2', inInterface: 'bridge1', srcIp: '192.168.2.5' }),
    ]

    expect(zonesState.wanInterfaces).toEqual(new Set(['ether1', 'sfp-sfpplus1']))
    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).not.toContain('ether1')
    expect(laneIds).not.toContain('sfp-sfpplus1')
    // bridge1 is a real lane on both devices and still renders -- the
    // two devices' traffic on it just merges under one name, which is
    // existing behaviour (#852 is what would change that).
    expect(laneIds).toContain('bridge1')
  })

  it('gives a device with no public inbound yet no WAN, and does not suppress a real lane', () => {
    appState.events = [
      // router1 has a real WAN.
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      // router2 has only internal traffic so far -- nothing public
      // inbound, so it contributes no WAN (an observation, not a guess).
      event({ id: 2, deviceId: 'router2', inInterface: 'bridge5', srcIp: '192.168.9.5' }),
    ]

    expect(zonesState.wanInterfaces).toEqual(new Set(['ether1']))
    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).not.toContain('ether1')
    expect(laneIds).toContain('bridge5')
  })

  it('keeps single-device behaviour unchanged: one WAN, excluded from the lane row', () => {
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.10' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'bridge1', srcIp: '192.168.1.5' }),
    ]

    expect(zonesState.wanInterface).toBe('ether1')
    expect(zonesState.wanInterfaces).toEqual(new Set(['ether1']))
    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).not.toContain('ether1')
    expect(laneIds).toContain('bridge1')
  })

  it('picks the busiest device\'s WAN as the single wanInterface, for callers that still want one', () => {
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      event({ id: 2, deviceId: 'router2', inInterface: 'sfp-sfpplus1', srcIp: '198.51.100.7' }),
      event({ id: 3, deviceId: 'router2', inInterface: 'sfp-sfpplus1', srcIp: '198.51.100.8' }),
      event({ id: 4, deviceId: 'router2', inInterface: 'sfp-sfpplus1', srcIp: '198.51.100.9' }),
    ]

    expect(zonesState.wanInterface).toBe('sfp-sfpplus1')
  })
})

describe('the lane row is ordered by how busy each lane is', () => {
  it('puts the busier lane first', () => {
    // #715 item 9 took the "N events this window" line off the zone
    // card, because round 30 draws no such line. The count behind it is
    // not decorative and does not go with it: it is what orders the
    // lane row, and the row's order is what the reader takes from left
    // to right. Asserted here so removing the field breaks a test that
    // says why it exists.
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'bridge2', srcIp: '192.168.2.5' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'bridge2', srcIp: '192.168.2.6' }),
      event({ id: 4, deviceId: 'router1', inInterface: 'bridge2', srcIp: '192.168.2.7' }),
      event({ id: 5, deviceId: 'router1', inInterface: 'bridge1', srcIp: '192.168.1.5' }),
    ]

    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).toContain('bridge1')
    expect(laneIds).toContain('bridge2')
    expect(laneIds.indexOf('bridge2')).toBeLessThan(laneIds.indexOf('bridge1'))
  })
})

describe('a declared lane outranks one seen only in the event buffer (#1054)', () => {
  it('keeps a quiet declared lane on the map over a busier undeclared one', () => {
    // Six candidate lanes for five slots: bridge1-5 are all in the
    // pushed address table (declared), with bridge5 the quietest of
    // them. bridge6 is seen only in the event buffer -- a scan on an
    // interface the router has not declared -- and is the busiest lane
    // overall. Ranking by event count alone would let bridge6 evict
    // bridge5; declared-first keeps every declared lane on the map and
    // drops bridge6 instead.
    zonesState.pushed = [
      { address: '192.168.1.1/24', network: '192.168.1.0', interface: 'bridge1', comment: '' },
      { address: '192.168.2.1/24', network: '192.168.2.0', interface: 'bridge2', comment: '' },
      { address: '192.168.3.1/24', network: '192.168.3.0', interface: 'bridge3', comment: '' },
      { address: '192.168.4.1/24', network: '192.168.4.0', interface: 'bridge4', comment: '' },
      { address: '192.168.5.1/24', network: '192.168.5.0', interface: 'bridge5', comment: '' },
    ]
    appState.events = [
      ...Array.from({ length: 6 }, (_, i) => event({ id: i, deviceId: 'router1', inInterface: 'bridge6', srcIp: `192.168.6.${i + 2}` })),
      ...Array.from({ length: 5 }, (_, i) => event({ id: 10 + i, deviceId: 'router1', inInterface: 'bridge1', srcIp: `192.168.1.${i + 2}` })),
      ...Array.from({ length: 4 }, (_, i) => event({ id: 20 + i, deviceId: 'router1', inInterface: 'bridge2', srcIp: `192.168.2.${i + 2}` })),
      ...Array.from({ length: 3 }, (_, i) => event({ id: 30 + i, deviceId: 'router1', inInterface: 'bridge3', srcIp: `192.168.3.${i + 2}` })),
      ...Array.from({ length: 2 }, (_, i) => event({ id: 40 + i, deviceId: 'router1', inInterface: 'bridge4', srcIp: `192.168.4.${i + 2}` })),
      event({ id: 50, deviceId: 'router1', inInterface: 'bridge5', srcIp: '192.168.5.2' }),
    ]

    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).toHaveLength(5)
    expect(new Set(laneIds)).toEqual(new Set(['bridge1', 'bridge2', 'bridge3', 'bridge4', 'bridge5']))
    expect(laneIds).not.toContain('bridge6')
  })
})

describe('the drawn tunnels leave the lane row (#877, #890)', () => {
  it('keeps a pushed WireGuard interface out of the lanes and names it as the node', () => {
    // Before this, a WireGuard interface could only ever be a lane:
    // zones swallowed every observed non-WAN boundary. Round 30 draws
    // it as a second upper node instead.
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg0')]]])
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'ether1', srcIp: '203.0.113.9' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.2' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'bridge1', srcIp: '192.168.1.5' }),
    ]

    expect(zonesState.tunnelOrder).toEqual(['wg0'])
    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).not.toContain('wg0')
    expect(laneIds).toContain('bridge1')
  })

  it('does not spend a lane slot on the tunnel', () => {
    // The cap is five. With five real lanes plus a tunnel, the tunnel
    // taking a slot would push the quietest lane off the map -- which
    // is the "does not consume one of the five lane slots" half of the
    // issue, and invisible from the previous test alone.
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg0')]]])
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.2' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.3' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.4' }),
      ...['bridge1', 'bridge2', 'bridge3', 'bridge4', 'bridge5'].map((iface, i) =>
        event({ id: 10 + i, deviceId: 'router1', inInterface: iface, srcIp: `192.168.${i + 1}.5` }),
      ),
    ]

    const laneIds = zonesState.zones.map((z) => z.id)
    expect(laneIds).toHaveLength(5)
    expect(laneIds).not.toContain('wg0')
    expect(new Set(laneIds)).toEqual(new Set(['bridge1', 'bridge2', 'bridge3', 'bridge4', 'bridge5']))
  })

  it('leaves a PPP session in the lane row', () => {
    // Round 30 draws no PPP node, so excluding one from the lanes
    // would delete it from the map altogether rather than move it.
    tunnelsState.byDevice = new Map([['router1', [tunnel('l2tp-in1', 'ppp')]]])
    appState.events = [event({ id: 1, deviceId: 'router1', inInterface: 'l2tp-in1', srcIp: '10.90.0.2' })]

    expect(zonesState.tunnelOrder).toEqual([])
    expect(zonesState.zones.map((z) => z.id)).toContain('l2tp-in1')
  })

  // Round 52 (#890) struck out the single-tunnel selection #877 shipped
  // with: every pushed tunnel is drawn, so none of them is ever a lane.
  it('orders the tunnels busiest first and keeps every one of them out of the lanes', () => {
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg0'), tunnel('wg1')]]])
    appState.events = [
      event({ id: 1, deviceId: 'router1', inInterface: 'wg1', srcIp: '10.99.1.2' }),
      event({ id: 2, deviceId: 'router1', inInterface: 'wg1', srcIp: '10.99.1.3' }),
      event({ id: 3, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.2' }),
    ]

    expect(zonesState.tunnelOrder).toEqual(['wg1', 'wg0'])
    // The lane-row fallback is gone: wg0 is a tunnel, so it is drawn as
    // one rather than left standing in the row.
    expect(zonesState.zones.map((z) => z.id)).not.toContain('wg0')
    expect(zonesState.zones.map((z) => z.id)).not.toContain('wg1')
  })

  it('orders alphabetically when nothing has been observed on any tunnel', () => {
    // Otherwise the group reshuffles as the buffer turns over, with
    // every count still zero.
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg9'), tunnel('wg0')]]])
    expect(zonesState.tunnelOrder).toEqual(['wg0', 'wg9'])
  })

  it('does not spend lane slots on a second and third tunnel either', () => {
    // The #877 build left every tunnel past the first in the lane row,
    // where three of them would have pushed real lanes off a five-slot
    // map. Round 52 draws them all as tunnels instead.
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg0'), tunnel('wg1'), tunnel('wg2')]]])
    appState.events = [
      ...['wg0', 'wg1', 'wg2'].map((iface, i) => event({ id: 1 + i, deviceId: 'router1', inInterface: iface, srcIp: '10.99.0.2' })),
      ...['bridge1', 'bridge2', 'bridge3', 'bridge4', 'bridge5'].map((iface, i) =>
        event({ id: 10 + i, deviceId: 'router1', inInterface: iface, srcIp: `192.168.${i + 1}.5` }),
      ),
    ]

    expect(new Set(zonesState.zones.map((z) => z.id))).toEqual(new Set(['bridge1', 'bridge2', 'bridge3', 'bridge4', 'bridge5']))
  })

  it('draws no tunnel node until a tunnel table has been pushed', () => {
    // An interface merely named wg0 in the events is not a pushed
    // tunnel: #874 exists so this state comes from the router, not
    // from a name that looks like one.
    appState.events = [event({ id: 1, deviceId: 'router1', inInterface: 'wg0', srcIp: '10.99.0.2' })]

    expect(zonesState.tunnelOrder).toEqual([])
    expect(zonesState.zones.map((z) => z.id)).toContain('wg0')
  })

  it('keeps the tunnel out of the lanes even when only the address table names it', () => {
    // The pushed-table half of zones is a separate exclusion from the
    // observed-events half, and misses it independently.
    tunnelsState.byDevice = new Map([['router1', [tunnel('wg0')]]])
    zonesState.pushed = [{ address: '10.99.0.1/24', network: '10.99.0.0', interface: 'wg0', comment: '' }]

    expect(zonesState.zones.map((z) => z.id)).not.toContain('wg0')
  })
})

describe('zonesState deviceWans with home networks (#1481)', () => {
  afterEach(() => setHomeNetworks([]))

  // The demo's shape: rb5009's inside lives on documentation blocks, so
  // by address alone the busy lane looks public and out-votes the WAN.
  const lanBusier = () => [
    event({ id: 1, deviceId: 'rb5009', inInterface: 'ether1', srcIp: '203.0.113.44' }),
    event({ id: 2, deviceId: 'rb5009', inInterface: 'ether1', srcIp: '203.0.113.45' }),
    event({ id: 3, deviceId: 'rb5009', inInterface: 'vlan10', srcIp: '192.0.2.33' }),
    event({ id: 4, deviceId: 'rb5009', inInterface: 'vlan10', srcIp: '192.0.2.34' }),
    event({ id: 5, deviceId: 'rb5009', inInterface: 'vlan10', srcIp: '192.0.2.35' }),
    event({ id: 6, deviceId: 'rb5009', inInterface: 'vlan10', srcIp: '198.51.100.66' }),
  ]

  it('picks the busy inside lane as the WAN when no home networks are set (today)', () => {
    appState.events = lanBusier()
    expect(zonesState.deviceWans.get('rb5009')?.iface).toBe('vlan10')
  })

  it("names ether1 as rb5009's WAN once the demo home set is configured", () => {
    setHomeNetworks(['198.51.100.0/24', '192.0.2.32/27', '192.0.2.64/27', '192.0.2.96/27'])
    appState.events = lanBusier()
    expect(zonesState.deviceWans.get('rb5009')).toEqual({ iface: 'ether1', count: 2 })
  })
})
