// SPDX-License-Identifier: AGPL-3.0-only
//
// #1476: AuthEnrolFactor draws the enrolment QR from gauntlet's `qr`
// field (rows of '0'/'1'), not from the qrcode library. Written from the
// specification alone. The rendering contract is in qrFromGauntlet.testsupport.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>()
  return {
    ...actual,
    fetchAuthSession: vi.fn(),
    confirmTOTP: vi.fn(),
    confirmRecoveryCodes: vi.fn(),
    enrolTOTP: vi.fn(),
    fetchMyPreferences: vi.fn(),
    saveMyPreferences: vi.fn(),
  }
})
vi.mock('../lib/passkeys.svelte', () => ({
  registerPasskey: vi.fn(),
  loginWithPasskey: vi.fn(),
  passkeysSupported: vi.fn(() => true),
}))

import { enrolTOTP } from '../lib/api'
import type { TotpEnrollment } from '../lib/types'
import { authState, pageReload } from '../lib/auth.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'
import { MALFORMED, SECRET, URI, drawnSvg, expectedDark, matrix, readDark } from './qrFromGauntlet.testsupport'

beforeEach(() => {
  cleanup()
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
})

async function enrolWith(qr: unknown) {
  vi.mocked(enrolTOTP).mockResolvedValue({ uri: URI, secret: SECRET, qr } as unknown as TotpEnrollment)
  const view = render(AuthEnrolFactor)
  await fireEvent.click(screen.getByRole('button', { name: /authenticator app/i }))
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
  await fireEvent.click(screen.getByRole('button', { name: /^continue$/i }))
  await screen.findByLabelText('Code from the app')
  return view
}

describe('the enrolment door draws the code from the qr field (#1476)', () => {
  it('draws every module as given, module for module', async () => {
    const rows = matrix()
    const { container } = await enrolWith(rows)
    const svg = drawnSvg(container)
    expect(svg).not.toBeNull()
    const { size, dark } = readDark(svg!)
    expect(size).toBe(rows.length)
    expect(dark).toEqual(expectedDark(rows))
  })

  it('keeps a quiet zone of at least four modules', async () => {
    const rows = matrix()
    const { container } = await enrolWith(rows)
    const svg = drawnSvg(container)!
    const [, , w, h] = svg.getAttribute('viewBox')!.split(/\s+/).map(Number)
    expect(w).toBe(rows.length + 8)
    expect(h).toBe(rows.length + 8)
    const { dark } = readDark(svg)
    for (const key of dark) {
      const [y, x] = key.split(',').map(Number)
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(4)
      expect(Math.max(x, y)).toBeLessThanOrEqual(w - 5)
    }
  })

  it('draws no canvas and still shows the secret as text', async () => {
    const { container } = await enrolWith(matrix())
    expect(container.querySelector('canvas')).toBeNull()
    expect(screen.getByTestId('totp-secret').textContent).toContain(SECRET)
    expect(screen.queryByTestId('qr-note')).toBeNull()
  })

  it('draws a larger valid code too (33 a side)', async () => {
    const rows = matrix(33)
    const { container } = await enrolWith(rows)
    const { size, dark } = readDark(drawnSvg(container)!)
    expect(size).toBe(33)
    expect(dark).toEqual(expectedDark(rows))
  })
})

describe('a missing or malformed qr falls back to the secret (#1476)', () => {
  it.each(MALFORMED)('%s: no code, secret shown, with a note', async (_name, qr) => {
    const { container } = await enrolWith(qr)
    expect(drawnSvg(container)).toBeNull()
    expect(container.querySelector('canvas')).toBeNull()
    expect(screen.getByTestId('totp-secret').textContent).toContain(SECRET)
    expect((screen.getByTestId('qr-note').textContent ?? '').trim().length).toBeGreaterThan(0)
  })
})
