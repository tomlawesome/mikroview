// SPDX-License-Identifier: AGPL-3.0-only
//
// #1582: the first authenticator app or passkey does not ask for the password
// again while the sign-in password is under 5 minutes old. Written from the
// specification alone, before the build.
//
// The network edge is the only thing faked: fetch answers the routes the door
// calls, and the browser's passkey ceremony is stubbed. api.ts, passkeys and
// AuthState are all real, so the tests do not depend on how the build routes
// the password or the refusal internally -- only on the request bodies, the
// session body and what is on screen.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

vi.mock('../lib/qrcode', () => ({
  qrCode: () => {},
}))

import { authState, pageReload } from '../lib/auth.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'

const ERRORS_MD = 'https://github.com/tomlawesome/gauntlet/blob/main/docs/api/errors.md'
const TOTP_ENROL = '/api/auth/totp/enrol'
const PASSKEY_BEGIN = '/api/auth/passkeys/register/begin'
const PASSKEY_FINISH = '/api/auth/passkeys/register/finish'

const PASSKEY = {
  id: 'cred-1',
  name: 'this laptop',
  createdAt: '2026-10-10T10:00:00Z',
  transports: [],
  stale: false,
  rpId: 'view.brandt.example',
}

function problem(status: number, cls: string, title: string, detail: string): Response {
  return new Response(JSON.stringify({ type: `${ERRORS_MD}#${cls}`, title, status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

const passwordRequired = () =>
  problem(401, 'password-required', 'Password required', 'enter your password to continue')
const invalidCredentials = () => problem(401, 'invalid-credentials', 'Invalid credentials', 'incorrect password')

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

interface Sent {
  url: string
  body: { password?: string } & Record<string, unknown>
}

// Answers each route from a queue of responders (the last one repeats) and
// records every body sent. Any other URL is a quiet 404, so a stray call from
// the shell around the door cannot break a test.
function stubNetwork(routes: Record<string, Array<() => Response>>) {
  const sent: Sent[] = []
  const used: Record<string, number> = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      let body: Sent['body'] = {}
      try {
        body = init?.body ? JSON.parse(String(init.body)) : {}
      } catch {
        body = {}
      }
      sent.push({ url, body })
      const queue = routes[url]
      if (!queue) return new Response('not found', { status: 404 })
      const i = Math.min(used[url] ?? 0, queue.length - 1)
      used[url] = (used[url] ?? 0) + 1
      return queue[i]()
    }),
  )
  const to = (url: string) => sent.filter((s) => s.url === url)
  return { sent, to }
}

function stubPasskeyCeremony() {
  vi.stubGlobal(
    'PublicKeyCredential',
    class {
      static parseCreationOptionsFromJSON(o: unknown) {
        return o
      }
      static parseRequestOptionsFromJSON(o: unknown) {
        return o
      }
    },
  )
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  vi.stubGlobal('navigator', {
    credentials: { create: vi.fn(async () => ({ toJSON: () => ({ id: 'cred-1', response: {} }) })) },
  })
}

function session(extra: Record<string, unknown> = {}) {
  return {
    setupRequired: false,
    authenticated: true,
    username: 'meredith',
    role: 'viewer' as const,
    mustEnrolSecondFactor: true,
    mustEnrolPasskey: false,
    ssoAvailable: false,
    passkeys: { count: 0, status: 'ready', origin: location.origin },
    ...extra,
  }
}

function enterSession(extra: Record<string, unknown> = {}) {
  authState.apply(session(extra) as Parameters<typeof authState.apply>[0])
  expect(authState.state).toBe('must-enrol-factor')
}

const hasPasswordField = () => screen.queryByLabelText('Password') !== null
const noWrongPasswordText = () => expect(screen.queryByText(/incorrect password|wrong password/i)).toBeNull()

async function chooseApp() {
  await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
}

async function choosePasskey() {
  const keys = screen.getAllByRole('button', { name: /set it up/i })
  await fireEvent.click(keys[keys.length - 1])
}

async function typePasswordAndContinue(pw: string) {
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: pw } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  preferencesState.reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const TOTP_URI = 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView'

describe('fresh session: authenticator app (#1582)', () => {
  it('goes straight to the QR code with no password stage, and sends no password', async () => {
    const net = stubNetwork({ [TOTP_ENROL]: [() => ok({ uri: TOTP_URI })] })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await chooseApp()

    expect(await screen.findByLabelText('Code from the app')).toBeTruthy()
    expect(hasPasswordField()).toBe(false)
    expect(net.to(TOTP_ENROL)).toHaveLength(1)
    const pw = net.to(TOTP_ENROL)[0].body.password
    expect(pw === undefined || pw === '').toBe(true)
  })

  it('falls back to the password stage on 401 password-required, with no wrong-password wording', async () => {
    const net = stubNetwork({ [TOTP_ENROL]: [passwordRequired, () => ok({ uri: TOTP_URI })] })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await chooseApp()

    expect(await screen.findByLabelText('Password')).toBeTruthy()
    // The screen tried without a password first, and the refusal sent it here.
    expect(net.to(TOTP_ENROL)).toHaveLength(1)
    const first = net.to(TOTP_ENROL)[0].body.password
    expect(first === undefined || first === '').toBe(true)
    expect(screen.queryByLabelText('Code from the app')).toBeNull()
    noWrongPasswordText()
    // The session is not treated as gone.
    expect(authState.state).toBe('must-enrol-factor')
  })

  it('then sends the typed password and carries on to the QR code', async () => {
    const net = stubNetwork({ [TOTP_ENROL]: [passwordRequired, () => ok({ uri: TOTP_URI })] })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await chooseApp()
    await screen.findByLabelText('Password')
    await typePasswordAndContinue('hunter2')

    expect(await screen.findByLabelText('Code from the app')).toBeTruthy()
    const calls = net.to(TOTP_ENROL)
    expect(calls).toHaveLength(2)
    expect(calls[1].body.password).toBe('hunter2')
  })
})

describe('not fresh: authenticator app (#1582)', () => {
  it.each([
    ['passwordFresh false', { passwordFresh: false }],
    ['passwordFresh absent', {}],
  ])('shows the password stage first as today (%s)', async (_label, extra) => {
    const net = stubNetwork({ [TOTP_ENROL]: [() => ok({ uri: TOTP_URI })] })
    enterSession(extra)

    render(AuthEnrolFactor)
    await chooseApp()

    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.queryByLabelText('Code from the app')).toBeNull()
    expect(net.to(TOTP_ENROL)).toHaveLength(0)

    await typePasswordAndContinue('hunter2')
    expect(await screen.findByLabelText('Code from the app')).toBeTruthy()
    expect(net.to(TOTP_ENROL)[0].body.password).toBe('hunter2')
  })

  it('still reads a 401 invalid-credentials as a wrong password and stays on the password stage', async () => {
    stubNetwork({ [TOTP_ENROL]: [invalidCredentials] })
    enterSession({ passwordFresh: false })

    render(AuthEnrolFactor)
    await chooseApp()
    await typePasswordAndContinue('wrong')

    expect(await screen.findByText('incorrect password')).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.queryByLabelText('Code from the app')).toBeNull()
  })

  it('shows a 429 as the server words it and stays on the password stage', async () => {
    stubNetwork({
      [TOTP_ENROL]: [() => new Response('too many attempts, try again later', { status: 429 })],
    })
    enterSession({ passwordFresh: false })

    render(AuthEnrolFactor)
    await chooseApp()
    await typePasswordAndContinue('wrong')

    expect(await screen.findByText(/too many attempts/i)).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
  })
})

