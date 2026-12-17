// SPDX-License-Identifier: AGPL-3.0-only
//
// #1587: the pure half of Settings > Upgrade's pick-from-a-list panel.
// Contract (new, in lib/configUpgrade.ts):
//   buildBlock(settings, ticked) -> string
// settings is the server's list in the file's own order; ticked is the set
// of keys. The result is the ticked settings' own blocks, comments and all,
// in the SERVER's order whatever order they were ticked in, joined by one
// blank line. Nothing ticked is '' (no block). Keys not in settings are
// ignored.

import { describe, expect, it } from 'vitest'
import { buildBlock } from './configUpgrade'

const settings = [
  { key: 'a', block: '# a:\n#   x: 1' },
  { key: 'b', block: '# explain b\n# b: on' },
  { key: 'c', block: '# c: 3' },
]

describe('buildBlock (#1587)', () => {
  it('is empty when nothing is ticked', () => {
    expect(buildBlock(settings, new Set())).toBe('')
  })

  it('holds only the ticked settings, comments included, joined by a blank line', () => {
    expect(buildBlock(settings, new Set(['a', 'b']))).toBe('# a:\n#   x: 1\n\n# explain b\n# b: on')
  })

  it("follows the file's order, not the order of ticking", () => {
    expect(buildBlock(settings, new Set(['c', 'a']))).toBe('# a:\n#   x: 1\n\n# c: 3')
  })

  it('ignores ticked keys the server no longer lists', () => {
    expect(buildBlock(settings, new Set(['gone', 'c']))).toBe('# c: 3')
  })

  it('does not add a trailing newline or blank line', () => {
    const out = buildBlock(settings, new Set(['a', 'b', 'c']))
    expect(out.endsWith('\n')).toBe(false)
    expect(out.split('\n\n')).toHaveLength(3)
  })
})
