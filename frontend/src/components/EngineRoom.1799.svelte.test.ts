// SPDX-License-Identifier: AGPL-3.0-only

// #1799 review: the Engine room's detection chips name a custom detection
// by its name, not its id; built-in chips read as before.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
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
import { detectorSettingsState } from '../lib/detectorSettings.svelte'
import { flagsState } from '../lib/flags.svelte'
import { forgetCustomLabels, rememberCustomLabels } from '../lib/metricsSeries'
import { fetchDefinitions } from '../lib/api'
import EngineRoom from './EngineRoom.svelte'

// The room reads the definitions itself on mount, so what the register
// ends up holding is what this answers.
function serve(defs: { id: string; name: string }[]) {
  vi.mocked(fetchDefinitions).mockResolvedValue({
    definitions: defs.map((d) => ({ ...d, intent: 'detection', kind: 'declarative', enabled: true, scope: {}, params: {}, paramSchema: [], provenance: { origin: 'custom' }, available: true })),
    coverageEvidence: { complete: true },
  } as never)
}

const ID = '1111111111111111aaaaaaaaaaaaaaaa'
const NAME = 'Printer chatter'

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

beforeEach(() => {
  vi.clearAllMocks()
  detectorSettingsState.list = []
  authState.state = 'authenticated'
  authState.role = 'user'
  serve([{ id: ID, name: NAME }])
  rememberCustomLabels({ [ID]: NAME })
  flagsState.timeSeries = [{ time: '2026-01-01T00:00:00Z', byType: { [ID]: 2, port_scan: 1 } as never }]
})
afterEach(() => {
  forgetCustomLabels()
  flagsState.timeSeries = []
})

describe('the Engine room detection chips (#1799)', () => {
  it('name a custom detection by its name, with its count (guard, already so)', async () => {
    const { container } = render(EngineRoom)
    await settle()
    const chips = [...container.querySelectorAll('.stflags .stf')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    expect(chips.some((c) => c.includes(NAME) && c.includes('· 2'))).toBe(true)
    expect(chips.join('|')).not.toContain(ID)
  })

  it('read "Deleted detection" for one whose definition is gone (guard)', async () => {
    serve([])
    rememberCustomLabels({})
    const { container } = render(EngineRoom)
    await settle()
    const chips = [...container.querySelectorAll('.stflags .stf')].map((c) => c.textContent ?? '').join('|')
    expect(chips).toContain('Deleted detection')
    expect(chips).not.toContain(ID)
  })

  it('keep a built-in chip as before (guard)', async () => {
    const { container } = render(EngineRoom)
    await settle()
    const chips = [...container.querySelectorAll('.stflags .stf')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    expect(chips.some((c) => c.endsWith('· 1'))).toBe(true)
  })
})
