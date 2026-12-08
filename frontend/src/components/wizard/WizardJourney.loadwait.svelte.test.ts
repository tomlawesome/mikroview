// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573: the way in after a sign-in gives up waiting for the app's first
// load (and an admin's ledger) after 4000 ms and decides anyway, so a
// server that accepts the session and then never answers cannot leave
// the door held for good.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { tick } from 'svelte'
import WizardJourney from './WizardJourney.svelte'
import { wizardJourney } from '../../lib/wizardJourney.svelte'
import { authState } from '../../lib/auth.svelte'
import { appState } from '../../lib/state.svelte'
import { wizardState } from '../../lib/wizard.svelte'

let decide: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  wizardJourney.end()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'performance'] })
  authState.state = 'authenticated'
  authState.role = 'viewer'
  appState.initialLoadDone = false
  wizardState.status = null
  wizardState.error = ''
  decide = vi.spyOn(wizardJourney, 'decide')
})

afterEach(() => {
  wizardJourney.end()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function mountPending() {
  render(WizardJourney)
  await tick()
  wizardJourney.enter()
  await tick()
}

describe('WizardJourney: the first-load wait has a deadline (#1573)', () => {
  it('does not decide before 4000 ms, then decides once', async () => {
    await mountPending()
    await vi.advanceTimersByTimeAsync(3999)
    expect(decide).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await tick()
    expect(decide).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('an admin whose ledger never answers decides at 4000 ms too', async () => {
    authState.role = 'admin'
    await mountPending()
    appState.initialLoadDone = true
    await tick()
    await vi.advanceTimersByTimeAsync(3999)
    expect(decide).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await tick()
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('decides when the load lands, and the deadline adds no second decision', async () => {
    await mountPending()
    await vi.advanceTimersByTimeAsync(1000)
    appState.initialLoadDone = true
    await tick()
    expect(decide).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('an admin whose setup status read failed decides at once, not at the deadline', async () => {
    authState.role = 'admin'
    appState.initialLoadDone = true
    wizardState.status = null
    wizardState.error = 'Could not read the setup status'
    await mountPending()
    await vi.advanceTimersByTimeAsync(1000)
    await tick()
    expect(decide).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('never decides when not authenticated, even past the deadline', async () => {
    authState.state = 'unauthenticated' as never
    await mountPending()
    await vi.advanceTimersByTimeAsync(10000)
    expect(decide).not.toHaveBeenCalled()
  })
})
