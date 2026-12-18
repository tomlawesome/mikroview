// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// #1662 (shared part): the palette checker runs in the frontend's tests over
// every <theme>.json beside it. With none, there is nothing to check and the
// test passes. The checker's own exit code is the verdict (hard floors exit
// non-zero; WARN and "marginal" do not).

const DIR = join(__dirname, 'palette')
const CHECKER = join(DIR, 'palette-check.mjs')
const palettes = () => (existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.json')).sort() : [])

describe('palette checker (#1662)', () => {
  it('the checker is in the frontend tests', () => expect(existsSync(CHECKER), 'guards/palette/palette-check.mjs').toBe(true))

  for (const f of palettes()) {
    it(`${f} passes every hard floor`, () => {
      const r = spawnSync(process.execPath, [CHECKER, join(DIR, f)], { encoding: 'utf8', timeout: 30_000 })
      expect(r.status, r.stdout + r.stderr).toBe(0)
    })
  }
})
