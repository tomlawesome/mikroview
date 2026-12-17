// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { matcherFor, tagBlock } from './wizardTune'

// #1632: a rule whose comment the server had to clean (an unsafe character
// replaced by U+FFFD) carries commentAltered. It is never addressed by that
// comment: by id when it has one, otherwise not at all. Its comment takes no
// part in the uniqueness of another rule's. The flag is not in the generated
// type yet, so rows are built loosely.

const CLEANED = 'a�b'

type Row = { comment: string; chain?: string; action?: string; id?: string; commentAltered?: boolean }
const row = (over: Row): Row => ({ chain: 'forward', action: 'drop', ...over })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const m = (rules: Row[], rule: Row): string => matcherFor(rules as any, rule as any)

describe('matcherFor and an altered comment (#1632)', () => {
  it('addresses an altered rule by id even when its comment is unique', () => {
    const r = row({ comment: CLEANED, id: '*9', commentAltered: true })
    expect(m([r], r)).toBe('[find where .id=*9 chain="forward" action="drop"]')
  })

  it('returns no matcher for an altered rule with no id', () => {
    const r = row({ comment: CLEANED, commentAltered: true })
    expect(m([r], r)).toBe('')
  })

  it('does not count an altered comment against a clean rule with the same text', () => {
    const altered = row({ comment: CLEANED, id: '*1', commentAltered: true })
    const clean = row({ comment: CLEANED, id: '*2' })
    expect(m([altered, clean], clean)).toBe('[find comment="a\\EF\\BF\\BDb"]')
    expect(m([altered, clean], altered)).toBe('[find where .id=*1 chain="forward" action="drop"]')
  })

  it('still sends two clean rules with one comment to their ids', () => {
    const a = row({ comment: 'dup', id: '*1' })
    const b = row({ comment: 'dup', id: '*2' })
    expect(m([a, b], a)).toBe('[find where .id=*1 chain="forward" action="drop"]')
  })

  it('still finds a clean unique rule by its comment, flag false or absent', () => {
    expect(m([row({ comment: 'ssh' })], row({ comment: 'ssh' }))).toBe('[find comment="ssh"]')
    const r = row({ comment: 'ssh', commentAltered: false })
    expect(m([r], r)).toBe('[find comment="ssh"]')
  })
})

describe('tagBlock and an altered comment (#1632)', () => {
  const tune = (o: Row, ordinal: number) => ({ ordinal, why: '', prefix: 'D|x|', boundaryKey: '', renames: false, ...row(o) })
  it('writes no find comment= line for an altered rule', () => {
    const t = tune({ comment: CLEANED, id: '*9', commentAltered: true }, 0)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = tagBlock([t] as any, [t] as any)
    expect(out).not.toContain('find comment=')
    expect(out).toContain('[find where .id=*9')
  })
})
