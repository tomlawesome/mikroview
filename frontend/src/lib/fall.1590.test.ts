// SPDX-License-Identifier: AGPL-3.0-only
//
// #1590: the fasttrack dummy rule (dynamic, #1577) is not an operator rule
// and must not form or label a Fall band.
import { describe, expect, it } from 'vitest'
import type { RouterFilterRule } from './api'
import { boundariesFromRules } from './fall.svelte'

function rule(over: Partial<RouterFilterRule> = {}): RouterFilterRule {
  return { id: '', dstPort: '', protocol: '', dstAddress: '', srcAddress: '', connectionState: [], inInterface: '', inInterfaceList: '', outInterface: '', disabled: false, packets: 0, bytes: 0, dynamic: false, ordinal: 0, comment: '', chain: 'forward', action: 'accept', srcAddressList: '', logPrefix: '', log: false, ...over }
}
const dummy = rule({ action: 'passthrough', comment: 'special dummy rule to show fasttrack counters', dynamic: true })

describe('Fall bands skip the fasttrack dummy rule (#1590)', () => {
  it('a table holding only the dummy row makes no band', () => {
    expect(boundariesFromRules([dummy], true)).toEqual([])
  })

  it('the dummy row, first, does not lend its comment to the forward any-to-any band', () => {
    const bands = boundariesFromRules([dummy, rule({ ordinal: 1, log: true, logPrefix: 'A|any|' })], true)
    expect(bands).toHaveLength(1)
    expect(bands[0].epithet).toBe('')
  })

  it('a dummy row does not make an otherwise empty boundary dark', () => {
    const bands = boundariesFromRules([dummy, rule({ ordinal: 1, chain: 'input', inInterface: 'ether1', log: true })], true)
    expect(bands.map((b) => b.chain)).toEqual(['input'])
  })
})
