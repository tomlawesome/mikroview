// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 review finding: the Engine room's own inline port-scan editor
// (detection's "port-scan window" row) must not rewrite a duration the
// operator did not edit, and must write a changed one as `<n>s` with n
// exactly as entered. It used to round the stored window to whole seconds
// when the editor opened (1m30.5s -> 91s) and send that back even when only
// the threshold changed.
//
// Written before the fix.
//  - editing only the threshold of a 1m30.5s window sends window '1m30.5s'
//  - changing the window to 0.5 sends window '0.5s'
//  - the window box shows 90.5, not 91

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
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
import { updateDefinition } from '../lib/api'
import EngineRoom from './EngineRoom.svelte'

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

beforeEach(() => {
  vi.clearAllMocks()
  detectorSettingsState.list = []
})

// The summary button's own text rounds for display; the test finds it by
// its threshold so it does not depend on how the build words the seconds.
async function openPortScanEditor() {
  authState.state = 'authenticated'
  authState.role = 'user'
  render(EngineRoom)
  await settle()
  await fireEvent.click(screen.getByRole('button', { name: /^15 ports \/ / }))
  await settle()
  return {
    ports: screen.getByLabelText('distinct ports') as HTMLInputElement,
    win: screen.getByLabelText('window in seconds') as HTMLInputElement,
  }
}

describe('the port-scan window editor keeps durations exact (#1517)', () => {
  it('shows a 1m30.5s window as 90.5 seconds, not 91', async () => {
    const { win } = await openPortScanEditor()
    expect(win.value).toBe('90.5')
  })

  it('editing only the threshold sends the stored window back untouched', async () => {
    const { ports } = await openPortScanEditor()
    await fireEvent.input(ports, { target: { value: '25' } })
    await fireEvent.click(screen.getByRole('button', { name: 'save' }))
    await settle()

    expect(updateDefinition).toHaveBeenCalledWith('port_scan', {
      params: { threshold: 25, window: '1m30.5s' },
    })
  })

  it('a window changed to 0.5 is written as 0.5s', async () => {
    const { win } = await openPortScanEditor()
    await fireEvent.input(win, { target: { value: '0.5' } })
    await fireEvent.click(screen.getByRole('button', { name: 'save' }))
    await settle()

    expect(updateDefinition).toHaveBeenCalledWith('port_scan', {
      params: { threshold: 15, window: '0.5s' },
    })
  })
})
