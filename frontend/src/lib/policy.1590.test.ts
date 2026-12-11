// SPDX-License-Identifier: AGPL-3.0-only
//
// #1590: the Topography waist reads policyState.enabledRuleCount; the
// fasttrack dummy rule (dynamic, #1577) is not a rule the operator has.
import { describe, expect, it, vi } from 'vitest'
import type { RouterFilterRule } from './api'

const fetchRouterRules = vi.fn()
vi.mock('./api', () => ({
  fetchRouterRules: (id: string) => fetchRouterRules(id),
}))

import { appState } from './state.svelte'
import { policyState } from './policy.svelte'

function rule(over: Partial<RouterFilterRule> = {}): RouterFilterRule {
  return { id: '', dstPort: '', protocol: '', dstAddress: '', srcAddress: '', connectionState: [], inInterface: '', inInterfaceList: '', outInterface: '', disabled: false, packets: 0, bytes: 0, dynamic: false, ordinal: 0, comment: '', chain: 'forward', action: 'accept', srcAddressList: '', logPrefix: '', log: false, ...over }
}

describe('enabledRuleCount skips the fasttrack dummy rule (#1590)', () => {
  it('counts only the operator rules when the dummy row comes first', async () => {
    appState.devices = [{ id: 'rb1', name: 'rb1' }] as unknown as typeof appState.devices
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [
        rule({ action: 'passthrough', comment: 'special dummy rule to show fasttrack counters', dynamic: true }),
        rule({ ordinal: 1 }),
        rule({ ordinal: 2, disabled: true }),
      ],
    })
    await policyState.refresh()
    expect(policyState.enabledRuleCount('rb1')).toBe(1)
  })

  it('a table of only the dummy row counts zero, not one', async () => {
    appState.devices = [{ id: 'rb1', name: 'rb1' }] as unknown as typeof appState.devices
    fetchRouterRules.mockResolvedValue({ available: true, rules: [rule({ action: 'passthrough', dynamic: true })] })
    await policyState.refresh()
    expect(policyState.enabledRuleCount('rb1')).toBe(0)
  })
})
