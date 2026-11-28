// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 part 2: wizardRun.svelte.ts's private `hm` is deleted; the token's
// expiry reads formatHM(x, ''). Pins today's output: a time that parses
// prints HH:MM; empty or junk prints nothing (never the junk). Suite runs
// with TZ=UTC.

import { afterEach, describe, expect, it, vi } from 'vitest'

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load somewhere down the import chain.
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

import { wizardState } from './wizard.svelte'
import { wizardRun } from './wizardRun.svelte'

afterEach(() => {
  wizardState.reset()
  wizardRun.reset()
})

describe('the enrolment token expiry in the evidence (#1517 part 2)', () => {
  it('reads an expiry that parses as HH:MM', () => {
    wizardState.enrolment = { token: 'x', expiresAt: '2026-01-01T14:17:00Z' }
    expect(wizardRun.evidence.tokenUntil).toBe('14:17')
  })

  it('reads an empty expiry as nothing', () => {
    wizardState.enrolment = { token: 'x', expiresAt: '' }
    expect(wizardRun.evidence.tokenUntil).toBe('')
  })

  it('reads an expiry that is not a date as nothing, never as the junk text', () => {
    wizardState.enrolment = { token: 'x', expiresAt: 'junk' }
    expect(wizardRun.evidence.tokenUntil).toBe('')
  })

  it('reads no enrolment as nothing', () => {
    wizardState.enrolment = null
    expect(wizardRun.evidence.tokenUntil).toBe('')
  })
})