describe('after a fallback, a wrong typed password still reads as wrong (#1582)', () => {
  it('fresh -> password-required -> invalid-credentials shows the wrong-password line', async () => {
    stubNetwork({ [TOTP_ENROL]: [passwordRequired, invalidCredentials] })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await chooseApp()
    await screen.findByLabelText('Password')
    await typePasswordAndContinue('wrong')

    expect(await screen.findByText('incorrect password')).toBeTruthy()
    expect(screen.queryByLabelText('Code from the app')).toBeNull()
  })
})

describe('fresh session: passkey (#1582)', () => {
  it('goes straight to naming it with no password field, and begins without a password', async () => {
    stubPasskeyCeremony()
    const net = stubNetwork({
      [PASSKEY_BEGIN]: [() => ok({ publicKey: { challenge: 'c' } })],
      [PASSKEY_FINISH]: [() => ok({ passkey: PASSKEY, recoveryCodes: null })],
    })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await choosePasskey()

    expect(await screen.findByLabelText('Name')).toBeTruthy()
    expect(hasPasswordField()).toBe(false)

    await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'this laptop' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    await vi.waitFor(() => expect(net.to(PASSKEY_BEGIN)).toHaveLength(1))
    const pw = net.to(PASSKEY_BEGIN)[0].body.password
    expect(pw === undefined || pw === '').toBe(true)
  })

  it('falls back to asking for the password on 401 password-required, then sends the typed one', async () => {
    stubPasskeyCeremony()
    const net = stubNetwork({
      [PASSKEY_BEGIN]: [passwordRequired, () => ok({ publicKey: { challenge: 'c' } })],
      [PASSKEY_FINISH]: [() => ok({ passkey: PASSKEY, recoveryCodes: null })],
    })
    enterSession({ passwordFresh: true })

    render(AuthEnrolFactor)
    await choosePasskey()
    await fireEvent.input(await screen.findByLabelText('Name'), { target: { value: 'this laptop' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    expect(await screen.findByLabelText('Password')).toBeTruthy()
    noWrongPasswordText()
    expect(authState.state).toBe('must-enrol-factor')

    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    await vi.waitFor(() => expect(net.to(PASSKEY_BEGIN)).toHaveLength(2))
    expect(net.to(PASSKEY_BEGIN)[1].body.password).toBe('hunter2')
    await vi.waitFor(() => expect(net.to(PASSKEY_FINISH)).toHaveLength(1))
  })
})

describe('not fresh: passkey (#1582)', () => {
  it('asks for the name and the password together as today', async () => {
    stubPasskeyCeremony()
    const net = stubNetwork({
      [PASSKEY_BEGIN]: [() => ok({ publicKey: { challenge: 'c' } })],
      [PASSKEY_FINISH]: [() => ok({ passkey: PASSKEY, recoveryCodes: null })],
    })
    enterSession({ passwordFresh: false })

    render(AuthEnrolFactor)
    await choosePasskey()

    expect(await screen.findByLabelText('Name')).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()

    await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'this laptop' } })
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    await vi.waitFor(() => expect(net.to(PASSKEY_BEGIN)).toHaveLength(1))
    expect(net.to(PASSKEY_BEGIN)[0].body.password).toBe('hunter2')
  })

  it('still reads a 401 invalid-credentials as a wrong password, name kept', async () => {
    stubPasskeyCeremony()
    stubNetwork({ [PASSKEY_BEGIN]: [invalidCredentials] })
    enterSession({})

    render(AuthEnrolFactor)
    await choosePasskey()
    await fireEvent.input(await screen.findByLabelText('Name'), { target: { value: 'this laptop' } })
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'wrong' } })
    await fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    expect(await screen.findByText('incorrect password')).toBeTruthy()
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('this laptop')
  })
})
