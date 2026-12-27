// SPDX-License-Identifier: AGPL-3.0-only
//
// #1547 A5-S1: while a secret that is shown only once is on screen and not
// yet dismissed, a new server version shows the banner and never reloads
// the page by itself (the secret would be gone before it was copied). Once
// it is dismissed the automatic reload works as before.
//
// Where each one-time secret is held:
//   - API and router tokens: tokensState.justCreated (lib/tokens.svelte.ts),
//     shown by EngineRoom's tokens group.
//   - Account reset code: EngineRoom's local `issuedReset`, drawn by
//     ResetCodeOverlay.
//   - Drop-list pull key (and its filled-in scheduler line): Droplist's
//     local `justMinted`.
//   - Recovery codes: RecoveryCodesOverlay / AuthenticatorOverlay /
//     PasskeysOverlay / AuthEnrolFactor, already covered by leaveGuard
//     (tests that say so are here and in the two overlay finish files).
//   - The wizard's enrolment token: wizardState.enrolment, only inside the
//     wizard, so already covered by wizardState.open.
// The component-held ones are driven through the component, so the test
// does not care how the builder makes busy() see them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    mintDroplistKey: vi.fn(),
    fetchSetupCommands: vi.fn(() => new Promise(() => {})),
    fetchBlocklistBuilder: vi.fn(() => new Promise(() => {})),
    fetchBlocklistCommands: vi.fn(() => new Promise(() => {})),
    regenerateRecoveryCodes: vi.fn(),
  }
})

vi.mock('./clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }))

import { mintDroplistKey, regenerateRecoveryCodes } from './api'
import * as authModule from './auth.svelte'
import { authState } from './auth.svelte'
import { freshnessState } from './freshness.svelte'
import { leaveGuard } from './leaveGuard.svelte'
import { tokensState } from './tokens.svelte'
import { wizardState } from './wizard.svelte'
import Droplist from '../components/Droplist.svelte'
import RecoveryCodesOverlay from '../components/RecoveryCodesOverlay.svelte'
import ResetCodeOverlay from '../components/ResetCodeOverlay.svelte'
import type { ApiToken, DroplistResponse } from './types'

function serveHealthz(version: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        status: 'ok',
        time: '2026-09-30T00:00:00Z',
        uptime: '1h',
        uptimeSeconds: 3600,
        version,
        geoip: false,
        geoSource: null,
      }),
    }),
  )
}

beforeEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.spyOn(authModule.pageReload, 'now').mockImplementation(() => {})
  sessionStorage.clear()
  ;(freshnessState as unknown as { banner: boolean }).banner = false
  ;(freshnessState as unknown as { erroredCheckSpent: boolean }).erroredCheckSpent = false
  ;(freshnessState as unknown as { inflight: unknown }).inflight = null
  freshnessState.setRegistration(undefined)
  authState.state = 'authenticated'
  tokensState.reset()
  serveHealthz('v0.6.1')
})

afterEach(() => {
  vi.unstubAllGlobals()
  tokensState.reset()
  wizardState.reset()
})

async function newVersionArrives() {
  await freshnessState.checkNow()
}

function expectHeldBack() {
  expect(freshnessState.banner).toBe(true)
  expect(authModule.pageReload.now).not.toHaveBeenCalled()
}

function expectReloaded() {
  expect(authModule.pageReload.now).toHaveBeenCalledTimes(1)
}

describe('an API or router token shown once (tokensState.justCreated)', () => {
  const minted: ApiToken = {
    id: 't1',
    name: 'grafana',
    kind: 'api',
    value: 'mv_example_not_a_real_token',
    createdAt: '2026-09-30T00:00:00Z',
  } as ApiToken

  it('shows the banner and does not reload while it is on screen', async () => {
    tokensState.justCreated = minted
    await newVersionArrives()
    expectHeldBack()
  })

  it('reloads as before once it is dismissed', async () => {
    tokensState.justCreated = minted
    tokensState.clearJustCreated()
    await newVersionArrives()
    expectReloaded()
  })
})

describe('an account reset code shown once (ResetCodeOverlay)', () => {
  const reset = { username: 'bilbo', code: 'ABCD-EFGH-JKLM-NPQR', expiresAt: '2026-09-19T00:00:00Z' }

  it('shows the banner and does not reload while the code is on screen', async () => {
    render(ResetCodeOverlay, { props: { reset, onclose: () => {} } })
    await newVersionArrives()
    expectHeldBack()
  })

  it('reloads as before once it is dismissed with Done', async () => {
    const { unmount } = render(ResetCodeOverlay, { props: { reset, onclose: () => unmount() } })
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await newVersionArrives()
    expectReloaded()
  })
})

describe('a drop-list key shown once (Droplist)', () => {
  const resp: DroplistResponse = {
    listName: 'mikroview-drops',
    entries: [],
    key: { present: false },
    ownRangesKnown: true,
    setup: { scheduler: '', rule: '', disableRule: '', emptyList: '' },
  } as DroplistResponse

  async function mint() {
    vi.mocked(mintDroplistKey).mockResolvedValue({
      key: 'the-fresh-key',
      createdAt: '2026-09-14T00:00:00Z',
      scheduler: '/system scheduler add name=mikroview-drop-pull ... the-fresh-key ...',
    })
    render(Droplist, { props: { resp, onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    const field = screen.getByLabelText('Your password') as HTMLInputElement
    await fireEvent.input(field, { target: { value: 'correct horse' } })
    await fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(screen.getByText('the-fresh-key')).toBeTruthy())
  }

  it('shows the banner and does not reload while the key is on screen', async () => {
    await mint()
    await newVersionArrives()
    expectHeldBack()
  })

  it('reloads as before once it is dismissed with done', async () => {
    await mint()
    await fireEvent.click(screen.getByRole('button', { name: 'done' }))
    await newVersionArrives()
    expectReloaded()
  })
})

// Already covered by an existing busy source (leaveGuard): these say so.
describe('recovery codes shown once (RecoveryCodesOverlay)', () => {
  it('are already a busy source: banner, no reload, while they are on screen', async () => {
    vi.mocked(regenerateRecoveryCodes).mockResolvedValue(Array.from({ length: 10 }, (_, i) => `code-${i}`))
    render(RecoveryCodesOverlay, { open: true })
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: /regenerate codes/i }))
    await screen.findByTestId('recovery-codes')
    expect(leaveGuard.held).toBe(true)
    await newVersionArrives()
    expectHeldBack()
  })
})

describe("the wizard's enrolment token (wizardState.enrolment)", () => {
  it('is already covered: it is only shown inside the wizard, which is a busy source', async () => {
    wizardState.open = true
    wizardState.enrolment = { token: 'mv_example_enrolment', expiresAt: '2026-09-30T01:00:00Z' } as never
    await newVersionArrives()
    expectHeldBack()
  })
})
