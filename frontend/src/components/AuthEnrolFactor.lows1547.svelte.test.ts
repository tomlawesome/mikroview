// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

// #1547: every session re-read after a factor is on must not sign the person
// out when the read merely fails. Only a 401 does, through
// authState.handleUnauthorized(). The factor is on at the server; the screen
// cannot know more than that, so it lets the person in.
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

import { ApiError, confirmTOTP, confirmRecoveryCodes, enrolTOTP, fetchAuthSession, fetchMyPreferences, saveMyPreferences } from '../lib/api'
import { registerPasskey } from '../lib/passkeys.svelte'
import { authState, pageReload } from '../lib/auth.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import { wizardJourney } from '../lib/wizardJourney.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'

const TEN_CODES = [
  'p2xk-9qfw', 'j6nm-4rvt', 'w8cd-1lsz', 'm3hg-7ypb', 'q9vr-5kdn',
  't4bj-8wmf', 'x1sl-6czh', 'd7pn-3qgy', 'f5wt-2jrk', 'b8mz-9xvc',
]
const URI = 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView'
const PASSKEY = { id: 'cred-1', name: 'this laptop', createdAt: '2026-09-23T10:00:00Z', transports: [], stale: false, rpId: 'view.example.test' }

const FAILED_READS: Array<[string, () => Error]> = [
  ['a network error', () => new Error('network down')],
  ['a 500', () => new ApiError('server error', 500)],
]

let unauthorized: ReturnType<typeof vi.spyOn>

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
  vi.mocked(enrolTOTP).mockResolvedValue({ uri: URI })
  wizardJourney.end()
  unauthorized = vi.spyOn(authState, 'handleUnauthorized').mockImplementation(() => {})
})

async function toCodeBox() {
  render(AuthEnrolFactor)
  await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
  await screen.findByLabelText('Code from the app')
}
async function submitCode() {
  await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
  await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
}
async function toPasskeyForm() {
  render(AuthEnrolFactor)
  await fireEvent.click(screen.getAllByRole('button', { name: /set it up/i })[1])
  await screen.findByLabelText('Name')
  await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'this laptop' } })
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
}
async function addPasskeyClick() {
  await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))
}

// Each way in after a factor is on. Every one ends by asking for the session.
const WAYS: Array<{ name: string; go: () => Promise<void>; confirmCalls: number; passkey: boolean }> = [
  {
    name: '"I have saved these"',
    confirmCalls: 0,
    passkey: false,
    go: async () => {
      vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: TEN_CODES, alreadyIssued: false })
      await toCodeBox()
      await submitCode()
      await screen.findByTestId('recovery-codes')
      await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    },
  },
  {
    name: '"I have saved these" with a held factor',
    confirmCalls: 1,
    passkey: false,
    go: async () => {
      vi.mocked(confirmRecoveryCodes).mockResolvedValue(null as never)
      vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: TEN_CODES, alreadyIssued: false, pendingConfirmation: true } as never)
      await toCodeBox()
      await submitCode()
      await screen.findByTestId('recovery-codes')
      await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    },
  },
  {
    name: 'an authenticator app code answered alreadyIssued',
    confirmCalls: 0,
    passkey: false,
    go: async () => {
      vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: null, alreadyIssued: true })
      await toCodeBox()
      await submitCode()
    },
  },
  {
    name: 'a passkey added with no codes to show',
    confirmCalls: 0,
    passkey: true,
    go: async () => {
      vi.mocked(registerPasskey).mockResolvedValue({ passkey: PASSKEY, recoveryCodes: null } as never)
      authState.mustEnrolPasskey = true
      await toPasskeyForm()
      await addPasskeyClick()
    },
  },
]

const armed = () => wizardJourney.pending || wizardJourney.phase === 'in'

