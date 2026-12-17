// SPDX-License-Identifier: AGPL-3.0-only
//
// #1590: "No rule in the pushed table (N rules)" counted the fasttrack
// dummy row (dynamic, #1577) as a rule.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  fetchRouterRules: vi.fn(async () => ({
    available: true,
    rules: [
      { ordinal: 0, comment: 'special dummy rule to show fasttrack counters', chain: 'forward', action: 'passthrough', srcAddressList: '', logPrefix: '', log: false, dynamic: true },
      { ordinal: 1, comment: '', chain: 'forward', action: 'accept', srcAddressList: '', logPrefix: 'A|other|', log: true },
    ],
  })),
}))

import { routerLookupState } from '../lib/routerLookup.svelte'
import RouterLookupPopover from './RouterLookupPopover.svelte'

afterEach(() => {
  routerLookupState.close()
  cleanup()
})

describe('router lookup rule count skips the fasttrack dummy rule (#1590)', () => {
  it('says 1 rule, not 2, when the table is the dummy row plus one real rule', async () => {
    const { container } = render(RouterLookupPopover)
    routerLookupState.openRule('core', 'missing', new DOMRect(10, 10, 20, 20))
    for (let i = 0; i < 5; i++) await Promise.resolve()
    flushSync()
    expect(routerLookupState.tableSize).toBe(1)
    expect(container.ownerDocument.body.textContent).toContain('(1 rules)')
  })
})
