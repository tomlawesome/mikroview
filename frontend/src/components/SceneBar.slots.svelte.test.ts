// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), from .agents/specs/1763-theme-pack-contract.md section 3 alone. SceneBar names no
// theme: `sceneHeading: 'row'` in the applied theme's parts gives every scene its heading row (`titled`), apart from
// `scenes: 'one'`; the layer `bar.mark` ({}) is drawn before the wordmark. No option set: Atlas II's bar, as today.
// The options are set on themeLoader.parts, the applied theme's parts; a theme's id changes nothing.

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
import { themeLoader } from '../themes/loader.svelte'
import { barMarkParts, sceneHeadingParts } from '../themes/testTheme/slots'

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
  themeLoader.reset()
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

describe("sceneHeading: 'row' gives every scene its heading row (#1764)", () => {
  for (const [scene, name] of SCREENS) {
    it(`${scene}: a .title row with the scene's name in an h1, though the scene brings no heading`, () => {
      themeLoader.parts = sceneHeadingParts
      const { container } = render(SceneBar, { scene })
      const row = container.querySelector('.title')
      expect(row, 'no .title row').not.toBeNull()
      expect(row!.querySelector('h1')?.textContent?.trim()).toBe(name)
    })
  }

  it('is apart from scenes: "one": the bar stays above the row, with the wordmark', () => {
    themeLoader.parts = sceneHeadingParts
    const { container } = render(SceneBar, { scene: 'live' })
    const bar = container.querySelector('.scene-bar')
    expect(bar).not.toBeNull()
    expect(bar!.querySelector('.wm')?.textContent).toMatch(/MIKRO\s*VIEW/)
    expect(bar!.querySelector('h1')).toBeNull()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
  })

  it('the row follows the option, not an id: a theme whose id is "atlas" gets it, one whose id is "quartz" without it does not', () => {
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const without = render(SceneBar, { scene: 'fall' })
    expect(without.container.querySelector('.title')).toBeNull()
    expect(without.container.querySelector('h1')).toBeNull()
    cleanup()

    themeState.id = 'atlas'
    themeState.chosen = 'atlas'
    themeLoader.parts = sceneHeadingParts
    const withOption = render(SceneBar, { scene: 'fall' })
    expect(withOption.container.querySelector('.title h1')).not.toBeNull()
  })
})

describe('bar.mark: the layer drawn before the wordmark (#1764)', () => {
  it('mounts once, inside the wordmark and ahead of its words', () => {
    themeLoader.parts = barMarkParts
    const { container } = render(SceneBar, { scene: 'live' })
    const marks = container.querySelectorAll('[data-test-layer="bar.mark"]')
    expect(marks).toHaveLength(1)
    const wm = container.querySelector('.scene-bar .wm') as HTMLElement
    expect(wm.contains(marks[0])).toBe(true)
    const words = wm.textContent ?? ''
    expect(words).toMatch(/MIKRO\s*VIEW/)
    // the mark is the wordmark's first child content: nothing of the words comes before it
    let before = ''
    for (const n of wm.childNodes) {
      if (n === marks[0] || n.contains(marks[0])) break
      before += n.textContent ?? ''
    }
    expect(before.trim()).toBe('')
  })

  it('works with the heading row too, still once', () => {
    themeLoader.parts = { ...sceneHeadingParts, ...barMarkParts }
    const { container } = render(SceneBar, { scene: 'fall' })
    expect(container.querySelectorAll('[data-test-layer="bar.mark"]')).toHaveLength(1)
    expect(container.querySelector('.title h1')).not.toBeNull()
  })

  it('is not drawn when the theme supplies no such layer, and the bar has no inline mark of its own', () => {
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const { container } = render(SceneBar, { scene: 'live' })
    expect(container.querySelector('[data-test-layer="bar.mark"]')).toBeNull()
    expect(container.querySelectorAll('.wm svg')).toHaveLength(0)
    expect(container.querySelectorAll('.wm .mark')).toHaveLength(0)
  })
})

describe('with no option set the bar is Atlas II (#1764)', () => {
  for (const [scene] of SCREENS) {
    it(`${scene}: no heading row, no h1, no mark, the capsule brand`, () => {
      const { container } = render(SceneBar, { scene })
      expect(container.querySelector('.title')).toBeNull()
      expect(container.querySelector('h1')).toBeNull()
      expect(container.querySelector('[data-test-layer]')).toBeNull()
      expect(container.querySelector('.scene-bar > .wm')?.textContent).toMatch(/MIKRO\s*VIEW/)
    })
  }

  it('parts that set neither option render exactly what no parts render', () => {
    const none = render(SceneBar, { scene: 'metrics' })
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeLoader.parts = {}
    const empty = render(SceneBar, { scene: 'metrics' })
    expect(new XMLSerializer().serializeToString(empty.container)).toBe(a)
  })

  it('a theme id, whatever it is, changes nothing without the option', () => {
    const none = render(SceneBar, { scene: 'metrics' })
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const named = render(SceneBar, { scene: 'metrics' })
    expect(new XMLSerializer().serializeToString(named.container)).toBe(a)
  })
})
