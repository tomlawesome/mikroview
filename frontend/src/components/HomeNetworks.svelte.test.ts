// SPDX-License-Identifier: AGPL-3.0-only
//
// #1486: the Settings group "inside and outside" -- networks.home as
// GET /api/networks gives it, each beside the router interfaces that carry
// it (the pushed GET /api/routeros/{device}/addresses tables). It only
// displays. The wording is the ratified mock-up's
// (docs/design/screens/settings/round-11/bd-inside-and-outside.html).
//
// The network is stubbed at the global fetch, by URL, so these hold
// however the component reaches it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

import { appState } from '../lib/state.svelte'
import type { RouterIPAddress, RouterTable } from '../lib/types'
import HomeNetworks from './HomeNetworks.svelte'

const NO_ANSWER = 'unknown — the server did not answer'
const NO_ROUTER = 'no router reports it'

type Reply = { status?: number; body?: unknown } | 'pending'

interface Stub {
  calls: { url: string; method: string }[]
}

// Answers by URL. A URL with no entry is a 404, so a request the test did
// not expect shows as a failure rather than as silence.
function stubFetch(replies: Record<string, Reply>): Stub {
  const seen: Stub = { calls: [] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { method?: string }) => {
      const isRequest = typeof Request !== 'undefined' && input instanceof Request
      const url = isRequest ? new URL((input as Request).url).pathname : String(input)
      const method = (init?.method ?? (isRequest ? (input as Request).method : 'GET')).toUpperCase()
      seen.calls.push({ url, method })
      const reply = replies[url]
      if (reply === 'pending') return new Promise<Response>(() => {})
      if (!reply) return new Response('{}', { status: 404 })
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 })
    }),
  )
  return seen
}

function networks(...home: string[]): Reply {
  return { body: { home } }
}

// As RouterOS sends a row: the prefix length is on address
// ("198.51.100.1/27"); network is bare ("198.51.100.0").
function addresses(...rows: [cidr: string, iface: string][]): Reply {
  const table: RouterTable<RouterIPAddress> = {
    available: true,
    updatedAt: '2026-12-08T10:00:00Z',
    rules: rows.map(([cidr, iface]) => {
      const [network, bits] = cidr.split('/')
      const octets = network.split('.')
      const host = [...octets.slice(0, 3), String(Number(octets[3]) + 1)].join('.')
      return { address: `${host}/${bits}`, network, interface: iface, comment: '' }
    }),
  }
  return { body: table }
}

// A router that has never pushed an /ip/address table.
const NOT_PUSHED: Reply = { body: { available: false, rules: [] } }

function devices(...list: [id: string, name: string][]) {
  appState.devices = list.map(([id, name]) => ({ id, name })) as typeof appState.devices
}

async function settle() {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  flushSync()
}

async function mount(isAdmin = false) {
  render(HomeNetworks, { props: { isAdmin } })
  await settle()
}

