// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), from .agents/specs/1763-theme-pack-contract.md section 3 alone. EngineRoom names no
// theme: `surfaces: 'separate'` in the applied theme's parts gives the side column (`.gcol`: Theme and Ingest stacked,
// moved with `relocate`), the pack's settings as a surface beside it (`.gset`), and `.stsection` on the deck section.
// The Theme group is the same node before and after the option turns on, its focus kept. No option set: Atlas II's page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchNetworks: vi.fn(async () => []),
  fetchRouterAddresses: vi.fn(async () => ({ available: false, rules: [] })),
  saveSetupBackupTransport: vi.fn(async () => null),
  fetchSetupStatus: vi.fn(async () => ({
    instance: { tlsEnabled: true, hosts: [], syslogPort: ':6514', syslogEnabled: true },
    sources: [],
    devices: [],
    pushKinds: [],
  })),
  fetchDefinitions: vi.fn(async () => ({
    definitions: [
      {
        id: 'port_scan',
        name: 'Port scan',
        intent: 'detection',
        kind: 'declarative',
        enabled: true,
        scope: { hosts: ['203.0.113.9'], hostsMode: 'deny' },
        params: { threshold: 15, window: '1m30.5s' },
        provenance: { origin: 'shipped' },
        available: true,
        replay: { known: true, capable: true },
      },
      {
        id: 'device_silence',
        name: 'Device gone quiet',
        intent: 'detection',
        kind: 'declarative',
        enabled: false,
        provenance: { origin: 'shipped' },
        available: true,
        replay: { known: true, capable: true },
      },
    ],
    coverageEvidence: { complete: true },
  })),
  updateDefinition: vi.fn(),
  fetchUsers: vi.fn(async () => [
    { id: 'u1', username: 'alex', role: 'admin', createdAt: '2026-08-01T00:00:00Z', lastLogin: '2026-08-24T13:41:00Z', hasLocalPassword: true, sso: false },
    { id: 'u2', username: 'kai', role: 'user', createdAt: '2026-08-01T00:00:00Z', lastLogin: '2026-08-24T12:07:00Z', hasLocalPassword: true, sso: false },
  ]),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  resetUserPassword: vi.fn(),
  clearUserTOTP: vi.fn(),
  clearUserPasskeys: vi.fn(),
  fetchTokens: vi.fn(async () => [
    { id: 't1', name: 'rb5009-ingest', kind: 'ingest', device: 'rb5009', createdAt: '2026-08-01T00:00:00Z', lastUsedAt: '2026-08-24T14:02:00Z' },
  ]),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
  fetchDevices: vi.fn(async () => []),
  fetchSetupCommands: vi.fn(async () => ({
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '', note: '' },
      syslog: { commands: '', note: '' },
      ruleTagging: { commands: '', note: '' },
      push: { commands: '', note: '' },
      schedule: { commands: '', note: '' },
    },
  })),
  signOutEverywhere: vi.fn(async () => null),
  fetchPersistence: vi.fn(async () => ({ backend: 'file', dir: '/var/lib/mikroview' })),
  fetchHistorySettings: vi.fn(async () => ({
    keyed: true,
    enabled: true,
    days: 30,
    maxBytes: 1024 * 1024 * 1024,
    held: { days: 27, oldest: '2026-08-07', newest: '2026-09-02', bytes: 812 * 1024 * 1024 },
    capped: false,
    bytesPerDay: 30 * 1024 * 1024,
  })),
  setHistorySettings: vi.fn(),
  fetchRouterBackups: vi.fn(async () => ({
    enabled: false,
    routers: [],
    totalGenerations: 0,
    totalRouters: 0,
    totalBytes: 0,
  })),
  routerBackupDownloadUrl: vi.fn((device: string, generation: string, kind: string) => `/api/router-backups/${device}/${generation}/${kind}`),
  fetchDroplist: vi.fn(async () => ({
    listName: 'mikroview-drops',
    entries: [],
    key: { present: false },
    ownRangesKnown: false,
    setup: { scheduler: '', rule: '', disableRule: '', emptyList: '' },
  })),
  fetchConfigUpgrade: vi.fn(async () => ({ version: 'v1.2.3', settings: [] })),
  fetchGeoSettings: vi.fn(async () => ({
    source: 'dbip',
    sources: {
      dbip: { loaded: true, fetchedAt: '2026-09-27T00:00:00Z', nextRefresh: null, lastError: null },
      ipinfo: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
      maxmind: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
    },
  })),
  setGeoIpinfoToken: vi.fn(),
  removeGeoIpinfoToken: vi.fn(),
  setGeoMaxmindKey: vi.fn(),
  removeGeoMaxmindKey: vi.fn(),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
  fetchAuthSession: vi.fn(async () => ({
    setupRequired: false,
    authenticated: true,
    username: 'admin',
    role: 'admin',
    ssoAvailable: false,
    signedInSince: new Date().toISOString(),
  })),
  // #1445, #1446
  unlockUser: vi.fn(),
  allowNextSignIn: vi.fn(),
}))

