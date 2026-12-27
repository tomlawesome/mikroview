// SPDX-License-Identifier: AGPL-3.0-only
//
// #1578 (A2-R1): the way in must not open the setup wizard because the
// device list was slow. After the 4 s wait the journey decides on what it
// has; a list that has not loaded is not an empty list, so the wizard
// only opens by itself once the list has really arrived and is empty.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { tick } from 'svelte'
import WizardJourney from './WizardJourney.svelte'
import { wizardJourney } from '../../lib/wizardJourney.svelte'
import { authState } from '../../lib/auth.svelte'
import { appState } from '../../lib/state.svelte'
import { wizardState } from '../../lib/wizard.svelte'
import type { Device, SetupStatus } from '../../lib/types'

function status(): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: [],
      syslogPort: '6514',
      syslogEnabled: true,
      address: '192.0.2.15:8080',
      addressCandidates: [],
      effectiveHosts: [],
      certificateCoversAddress: true,
      addressHost: '',
      backupTransport: 'sftp',
    },
    sources: [],
    devices: [],
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
  }
}

beforeEach(() => {
  wizardJourney.end()
  wizardState.reset()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'performance'] })
  authState.state = 'authenticated'
  authState.role = 'admin'
  appState.initialLoadDone = false
  appState.fetchFailed = false
  appState.devices = []
  // A ledger that has answered, with nothing marked: the wizard would open
  // for an admin whose list is empty.
  wizardState.status = status()
  wizardState.error = null
})

afterEach(() => {
  wizardJourney.end()
  wizardState.reset()
  appState.initialLoadDone = false
  appState.fetchFailed = false
  appState.devices = []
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

describe('WizardJourney: a slow device list does not open the wizard (#1578 A2-R1)', () => {
  it('does not open the wizard when the 4 s wait ends with no device list', async () => {
    await mountPending()
    await vi.advanceTimersByTimeAsync(4000)
    await tick()
    expect(wizardState.open).toBe(false)
  })

  it('opens the wizard once the list has loaded and is empty', async () => {
    await mountPending()
    await vi.advanceTimersByTimeAsync(1000)
    appState.initialLoadDone = true
    await tick()
    expect(wizardState.open).toBe(true)
  })

  it('does not open the wizard when the list loaded with a router in it', async () => {
    appState.devices = [{ id: 'rb5009', name: 'rb5009' }] as unknown as Device[]
    await mountPending()
    appState.initialLoadDone = true
    await tick()
    expect(wizardState.open).toBe(false)
  })

  // R1 (review follow-up): a load that failed also settles initialLoadDone,
  // with the list left empty without being so.
  it('does not open the wizard when the device list failed to load, and the door still comes down', async () => {
    await mountPending()
    appState.fetchFailed = true
    appState.initialLoadDone = true
    await tick()
    expect(wizardState.open).toBe(false)
    expect(wizardJourney.pending).toBe(false)
  })
})