// What a person reads, whitespace collapsed.
function text(): string {
  return (document.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

// The visible line for one listed network: its name and what sits beside it.
function rowOf(network: string): string {
  const name = Array.from(document.querySelectorAll('*')).find(
    (el) => el.children.length === 0 && el.textContent?.trim() === network,
  )
  expect(name, `a row for ${network}`).toBeTruthy()
  return (name!.parentElement!.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

const REASON_1 = 'MikroView treats private addresses (192.168.x, 10.x and the like) as your network and everything else as the internet.'
const REASON_2 =
  'If some of your own devices use public addresses, list those networks in config.yaml. Otherwise MikroView shows them as external and looks them up for country and reputation.'
const ADMIN_LINE = 'Set under networks.home in config.yaml; restart MikroView after changing it.'
const UNSEEN_LINE = 'A network no router reports still counts as yours.'

let savedDevices: typeof appState.devices

beforeEach(() => {
  savedDevices = appState.devices
  appState.devices = []
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  appState.devices = savedDevices
})

describe('HomeNetworks (#1486)', () => {
  it('with nothing listed says so, gives the reason, and draws no header row', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({ '/api/networks': networks(), '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']) })
    await mount()

    const t = text()
    expect(t).toContain(REASON_1)
    expect(t).toContain(REASON_2)
    expect(t).toContain('Nothing listed.')
    expect(t).toContain('That is right unless your own devices use public addresses, such as an IPv6 prefix from your provider.')
    expect(t).not.toMatch(/seen on/i)
    expect(t).not.toContain('Listed as yours')
    expect(t).not.toContain(NO_ROUTER)
  })

  it('lists the networks in the order the server gave them, under the two headers', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('203.0.113.0/24', '198.51.100.0/27', '2001:db8:1::/48', '192.0.2.0/24'),
      '/api/routeros/rb5009/addresses': addresses(),
    })
    await mount()

    const t = text()
    expect(t).toContain('Listed as yours · config.yaml')
    expect(t).toContain('seen on')
    expect(t).not.toContain('Nothing listed')
    const at = ['203.0.113.0/24', '198.51.100.0/27', '2001:db8:1::/48', '192.0.2.0/24'].map((n) => t.indexOf(n))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('names the device by its display name and the interface it is seen on', async () => {
    devices(['rb5009', 'Edge Router'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/24', 'bridge1']),
    })
    await mount()

    const row = rowOf('198.51.100.0/24')
    expect(row).toContain('Edge Router')
    expect(row).toContain('bridge1')
    expect(row).not.toContain(NO_ROUTER)
    // the display name, not the id the URL carries
    expect(row).not.toContain('rb5009')
  })

  it('counts a pushed network inside the listed prefix or equal to it, not a larger or an outside one', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/25'),
      '/api/routeros/rb5009/addresses': addresses(
        ['198.51.100.64/27', 'ether-small'],
        ['198.51.100.0/25', 'ether-equal'],
        ['198.51.100.0/24', 'ether-large'],
        ['203.0.113.0/24', 'ether-other'],
        ['198.51.100.128/27', 'ether-near'],
      ),
    })
    await mount()

    const row = rowOf('198.51.100.0/25')
    expect(row).toContain('ether-small')
    expect(row).toContain('ether-equal')
    expect(row).not.toContain('ether-large')
    expect(row).not.toContain('ether-other')
    expect(row).not.toContain('ether-near')
  })

  it('a network larger than the listed prefix alone leaves the row unmatched', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/25'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/24', 'ether-large']),
    })
    await mount()

    expect(rowOf('198.51.100.0/25')).toContain(NO_ROUTER)
    expect(text()).not.toContain('ether-large')
  })

  it('names every interface of one listed network, on two devices', async () => {
    devices(['rb5009', 'Edge'], ['hap-ax3', 'Hallway'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
      '/api/routeros/hap-ax3/addresses': addresses(['198.51.100.32/27', 'vlan20']),
    })
    await mount()

    const row = rowOf('198.51.100.0/24')
    for (const word of ['Edge', 'bridge1', 'Hallway', 'vlan20']) expect(row).toContain(word)
    expect(row).not.toContain(NO_ROUTER)
  })

  it('an IPv6 entry nothing matches says no router reports it, and the line under the list explains', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24', '2001:db8:1::/48'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
    })
    await mount()

    expect(rowOf('2001:db8:1::/48')).toContain(NO_ROUTER)
    expect(rowOf('198.51.100.0/24')).not.toContain(NO_ROUTER)
    expect(occurrences(text(), NO_ROUTER)).toBe(1)
    expect(text()).toContain(UNSEEN_LINE)
    expect(text()).toContain('Routers tell MikroView their IPv4 addresses only, so an IPv6 network never appears on one.')
  })

  it('leaves out the explaining line when every row is matched', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24', '192.0.2.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1'], ['192.0.2.0/24', 'vlan20']),
    })
    await mount()

    expect(text()).not.toContain(NO_ROUTER)
    expect(text()).not.toContain(UNSEEN_LINE)
    expect(text()).not.toContain('still counts as yours')
  })

  it('reads a router that has pushed nothing as no router reports it, not as a failure', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': NOT_PUSHED,
    })
    await mount()

    expect(rowOf('198.51.100.0/24')).toContain(NO_ROUTER)
    expect(text()).not.toContain(NO_ANSWER)
    expect(text()).toContain(UNSEEN_LINE)
  })

  it('shows the networks.home and restart line to an admin, with nothing listed and with rows', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({ '/api/networks': networks() })
    await mount(true)
    expect(text()).toContain(ADMIN_LINE)
    cleanup()

    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
    })
    await mount(true)
    expect(text()).toContain(ADMIN_LINE)
  })

  it('leaves that line out for anyone else, with nothing listed and with rows', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({ '/api/networks': networks() })
    await mount(false)
    expect(text()).not.toContain('networks.home')
    expect(text()).not.toMatch(/restart MikroView/)
    cleanup()

    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
    })
    await mount(false)
    expect(text()).toContain('198.51.100.0/24')
    expect(text()).not.toContain('networks.home')
    expect(text()).not.toMatch(/restart MikroView/)
  })

  it('claims nothing on the right before any answer arrives, but shows the reason', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({ '/api/networks': 'pending', '/api/routeros/rb5009/addresses': 'pending' })
    await mount(true)

    const t = text()
    expect(t).toContain(REASON_1)
    expect(t).toContain(REASON_2)
    expect(t).not.toContain('Nothing listed')
    expect(t).not.toContain(NO_ROUTER)
  })

  it('does not guess when the list cannot be read', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({ '/api/networks': { status: 500, body: { error: 'boom' } } })
    await mount()

    const t = text()
    expect(t).toContain(NO_ANSWER)
    expect(t).not.toContain('Nothing listed')
    expect(t).not.toContain(NO_ROUTER)
    expect(t).toContain(REASON_1)
  })

  it('when one router cannot be read, a network matched elsewhere still names its interface and an unmatched one says unknown', async () => {
    devices(['rb5009', 'Edge'], ['hap-ax3', 'Hallway'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24', '192.0.2.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
      '/api/routeros/hap-ax3/addresses': { status: 500, body: { error: 'boom' } },
    })
    await mount()

    const matched = rowOf('198.51.100.0/24')
    expect(matched).toContain('Edge')
    expect(matched).toContain('bridge1')
    expect(matched).not.toContain(NO_ANSWER)

    const unmatched = rowOf('192.0.2.0/24')
    expect(unmatched).toContain(NO_ANSWER)
    expect(unmatched).not.toContain(NO_ROUTER)
    expect(text()).not.toContain(NO_ROUTER)
  })

  it('only ever sends GET requests', async () => {
    devices(['rb5009', 'Edge'], ['hap-ax3', 'Hallway'])
    const seen = stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(['198.51.100.0/27', 'bridge1']),
      '/api/routeros/hap-ax3/addresses': NOT_PUSHED,
    })
    await mount(true)

    expect(seen.calls.length).toBeGreaterThan(0)
    expect(seen.calls.map((c) => c.url)).toContain('/api/networks')
    for (const c of seen.calls) expect(c.method).toBe('GET')
  })

  it('follows a router that arrives after the page has opened', async () => {
    devices(['rb5009', 'Edge'])
    stubFetch({
      '/api/networks': networks('198.51.100.0/24'),
      '/api/routeros/rb5009/addresses': addresses(),
      '/api/routeros/hap-ax3/addresses': addresses(['198.51.100.32/27', 'vlan20']),
    })
    await mount()
    expect(rowOf('198.51.100.0/24')).toContain(NO_ROUTER)

    devices(['rb5009', 'Edge'], ['hap-ax3', 'Hallway'])
    await settle()
    const row = rowOf('198.51.100.0/24')
    expect(row).toContain('Hallway')
    expect(row).toContain('vlan20')
    expect(row).not.toContain(NO_ROUTER)
  })

  it('drops an answer that arrives after a newer one', async () => {
    const waiting: ((r: Response) => void)[] = []
    const answer = (iface: string) =>
      new Response(JSON.stringify((addresses(['198.51.100.0/27', iface]) as { body: unknown }).body), { status: 200 })
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown) => {
        const url = String(input)
        if (url === '/api/networks')
          return Promise.resolve(new Response(JSON.stringify({ home: ['198.51.100.0/24'] }), { status: 200 }))
        if (url === '/api/routeros/rb5009/addresses') return new Promise<Response>((r) => waiting.push(r))
        return Promise.resolve(new Response(JSON.stringify({ available: false, rules: [] }), { status: 200 }))
      }),
    )
    devices(['rb5009', 'Edge'])
    await mount()
    // a second router arrives, so the first is read again
    devices(['rb5009', 'Edge'], ['hap-ax3', 'Hallway'])
    await settle()
    expect(waiting.length).toBe(2)

    waiting[1](answer('newer'))
    await settle()
    waiting[0](answer('older'))
    await settle()
    const row = rowOf('198.51.100.0/24')
    expect(row).toContain('newer')
    expect(row).not.toContain('older')
  })
})
