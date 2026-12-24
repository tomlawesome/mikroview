// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

// The way in after the forced authenticator setup (#1573, owner's 14a,
// point 1): every exit that re-reads the session to go on into the app
// arms the way in exactly as AuthLogin's armed() does -- signingIn()
// before authState.reread(), signedIn() if the state is then
// 'authenticated', signInSettled() always afterwards.
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(),
    logout: vi.fn(),
    enrolTOTP: vi.fn(),
    confirmTOTP: vi.fn(),
    confirmRecoveryCodes: vi.fn(),
    fetchMyPreferences: vi.fn(),
    saveMyPreferences: vi.fn(),
  }
})

vi.mock('../lib/passkeys.svelte', () => ({
  registerPasskey: vi.fn(),
  loginWithPasskey: vi.fn(),
  passkeysSupported: vi.fn(() => true),
}))


import { confirmTOTP, confirmRecoveryCodes, enrolTOTP, fetchAuthSession, fetchMyPreferences, saveMyPreferences } from '../lib/api'
import { registerPasskey } from '../lib/passkeys.svelte'
import { authState, pageReload } from '../lib/auth.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import { wizardJourney } from '../lib/wizardJourney.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'

const TEN_CODES = [
  'p2xk-9qfw', 'j6nm-4rvt', 'w8cd-1lsz', 'm3hg-7ypb', 'q9vr-5kdn',
  't4bj-8wmf', 'x1sl-6czh', 'd7pn-3qgy', 'f5wt-2jrk', 'b8mz-9xvc',
]

let calls: string[]
let checkSpy: ReturnType<typeof vi.spyOn>

// The re-read either lands the session (flips to 'authenticated') or
// leaves it where it was; a rejection is the "read fails" case (#1547).
function checkLands() {
  checkSpy.mockImplementation(async () => {
    calls.push('reread')
    authState.state = 'authenticated'
  })
}
function checkStays() {
  checkSpy.mockImplementation(async () => {
    calls.push('reread')
  })
}
function checkThrows() {
  checkSpy.mockImplementation(async () => {
    calls.push('reread')
    throw new Error('network down')
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  authState.state = 'must-enrol-factor'
  authState.mustEnrolSecondFactor = true
  authState.mustEnrolPasskey = false
  authState.username = 'meredith'
  authState.role = 'viewer'
  authState.hasTOTP = false
  authState.passkeyCount = 0
  authState.passkeyStatus = 'ready'
  authState.passkeyOrigin = location.origin
  preferencesState.reset()
  vi.mocked(fetchMyPreferences).mockResolvedValue({ version: 1, prefs: {} })
  vi.mocked(saveMyPreferences).mockResolvedValue(null)
  wizardJourney.end()
  calls = []
  vi.spyOn(wizardJourney, 'signingIn').mockImplementation(() => void calls.push('signingIn'))
  vi.spyOn(wizardJourney, 'signedIn').mockImplementation(() => void calls.push('signedIn'))
  vi.spyOn(wizardJourney, 'signInSettled').mockImplementation(() => void calls.push('signInSettled'))
  checkSpy = vi.spyOn(authState, 'reread')
})

async function toCodesStage() {
  vi.mocked(enrolTOTP).mockResolvedValue({
    uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
  })
  vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: TEN_CODES, alreadyIssued: false })
  render(AuthEnrolFactor)
  await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
  await screen.findByLabelText('Code from the app')
  await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
  await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
  await screen.findByTestId('recovery-codes')
}