import { authState } from '../lib/auth.svelte'
import { themeState } from '../lib/theme.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { testParts } from '../themes/testTheme'
import { surfaceParts } from '../themes/testTheme/slots'
import TestSettings from '../themes/testTheme/TestSettings.svelte'
import EngineRoom from './EngineRoom.svelte'

async function settle() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    flushSync()
  }
}

const withSettings = { ...surfaceParts, settings: TestSettings }

beforeEach(() => {
  vi.clearAllMocks()
  themeLoader.reset()
  authState.state = 'authenticated'
  authState.role = 'user'
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

describe("EngineRoom with surfaces: 'separate' (#1764)", () => {
  it('the Theme section is in the side column (.gcol), inside .gset, ahead of Ingest', async () => {
    themeLoader.parts = withSettings
    const { container } = render(EngineRoom)
    await settle()
    const col = container.querySelector('.gset > .gcol')
    expect(col, 'no .gset > .gcol').not.toBeNull()
    const theme = container.querySelector('#engineroom-theme')!
    expect(col!.contains(theme)).toBe(true)
    expect(col!.children.length).toBeGreaterThanOrEqual(2) // Theme and Ingest stacked
    expect(col!.firstElementChild).toBe(theme)
  })

  it('the pack\'s settings are a surface beside the column, not inside it', async () => {
    themeLoader.parts = withSettings
    const { container } = render(EngineRoom)
    await settle()
    const set = container.querySelector('.gset')!
    const mine = set.querySelector('[data-testid="tt-settings"]')
    expect(mine, 'the settings component is not in .gset').not.toBeNull()
    expect(set.querySelector('.gcol')!.contains(mine)).toBe(false)
    expect(container.querySelectorAll('[data-testid="tt-settings"]')).toHaveLength(1)
  })

  it('the deck section is a .stsection', async () => {
    themeLoader.parts = withSettings
    const { container } = render(EngineRoom)
    await settle()
    expect(container.querySelector('.deckcol')?.classList.contains('stsection')).toBe(true)
  })

  it('the Theme group is the same node before and after the option turns on, and a focused radio keeps focus', async () => {
    const { container } = render(EngineRoom)
    await settle()
    const before = container.querySelector('#engineroom-theme')!
    const radio = before.querySelector('[role="radio"]') as HTMLElement
    radio.focus()
    expect(document.activeElement).toBe(radio)
    expect(container.querySelector('.themehome')!.contains(before)).toBe(true)

    themeLoader.parts = withSettings
    await settle()
    expect(container.querySelector('#engineroom-theme')).toBe(before)
    expect(container.querySelector('.gcol')!.contains(before)).toBe(true)
    expect(document.activeElement).toBe(radio)
  })

  it('and goes home again, the same node, when the option turns off', async () => {
    themeLoader.parts = withSettings
    const { container } = render(EngineRoom)
    await settle()
    const node = container.querySelector('#engineroom-theme')!
    const radio = node.querySelector('[role="radio"]') as HTMLElement
    radio.focus()

    themeLoader.parts = undefined
    await settle()
    expect(container.querySelector('#engineroom-theme')).toBe(node)
    expect(container.querySelector('.themehome')!.contains(node)).toBe(true)
    expect(container.querySelector('.gcol')).toBeNull()
    expect(document.activeElement).toBe(radio)
  })

  it('the option alone, with a theme whose id is "atlas", gets the column', async () => {
    themeState.id = 'atlas'
    themeLoader.parts = { ...testParts, ...withSettings }
    const { container } = render(EngineRoom)
    await settle()
    expect(container.querySelector('.gset > .gcol')).not.toBeNull()
  })
})

describe('EngineRoom with no option set is Atlas II (#1764)', () => {
  it('no side column or settings surface, the Theme group at home, the deck section not a .stsection', async () => {
    const { container } = render(EngineRoom)
    await settle()
    expect(container.querySelector('.gset')).toBeNull()
    expect(container.querySelector('.gcol')).toBeNull()
    expect(container.querySelector('.themehome #engineroom-theme')).not.toBeNull()
    expect(container.querySelector('.deckcol')?.classList.contains('stsection')).toBe(false)
  })

  it('parts that set no option render exactly what no parts render', async () => {
    const none = render(EngineRoom)
    await settle()
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeLoader.parts = {}
    const empty = render(EngineRoom)
    await settle()
    expect(new XMLSerializer().serializeToString(empty.container)).toBe(a)
  })

  it('a theme id, whatever it is, changes nothing without the option', async () => {
    // everything outside the Theme group: it rightly shows which theme is chosen
    const outside = (root: HTMLElement) => {
      const c = root.cloneNode(true) as HTMLElement
      c.querySelector('#engineroom-theme')?.remove()
      return new XMLSerializer().serializeToString(c)
    }
    const none = render(EngineRoom)
    await settle()
    const a = outside(none.container)
    cleanup()
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const named = render(EngineRoom)
    await settle()
    expect(outside(named.container)).toBe(a)
  })
})