describe('a failed session read after the factor is on does not sign the person out (#1547)', () => {
  for (const way of WAYS) {
    for (const [what, make] of FAILED_READS) {
      it(`${way.name}, read fails with ${what}: authenticated, journey armed`, async () => {
        vi.mocked(fetchAuthSession).mockRejectedValue(make())
        await way.go()
        await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
        expect(authState.mustEnrolSecondFactor).toBe(false)
        expect(authState.mustEnrolPasskey).toBe(false)
        expect(armed()).toBe(true)
        expect(unauthorized).not.toHaveBeenCalled()
        expect(vi.mocked(confirmRecoveryCodes)).toHaveBeenCalledTimes(way.confirmCalls)
      })
    }

    it(`${way.name}, read answers 401: signed out through handleUnauthorized, journey not armed, door released`, async () => {
      vi.mocked(fetchAuthSession).mockRejectedValue(new ApiError('sign in first', 401))
      await way.go()
      await vi.waitFor(() => expect(unauthorized).toHaveBeenCalled())
      expect(armed()).toBe(false)
      expect(wizardJourney.holdDoor).toBe(false)
      expect(authState.state).not.toBe('authenticated')
    })
  }

  it('held at the second-factor door with a passkey also owed, after an app: the state is must-enrol-passkey, journey not armed', async () => {
    authState.mustEnrolPasskey = true
    vi.mocked(confirmTOTP).mockResolvedValue({ recoveryCodes: TEN_CODES, alreadyIssued: false })
    vi.mocked(fetchAuthSession).mockRejectedValue(new Error('network down'))
    await toCodeBox()
    await submitCode()
    await screen.findByTestId('recovery-codes')
    await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
    await vi.waitFor(() => expect(authState.state).toBe('must-enrol-passkey'))
    expect(armed()).toBe(false)
    expect(unauthorized).not.toHaveBeenCalled()
  })
})

describe('a refusal with a plain string, then a failed read, keeps the person where they are (#1547)', () => {
  const REFUSAL = 'that code did not match'

  for (const [what, make] of FAILED_READS) {
    it(`confirm(), read fails with ${what}: same stage, still held, refusal shown, no codes-lost`, async () => {
      vi.mocked(confirmTOTP).mockResolvedValue(REFUSAL)
      vi.mocked(fetchAuthSession).mockRejectedValue(make())
      await toCodeBox()
      await submitCode()
      await screen.findByText(REFUSAL)
      expect(screen.getByLabelText('Code from the app')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^enter$/i })).toBeNull()
      expect(authState.state).toBe('must-enrol-factor')
      expect(authState.mustEnrolSecondFactor).toBe(true)
    })

    it(`addPasskey(), read fails with ${what}: same stage, still held, refusal shown, no codes-lost`, async () => {
      vi.mocked(registerPasskey).mockResolvedValue(REFUSAL)
      vi.mocked(fetchAuthSession).mockRejectedValue(make())
      await toPasskeyForm()
      await addPasskeyClick()
      await screen.findByText(REFUSAL)
      expect(screen.getByLabelText('Name')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^enter$/i })).toBeNull()
      expect(authState.state).toBe('must-enrol-factor')
      expect(authState.mustEnrolSecondFactor).toBe(true)
    })
  }

  it('confirm(), read answers 401: signed out', async () => {
    vi.mocked(confirmTOTP).mockResolvedValue(REFUSAL)
    vi.mocked(fetchAuthSession).mockRejectedValue(new ApiError('sign in first', 401))
    await toCodeBox()
    await submitCode()
    await vi.waitFor(() => expect(unauthorized).toHaveBeenCalled())
  })

  it('addPasskey(), read answers 401: signed out', async () => {
    vi.mocked(registerPasskey).mockResolvedValue(REFUSAL)
    vi.mocked(fetchAuthSession).mockRejectedValue(new ApiError('sign in first', 401))
    await toPasskeyForm()
    await addPasskeyClick()
    await vi.waitFor(() => expect(unauthorized).toHaveBeenCalled())
  })
})
