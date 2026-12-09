// SPDX-License-Identifier: AGPL-3.0-only
//
// #1446: the door when a sign-in was held, when a passkey must prove it,
// and the escape code from the log. The real lib/api and authState run over
// a stubbed fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { jsonResponse } from '../lib/testing/fixtures'
import { problem, stubAuthServer, stubPasskeyBrowser, words } from '../lib/testing/authServer'
import { authState } from '../lib/auth.svelte'
import { wizardJourney } from '../lib/wizardJourney.svelte'
import AuthLogin from './AuthLogin.svelte'

const LOGIN = 'POST /api/auth/login'
const FACTOR = 'POST /api/auth/login/factor'
const PROVE_BEGIN = 'POST /api/auth/login/prove/begin'
const PROVE = 'POST /api/auth/login/prove'
const ESCAPE = 'POST /api/auth/login/escape'
const SESSION = 'GET /api/auth/session'

const refused = () => problem(403, 'sign-in-refused', 'server words for a refused sign-in')
const challenge = () => jsonResponse({ publicKey: { challenge: 'abc' } })
const done = () => jsonResponse({ username: 'mia', role: 'viewer' })
const signedIn = () => jsonResponse({ setupRequired: false, authenticated: true, username: 'mia', role: 'viewer', ssoAvailable: false })
const credential = async () => ({ toJSON: () => ({ id: 'cred-1' }) })

const HELD =
  "Your sign-in was held. Everything you entered was right, but MikroView doesn't recognise this browser or place on your account, so it stopped here."
const HELD_NOTE =
  "Ask an admin to allow your next sign-in, then sign in again within ten minutes. Or use a browser and place you've signed in from before."
const PROVE_PASSWORD =
  "Prove it's you. Your password and code were right, but MikroView doesn't recognise this browser or place on your account. Your passkey settles it."
const PROVE_SSO =
  "Prove it's you. Your SSO sign-in went through, but MikroView doesn't recognise this browser or place on your account. Your passkey settles it."
const PROVE_NOTE =
  "No passkey with you? Ask an admin to allow your next sign-in, then sign in again within ten minutes. Or use a browser and place you've signed in from before."
const ESCAPE_LINK = "Have an escape code from MikroView's log?"
const ESCAPE_NOTE =
  "If you're the only admin who could act, MikroView wrote a one-time escape code to its log when it held you (docker compose logs mikroview), on the line that says “escape code”. It works from this browser only, for 15 minutes."
const ESCAPE_NOTE_SSO =
  "Escape codes are only written for a password sign-in. If you're the only admin who could act, sign in with your password first; if that is held too, MikroView writes a one-time code to its log (docker compose logs mikroview), on the line that says “escape code”. It works from this browser only, for 15 minutes."