describe('AuthEnrolFactor arms the way in on every exit into the app (#1573, 14a)', () => {
  it('"I have saved these": signingIn, check, signedIn, signInSettled -- in that order', async () => {
    checkLands()
    await toCodesStage()
    expect(calls).toEqual([]) // nothing armed before the final step
    await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
  })

  it('"I have saved these": when the state is not authenticated, signedIn is not called but it still settles', async () => {
    checkStays()
    await toCodesStage()
    await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signInSettled'])
  })

  it('"I have saved these": when the session read fails, the factor is on, so the way in is armed all the same', async () => {
    checkThrows()
    await toCodesStage()
    await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
  })

  it('"I have saved these" after a held factor: confirmRecoveryCodes lands first, then the same arming', async () => {
    checkLands()
    // Recorded when it resolves, so the order below shows it landed
    // before the way in was armed, not merely that it was called.
    vi.mocked(confirmRecoveryCodes).mockImplementation(async () => {
      await Promise.resolve()
      calls.push('confirmRecoveryCodes')
      return null as never
    })
    vi.mocked(enrolTOTP).mockResolvedValue({
      uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
    })
    vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: TEN_CODES, alreadyIssued: false, pendingConfirmation: true } as never)
    render(AuthEnrolFactor)
    await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
    await screen.findByLabelText('Code from the app')
    await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
    await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await screen.findByTestId('recovery-codes')
    await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['confirmRecoveryCodes', 'signingIn', 'reread', 'signedIn', 'signInSettled'])
  })

  it('"Enter" after codes already issued (confirm with nothing to show) arms the same way', async () => {
    checkLands()
    vi.mocked(enrolTOTP).mockResolvedValue({
      uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
    })
    vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: null, alreadyIssued: true })
    render(AuthEnrolFactor)
    await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
    await screen.findByLabelText('Code from the app')
    await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
    await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
  })

  it('the codes-lost "Enter" arms the way in: the factor is on, the session lets the person through', async () => {
    vi.mocked(enrolTOTP).mockResolvedValue({
      uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
    })
    vi.mocked(confirmTOTP).mockResolvedValue('the passkey is now active, but recovery codes could not be saved')
    // confirm()'s own re-read: the factor is on, so the door is no longer held.
    checkSpy.mockImplementation(async () => {
      authState.mustEnrolSecondFactor = false
      authState.mustEnrolPasskey = false
    })
    render(AuthEnrolFactor)
    await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
    await screen.findByLabelText('Code from the app')
    await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
    await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await screen.findByRole('button', { name: /^enter$/i })
    // The explanatory re-read inside confirm() is not an exit: it arms nothing.
    expect(calls).toEqual([])

    calls.length = 0
    checkLands()
    await fireEvent.click(screen.getByRole('button', { name: /^enter$/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
  })

  it('the codes-lost "Enter" when the session read fails: the person is let in, settled once, state agrees with factorAdded (#1547)', async () => {
    vi.mocked(enrolTOTP).mockResolvedValue({
      uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
    })
    vi.mocked(confirmTOTP).mockResolvedValue('the passkey is now active, but recovery codes could not be saved')
    checkSpy.mockImplementation(async () => {
      authState.mustEnrolSecondFactor = false
      authState.mustEnrolPasskey = false
    })
    render(AuthEnrolFactor)
    await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
    await screen.findByLabelText('Code from the app')
    await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
    await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await screen.findByRole('button', { name: /^enter$/i })
    expect(calls).toEqual([])

    // The person presses Enter and the session read now fails: the
    // factor is on all the same, so they are not stranded.
    calls.length = 0
    const addedSpy = vi.spyOn(authState, 'factorAdded')
    checkThrows()
    await fireEvent.click(screen.getByRole('button', { name: /^enter$/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
    expect(calls.filter((c) => c === 'signInSettled')).toHaveLength(1)
    expect(addedSpy).toHaveBeenCalledTimes(1)
    expect(addedSpy).toHaveBeenCalledWith('totp')
    expect(authState.state).toBe('authenticated')
    expect(authState.mustEnrolSecondFactor).toBe(false)
  })

  it('the passkey path that finishes straight into the app (nothing to show) arms the way in', async () => {
    checkLands()
    vi.mocked(registerPasskey).mockResolvedValue({
      passkey: { id: 'cred-1', name: 'this laptop', createdAt: '2026-09-23T10:00:00Z', transports: [], stale: false, rpId: 'view.example.test' },
      recoveryCodes: null,
    } as never)
    render(AuthEnrolFactor)
    await fireEvent.click(screen.getAllByRole('button', { name: /set it up/i })[1])
    await screen.findByLabelText('Name')
    await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'this laptop' } })
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))
    await vi.waitFor(() => expect(calls).toContain('signInSettled'))
    expect(calls).toEqual(['signingIn', 'reread', 'signedIn', 'signInSettled'])
  })
})
