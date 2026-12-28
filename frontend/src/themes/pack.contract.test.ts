// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 step M3, chunk 1), from .agents/specs/1763-theme-pack-contract.md sections 1 to 3 alone: the shape of
// the pack descriptor and of the types that ride with it in pack.ts (so chunks 2 to 4 do not collide in parts.ts).
// Types leave no code, so the shape is read from the source text.

// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = resolve(import.meta.dirname)
const packText = () => (existsSync(resolve(dir, 'pack.ts')) ? readFileSync(resolve(dir, 'pack.ts'), 'utf8') : '')
const partsText = () => readFileSync(resolve(dir, 'parts.ts'), 'utf8')
// the types of sections 1 to 3 may sit in pack.ts or parts.ts; both together are "the pack types"
const types = () => packText() + '\n' + partsText()

/** The body of `interface Name { ... }` (first balanced brace pair), or ''. */
function body(src: string, name: string): string {
  const at = src.search(new RegExp(`export interface ${name}\\b`))
  if (at < 0) return ''
  const open = src.indexOf('{', at)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  return ''
}

describe('pack.ts exists and declares the contract types', () => {
  it('is a file of its own', () => {
    expect(existsSync(resolve(dir, 'pack.ts'))).toBe(true)
  })

  it.each(['ThemePack', 'PackRuntime', 'MikroviewHost', 'DockItem', 'DockPartProps', 'TopographyOptions', 'HostRowDot', 'HostPlace'])(
    'exports the interface %s',
    (name) => {
      expect(packText()).toMatch(new RegExp(`export interface ${name}\\b`))
    },
  )
})

describe('ThemePack, the descriptor', () => {
  const b = () => body(packText(), 'ThemePack')
  it.each([
    ['id', /\bid:\s*string\b/],
    ['name', /\bname:\s*string\b/],
    ['themeColor', /\bthemeColor:\s*string\b/],
    ['chipCase, optional, only "sentence"', /\bchipCase\?:\s*'sentence'/],
    ['startAltitude, optional, only "services"', /\bstartAltitude\?:\s*'services'/],
    ['install(host), returning a runtime or nothing', /\binstall\(\s*host:\s*MikroviewHost\s*\):\s*PackRuntime\s*\|\s*void/],
    ['load(), the lazy chunk of ThemeParts', /\bload\(\):\s*Promise<\{\s*default:\s*ThemeParts\s*\}>/],
  ])('has %s', (_n, re) => {
    expect(b()).toMatch(re)
  })

  it('has no settings field: the settings component rides in ThemeParts', () => {
    expect(b()).not.toMatch(/\bsettings\b/)
  })
})

describe('PackRuntime, the observer', () => {
  const b = () => body(packText(), 'PackRuntime')
  it.each([
    ['onThemeApplied', /\bonThemeApplied\?\(\s*id:\s*string\s*\):\s*void/],
    ['onSignOut', /\bonSignOut\?\(\s*\):\s*void/],
    ['onSearch', /\bonSearch\?\(\s*search:\s*string\s*\):\s*void/],
  ])('has %s, optional', (_n, re) => {
    expect(b()).toMatch(re)
  })
})

describe('the new ThemeParts members and layer ids', () => {
  const parts = () => body(types(), 'ThemeParts')
  it.each([
    ['settings', /\bsettings\?:\s*Component\b/],
    ['dock', /\bdock\?:\s*Component<DockPartProps>/],
    ['surfaces', /\bsurfaces\?:\s*'separate'/],
    ['sceneHeading', /\bsceneHeading\?:\s*'row'/],
    ['topography', /\btopography\?:\s*TopographyOptions\b/],
  ])('ThemeParts has %s', (_n, re) => {
    expect(parts()).toMatch(re)
  })

  it('LayerId no longer has dock.tucked', () => {
    expect(types()).not.toMatch(/['"]dock\.tucked['"]/)
  })

  it.each([
    'bar.mark',
    'device.rate',
    'topography.defs',
    'topography.rib',
    'topography.boundary',
    'topography.lane',
    'topography.door',
    'topography.card',
    'topography.router',
    'topography.host',
  ])('LayerId has %s', (id) => {
    expect(types()).toContain(`'${id}'`)
  })
})

describe('TopographyOptions and the dock part', () => {
  it('TopographyOptions: pane, hostRow, leader', () => {
    const b = body(packText(), 'TopographyOptions')
    expect(b).toMatch(/\bpane\?:/)
    expect(b).toMatch(/zonesInset/)
    expect(b).toMatch(/zonesGap/)
    expect(b).toMatch(/\bhostRow\?\(/)
    expect(b).toMatch(/\bleader\?:\s*false\b/)
  })

  it('HostRowDot and HostPlace carry the fields the strategy trades in', () => {
    const dot = body(packText(), 'HostRowDot')
    for (const f of ['key', 'ip', 'label', 'named', 'flag']) expect(dot).toMatch(new RegExp(`\\b${f}:`))
    const place = body(packText(), 'HostPlace')
    for (const f of ['cx', 'cy', 'end']) expect(place).toMatch(new RegExp(`\\b${f}:`))
    expect(place).toMatch(/\bmark\?:/)
  })

  it('DockItem: id, label, and the optional spoken, count, current, expanded', () => {
    const b = body(packText(), 'DockItem')
    expect(b).toMatch(/\bid:\s*string\b/)
    expect(b).toMatch(/\blabel:\s*string\b/)
    expect(b).toMatch(/\bspoken\?:\s*string\b/)
    expect(b).toMatch(/\bcount\?:\s*number\b/)
    expect(b).toMatch(/\bcurrent\?:\s*boolean\b/)
    expect(b).toMatch(/\bexpanded\?:\s*boolean\b/)
  })

  it('DockPartProps: label, items(narrow), icon, go(id), status (optional, #1810)', () => {
    const b = body(packText(), 'DockPartProps')
    expect(b).toMatch(/\blabel:\s*string\b/)
    expect(b).toMatch(/\bitems\(\s*narrow:\s*boolean\s*\):\s*readonly DockItem\[\]/)
    expect(b).toMatch(/\bicon:\s*Component<\{\s*id:\s*string\s*\}>/)
    expect(b).toMatch(/\bgo\(\s*id:\s*string\s*\):\s*void/)
    expect(b).toMatch(/\bstatus\?:\s*Component\b/)
  })

  it('there is no DockController interface any more', () => {
    expect(packText()).not.toMatch(/export interface DockController\b/)
  })
})

describe('MikroviewHost, the declared members', () => {
  const b = () => body(packText(), 'MikroviewHost')
  it.each(['version: 1', 'fall:', 'metrics:', 'format:', 'record:', 'components:', 'goToSection(', 'addresses:'])('declares %s', (s) => {
    expect(b()).toContain(s)
  })
})
