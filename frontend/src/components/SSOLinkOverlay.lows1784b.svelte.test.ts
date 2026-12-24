// SPDX-License-Identifier: AGPL-3.0-only
//
// #1784 L11: closing the dialog while its request runs cancels it. The answer
// that comes afterwards sends the browser nowhere, shows no error, and a dialog
// opened again starts clean. Not closed: the redirect and the refusal are as
// before. Written before the fix.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

vi.mock('../lib/api', () => ({
  INCORRECT_PASSWORD: 'incorrect password',
  startSSOLink: vi.fn(),
}))

import { startSSOLink } from '../lib/api'
import { authState } from '../lib/auth.svelte'
import SSOLinkOverlay from './SSOLinkOverlay.svelte'

const CONFIRM = /delete my password and second step, and connect sso/i

type Answer = { url: string } | string

// One request the test answers by hand.
function hold(): (a: Answer) => void {
  let answer!: (a: Answer) => void
  vi.mocked(startSSOLink).mockReturnValueOnce(new Promise<Answer>((r) => (answer = r)) as never)
  return answer
}

const settle = () => new Promise((r) => setTimeout(r, 0))
const field = () => screen.getByLabelText(/your password/i) as HTMLInputElement

async function startRequest() {
  await fireEvent.input(field(), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: CONFIRM }))
}

const closers: [string, () => Promise<unknown>][] = [
  ['the cancel button', async () => fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))],
  ['Escape', async () => fireEvent.keyDown(window, { key: 'Escape' })],
  ['a click on the backdrop', async () => fireEvent.click(screen.getByRole('presentation'))],
]

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('location', { href: '' })
  authState.showSSOLink = true
  authState.role = 'user'
})

describe.each(closers)('closing with %s while the request runs (#1784 L11)', (_name, close) => {
  it('closes the dialog', async () => {
    hold()
    render(SSOLinkOverlay)
    await startRequest()
    await close()
    expect(authState.showSSOLink).toBe(false)
  })

  it('a url answered afterwards sends the browser nowhere', async () => {
    const answer = hold()
    render(SSOLinkOverlay)
    await startRequest()
    await close()
    answer({ url: 'https://idp.example/authorize' })
    await settle()
    expect(location.href).toBe('')
  })

  it('a refusal answered afterwards shows no error, even in a dialog opened again', async () => {
    const answer = hold()
    render(SSOLinkOverlay)
    await startRequest()
    await close()
    authState.showSSOLink = true
    answer('incorrect password')
    await settle()
    expect(screen.queryByText(/incorrect password/i)).toBeNull()
  })

  it('a dialog opened again starts clean and is not disabled by the old request', async () => {
    const answer = hold()
    render(SSOLinkOverlay)
    await startRequest()
    await close()
    authState.showSSOLink = true
    await settle()
    // Before the old answer arrives, and after it: usable, empty, no error.
    for (const phase of ['before', 'after']) {
      expect(field().disabled).toBe(false)
      expect(field().value).toBe('')
      expect((screen.getByRole('button', { name: CONFIRM }) as HTMLButtonElement).disabled).toBe(false)
      expect(screen.queryByText(/redirecting/i)).toBeNull()
      if (phase === 'before') {
        answer('incorrect password')
        await settle()
      }
    }
    expect(screen.queryByText(/incorrect password/i)).toBeNull()
  })

  it('a dialog opened again can make its own request, whose answer is acted on', async () => {
    const old = hold()
    render(SSOLinkOverlay)
    await startRequest()
    await close()
    authState.showSSOLink = true
    await settle()
    vi.mocked(startSSOLink).mockResolvedValueOnce({ url: 'https://idp.example/second' })
    await startRequest()
    old({ url: 'https://idp.example/first' })
    await settle()
    expect(location.href).toBe('https://idp.example/second')
  })
})

describe('the dialog removed while the request runs, as signing out does (#1784 L11)', () => {
  it('a url answered afterwards sends the browser nowhere', async () => {
    const answer = hold()
    const { unmount } = render(SSOLinkOverlay)
    await startRequest()
    unmount()
    answer({ url: 'https://idp.example/authorize' })
    await settle()
    expect(location.href).toBe('')
  })
})

describe('the cancel button while the request runs (#1784 L11)', () => {
  it('is usable, so closing is possible there', async () => {
    hold()
    render(SSOLinkOverlay)
    await startRequest()
    expect((screen.getByRole('button', { name: /^cancel$/i }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('not closed: behaviour as today (#1784 L11)', () => {
  it('the redirect still happens', async () => {
    const answer = hold()
    render(SSOLinkOverlay)
    await startRequest()
    answer({ url: 'https://idp.example/authorize' })
    await settle()
    expect(location.href).toBe('https://idp.example/authorize')
  })

  it('a refusal still shows its error with the field focused', async () => {
    const answer = hold()
    render(SSOLinkOverlay)
    await startRequest()
    answer('incorrect password')
    expect(await screen.findByText(/incorrect password/i)).toBeTruthy()
    await settle()
    expect(document.activeElement).toBe(field())
    expect(authState.showSSOLink).toBe(true)
  })
})