beforeEach(() => {
  // Reduced motion: no fading copy of the old step to find by mistake.
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  Object.defineProperty(window, 'isSecureContext', { value: undefined, configurable: true })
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
  authState.held = ''
  authState.prove = null
  wizardJourney.end()
  wizardJourney.holdDoor = false
})
afterEach(() => {
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

const q = (sel: string) => document.querySelector(sel)
const all = (sel: string) => [...document.querySelectorAll(sel)].map((el) => words(el))
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const button = (name: string) => screen.getByRole('button', { name })

async function signIn(password = 'hunter2') {
  await fireEvent.input(field('account'), { target: { value: 'mia' } })
  await fireEvent.input(field('password'), { target: { value: password } })
  await fireEvent.click(button('Enter'))
}

async function enterCode() {
  await fireEvent.input(field('code'), { target: { value: '123456' } })
  await fireEvent.click(button('Continue'))
}

async function openEscape() {
  await fireEvent.click(screen.getByText(ESCAPE_LINK))
  return screen.findByLabelText('escape code') as Promise<HTMLInputElement>
}

async function sendEscape(code: string) {
  await fireEvent.input(await openEscape(), { target: { value: code } })
  await fireEvent.click(button('Sign in with the code'))
}

// The door is let go just after the answer is on the screen.
async function expectNotIn() {
  await vi.waitFor(() => expect(wizardJourney.holdDoor).toBe(false))
  expect(wizardJourney.pending).toBe(false)
  expect(authState.state).not.toBe('authenticated')
}

async function expectIn() {
  await vi.waitFor(() => expect(authState.state).toBe('authenticated'))
  await vi.waitFor(() => expect(wizardJourney.pending).toBe(true))
}

// The three ways to a held door.
const causes = [
  {
    cause: 'the password step',
    arrive: async () => {
      const server = stubAuthServer({ [LOGIN]: [refused] })
      render(AuthLogin)
      await signIn()
      return server
    },
  },
  {
    cause: 'the code step',
    arrive: async () => {
      const server = stubAuthServer({ [LOGIN]: [() => jsonResponse({ secondFactor: ['totp'] })], [FACTOR]: [refused] })
      render(AuthLogin)
      await signIn()
      await screen.findByLabelText('code')
      await enterCode()
      return server
    },
  },
  {
    cause: 'SSO',
    arrive: async () => {
      const server = stubAuthServer({})
      history.replaceState(null, '', '/?ssoError=refused')
      authState.consumeSSOErrorFromURL()
      render(AuthLogin)
      return server
    },
  },
]

describe.each(causes)('held at $cause', ({ cause, arrive }) => {
  it.each([true, false])('says so over an empty password form (SSO set up: %s)', async (sso) => {
    authState.ssoAvailable = sso
    await arrive()
    await vi.waitFor(() => expect(words(q('p.held'))).toBe(HELD))

    expect(q('p.held')!.getAttribute('role')).toBe('status')
    expect(words(q('p.held b'))).toBe('Your sign-in was held.')
    expect(all('.subtitle-note')).toEqual([HELD_NOTE])
    expect(q('.error')).toBeNull()
    expect(document.body.textContent).not.toContain('server words')
    expect(field('account').value).toBe('')
    expect(field('password').value).toBe('')
    expect(button('Enter')).toBeTruthy()
    expect(screen.getByText(ESCAPE_LINK)).toBeTruthy()
    expect(all('.divider')).toEqual(sso ? ['or'] : [])
    expect(all('.sso-link')).toEqual(sso ? ['Sign in with SSO'] : [])
    expect(location.search).toBe('')
    await expectNotIn()
  })

  it('explains the escape code for how the sign-in was made', async () => {
    authState.ssoAvailable = true
    await arrive()
    await vi.waitFor(() => expect(q('p.held')).not.toBeNull())
    await openEscape()

    expect(all('.subtitle-note')).toContain(cause === 'SSO' ? ESCAPE_NOTE_SSO : ESCAPE_NOTE)
    expect(all('.subtitle-note code')).toEqual(['docker compose logs mikroview'])
    // The fold takes the place of the link, the divider and the SSO link.
    expect(screen.queryByText(ESCAPE_LINK)).toBeNull()
    expect(q('.divider')).toBeNull()
    expect(q('.sso-link')).toBeNull()
  })
})

describe('signing in again from the held door', () => {
  it('a wrong password adds the red line and leaves the held block', async () => {
    stubAuthServer({ [LOGIN]: [refused, () => problem(401, 'invalid-credentials', 'invalid username or password')] })
    render(AuthLogin)
    await signIn()
    await vi.waitFor(() => expect(q('p.held')).not.toBeNull())
    await signIn('wrong')
    await vi.waitFor(() => expect(all('.error')).toEqual(['invalid username or password']))
    expect(words(q('p.held'))).toBe(HELD)
  })

  it('the block goes at the code step', async () => {
    stubAuthServer({ [LOGIN]: [refused, () => jsonResponse({ secondFactor: ['totp'] })] })
    render(AuthLogin)
    await signIn()
    await vi.waitFor(() => expect(q('p.held')).not.toBeNull())
    await signIn()
    await screen.findByLabelText('code')
    expect(q('p.held')).toBeNull()
  })

  it('an allowed sign-in goes in', async () => {
    stubAuthServer({ [LOGIN]: [refused, done], [SESSION]: [signedIn] })
    render(AuthLogin)
    await signIn()
    await vi.waitFor(() => expect(q('p.held')).not.toBeNull())
    await expectNotIn()
    await signIn()
    await expectIn()
  })
})

describe('the plain door', () => {
  it('has the Enter button, no held block and no escape link', () => {
    stubAuthServer({})
    render(AuthLogin)
    expect(button('Enter')).toBeTruthy()
    expect(q('p.held')).toBeNull()
    expect(screen.queryByText(ESCAPE_LINK)).toBeNull()
  })
})

describe('the prove door', () => {
  function atProve(via: 'password' | 'sso', origin?: string) {
    authState.state = 'pending-prove'
    authState.prove = { via, origin }
    render(AuthLogin)
  }

  it('follows a right code, and the passkey finishes it', async () => {
    const prompt = stubPasskeyBrowser(credential)
    const server = stubAuthServer({
      [LOGIN]: [() => jsonResponse({ secondFactor: ['totp'] })],
      [FACTOR]: [() => jsonResponse({ prove: 'passkey', passkeyOrigin: location.origin })],
      [PROVE_BEGIN]: [challenge],
      [PROVE]: [done],
      [SESSION]: [signedIn],
    })
    authState.ssoAvailable = true
    render(AuthLogin)
    await signIn()
    await screen.findByLabelText('code')
    await enterCode()
    await vi.waitFor(() => expect(words(q('p.held'))).toBe(PROVE_PASSWORD))

    expect(q('p.held')!.getAttribute('role')).toBe('status')
    expect(words(q('p.held b'))).toBe("Prove it's you.")
    expect(all('.subtitle-note')).toEqual([PROVE_NOTE])
    expect(document.querySelectorAll('input')).toHaveLength(0)
    expect(q('.sso-link')).toBeNull()
    expect(q('.error')).toBeNull()
    expect(screen.getByText(ESCAPE_LINK)).toBeTruthy()
    await expectNotIn()
    // On the click only.
    expect(prompt).not.toHaveBeenCalled()
    expect(server.to('POST', '/api/auth/login/prove/begin')).toHaveLength(0)

    await fireEvent.click(button('Use your passkey'))
    await expectIn()
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(server.to('POST', '/api/auth/login/prove').map((s) => s.body)).toEqual(['{"assertion":{"id":"cred-1"}}'])
  })

  it('follows an SSO sign-in, and the passkey finishes it', async () => {
    stubPasskeyBrowser(credential)
    stubAuthServer({ [PROVE_BEGIN]: [challenge], [PROVE]: [done], [SESSION]: [signedIn] })
    authState.ssoAvailable = true
    atProve('sso')
    expect(words(q('p.held'))).toBe(PROVE_SSO)
    expect(all('.subtitle-note')).toEqual([PROVE_NOTE])
    expect(document.querySelectorAll('input')).toHaveLength(0)
    expect(q('.sso-link')).toBeNull()

    await fireEvent.click(button('Use your passkey'))
    await expectIn()
  })

  it('points at the address the passkeys work at when it is not this one', () => {
    stubPasskeyBrowser(credential)
    stubAuthServer({})
    atProve('password', 'https://mikroview.example')
    expect(screen.queryByRole('button', { name: 'Use your passkey' })).toBeNull()
    expect(all('.subtitle-note').some((t) => t.startsWith('Your passkeys work at https://mikroview.example'))).toBe(true)
    expect(screen.getByRole('link', { name: 'https://mikroview.example' }).getAttribute('href')).toBe('https://mikroview.example')
  })

  it('a cancelled prompt leaves the same screen, to try again', async () => {
    let goes = 0
    stubPasskeyBrowser(async () => {
      if (++goes === 1) throw new DOMException('dismissed', 'NotAllowedError')
      return credential()
    })
    const server = stubAuthServer({ [PROVE_BEGIN]: [challenge], [PROVE]: [done], [SESSION]: [signedIn] })
    atProve('password', location.origin)
    await fireEvent.click(button('Use your passkey'))
    await vi.waitFor(() => expect(words(q('.error'))).not.toBe(''))
    expect(words(q('p.held'))).toBe(PROVE_PASSWORD)
    expect(server.to('POST', '/api/auth/login/prove')).toHaveLength(0)
    await expectNotIn()

    await fireEvent.click(await screen.findByRole('button', { name: 'Use your passkey' }))
    await expectIn()
  })

  it('a refused passkey leaves the same screen, to try again', async () => {
    stubPasskeyBrowser(credential)
    stubAuthServer({
      [PROVE_BEGIN]: [challenge],
      [PROVE]: [() => problem(401, 'invalid-credentials', 'passkey not accepted'), done],
      [SESSION]: [signedIn],
    })
    atProve('password', location.origin)
    await fireEvent.click(button('Use your passkey'))
    await vi.waitFor(() => expect(words(q('.error'))).not.toBe(''))
    expect(words(q('p.held'))).toBe(PROVE_PASSWORD)
    await expectNotIn()

    await fireEvent.click(await screen.findByRole('button', { name: 'Use your passkey' }))
    await expectIn()
  })

  it('starts the passkey step again by itself when only that ran out', async () => {
    const prompt = stubPasskeyBrowser(credential)
    stubAuthServer({
      [PROVE_BEGIN]: [challenge],
      [PROVE]: [() => problem(401, 'step-expired', 'sign in again'), done],
      [SESSION]: [signedIn],
    })
    atProve('password', location.origin)
    await fireEvent.click(button('Use your passkey'))
    await expectIn()
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('stops after three goes', async () => {
    const prompt = stubPasskeyBrowser(credential)
    const server = stubAuthServer({ [PROVE_BEGIN]: [challenge], [PROVE]: [() => problem(401, 'step-expired', 'sign in again')] })
    atProve('password', location.origin)
    await fireEvent.click(button('Use your passkey'))
    await vi.waitFor(() => expect(words(q('.error'))).not.toBe(''))
    expect(prompt).toHaveBeenCalledTimes(3)
    expect(server.to('POST', '/api/auth/login/prove')).toHaveLength(3)
    expect(words(q('p.held'))).toBe(PROVE_PASSWORD)
    await expectNotIn()
  })

  it.each([
    ['password', 'Your sign-in timed out -- enter your password again.'],
    ['sso', 'Your sign-in timed out -- sign in again.'],
  ] as const)('goes back to the password form when the sign-in itself ran out (%s)', async (via, line) => {
    const prompt = stubPasskeyBrowser(credential)
    stubAuthServer({ [PROVE_BEGIN]: [() => problem(401, 'step-expired', 'sign in again')] })
    atProve(via, via === 'password' ? location.origin : undefined)
    await fireEvent.click(button('Use your passkey'))
    await screen.findByLabelText('account')
    expect(all('.error')).toEqual([line])
    expect(q('p.held')).toBeNull()
    expect(authState.state).toBe('unauthenticated')
    expect(prompt).not.toHaveBeenCalled()
    await expectNotIn()
  })

  it.each([
    [404, 'not-found', 'no such sign-in'],
    [409, 'conflict', 'passkeys are off'],
    [429, 'rate-limited', 'too many attempts, try again later'],
  ])('shows the server’s words for a %i', async (status, cls, detail) => {
    stubPasskeyBrowser(credential)
    stubAuthServer({ [PROVE_BEGIN]: [() => problem(status, cls, detail)] })
    atProve('password', location.origin)
    await fireEvent.click(button('Use your passkey'))
    await vi.waitFor(() => expect(all('.error')).toEqual([detail]))
    expect(words(q('p.held'))).toBe(PROVE_PASSWORD)
    await expectNotIn()
  })

  it.each([
    ['password', ESCAPE_NOTE],
    ['sso', ESCAPE_NOTE_SSO],
  ] as const)('has the escape fold too (%s)', async (via, note) => {
    const server = stubAuthServer({ [ESCAPE]: [done], [SESSION]: [signedIn] })
    atProve(via)
    await sendEscape('abcd-efgh-jkmn-pqrs')
    expect(all('.subtitle-note')).toContain(note)
    await expectIn()
    expect(server.to('POST', '/api/auth/login/escape').map((s) => s.body)).toEqual(['{"code":"abcd-efgh-jkmn-pqrs"}'])
  })
})

describe('the escape code', () => {
  function atHeld() {
    authState.held = 'password'
    render(AuthLogin)
  }

  it('has a plain text field nothing fills in or corrects', async () => {
    stubAuthServer({})
    atHeld()
    const code = await openEscape()
    expect(code.type).toBe('text')
    expect(code.placeholder).toBe('escape code')
    expect(code.getAttribute('autocomplete')).toBe('off')
    expect(code.getAttribute('autocapitalize')).toBe('off')
    expect(code.getAttribute('spellcheck')).toBe('false')
  })

  it('sends the code alone, whatever is typed in the form, and goes in', async () => {
    const server = stubAuthServer({ [ESCAPE]: [done], [SESSION]: [signedIn] })
    atHeld()
    await fireEvent.input(field('account'), { target: { value: 'mia' } })
    await fireEvent.input(field('password'), { target: { value: 'hunter2' } })
    await sendEscape('ABCD efgh-jkmn-pqrs')
    await expectIn()
    expect(server.to('POST', '/api/auth/login/escape').map((s) => s.body)).toEqual(['{"code":"ABCD efgh-jkmn-pqrs"}'])
    expect(server.to('POST', '/api/auth/login')).toHaveLength(0)
  })

  it('Enter in the field sends the code, not the password form', async () => {
    const server = stubAuthServer({ [ESCAPE]: [() => problem(401, 'invalid-credentials', 'invalid escape code')] })
    atHeld()
    await fireEvent.input(field('account'), { target: { value: 'mia' } })
    await fireEvent.input(field('password'), { target: { value: 'hunter2' } })
    const code = await openEscape()
    await fireEvent.input(code, { target: { value: 'abcd-efgh-jkmn-pqrs' } })
    // jsdom does not submit on Enter: what a browser does next, unless the
    // key was handled, is press the form's first submit button.
    if (await fireEvent.keyDown(code, { key: 'Enter' })) {
      const first = code.form?.querySelector<HTMLButtonElement>('button:not([type]), button[type="submit"]')
      if (first) await fireEvent.click(first)
    }
    await vi.waitFor(() => expect(all('.error')).toEqual(['invalid escape code']))
    expect(server.to('POST', '/api/auth/login/escape')).toHaveLength(1)
    expect(server.to('POST', '/api/auth/login')).toHaveLength(0)
  })

  it('asks for the code when the field is empty, and sends nothing', async () => {
    const server = stubAuthServer({})
    atHeld()
    await sendEscape('')
    await vi.waitFor(() => expect(all('.error')).toEqual(["Enter the escape code from MikroView's log."]))
    expect(server.sent).toEqual([])
  })

  it.each([
    ['a wrong code', () => problem(401, 'invalid-credentials', 'invalid escape code'), 'invalid escape code'],
    [
      'a code that ran out',
      () => problem(401, 'step-expired', 'sign in again'),
      'That code has run out, or none was written for this browser. Sign in again first.',
    ],
    ['too many goes', () => problem(429, 'rate-limited', 'too many attempts, try again later'), 'too many attempts, try again later'],
    ['any other refusal', () => problem(409, 'conflict', 'not just now'), 'not just now'],
  ])('%s is said in red and the screen stays', async (_, answer, line) => {
    stubAuthServer({ [ESCAPE]: [answer] })
    atHeld()
    await sendEscape('abcd-efgh-jkmn-pqrs')
    await vi.waitFor(() => expect(all('.error')).toEqual([line]))
    expect(words(q('p.held'))).toBe(HELD)
    expect(screen.getByLabelText('escape code')).toBeTruthy()
    await expectNotIn()
  })
})
