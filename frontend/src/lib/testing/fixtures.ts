// SPDX-License-Identifier: AGPL-3.0-only
//
// Shared test fixtures (#1522): typed builders and the fetch stub the
// component tests each used to copy. Builders take Partial<T> and return T
// with no cast, so a field the type does not have is a type error. The
// module imposes one neutral shape; a test that relies on other defaults
// passes them as the override from a local wrapper.
import { vi } from 'vitest'
import type { ClientEvent, FirewallEvent, Flag, Stats } from '../types'

export function firewallEvent(over: Partial<FirewallEvent> = {}): FirewallEvent {
  return {
    id: 1,
    time: '2026-01-01T00:00:00Z',
    deviceId: 'r1',
    sourceIp: '192.0.2.1',
    action: 'accept',
    ruleLabel: 'rule',
    chain: 'forward',
    raw: '',
    ...over,
  }
}

export function clientEvent(over: Partial<ClientEvent> = {}): ClientEvent {
  return { ...firewallEvent(), receivedAt: 0, ...over }
}

export function flag(over: Partial<Flag> = {}): Flag {
  return {
    id: 'f-1',
    type: 'port_scan',
    target: '192.0.2.1',
    detail: '',
    count: 1,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-01-01T00:00:00Z',
    cleared: false,
    ...over,
  }
}

// The three Stats fields the server always sends and older fixtures left
// out (#1530): quiet values, a counting start long past, nothing lost.
export function statsExtras(): Pick<Stats, 'memory' | 'syslog' | 'liveSince'> {
  const quiet = { recent: 0, lastAt: null, active: false }
  return {
    memory: { maxMemory: 268435456, min: 67108864, max: 1073741824, hostTotal: 0, bytesPerEvent: 1000, resident: 0, stored: false },
    syslog: {
      inUse: 0, capacity: 0, reservedForConfigured: 0, rejected: 0, rejectedConfigured: 0, dropped: 0,
      oversized: 0, rejectedConfiguredHosts: [], oversizedHost: '', duplicateSightings: 0,
      loss: { dropped: quiet, rejectedConfigured: quiet, rejected: quiet, oversized: quiet, duplicate: quiet },
    },
    liveSince: '2026-01-01T00:00:00Z',
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Stubs global fetch: each route is keyed by exact URL; an unknown URL
// rejects, so a request the test did not expect fails loudly.
export function stubNetwork(routes: Record<string, () => Response | Promise<Response>>) {
  const fetchMock = vi.fn(async (url: string) => {
    const route = routes[url]
    if (!route) throw new Error(`unexpected fetch ${url}`)
    return route()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
