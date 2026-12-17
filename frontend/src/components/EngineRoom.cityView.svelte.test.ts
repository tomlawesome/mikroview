// SPDX-License-Identifier: AGPL-3.0-only
//
// #1623: the city view's opt-in switch, a row in Settings' account group
// between sessions and version. Set-up follows EngineRoom.svelte.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchNetworks: vi.fn(async () => []),
  fetchRouterAddresses: vi.fn(async () => ({ available: false, rules: [] })),
  fetchSetupStatus: vi.fn(async () => ({
    instance: { tlsEnabled: true, hosts: [], syslogPort: ':6514', syslogEnabled: true },
    sources: [],
    devices: [],
    pushKinds: [],
  })),
  fetchDefinitions: vi.fn(async () => ({ definitions: [], coverageEvidence: { complete: true } })),
  fetchUsers: vi.fn(async () => []),
  fetchTokens: vi.fn(async () => []),
  fetchDevices: vi.fn(async () => []),
  fetchPersistence: vi.fn(async () => ({ backend: 'file', dir: '/var/lib/mikroview' })),
  fetchHistorySettings: vi.fn(async () => {
    throw Object.assign(new Error('403'), { status: 403 })
  }),
  fetchRouterBackups: vi.fn(async () => ({ enabled: false, routers: [], totalGenerations: 0, totalRouters: 0, totalBytes: 0 })),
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
      dbip: { loaded: true, fetchedAt: null, nextRefresh: null, lastError: null },
      ipinfo: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
      maxmind: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
    },
  })),
  signOutEverywhere: vi.fn(async () => null),
  fetchMyPreferences: vi.fn(async () => ({ version: 1, prefs: {} })),
  saveMyPreferences: vi.fn(async () => null),
}))

import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { flagsState } from '../lib/flags.svelte'
import { usersState } from '../lib/users.svelte'
import { tokensState } from '../lib/tokens.svelte'
import { persistenceState } from '../lib/persistence.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { detectorSettingsState } from '../lib/detectorSettings.svelte'
import { cityViewState } from '../lib/cityView.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import type { Stats } from '../lib/types'
import EngineRoom from './EngineRoom.svelte'
import { statsExtras } from '../lib/testing/fixtures'

const HINT =
  'a 3D city of your network in Topography — unfinished, so parts are rough or missing. on adds four stops to its slider: city, borough, district, street'

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

function reset() {
  appState.stats = { ...statsExtras(), total: 0, byAction: {}, topRules: [], timeSeries: [], eventsPerSecond: 0, capacity: 100000, count: 0, oldestHeld: null, windowSeconds: 3600, connectedClients: 1 } as Stats
  appState.devices = []
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  detectorSettingsState.list = []
  usersState.list = []
  tokensState.list = []
  persistenceState.info = null
  authState.signedInSince = ''
  preferencesState.reset()
  preferencesState.seedForTest({})
  cityViewState.enabled = false
}

beforeEach(() => {
  vi.clearAllMocks()
  reset()
})
afterEach(() => {
  cleanup()
  reset()
})

// The "city view" row, found by its label text.
function row(): HTMLElement {
  const label = screen.getByText(/^city view/)
  return label.closest('.orow') as HTMLElement
}

describe('the city view switch in Settings (#1623)', () => {
  for (const role of ['admin', 'user'] as const) {
    it(`is shown to a ${role}, in the account group between sessions and version`, async () => {
      authState.state = 'authenticated'
      authState.role = role
      render(EngineRoom)
      await settle()

      const rows = [...screen.getByText('account').closest('.stsection')!.querySelectorAll('.orow')]
      const labels = rows.map((r) => r.querySelector('span')?.textContent?.trim() ?? '')
      const at = (prefix: string) => labels.findIndex((l) => l.startsWith(prefix))
      expect(at('city view')).toBeGreaterThan(-1)
      expect(at('city view')).toBeGreaterThan(at('sessions'))
      expect(at('city view')).toBeLessThan(at('version'))
      expect(at('version')).toBe(labels.length - 1)
    })
  }

  it('carries the label, a plain alpha mark, the off words and the always-shown hint', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    render(EngineRoom)
    await settle()

    const r = row()
    expect(r.querySelector('b.alpha')?.textContent).toBe('alpha')
    expect(r.querySelector('span')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('city view alpha')
    expect(r.querySelector('.ov')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('off · turn on')
    expect(screen.getByText(HINT).className).toContain('oghint')
  })

  it('names its button for the action, in both states, with no pressed state', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    render(EngineRoom)
    await settle()

    const off = screen.getByRole('button', { name: 'turn on the city view (alpha)' })
    expect(off.classList.contains('olink')).toBe(true)
    expect(off.hasAttribute('aria-pressed')).toBe(false)
    expect(off.getAttribute('role')).toBeNull()

    await fireEvent.click(off)
    await settle()

    expect(screen.queryByRole('button', { name: 'turn on the city view (alpha)' })).toBeNull()
    expect(screen.getByRole('button', { name: 'turn off the city view (alpha)' })).toBeTruthy()
  })

  it('pressing it flips the words and the saved preference, and back', async () => {
    authState.state = 'authenticated'
    authState.role = 'user'
    render(EngineRoom)
    await settle()

    await fireEvent.click(screen.getByRole('button', { name: 'turn on the city view (alpha)' }))
    await settle()
    expect(row().querySelector('.ov')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('on · turn off')
    expect(preferencesState.get('cityView')).toBe(true)
    expect(screen.getByText(HINT)).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'turn off the city view (alpha)' }))
    await settle()
    expect(row().querySelector('.ov')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('off · turn on')
    expect(preferencesState.get('cityView')).toBe(false)
  })

  it('shows on when the person saved it on', async () => {
    authState.state = 'authenticated'
    authState.role = 'admin'
    preferencesState.seedForTest({ cityView: true })
    render(EngineRoom)
    await settle()

    expect(row().querySelector('.ov')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('on · turn off')
    expect(screen.getByRole('button', { name: 'turn off the city view (alpha)' })).toBeTruthy()
  })
})
