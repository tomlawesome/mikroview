// SPDX-License-Identifier: AGPL-3.0-only
//
// #1547 A1-R1 and A1-R2, the account menu's authenticator-app overlay.
// Written from the specification alone, before the fix.
//
//  - A1-R1: the server confirmed the codes, then the session re-read fails
//    for a reason other than 401. The person stays signed in, the screen
//    closes as on success, and the confirm is not sent a second time. A
//    real 401 still signs them out.
//  - A1-R2: the first confirm was carried out but its answer was lost; the
//    retry gets 409. The session is read again before the person is
//    returned to the status screen. If the factor is on, they are told it
//    is set up and not to start again; if not, today's "start again" text
//    stays.
//
// Wording chosen for A1-R2 (the builder uses it verbatim):
//   "Your authenticator app is already set up, so there is no need to set it up again."
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte'

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>()
  return {
    ...actual,
    disableTOTP: vi.fn(),
    enrolTOTP: vi.fn(),
    fetchAuthSession: vi.fn(),
    logout: vi.fn(),
  }
})


vi.mock('../lib/clipboard', () => ({
  copyToClipboard: vi.fn(async () => true),
}))

import { enrolTOTP, fetchAuthSession, logout } from '../lib/api'
import { ApiError } from '../lib/api'
import { authState, pageReload } from '../lib/auth.svelte'
import { freshnessState } from '../lib/freshness.svelte'
import AuthenticatorOverlay from './AuthenticatorOverlay.svelte'
import { stubNetwork } from '../lib/testing/fixtures'

const ERRORS_MD = 'https://github.com/tomlawesome/gauntlet/blob/main/docs/api/errors.md'
const CONFIRM_URL = '/api/auth/recovery-codes/confirm'
const TOTP_CONFIRM_URL = '/api/auth/totp/confirm'
const CODES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']

const SESSION = {
  setupRequired: false,
  authenticated: true,
  username: 'alex',
  role: 'admin' as const,
  ssoAvailable: false,
}

function problem(status: number, cls: string, detail: string): Response {
  return new Response(JSON.stringify({ type: `${ERRORS_MD}#${cls}`, title: cls, status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

async function flush() {
  await new Promise((r) => setTimeout(r, 0))
}

beforeEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  authState.state = 'authenticated'
  authState.hasTOTP = false
  vi.mocked(fetchAuthSession).mockResolvedValue(SESSION)
  vi.mocked(logout).mockResolvedValue(null)
  vi.mocked(enrolTOTP).mockResolvedValue({
    uri: 'otpauth://totp/MikroView:alex?secret=JBSWY3DPEHPK3PXP&issuer=MikroView',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function reachProveIt() {
  render(AuthenticatorOverlay, { open: true })
  await fireEvent.click(screen.getByRole('button', { name: /set up authenticator app/i }))
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
  await screen.findByTestId('totp-secret')
}

async function submitCode() {
  await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
  await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
}

async function reachHeldCodes(routes: Record<string, () => Response | Promise<Response>>) {
  stubNetwork({
    [TOTP_CONFIRM_URL]: () => ok({ enabled: false, recoveryCodes: CODES, pendingConfirmation: true }),
    ...routes,
  })
  await reachProveIt()
  await submitCode()
  await screen.findByTestId('recovery-codes')
}

async function saveTheCodes() {
  await fireEvent.click(screen.getByRole('button', { name: /i have saved these/i }))
  await flush()
}


const dialog = () => screen.queryByRole('dialog', { name: /authenticator app/i })

describe('the session re-read after a confirmed finish fails (#1547 A1-R1)', () => {
  async function finishWithRereadFailing(failure: unknown) {
    let confirms = 0
    await reachHeldCodes({
      [CONFIRM_URL]: () => {
        confirms++
        return ok({ confirmed: true, factor: 'totp' })
      },
    })
    vi.mocked(fetchAuthSession).mockReset()
    vi.mocked(fetchAuthSession).mockRejectedValue(failure)
    await saveTheCodes()
    return () => confirms
  }

  it('a server error on the re-read: stays signed in and the screen closes as on success', async () => {
    const confirms = await finishWithRereadFailing(new ApiError('the server is struggling', 503))
    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(authState.state).toBe('authenticated')
    expect(confirms()).toBe(1)
  })

  it('a dropped connection on the re-read: stays signed in and the screen closes as on success', async () => {
    const confirms = await finishWithRereadFailing(new TypeError('Failed to fetch'))
    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(authState.state).toBe('authenticated')
    expect(confirms()).toBe(1)
  })

  // Pair: a real 401 still signs them out.
  it('a real 401 on the re-read still signs them out', async () => {
    await finishWithRereadFailing(new ApiError('sign in first', 401))
    await vi.waitFor(() => expect(authState.state).toBe('unauthenticated'))
  })
})

describe('the first confirm was carried out but its answer was lost (#1547 A1-R2)', () => {
  const CONFLICT = () => problem(409, 'conflict', 'no second factor is waiting to be confirmed')

  it('reads the session again, and says the app is set up (not "start again") when it is on', async () => {
    await reachHeldCodes({ [CONFIRM_URL]: CONFLICT })
    vi.mocked(fetchAuthSession).mockReset()
    vi.mocked(fetchAuthSession).mockResolvedValue({ ...SESSION, hasTOTP: true })
    await saveTheCodes()
    await vi.waitFor(() => expect(fetchAuthSession).toHaveBeenCalled())
    await vi.waitFor(() => expect(document.body.textContent).toMatch(/already set up/i))
    expect(document.body.textContent).not.toMatch(/start again/i)
    expect(authState.state).toBe('authenticated')
  })

  it('keeps the "start again" text when the session says the app is not on', async () => {
    await reachHeldCodes({ [CONFIRM_URL]: CONFLICT })
    vi.mocked(fetchAuthSession).mockReset()
    vi.mocked(fetchAuthSession).mockResolvedValue({ ...SESSION, hasTOTP: false })
    await saveTheCodes()
    await vi.waitFor(() => expect(fetchAuthSession).toHaveBeenCalled())
    await vi.waitFor(() => expect(screen.getAllByText(/start again/i).length).toBeGreaterThan(0))
    expect(document.body.textContent).not.toMatch(/already set up/i)
  })
})

// #1547 A5-S1: these codes are shown once; the leave guard already makes
// them a busy source for the freshness reload. This says so.
describe('the codes shown once are already a busy source for a server upgrade (#1547 A5-S1)', () => {
  it('shows the banner and does not reload while they are on screen', async () => {
    await reachHeldCodes({
      '/api/healthz': () =>
        ok({ status: 'ok', time: '2026-09-30T00:00:00Z', uptime: '1h', uptimeSeconds: 3600, version: 'v0.6.1', geoip: false, geoSource: null }),
    })
    ;(freshnessState as unknown as { banner: boolean }).banner = false
    ;(freshnessState as unknown as { inflight: unknown }).inflight = null
    sessionStorage.clear()
    await freshnessState.checkNow()
    expect(freshnessState.banner).toBe(true)
    expect(pageReload.now).not.toHaveBeenCalled()
  })
})
