// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 1: the two descriptor fields read from the *chosen* theme at first paint, chipCase
// (ActionBadge's word in lower case) and startAltitude (altitudeStop's default), come from the registry entry a pack
// gives, not from a theme the app's code names. A registry entry carrying them stands in for a pack.

import { render } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActionBadge from '../components/ActionBadge.svelte'
import { applyTheme } from './theme.svelte'

vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn().mockResolvedValue({ version: 1, prefs: {} }),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))
vi.mock('virtual:theme-packs', () => ({
  packs: [
    { id: 'sn', name: 'Sentence', themeColor: '#111111', chipCase: 'sentence', startAltitude: 'services', install: () => undefined, load: async () => ({ default: {} }) },
    { id: 'pl', name: 'Plain', themeColor: '#222222', install: () => undefined, load: async () => ({ default: {} }) },
  ],
}))

async function fresh(theme: string | undefined, prefs: Record<string, unknown> = {}) {
  vi.resetModules()
  const themeMod = await import('./theme.svelte')
  await themeMod.applyTheme(theme)
  const p = await import('./preferences.svelte')
  // the record's own theme: seedForTest({}) would hydrate the theme back to Atlas II
  p.preferencesState.seedForTest(theme === undefined ? prefs : { uiTheme: theme, ...prefs })
  return import('./altitudeStop.svelte')
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})
afterEach(() => document.documentElement.removeAttribute('data-theme'))

describe('startAltitude', () => {
  it('a theme that sets it opens at services with nothing saved', async () => {
    expect((await fresh('sn')).altitudeStopState.stop).toBe('services')
  })
  it('a saved choice wins', async () => {
    expect((await fresh('sn', { altitudeStop: 'zones' })).altitudeStopState.stop).toBe('zones')
  })
  it('a theme that does not set it, and the default, open at city', async () => {
    expect((await fresh('pl')).altitudeStopState.stop).toBe('city')
    expect((await fresh(undefined)).altitudeStopState.stop).toBe('city')
  })
  it('an unknown stored id (quartz, with no pack for it) opens at city', async () => {
    expect((await fresh('quartz')).altitudeStopState.stop).toBe('city')
  })
})

describe('chipCase', () => {
  async function badge(theme: string | undefined) {
    await applyTheme(theme)
    return render(ActionBadge, { action: 'accept' }).container.querySelector('.badge')!.textContent
  }
  it('lower case under a theme whose chipCase is sentence', async () => {
    expect(await badge('sn')).toBe('accept')
  })
  it('capitals under one that sets none, and under the default', async () => {
    expect(await badge('pl')).toBe('ACCEPT')
    expect(await badge(undefined)).toBe('ACCEPT')
  })
})
