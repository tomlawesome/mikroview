// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import { render } from '@testing-library/svelte'

// While the way in rides from the forced authenticator setup screen
// (#1573), that screen gives way the same as the sign-in screen does:
// the door gets `in`, the wordmark is `gone`, and the stack is lifted by
// the journey's slideY.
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

vi.mock('../lib/qrcode', () => ({
  qrCode: () => {},
}))

import { fetchMyPreferences, saveMyPreferences } from '../lib/api'
import { authState, pageReload } from '../lib/auth.svelte'
import { preferencesState } from '../lib/preferences.svelte'
import { wizardJourney } from '../lib/wizardJourney.svelte'
import AuthEnrolFactor from './AuthEnrolFactor.svelte'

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
})

afterEach(() => {
  wizardJourney.end()
  wizardJourney.phase = 'idle'
  wizardJourney.slideY = 0
  flushSync()
})

function mount() {
  const { container } = render(AuthEnrolFactor)
  const door = container.querySelector('main.door') as HTMLElement
  const stack = container.querySelector('.stack') as HTMLElement
  const wm = container.querySelector('.stack > .wm') as HTMLElement
  return { door, stack, wm }
}

describe('AuthEnrolFactor gives way while the way in rides (#1573)', () => {
  it('phase "in": the door has class in', () => {
    const { door } = mount()
    wizardJourney.phase = 'in'
    flushSync()
    expect(door.classList.contains('in')).toBe(true)
  })

  it('phase "in": the wordmark is gone', () => {
    const { wm } = mount()
    wizardJourney.phase = 'in'
    flushSync()
    expect(wm.classList.contains('gone')).toBe(true)
  })

  it('phase "in": the stack is translated up by slideY', () => {
    const { stack } = mount()
    wizardJourney.slideY = 120
    wizardJourney.phase = 'in'
    flushSync()
    expect(stack.style.transform).toBe('translateY(-120px)')
  })

  it('phase "idle": no in, no gone, no transform', () => {
    const { door, stack, wm } = mount()
    flushSync()
    expect(door.classList.contains('in')).toBe(false)
    expect(wm.classList.contains('gone')).toBe(false)
    expect(stack.style.transform).toBe('')
  })

  it('back to idle after the ride: all three are cleared again', () => {
    const { door, stack, wm } = mount()
    wizardJourney.slideY = 120
    wizardJourney.phase = 'in'
    flushSync()
    wizardJourney.phase = 'idle'
    wizardJourney.slideY = 0
    flushSync()
    expect(door.classList.contains('in')).toBe(false)
    expect(wm.classList.contains('gone')).toBe(false)
    expect(stack.style.transform).toBe('')
  })
})
