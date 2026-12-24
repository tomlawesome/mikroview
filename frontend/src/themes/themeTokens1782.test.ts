// SPDX-License-Identifier: AGPL-3.0-only
//
// #1782 (Atlas stops being the floor), specification section 7: with `:root` out of Atlas's token block, a theme that
// declares fewer tokens than app.css lists leaves the page with colours that resolve to nothing. The built-in themes
// are held to the full set against app.css itself: water shares Atlas's rule, so this catches water dropping out of it,
// and any later built-in theme whose own block falls short; the installed pack is held to it against its own stylesheets. Runs through vitest's own
// plug-in, so it sees the registry the app gets (as skinPresent1765.test.ts does). The pack leg runs only where the
// package is reachable (or MV_PACK_SOURCE names its source folder); elsewhere it is skipped, not failed.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkTheme, floorTokens, readSheets, requiredTokens } from '../../themeTokens'
import { PACKS, THEMES } from './index'

const appCss = readFileSync(resolve(import.meta.dirname, '..', 'app.css'), 'utf8')
const required = requiredTokens(appCss)
const floor = floorTokens(appCss)

/** The pack's stylesheet folder: MV_PACK_SOURCE when set, else the package folder reachable from here, else null. */
const packDir: string | null = (() => {
  if (process.env.MV_PACK_SOURCE) return resolve(process.env.MV_PACK_SOURCE)
  for (let d = import.meta.dirname; ; d = dirname(d)) {
    const dir = join(d, 'node_modules/@glass/mikroview')
    if (existsSync(join(dir, 'package.json'))) return dir
    if (dirname(d) === d) return null
  }
})()

describe('the built-in themes declare every token app.css lists (#1782)', () => {
  const builtIn = THEMES.filter((t) => !PACKS.some((p) => p.id === t.id))

  it('holds atlas and water, and the list it checks against is not empty', () => {
    expect(builtIn.map((t) => t.id)).toEqual(expect.arrayContaining(['atlas', 'water']))
    expect(required.length).toBeGreaterThan(0)
  })

  it.each(builtIn.map((t) => [t.id]))('%s has a block with every required token', (id) => {
    expect(checkTheme(required, floor, [{ path: 'app.css', text: appCss }], id)).toEqual([])
  })
})

describe.runIf(packDir !== null)('the installed pack declares every token app.css lists (#1782)', () => {
  it('there is at least one pack', () => {
    expect(PACKS.length).toBeGreaterThan(0)
  })

  it.each(PACKS.map((p) => [p.id]))('%s declares every required token, each with a value', (id) => {
    const failures = checkTheme(required, floor, readSheets(packDir!), id)
    expect(failures.map((f) => f.message)).toEqual([])
  })
})

describe.skipIf(packDir !== null)('without the pack', () => {
  it.skip('the pack leg is skipped: no @glass/mikroview folder is reachable and MV_PACK_SOURCE is not set', () => {})
})
