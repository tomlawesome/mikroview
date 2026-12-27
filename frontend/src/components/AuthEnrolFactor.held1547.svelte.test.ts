// SPDX-License-Identifier: AGPL-3.0-only
//
// #1547 A5-S1: the forced-enrolment door's ten recovery codes, shown once,
// are already a busy source for the freshness reload (the leave guard), so
// a new server version shows the banner and does not reload while they
// are on screen. This says so; the other one-time secrets are in
// lib/freshness.secrets1547.svelte.test.ts.


import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'

// #1573: logout() now plays the sign-out exit and waits for it before
// it reloads. The exit itself is tested in lib/signOutFx.test.ts; here it
// is finished at once, so logout() runs straight through as before.
vi.mock('../lib/signOutFx', () => ({ playSignOut: () => ({ done: Promise.resolve(), cancel: () => {} }), EXIT_MS: 4000 }))

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    register: vi.fn(),
    setNewPasswordAfterReset: vi.fn(),
    signOutEverywhere: vi.fn(),
    submitLoginFactor: vi.fn(),
    enrolTOTP: vi.fn(),
    fetchPersistence: vi.fn(),
    fetchMyPreferences: vi.fn(),
    saveMyPreferences: vi.fn(),
  }
})

vi.mock('../lib/passkeys.svelte', () => ({
  registerPasskey: vi.fn(),
  loginWithPasskey: vi.fn(),
  passkeysSupported: vi.fn(() => true),
}))


import { enrolTOTP, fetchAuthSession, fetchMyPreferences, logout, saveMyPreferences } from '../lib/api'
import { passkeysSupported, registerPasskey } from '../lib/passkeys.svelte'
import { authState, pageReload } from '../lib/auth.svelte'
import { freshnessState } from '../lib/freshness.svelte'
import { leaveGuard } from '../lib/leaveGuard.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'
import { stubNetwork } from '../lib/testing/fixtures'

const ERRORS_MD = 'https://github.com/tomlawesome/gauntlet/blob/main/docs/api/errors.md'
const CONFIRM_URL = '/api/auth/recovery-codes/confirm'
const TOTP_CONFIRM_URL = '/api/auth/totp/confirm'

const TEN_CODES = [
  'p2xk-9qfw',
  'j6nm-4rvt',
  'w8cd-1lsz',
  'm3hg-7ypb',
  'q9vr-5kdn',
  't4bj-8wmf',
  'x1sl-6czh',
  'd7pn-3qgy',
  'f5wt-2jrk',
  'b8mz-9xvc',
]

const PASSKEY = {
  id: 'cred-1',
  name: 'this laptop',
  createdAt: '2026-10-10T10:00:00Z',
  transports: [],
  stale: false,
  rpId: 'view.brandt.example',
}

const OPEN_SESSION = {
  setupRequired: false,
  authenticated: true,
  username: 'meredith',
  role: 'admin' as const,
  mustEnrolSecondFactor: false,
  mustEnrolPasskey: false,
  ssoAvailable: false,
}

const SIGNED_OUT_SESSION = { setupRequired: false, authenticated: false, ssoAvailable: false }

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
  vi.resetAllMocks()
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
  vi.mocked(logout).mockResolvedValue(null)
  vi.mocked(enrolTOTP).mockResolvedValue({
    uri: 'otpauth://totp/MikroView:meredith?secret=GQ4TMNZVG5UWK2LNMFRGYZLBOR2WCZ3F&issuer=MikroView',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function enterTotpStage() {
  await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
  await screen.findByLabelText('Code from the app')
}

async function submitCode() {
  await fireEvent.input(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
  await fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
}

// Reaches the held codes screen through the authenticator app: the app's code
// is accepted and the server says the factor is on hold.
async function reachHeldCodesViaApp(routes: Record<string, () => Response | Promise<Response>>) {
  stubNetwork({
    [TOTP_CONFIRM_URL]: () => ok({ enabled: false, recoveryCodes: TEN_CODES, pendingConfirmation: true }),
    ...routes,
  })
  render(AuthEnrolFactor)
  await enterTotpStage()
  await submitCode()
  await screen.findByTestId('recovery-codes')
}

describe('the forced-enrolment recovery codes shown once (#1547 A5-S1)', () => {
  it('are already a busy source: banner, no reload, while they are on screen', async () => {
    await reachHeldCodesViaApp({
      '/api/healthz': () =>
        ok({ status: 'ok', time: '2026-09-30T00:00:00Z', uptime: '1h', uptimeSeconds: 3600, version: 'v0.6.1', geoip: false, geoSource: null }),
    })
    expect(leaveGuard.held).toBe(true)
    ;(freshnessState as unknown as { banner: boolean }).banner = false
    ;(freshnessState as unknown as { inflight: unknown }).inflight = null
    sessionStorage.clear()
    await freshnessState.checkNow()
    expect(freshnessState.banner).toBe(true)
    expect(pageReload.now).not.toHaveBeenCalled()
  })
})
