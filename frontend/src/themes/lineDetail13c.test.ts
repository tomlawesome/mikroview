// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 13c: the registry's half of themes/glass/lineDetail13c.test.ts (moved here in #1764 chunk 6, spec 1763
// section 12 ruling 3, so the pack's folder imports nothing of the app): Atlas II and the other built-in themes do not set
// ThemeParts.lineDetail.

import { describe, expect, it } from 'vitest'
import { THEMES } from './index'

const BUILT_IN = ['atlas', 'water']

describe('ThemeParts.lineDetail (#1697 13c)', () => {
  it('Atlas II has no chunk, and no other built-in theme sets it', async () => {
    const atlas = THEMES.find((t) => /atlas/i.test(t.id) || /atlas/i.test(t.name))
    expect(atlas).toBeTruthy()
    expect(atlas!.load).toBeUndefined()
    // the built-in themes: the skin, where installed, is one more theme after them and does set it
    for (const t of THEMES.filter((t) => BUILT_IN.includes(t.id) && t.load)) {
      const parts = (await t.load!()).default as { lineDetail?: string }
      expect(parts.lineDetail, t.id).toBeUndefined()
    }
  })
})
