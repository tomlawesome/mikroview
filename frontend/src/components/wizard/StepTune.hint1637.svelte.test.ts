// SPDX-License-Identifier: AGPL-3.0-only
//
// a-A2-F1: the hint over the rules that cannot be ticked names both causes
// of a disabled checkbox: the rule has no comment of its own, or its comment
// is shared with another rule. (A rule is unaddressable when it has no id
// and no comment no other rule has: see StepTune.1627.svelte.test.ts.)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/svelte'

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchRouterRules: vi.fn(),
}))

import { fetchRouterRules, type RouterFilterRule } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import StepTune from './StepTune.svelte'

function rule(over: Partial<RouterFilterRule> & { ordinal: number }): RouterFilterRule {
  return {
    id: '',
    dstPort: '',
    protocol: '',
    dstAddress: '',
    srcAddress: '',
    connectionState: [],
    inInterface: '',
    inInterfaceList: '',
    outInterface: '',
    disabled: false,
    packets: 0,
    bytes: 0,
    dynamic: false,
    comment: '',
    chain: 'forward',
    action: 'drop',
    srcAddressList: '',
    logPrefix: '',
    log: false,
    ...over,
  }
}

beforeEach(() => {
  wizardState.reset()
  wizardRun.reset()
  wizardState.ledgerDevice = 'rb5009'
  wizardRun.push = true
  // Rule 0 has no comment and no id; rules 1 and 2 share a comment and carry no id.
  vi.mocked(fetchRouterRules).mockResolvedValue({
    available: true,
    updatedAt: '2026-09-27T14:03:31Z',
    rules: [
      rule({ ordinal: 0, inInterface: 'ether1' }),
      rule({ ordinal: 1, comment: 'twin', inInterface: 'ether2' }),
      rule({ ordinal: 2, comment: 'twin', inInterface: 'ether3' }),
    ],
    prefixes: { 0: 'D|drop|', 1: 'D|twin|', 2: 'D|twin-2|' },
    renames: [],
  })
})

afterEach(() => {
  wizardState.reset()
  wizardRun.reset()
  vi.clearAllMocks()
})

describe('StepTune disabled-checkbox hint (a-A2-F1)', () => {
  it('names both causes: no comment of its own, and a comment shared with another rule', async () => {
    render(StepTune)
    await waitFor(() => expect(document.querySelectorAll('.rules input[type=checkbox]')).toHaveLength(3))
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('.rules input[type=checkbox]'))
    expect(boxes.every((b) => b.disabled)).toBe(true)

    const hint = document.querySelector('.rules')?.previousElementSibling
    expect(hint?.classList.contains('hint')).toBe(true)
    const text = (hint?.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).toMatch(/no comment of (their|its) own/i)
    expect(text).toMatch(/shared with (another|other) rule/i)
  })
})
