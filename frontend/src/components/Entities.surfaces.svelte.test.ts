// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), from .agents/specs/1763-theme-pack-contract.md section 3 alone. Entities names no
// theme: `surfaces: 'separate'` in the applied theme's parts (themeLoader.parts) makes each card, table or column a
// surface of its own (`panel`) on a bare stage (`ostage`), not inside one shared panel (`opanel`); the layer
// `device.rate` ({ rate: number | null }) sits at a router card's edge. `ecards` is emitted under every theme (kept
// markup, no branch). No option set: Atlas II's DOM, as today.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import type { Device, Entity, RefusedSender, RuleUsage, UnattributedSource } from '../lib/types'
import type { RouterFilterRule } from '../lib/api'

const fetchEntities = vi.fn(async (): Promise<Entity[]> => [])
const upsertEntity = vi.fn(async (_e: Entity): Promise<string | null> => null)
const fetchRules = vi.fn(async (): Promise<RuleUsage[]> => [])
const fetchRouterRules = vi.fn(async (): Promise<{ available: boolean; rules: RouterFilterRule[] }> => ({
  available: false,
  rules: [],
}))
// #1170: GET /api/devices' second list, fetched on its own so
// fetchDevices' signature (and every mock of it) stays as it was.
const fetchUnattributedSources = vi.fn(async (): Promise<UnattributedSource[]> => [])
// #1281's refused senders, moved here from Fleet.svelte: an admin's
// deck answers the fleet view with this card and never draws that one
// (deckCards.ts, #785), and the endpoint behind it is admin-only.
const fetchRefusedSenders = vi.fn(async (): Promise<RefusedSender[]> => [])
// #1369: Remove…'s DELETE call and the refresh it triggers on success
// (appState.refreshDevicesAndStats -- fetchDevices/fetchStats).
const deleteDevice = vi.fn(async (_id: string): Promise<string | null> => null)
const fetchDevices = vi.fn(async (): Promise<Device[]> => [])
const fetchStats = vi.fn(async () => ({ total: 0, byAction: {}, topRules: [], timeline: [] }) as unknown)

vi.mock('../lib/api', () => ({
  fetchEntities: () => fetchEntities(),
  upsertEntity: (e: Entity) => upsertEntity(e),
  deleteEntity: vi.fn(),
  deleteDevice: (id: string) => deleteDevice(id),
  fetchDevices: () => fetchDevices(),
  fetchStats: () => fetchStats(),
  fetchDeviceMACs: vi.fn(async () => []),
  fetchRouterRules: () => fetchRouterRules(),
  fetchRouterAddresses: vi.fn(async () => ({ available: false, rules: [] })),
  fetchRules: () => fetchRules(),
  fetchUnattributedSources: () => fetchUnattributedSources(),
  fetchRefusedSenders: () => fetchRefusedSenders(),
  fetchSetupStatus: vi.fn(
    async () =>
      ({
        instance: { tlsEnabled: true, syslogPort: ':16893', hosts: [] },
      }) as unknown,
  ),
  // The berth panel's paste lines (#436 moved the RouterOS syntax
  // server-side) -- built from the request's own syslogPort, the same
  // way the retired client-side syslogCommands() did, so the port
  // assertion below still means something.
  fetchSetupCommands: vi.fn(async (req: { syslogPort?: string }) => ({
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '', note: '' },
      syslog: {
        commands:
          `/system logging action add name=mikroview target=remote remote=localhost ` +
          `remote-port=${(req.syslogPort ?? ':6514').replace(/^:/, '')} remote-protocol=tls ` +
          `check-certificate=yes\n/system logging add topics=firewall,info action=mikroview`,
        note: '',
      },
      ruleTagging: { commands: '', note: '' },
      push: { commands: '', note: '' },
      schedule: { commands: '', note: '' },
    },
  })),
}))

// #1304 E4: discoverHosts/discoverPorts each walk the whole client event
// buffer. Wrapping the real implementation (rather than replacing it)
// keeps every other test's rendered output unchanged and only adds a
// call-count spy for the one test below that needs it.
vi.mock('../lib/discoveredEntities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/discoveredEntities')>()
  return {
    ...actual,
    discoverHosts: vi.fn(actual.discoverHosts),
    discoverPorts: vi.fn(actual.discoverPorts),
  }
})

