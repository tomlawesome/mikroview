// SPDX-License-Identifier: AGPL-3.0-only
//
// A4-F3: the empty state no longer claims that nothing arrived in the
// window (a device with no doors says what the pushed tables say, not what
// the traffic did). A4-F2: each door keeps its protocol -- the printed TCP
// nmap line lists only TCP ports, and when there are UDP ports a second line
// with -sU lists only those; no UDP line when there are none.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchWanDoors: vi.fn(),
}))

import { fetchWanDoors, type WanDeviceDoors } from '../lib/api'
import { wanDoorsState } from '../lib/wanDoors.svelte'
import { appState } from '../lib/state.svelte'
import WanDoors from './WanDoors.svelte'
import { clientEvent } from '../lib/testing/fixtures'

function withCoreWan() {
  appState.events = [
    clientEvent({
      id: 1,
      time: '2026-09-29T12:00:00Z',
      receivedAt: Date.now(),
      deviceId: 'core',
      inInterface: 'ether1',
      sourceIp: '198.51.100.9',
      srcIp: '198.51.100.9',
      action: 'accept',
      ruleLabel: 'r1',
      chain: 'forward',
      raw: '',
    }),
  ]
}

async function open() {
  render(WanDoors)
  wanDoorsState.open()
  flushSync()
  await vi.waitFor(() => expect(screen.getByText('Doors from the internet')).toBeTruthy())
}

function serve(doors: WanDeviceDoors['doors'], services: WanDeviceDoors['services'] = []) {
  vi.mocked(fetchWanDoors).mockImplementation(async (device: string, wan: string) => ({
    devices: [{ id: device, name: 'rb5009', wan, publicAddress: '203.0.113.9', doors, services, unjudged: [] }],
  }))
}

// Every printed nmap line in the sheet, in order.
function nmapLines(): string[] {
  return Array.from(document.querySelectorAll('[data-testid="wan-doors"] code'))
    .map((c) => (c.textContent ?? '').trim())
    .filter((t) => t.startsWith('nmap'))
}

beforeEach(() => {
  vi.mocked(fetchWanDoors).mockReset()
  withCoreWan()
})

afterEach(() => {
  wanDoorsState.close()
  wanDoorsState.devices = []
  appState.events = []
  cleanup()
})

describe('WanDoors empty state (A4-F3)', () => {
  it('says what the pushed tables allow and does not claim anything about arrivals', async () => {
    serve([], [])
    await open()

    const text = screen.getByTestId('wd-empty-core').textContent ?? ''
    expect(text).toContain('Nothing in the pushed tables lets the internet in')
    expect(text).not.toMatch(/nothing arrived/i)
    expect(text).not.toMatch(/in the window/i)
  })
})

describe('WanDoors nmap lines keep each door\'s protocol (A4-F2)', () => {
  it('lists only TCP ports on the TCP line and only UDP ports on a second -sU line', async () => {
    serve(
      [
        { label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' },
        { label: '#6', ordinal: 6, dstPort: '53', proto: 'udp' },
        { label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', to: { ip: '192.0.2.5' } },
        { label: '#13', ordinal: 13, dstPort: '51820', proto: 'udp', to: { ip: '192.0.2.6' } },
      ],
      [{ name: 'winbox', port: 8291, address: '' }],
    )
    await open()

    const lines = nmapLines()
    expect(lines).toHaveLength(2)
    const tcp = lines.find((l) => !l.includes('-sU'))
    const udp = lines.find((l) => l.includes('-sU'))
    expect(tcp).toBe('nmap -Pn -p 22,443,8291 203.0.113.9')
    expect(udp).toBeDefined()
    expect(udp).toMatch(/^nmap /)
    expect(udp).toMatch(/-p 53,51820 203\.0\.113\.9$/)
    expect(udp).not.toMatch(/\b(22|443|8291)\b/)
  })

  it('prints no -sU line when there are no UDP ports', async () => {
    serve([
      { label: '#5', ordinal: 5, dstPort: '22', proto: 'tcp' },
      { label: '#12', ordinal: 12, dstPort: '443', proto: 'tcp', to: { ip: '192.0.2.5' } },
    ])
    await open()

    expect(nmapLines()).toEqual(['nmap -Pn -p 22,443 203.0.113.9'])
    expect(document.body.textContent).not.toContain('-sU')
  })
})
