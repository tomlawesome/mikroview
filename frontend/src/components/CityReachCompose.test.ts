// SPDX-License-Identifier: AGPL-3.0-only
//
// #868's own "Done when": the city's composer prints the same RouterOS
// line the 2D map's composer does for the same strand. Both mount from
// the same appState/zonesState/policyState -- the same live derivation
// pipeline a real session runs -- rather than two hand-built fixtures
// that happen to describe the same thing today. Proving this by calling
// both real rendering paths and diffing their printed text is the point:
// two independent re-implementations of one line agree the day they are
// written and diverge on the first change to either. They do not
// diverge here because there is only one implementation
// (reachComposeInput/composeCommand, lib/compose.ts) -- this test would
// catch it immediately if a future edit ever gave them two.
import { beforeEach, describe, expect, it } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { zonesState } from '../lib/zones.svelte'
import { policyState } from '../lib/policy.svelte'
import { topologyNavState } from '../lib/topologyNav.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { emptyFilters, type ClientEvent, type Device } from '../lib/types'
import Topography from './Topography.svelte'
import City from './City.svelte'
import { clientEvent } from '../lib/testing/fixtures'

const HOST_IP = '192.168.1.50'
const FAR_IP = '10.0.9.9'

function router(over: Partial<Device> = {}): Device {
  return {
    id: 'router1',
    name: 'lab-crs',
    sourceIp: '10.0.0.1',
    configured: true,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-09-03T00:00:00Z',
    eventCount: 10,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    ...over,
  }
}

let nextId = 1
function event(over: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: nextId++,
    time: '2026-09-03T12:00:00Z',
    receivedAt: Date.now(),
    deviceId: 'router1',
    sourceIp: HOST_IP,
    action: 'accept',
    ruleLabel: '',
    chain: 'forward',
    raw: '',
    ...over,
  })
}

beforeEach(() => {
  cityViewState.enabled = true
  appState.devices = [router()]
  appState.filters = emptyFilters()
  authState.role = 'admin'
  zonesState.pushed = []
  policyState.byDevice = {}
  policyState.pushed = []
  topologyNavState.pendingDescend = null

  // The host on bridge1 asks vlan-iot for tcp/445 three times and is
  // refused every time, named by its own rule -- the one strand both
  // views draft a rule from.
  appState.events = Array.from({ length: 3 }, (_, i) =>
    event({
      id: i + 1,
      srcIp: HOST_IP,
      dstIp: FAR_IP,
      inInterface: 'bridge1',
      outInterface: 'vlan-iot',
      action: 'drop',
      ruleLabel: 'iot-egress-drop',
      dstPort: 445,
      protocol: 'tcp',
    }),
  )
})

describe('a flag\'s where link (#678) lands on whichever side of the slider is active (#868)', () => {
  it('stands on the city when the city is the active side, not the 2D reach', async () => {
    const topo = render(Topography)
    flushSync()
    const slider = topo.container.querySelector('.alt-range') as HTMLInputElement
    await fireEvent.input(slider, { target: { value: '4' } }) // altitude 4: the city stop
    flushSync()

    topologyNavState.pendingDescend = { zoneId: 'bridge1', host: HOST_IP, ip: HOST_IP }
    flushSync()

    expect(topo.container.querySelector('.membrane-layer')).toBeNull()
    expect(topo.container.querySelector('.city .crumb')).not.toBeNull()
    expect(topo.container.querySelector('.city .crumb')?.textContent).toContain(HOST_IP)
    expect(topologyNavState.pendingDescend).toBeNull()
  })

  it('still stands on the 2D reach when the 2D map is the active side', async () => {
    const topo = render(Topography)
    flushSync()
    // The slider now defaults to the city, its centre (#869) -- move to
    // a 2D stop first so this is actually the "2D map is active" case
    // the test's own title names.
    const slider = topo.container.querySelector('.alt-range') as HTMLInputElement
    await fireEvent.input(slider, { target: { value: '2' } }) // altitude 2: zones
    flushSync()
    topologyNavState.pendingDescend = { zoneId: 'bridge1', host: HOST_IP, ip: HOST_IP }
    flushSync()
    expect(topo.container.querySelector('.membrane-layer')).not.toBeNull()
  })
})

describe('the composer prints the same line in the city as in 2D (#868)', () => {
  it('is byte-identical for the same blocked strand', async () => {
    // Path 1: the 2D map's own reach and composer. The slider defaults
    // to the city (#869), so it has to be moved to a 2D stop first for
    // this path to be the one under test.
    const topo = render(Topography)
    flushSync()
    const slider = topo.container.querySelector('.alt-range') as HTMLInputElement
    await fireEvent.input(slider, { target: { value: '2' } }) // altitude 2: zones
    flushSync()
    topologyNavState.pendingDescend = { zoneId: 'bridge1', host: HOST_IP, ip: HOST_IP }
    flushSync()
    // Round 49 took the labels off the strands (#1016), and with them
    // the pill that used to be the composer's door. The door is now
    // `draft the rule ▸` on the refused line's own card, which opens by
    // pointing at the strand -- the composer behind it, and the line it
    // prints, are unchanged, which is what this test is about.
    const refused = [...topo.container.querySelectorAll('.membrane-layer .strand-g')].find((g) => g.querySelector('.strand-x') !== null)
    expect(refused).not.toBeUndefined()
    await fireEvent.pointerEnter(refused!)
    flushSync()
    const door = topo.container.querySelector('[data-draft-rule]') as HTMLElement
    expect(door).not.toBeNull()
    await fireEvent.click(door)
    flushSync()
    const cmd2D = topo.container.querySelector('.composer .cmd')?.textContent
    expect(cmd2D).toBeTruthy()

    // Path 2: standing on the same host in the city, deriving its own
    // ground from the very same stores -- no fixture stands in for it.
    const city = render(City, { props: { stop: 'street' } })
    const building = [...city.container.querySelectorAll('[data-cid]')].find((el) => el.getAttribute('aria-label')?.includes(HOST_IP))
    expect(building).not.toBeUndefined()
    await fireEvent.click(building!)
    flushSync()
    // Round 49: the city's composer opens from the refused line's own
    // card, so open that card and ask for the draft. What it then
    // prints is unchanged -- that is what this test is about.
    const refusedRoad = city.container.querySelector('[data-road-hot^="mark:"], [data-road-hot]') as HTMLElement
    expect(refusedRoad).not.toBeNull()
    await fireEvent.pointerEnter(refusedRoad)
    flushSync()
    await fireEvent.click(city.container.querySelector('[data-draft-rule]') as HTMLElement)
    flushSync()
    const cmdCity = city.container.querySelector('.composer .cm-code')?.textContent

    expect(cmdCity).toBeTruthy()
    expect(cmdCity).toContain(`src-address=${HOST_IP}`)
    expect(cmdCity).toContain(`dst-address=${FAR_IP}`)
    expect(cmdCity).toBe(cmd2D)
  })
})
