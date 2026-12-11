// SPDX-License-Identifier: AGPL-3.0-only
//
// #1319: the doors panel's own composition -- one section per device,
// the two groups within it, the "absent" line before #1329's push and
// the service rows after it, both marks on a rule row, and the printed
// nmap check's own port union. The assembly of one device's answer is
// Go's business (internal/api/wanedge.go); this file only proves the
// sheet renders what it is given.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchWanDoors: vi.fn(),
}))

import { fetchWanDoors, type WanDoorsResponse } from '../lib/api'
import { wanDoorsState } from '../lib/wanDoors.svelte'
import { appState } from '../lib/state.svelte'
import type { ClientEvent } from '../lib/types'
import WanDoors from './WanDoors.svelte'
import { expectTabWraps, focusedTrigger } from './dialogKit'
import { clientEvent } from '../lib/testing/fixtures'

let nextId = 1
function event(overrides: Partial<ClientEvent>): ClientEvent {
  return clientEvent({
    id: nextId++,
    time: '2026-09-29T12:00:00Z',
    receivedAt: Date.now(),
    deviceId: 'core',
    sourceIp: '203.0.113.1',
    action: 'accept',
    ruleLabel: 'r1',
    chain: 'forward',
    raw: '',
    ...overrides,
  })
}

// Gives zonesState.deviceWans exactly one entry per device, the same
// public-source-inbound observation zones.svelte.ts derives it from --
// this panel has no fetch of its own to drive without it.
function withDeviceWans(devices: { id: string; iface: string }[]) {
  appState.events = devices.map((d) =>
    event({ deviceId: d.id, inInterface: d.iface, sourceIp: '198.51.100.9', srcIp: '198.51.100.9' }),
  )
}

async function open() {
  render(WanDoors)
  wanDoorsState.open()
  flushSync()
  await vi.waitFor(() => expect(screen.getByText('Doors from the internet')).toBeTruthy())
}

beforeEach(() => {
  nextId = 1
  vi.mocked(fetchWanDoors).mockReset()
})

afterEach(() => {
  wanDoorsState.close()
  wanDoorsState.devices = []
  appState.events = []
  cleanup()
})