import { appState } from '../lib/state.svelte'
import { entitiesState } from '../lib/entities.svelte'
import { flagsState } from '../lib/flags.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { zonesState } from '../lib/zones.svelte'
import { authState } from '../lib/auth.svelte'
import { themeState } from '../lib/theme.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { rateParts, surfaceParts } from '../themes/testTheme/slots'
import Entities from './Entities.svelte'

async function settle() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    flushSync()
  }
}

const NOW = Date.now()

// One of every card kind: a registered live router, a registered quiet one, an unregistered one (pushing, not in
// config), an unattributed source, and (for an admin) the berth.
function fixture() {
  appState.now = NOW
  appState.devices = [
    { id: 'edge-live', name: 'edge-live', configured: true, status: 'live', lastSeen: new Date(NOW).toISOString(), sourceIp: '192.0.2.1', eventCount: 600, routerosVersion: '7.20.1' },
    { id: 'edge-quiet', name: 'edge-quiet', configured: true, status: 'stale', lastSeen: new Date(NOW - 3 * 86_400_000).toISOString(), sourceIp: '192.0.2.2', eventCount: 3, routerosVersion: '7.19.4' },
    { id: 'unreg-1', name: 'unreg-1', configured: false, status: 'live', firstSeen: new Date(NOW).toISOString(), lastSeen: new Date(NOW).toISOString(), sourceIp: '192.0.2.50', eventCount: 12, routerosVersion: '7.19.4' },
  ] as unknown as (typeof appState)['devices']
  appState.events = Array.from({ length: 600 }, (_, i) => ({ deviceId: 'edge-live', receivedAt: NOW - i })) as unknown as (typeof appState)['events']
  fetchUnattributedSources.mockResolvedValue([{ address: '198.51.100.9', lines: 412, firstSeen: '2026-09-16T09:00:00Z', lastSeen: '2026-09-16T10:00:00Z' } as UnattributedSource])
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchEntities.mockResolvedValue([])
  upsertEntity.mockResolvedValue(null)
  fetchRules.mockResolvedValue([])
  fetchRouterRules.mockResolvedValue({ available: false, rules: [] })
  fetchUnattributedSources.mockResolvedValue([])
  fetchDevices.mockResolvedValue([])
  appState.devices = []
  appState.events = []
  appState.initialLoadDone = true
  entitiesState.list = []
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  zonesState.pushed = []
  authState.role = 'admin'
  themeLoader.reset()
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

const KINDS = ['.fcard:not(.unreg):not(.unattr):not(.berth)', '.fcard.unreg', '.fcard.unattr', '.fcard.berth'] as const

describe("Entities with surfaces: 'separate' (#1764)", () => {
  it('no shared .opanel: the stage is bare (.ostage)', async () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('.opanel')).toBeNull()
    expect(container.querySelector('.ostage')).not.toBeNull()
  })

  for (const kind of KINDS) {
    it(`every card of kind ${kind} is a .panel`, async () => {
      themeLoader.parts = surfaceParts
      fixture()
      const { container } = render(Entities)
      await settle()
      const cards = [...container.querySelectorAll(kind)]
      expect(cards.length, `no card matching ${kind}`).toBeGreaterThan(0)
      for (const c of cards) expect(c.classList.contains('panel')).toBe(true)
    })
  }

  it('the which-names switch is .seg, and the table sits in exactly one .table-wrap', async () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('#eviews')?.classList.contains('seg')).toBe(true)
    const wraps = container.querySelectorAll('.table-wrap')
    expect(wraps).toHaveLength(1)
    expect(wraps[0].querySelector('table, .etable, .empty, [class*="ghost"]')).not.toBeNull()
  })

  it('the table stays one pane when the view changes to rules', async () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Entities)
    await settle()
    ;(container.querySelector('[data-v="rules"]') as HTMLElement).click()
    await settle()
    expect(container.querySelectorAll('.table-wrap')).toHaveLength(1)
  })
})

