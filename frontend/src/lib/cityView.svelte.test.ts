// SPDX-License-Identifier: AGPL-3.0-only
//
// #1623: the city view is an opt-in preview, off by default, saved per
// person in the shared preferences record as `cityView`. Same shape as
// groupMode (a boolean preference) and the same load/sanitize checks as
// altitudeStop.svelte.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn().mockResolvedValue({ version: 1, prefs: {} }),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))

import { cityViewState } from './cityView.svelte'
import { preferencesState } from './preferences.svelte'

function reset() {
  cityViewState.enabled = false
  preferencesState.reset()
}

beforeEach(reset)
afterEach(reset)

async function freshWith(prefs: Record<string, unknown>) {
  vi.resetModules()
  const freshPrefs = await import('./preferences.svelte')
  freshPrefs.preferencesState.seedForTest(prefs)
  return import('./cityView.svelte')
}

describe('city view preference (#1623)', () => {
  it('is off by default', () => {
    expect(cityViewState.enabled).toBe(false)
  })

  it('is off when nothing is saved', async () => {
    const fresh = await freshWith({})
    expect(fresh.cityViewState.enabled).toBe(false)
  })

  it('is on only for a saved literal true', async () => {
    const fresh = await freshWith({ cityView: true })
    expect(fresh.cityViewState.enabled).toBe(true)
  })

  it('is off for any saved value other than true', async () => {
    for (const bad of ['true', 1, null, {}, false, 'yes', [true]]) {
      const fresh = await freshWith({ cityView: bad })
      expect(fresh.cityViewState.enabled, JSON.stringify(bad)).toBe(false)
    }
  })

  it('set writes the preference through the shared record', () => {
    cityViewState.set(true)
    expect(cityViewState.enabled).toBe(true)
    expect(preferencesState.get('cityView')).toBe(true)

    cityViewState.set(false)
    expect(cityViewState.enabled).toBe(false)
    expect(preferencesState.get('cityView')).toBe(false)
  })

  it('toggle flips the value and writes the preference each time', () => {
    cityViewState.toggle()
    expect(cityViewState.enabled).toBe(true)
    expect(preferencesState.get('cityView')).toBe(true)

    cityViewState.toggle()
    expect(cityViewState.enabled).toBe(false)
    expect(preferencesState.get('cityView')).toBe(false)
  })
})