describe('WanDoors', () => {
  it('renders one section per device, in name order, with the two groups', async () => {
    withDeviceWans([
      { id: 'core', iface: 'ether1' },
      { id: 'shed', iface: 'ether5' },
    ])
    vi.mocked(fetchWanDoors).mockImplementation(async (device: string, wan: string) => {
      if (device === 'core') {
        return {
          devices: [
            {
              id: 'core',
              name: 'rb5009',
              wan,
              doors: [
                { label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', comment: 'web', to: { ip: '192.168.1.5', name: 'plex' }, lastSeen: undefined },
              ],
              services: null,
              unjudged: [],
            },
          ],
        } satisfies WanDoorsResponse
      }
      return {
        devices: [{ id: 'shed', name: '', wan, doors: [], services: [], unjudged: [] }],
      } satisfies WanDoorsResponse
    })
    await open()

    const headings = [...document.querySelectorAll('h3')].map((h) => h.textContent)
    expect(headings).toEqual(['rb5009 · ether1', 'shed · ether5'])
  })

  it('shows the absent line when services is null, and the service rows once #1329 is pushed', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    // A door through to a host, so the device is not wholly empty --
    // group 1 (to the router itself) still has nothing of its own,
    // which is the case the absent line is about.
    const hostDoor = { label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', to: { ip: '192.168.1.5' } }
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [hostDoor], services: null, unjudged: [] }],
    }))
    await open()
    expect(screen.getByTestId('wd-absent-core').textContent).toContain(
      'This router does not push /ip service yet',
    )

    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          doors: [hostDoor],
          services: [{ name: 'winbox', port: 8291, address: '' }],
          unjudged: [],
        },
      ],
    }))
    await wanDoorsState.refresh()
    flushSync()

    expect(screen.queryByTestId('wd-absent-core')).toBeNull()
    expect(screen.getByText('services the router itself runs')).toBeTruthy()
    expect(screen.getByText('winbox · 8291/tcp · any address')).toBeTruthy()
  })

  it('carries both marks on a rule row: allowed through always, seen arriving only when something did', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          doors: [
            { label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp', comment: 'admin ssh' },
            {
              label: '#12',
              ordinal: 12,
              dstPort: '443',
              proto: 'tcp',
              comment: 'web',
              to: { ip: '192.168.1.5', name: 'plex' },
              lastSeen: '2026-09-29T11:57:00Z',
            },
          ],
          services: null,
          unjudged: [],
        },
      ],
    }))
    await open()

    expect(screen.getByText('#5 22/tcp → this router')).toBeTruthy()
    expect(screen.getByText('admin ssh · allowed through ○ · nothing arrived in the window')).toBeTruthy()

    expect(screen.getByText('#12 443/tcp → 192.168.1.5 · plex')).toBeTruthy()
    expect(screen.getByText(/web · allowed through ○ · seen arriving ●/)).toBeTruthy()
  })

  it("says 'any port' for a door that names no dst-port, rather than a blank", async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          doors: [{ label: '#1', ordinal: 1, dstPort: '' }],
          services: null,
          unjudged: [],
        },
      ],
    }))
    await open()

    expect(screen.getByText('#1 any port → this router')).toBeTruthy()
  })

  it("prints the device's own nmap check with the union of its door and service ports", async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          publicAddress: '203.0.113.9',
          doors: [
            { label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' },
            { label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', to: { ip: '192.168.1.5' } },
          ],
          services: [{ name: 'winbox', port: 8291, address: '' }],
          unjudged: [],
        },
      ],
    }))
    await open()

    expect(screen.getByText('nmap -Pn -p 22,443,8291 203.0.113.9')).toBeTruthy()
  })

  it('falls back to the literal placeholder address when none is pushed', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [{ label: '#5', ordinal: 5, dstPort: '22' }], services: null, unjudged: [] }],
    }))
    await open()

    expect(screen.getByText('nmap -Pn -p 22 your-public-address')).toBeTruthy()
  })

  it('prints a pushed IPv6 address in the check as it is', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          publicAddress: '2001:db8::9',
          doors: [{ label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' }],
          services: null,
          unjudged: [],
        },
      ],
    }))
    await open()

    expect(screen.getByTestId('wd-probe-core').textContent).toMatch(/^nmap -Pn -p 22 2001:db8::9(\s*\S)?$/)
  })

  it.each([
    '203.0.113.9;id',
    '$(id)',
    '203.0.113.9 -oN x',
    '-iL',
    '2001:db8::1%;id',
    'router.example.net',
  ])('shows the placeholder, not the text, when the pushed address is %s', async (bad) => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device,
          name: 'rb5009',
          wan,
          publicAddress: bad,
          doors: [{ label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' }],
          services: null,
          unjudged: [],
        },
      ],
    }))
    await open()

    expect(screen.getByTestId('wd-probe-core').textContent).toMatch(/^nmap -Pn -p 22 your-public-address(\s*\S)?$/)
    expect(document.body.textContent).not.toContain(bad)
  })

  it('prints no check line at all when the device has no ports', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, publicAddress: '203.0.113.9', doors: [], services: [], unjudged: [] }],
    }))
    await open()

    expect(screen.queryByTestId('wd-probe-core')).toBeNull()
  })

  it('shows the fixed caveat and the empty-device line honestly', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [], services: [], unjudged: [] }],
    }))
    await open()

    expect(
      screen.getByText(
        'Nothing in the pushed tables lets the internet in, and nothing arrived in the window.',
      ),
    ).toBeTruthy()
    expect(
      screen.getByText(/Rule order, a filter at your ISP and CGNAT can all keep a listed door shut/),
    ).toBeTruthy()
  })

  it('is one dialog spoken as a region, and Esc closes it', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [], services: null, unjudged: [] }],
    }))
    await open()

    const sheet = screen.getByTestId('wan-doors')
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-labelledby')).toBe('wan-doors-title')

    await fireEvent.keyDown(window, { key: 'Escape' })
    flushSync()
    expect(screen.queryByTestId('wan-doors')).toBeNull()
  })
})

