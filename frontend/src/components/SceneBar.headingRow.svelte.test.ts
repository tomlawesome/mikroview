// SPDX-License-Identifier: AGPL-3.0-only
//
// #1727 item 2: under a theme whose parts ask for it (Glass's, today) each screen shows round 76's heading row: `<div class="title">` holding the screen's
// name in an `<h1>` and its slips (`.sub`, small status chips). Atlas II's bar is unchanged: no heading and the
// capsule brand (`.wm`: MIKRO + VIEW) stays in both. Reading: the row is rendered by SceneBar (the screen's top
// chrome, which takes the screen as its `scene` prop). #1764: the row is the theme's option (`sceneHeading: 'row'`),
// not an id; a made-up pack id stands in. The mock-up's names: the fall "The fall", Stream "Stream", the docket
// "The docket", Metrics "Metrics". Stream's slip is the mock-up's "holding <window>" reach word.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'

vi.mock('../lib/api', () => ({
  fetchAuthSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(async () => null),
  register: vi.fn(),
  fetchMyPreferences: vi.fn().mockResolvedValue({ version: 1, prefs: {} }),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))

import { authState } from '../lib/auth.svelte'
import { themeState } from '../lib/theme.svelte'
import { retentionState } from '../lib/retention.svelte'
import { themeLoader } from '../themes/loader.svelte'

const { default: SceneBar } = await import('./SceneBar.svelte')

const SCREENS = [
  ['fall', 'The fall'],
  ['live', 'Stream'],
  ['flags', 'The docket'],
  ['metrics', 'Metrics'],
] as const

beforeEach(() => {
  authState.username = 'alex'
  authState.role = 'admin'
  authState.hasLocalPassword = true
  authState.ssoAvailable = false
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

describe('SceneBar under a theme with the heading row (#1727 item 2)', () => {
  beforeEach(() => {
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    // chunk 3 (#1764): the heading row is the theme's option, not an id
    themeLoader.parts = { sceneHeading: 'row' }
  })

  for (const [scene, name] of SCREENS) {
    it(`${scene}: a heading row with the screen's name in an h1`, () => {
      const { container } = render(SceneBar, { scene })
      const row = container.querySelector('.title')
      expect(row, 'no .title row').not.toBeNull()
      const h1 = row!.querySelector('h1')
      expect(h1?.textContent?.trim()).toBe(name)
    })
  }

  it('Stream shows its slip: .sub inside the heading row, with the holding window', () => {
    retentionState.maxAgeSeconds = 2400
    const { container } = render(SceneBar, { scene: 'live' })
    const slip = container.querySelector('.title .sub')
    expect(slip?.textContent).toMatch(/holding\s+40\s*min/)
  })

  it('the bar itself stays: .scene-bar with the capsule brand', () => {
    const { container } = render(SceneBar, { scene: 'live' })
    const bar = container.querySelector('.scene-bar')
    expect(bar).not.toBeNull()
    expect(bar!.querySelector('.wm')?.textContent).toMatch(/MIKRO\s*VIEW/)
    expect(bar!.querySelector('h1')).toBeNull()
  })
})

describe('SceneBar under Atlas II is unchanged (#1727 item 2)', () => {
  for (const [scene] of SCREENS) {
    it(`${scene}: no heading row, no h1, the capsule brand`, () => {
      themeState.id = 'atlas'
      const { container } = render(SceneBar, { scene })
      expect(container.querySelector('.title')).toBeNull()
      expect(container.querySelector('h1')).toBeNull()
      expect(container.querySelector('.scene-bar > .wm')?.textContent).toMatch(/MIKRO\s*VIEW/)
    })
  }
})
