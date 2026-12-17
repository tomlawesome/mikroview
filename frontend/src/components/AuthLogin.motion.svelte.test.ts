// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573, contract section 1: the sign-in screen's small moves. One mounted
// screen across the steps (the box and the rain are the same DOM nodes),
// and "Please wait…" only once the answer has taken longer than 400 ms.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'

vi.mock('../lib/api', () => ({
  createUser: vi.fn(),
  fetchAuthSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  register: vi.fn(),
  setNewPasswordAfterReset: vi.fn(),
  submitLoginFactor: vi.fn(),
  PENDING_LOGIN_EXPIRED: 'sign in again',
  PASSKEY_STEP_EXPIRED: 'the passkey step ran out, try your passkey again',
  beginPasskeyLogin: vi.fn(),
  submitPasskeyLoginAssertion: vi.fn(),
  // #1446: the held sign-in answers.
  SIGN_IN_HELD: 'sign-in held',
  ESCAPE_EXPIRED: 'escape code expired',
  submitEscapeCode: vi.fn(),
  beginPasskeyProve: vi.fn(),
  submitPasskeyProve: vi.fn(),
}))

import { login } from '../lib/api'
import { authState } from '../lib/auth.svelte'
import { wizardJourney } from '../lib/wizardJourney.svelte'
import AuthLogin from './AuthLogin.svelte'

beforeEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  authState.state = 'unauthenticated'
  authState.username = ''
  authState.role = ''
  authState.ssoAvailable = false
  authState.ssoError = null
  authState.signInTimedOut = false
  authState.justSignedOut = false
  authState.mustChangePassword = false
  authState.pendingSecondFactor = []
  authState.pendingPasskeyOrigin = undefined
  wizardJourney.end()
})

afterEach(() => {
  vi.useRealTimers()
})

async function fillAndSubmit(username: string, password: string) {
  await fireEvent.input(screen.getByLabelText('account'), { target: { value: username } })
  await fireEvent.input(screen.getByLabelText('password'), { target: { value: password } })
  await fireEvent.click(screen.getByRole('button', { name: /enter/i }))
}

describe('one sign-in screen across the steps (#1573)', () => {
  it('keeps the very same box through the password step, the code step and set-a-new-password', async () => {
    const { container } = render(AuthLogin)
    const box = container.querySelector('.wm-box')
    expect(box).not.toBeNull()

    authState.pendingSecondFactor = ['totp']
    authState.state = 'pending-factor'
    await tick()
    expect(screen.getByLabelText('code')).toBeTruthy()
    expect(container.querySelector('.wm-box')).toBe(box)

    authState.state = 'must-change-password'
    authState.mustChangePassword = true
    await tick()
    expect(screen.getByLabelText('new password')).toBeTruthy()
    expect(container.querySelector('.wm-box')).toBe(box)
  })

  it('keeps the same rain nodes through a step change', async () => {
    const { container } = render(AuthLogin)
    const rain = container.querySelector('.fullfall')
    const stroke = container.querySelector('.fullfall i')
    expect(rain).not.toBeNull()

    authState.pendingSecondFactor = ['totp']
    authState.state = 'pending-factor'
    await tick()

    expect(container.querySelector('.fullfall')).toBe(rain)
    expect(container.querySelector('.fullfall i')).toBe(stroke)
  })
})

describe('"Please wait…" only when the answer is slow (#1573)', () => {
  const submitButton = (c: HTMLElement) => c.querySelector('button[type="submit"]') as HTMLButtonElement

  function slowLogin(ms: number) {
    vi.mocked(login).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve('invalid username or password'), ms)),
    )
  }

  it('an answer inside 400 ms never shows it, and the button is disabled meanwhile', async () => {
    vi.useFakeTimers()
    slowLogin(300)
    const { container } = render(AuthLogin)
    await fillAndSubmit('alex', 'wrong-password')

    for (let t = 0; t < 290; t += 50) {
      expect(submitButton(container).disabled).toBe(true)
      expect(submitButton(container).textContent).not.toMatch(/please wait/i)
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(100)
    expect(container.textContent).not.toMatch(/please wait/i)
  })

  it('an answer taking 500 ms shows it from 400 ms on, disabled throughout', async () => {
    vi.useFakeTimers()
    slowLogin(500)
    const { container } = render(AuthLogin)
    await fillAndSubmit('alex', 'wrong-password')

    await vi.advanceTimersByTimeAsync(350)
    expect(submitButton(container).disabled).toBe(true)
    expect(submitButton(container).textContent).not.toMatch(/please wait/i)

    await vi.advanceTimersByTimeAsync(60)
    expect(submitButton(container).disabled).toBe(true)
    expect(submitButton(container).textContent).toMatch(/please wait/i)

    await vi.advanceTimersByTimeAsync(50)
    expect(submitButton(container).disabled).toBe(true)
    expect(submitButton(container).textContent).toMatch(/please wait/i)
  })
})

describe('a refusal is still said in words (#1573)', () => {
  it('a wrong password shows its error text', async () => {
    vi.mocked(login).mockResolvedValue('invalid username or password')
    render(AuthLogin)

    await fillAndSubmit('alex', 'wrong-password')

    expect(await screen.findByText('invalid username or password')).toBeTruthy()
  })
})