// A4-C1: rules the endpoint cannot judge are shown, never silently dropped,
// and never claimed as doors.
describe('WanDoors unjudged rules (A4-C1)', () => {
  const unjudgedRule = { label: '#7', ordinal: 7, dstPort: '8291', proto: 'tcp', scope: 'in-interface-list=WAN' }

  it('lists an unjudged rule under "not judged" instead of the all-clear', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [], services: null, unjudged: [unjudgedRule] }],
    }))
    await open()

    expect(screen.queryByTestId('wd-empty-core')).toBeNull()
    expect(screen.getByText('not judged')).toBeTruthy()
    const lead = screen.getByTestId('wd-unjudged-core')
    expect(lead.textContent).toContain(
      'These rules may be doors; MikroView cannot tell, because it is never sent a list\u2019s members or asked who an address is.'.replace('\u2019', "'"),
    )
    expect(screen.getByText('#7 8291/tcp → this router')).toBeTruthy()
    expect(screen.getByText('in-interface-list=WAN')).toBeTruthy()
  })

  it('keeps the all-clear when nothing was unjudged', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [], services: null, unjudged: [] }],
    }))
    await open()

    expect(screen.getByTestId('wd-empty-core').textContent).toContain(
      'Nothing in the pushed tables lets the internet in, and nothing arrived in the window.',
    )
    expect(screen.queryByTestId('wd-unjudged-core')).toBeNull()
    expect(screen.queryByText('not judged')).toBeNull()
  })

  it('renders both rows when a filter rule and a dst-nat rule share a number', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device, name: 'rb5009', wan, doors: [], services: null,
          unjudged: [
            { label: '#3', ordinal: 3, dstPort: '8291', proto: 'tcp', scope: 'in-interface-list=LAN' },
            { label: '#3', ordinal: 3, dstPort: '443', proto: 'tcp', scope: 'in-interface-list=WAN', to: { ip: '192.0.2.10' } },
          ],
        },
      ],
    }))
    await open()

    expect(screen.getByText('#3 8291/tcp → this router')).toBeTruthy()
    expect(screen.getByText('#3 443/tcp → 192.0.2.10')).toBeTruthy()
    const rows = [...document.querySelectorAll('[data-testid="wd-unjudged-core"] ~ ul.doors li')]
    expect(rows).toHaveLength(2)
  })

  it('shows a host rule with its destination, comment and scope, and claims nothing about it', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [
        {
          id: device, name: 'rb5009', wan, publicAddress: '203.0.113.9',
          doors: [{ label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' }],
          services: null,
          unjudged: [
            unjudgedRule,
            { label: '#9', ordinal: 9, dstPort: '443', proto: 'tcp', comment: 'web', scope: 'src-address-list=LAN', to: { ip: '192.0.2.10', name: 'web' } },
          ],
        },
      ],
    }))
    await open()

    expect(screen.getByText('#9 443/tcp → 192.0.2.10 · web')).toBeTruthy()
    expect(screen.getByText('web · src-address-list=LAN')).toBeTruthy()

    const rows = [...document.querySelectorAll('[data-testid="wd-unjudged-core"] ~ ul.doors li')]
    expect(rows).toHaveLength(2)
    for (const r of rows) {
      expect(r.textContent).not.toContain('allowed through')
      expect(r.textContent).not.toContain('seen arriving')
    }
    // The probe lists only claimed doors.
    expect(screen.getByText('nmap -Pn -p 22 203.0.113.9')).toBeTruthy()
    expect(document.body.textContent).not.toContain('8291,')
    expect(document.body.textContent).not.toMatch(/nmap[^\n]*\b(443|8291)\b/)
  })
})

// #1539 C3 (decision 19a): an aria-modal dialog owns focus -- Tab cannot
// leave it. Closing already hands focus back (lib/wanDoors.svelte.ts).
describe('the doors sheet traps focus (#1539 C3)', () => {
  it('moves focus inside and wraps Tab and Shift+Tab at its ends', async () => {
    withDeviceWans([{ id: 'core', iface: 'ether1' }])
    vi.mocked(fetchWanDoors).mockImplementation(async (device, wan) => ({
      devices: [{ id: device, name: 'rb5009', wan, doors: [{ label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', to: { ip: '192.0.2.5' } }], services: null, unjudged: [] }],
    }))
    const trigger = focusedTrigger()
    render(WanDoors)
    wanDoorsState.open(undefined, trigger)
    flushSync()
    await vi.waitFor(() => expect(screen.getByText('Doors from the internet')).toBeTruthy())
    const sheet = screen.getByTestId('wan-doors')
    await vi.waitFor(() => expect(sheet.querySelectorAll('button').length).toBeGreaterThan(1))

    expectTabWraps(sheet)
    trigger.remove()
  })
})
