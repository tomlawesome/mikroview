// SPDX-License-Identifier: AGPL-3.0-only
//
// #1748 ruling 3: a saved choice wins; Atlas II keeps its default (city). Written from the ruling alone. #1764: the
// half that applies a pack whose start altitude is services sits in the pack's folder.
// Names the builder must provide: none beyond the existing altitudeStopState.stop and theme module (applyTheme /
// themeState.id) -- the default is read from the active theme when no value is stored.

import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchMyPreferences: vi.fn().mockResolvedValue({ version: 1, prefs: {} }),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))

async function fresh(theme: string | undefined, prefs: Record<string, unknown>) {
  vi.resetModules()
  const themeMod = await import('./theme.svelte')
  await themeMod.applyTheme(theme)
  const freshPrefs = await import('./preferences.svelte')
  freshPrefs.preferencesState.seedForTest(prefs)
  const mod = await import('./altitudeStop.svelte')
  return mod.altitudeStopState
}

describe('altitude stop default by theme (#1748)', () => {
  it('under Atlas II, a saved choice wins and the default is unchanged (city)', async () => {
    expect((await fresh(undefined, { altitudeStop: 'zones' })).stop).toBe('zones')
    expect((await fresh(undefined, {})).stop).toBe('city')
  })
})
