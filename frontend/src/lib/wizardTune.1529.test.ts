// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import type { RouterFilterRule } from './api'
import { proposeRules } from './wizardTune'

// #1529 part 2: each proposed row says which kind it is, so the step's
// heading and hint can count renames apart from rules that log nothing.

function rule(over: Partial<RouterFilterRule> & { ordinal: number }): RouterFilterRule {
  return { id: '', dstPort: '', protocol: '', dstAddress: '', srcAddress: '', connectionState: [], inInterface: '', inInterfaceList: '', outInterface: '', disabled: false, packets: 0, bytes: 0, dynamic: false, comment: '', chain: 'forward', action: 'drop', srcAddressList: '', logPrefix: '', log: false, ...over }
}

describe('a proposed row says whether it renames (#1529)', () => {
  it('flags a rename row, and leaves a dark row unflagged', () => {
    const table = [
      // watched boundary (an accept logs on it), already logging under the class prefix
      rule({ ordinal: 0, chain: 'input', action: 'accept', comment: 'ssh', inInterface: 'bridge', log: true, logPrefix: 'A|in-ssh|' }),
      rule({ ordinal: 1, chain: 'input', action: 'drop', comment: 'wan', inInterface: 'bridge', log: true, logPrefix: 'D|drop|' }),
      // dark boundary, logs nothing
      rule({ ordinal: 2, chain: 'forward', action: 'drop', comment: 'guest', inInterface: 'guest', outInterface: 'bridge' }),
    ]
    const p = proposeRules(table, { 1: 'D|wan|', 2: 'D|guest|' }, [1])
    const byOrdinal = new Map(p.rules.map((r) => [r.ordinal, r]))
    expect(byOrdinal.get(1)?.why).toBe('shares its name with every drop rule')
    expect(byOrdinal.get(1)?.renames).toBe(true)
    expect(byOrdinal.get(2)?.renames).toBe(false)
  })
})