describe('Entities with no option set is Atlas II (#1764)', () => {
  it('one .opanel, no .ostage, no .panel on any card, no .seg, no .table-wrap', async () => {
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('.opanel')).not.toBeNull()
    expect(container.querySelector('.ostage')).toBeNull()
    expect(container.querySelector('.fcard.panel')).toBeNull()
    expect(container.querySelector('.panel')).toBeNull()
    expect(container.querySelector('#eviews')?.classList.contains('seg')).toBe(false)
    expect(container.querySelector('.table-wrap')).toBeNull()
  })

  it('.ecards is emitted under every theme: kept markup, no branch', async () => {
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('.fcards.ecards')).not.toBeNull()
  })

  it('parts that set no option render exactly what no parts render', async () => {
    fixture()
    const none = render(Entities)
    await settle()
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeLoader.parts = {}
    const empty = render(Entities)
    await settle()
    expect(new XMLSerializer().serializeToString(empty.container)).toBe(a)
  })

  it('a theme id, whatever it is, changes nothing without the option', async () => {
    fixture()
    const none = render(Entities)
    await settle()
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const named = render(Entities)
    await settle()
    expect(new XMLSerializer().serializeToString(named.container)).toBe(a)
  })

  it('the option works under any id: "atlas" with surfaces gets the surfaces', async () => {
    themeState.id = 'atlas'
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('.ostage')).not.toBeNull()
  })
})

describe('device.rate on a router card (#1764)', () => {
  it('each registered router card has the layer once, with its rate; null for one not live', async () => {
    themeLoader.parts = rateParts
    fixture()
    const { container } = render(Entities)
    await settle()
    const live = [...container.querySelectorAll('.fcard.live')].find((c) => c.textContent?.includes('edge-live'))!
    const marks = live.querySelectorAll('[data-test-layer="device.rate"]')
    expect(marks).toHaveLength(1)
    expect(Number(marks[0].getAttribute('data-rate'))).toBeCloseTo(2, 1) // 600 events in the 5 minute window

    const quiet = [...container.querySelectorAll('.fcard')].find((c) => c.textContent?.includes('edge-quiet'))!
    const q = quiet.querySelectorAll('[data-test-layer="device.rate"]')
    expect(q).toHaveLength(1)
    expect(q[0].getAttribute('data-rate')).toBe('null')
  })

  it('an unregistered card has the layer once, with its live rate like a registered one; null when not live', async () => {
    themeLoader.parts = rateParts
    fixture()
    ;(appState.events as unknown[]).push(...Array.from({ length: 300 }, (_, i) => ({ deviceId: 'unreg-1', receivedAt: NOW - i })))
    appState.events = [...appState.events]
    const { container } = render(Entities)
    await settle()
    const marks = container.querySelector('.fcard.unreg')!.querySelectorAll('[data-test-layer="device.rate"]')
    expect(marks).toHaveLength(1)
    expect(Number(marks[0].getAttribute('data-rate'))).toBeCloseTo(1, 1) // 300 events in the 5 minute window
  })

  it('an unregistered card that is not live has the layer with a null rate', async () => {
    themeLoader.parts = rateParts
    fixture()
    appState.devices = appState.devices.map((d) => (d.id === 'unreg-1' ? { ...d, status: 'stale' } : d)) as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()
    const marks = container.querySelector('.fcard.unreg')!.querySelectorAll('[data-test-layer="device.rate"]')
    expect(marks).toHaveLength(1)
    expect(marks[0].getAttribute('data-rate')).toBe('null')
  })

  it('unattributed and berth cards have no layer', async () => {
    themeLoader.parts = rateParts
    fixture()
    const { container } = render(Entities)
    await settle()
    for (const kind of ['.fcard.unattr', '.fcard.berth']) {
      const card = container.querySelector(kind)
      expect(card, `no ${kind}`).not.toBeNull()
      expect(card!.querySelectorAll('[data-test-layer]')).toHaveLength(0)
    }
  })

  it('is its own slot, not tied to surfaces: with both options the layer is still once per router card', async () => {
    themeLoader.parts = { ...surfaceParts, ...rateParts }
    fixture()
    const { container } = render(Entities)
    await settle()
    const live = [...container.querySelectorAll('.fcard.live')].find((c) => c.textContent?.includes('edge-live'))!
    expect(live.querySelectorAll('[data-test-layer="device.rate"]')).toHaveLength(1)
  })

  it('without the layer no such element exists, and no strip of light is drawn', async () => {
    themeLoader.parts = surfaceParts
    fixture()
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('[data-test-layer]')).toBeNull()
    expect(container.querySelector('.emeter')).toBeNull()
  })
})
