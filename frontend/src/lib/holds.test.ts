// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445, #1446: the words for a lockout, a disabled sign-in and a held
// sign-in. Times are built from local clock parts, so the clock strings
// hold in any time zone.
import { describe, expect, it } from 'vitest'
import { browserName, heldLine, lockLine } from './holds'
import type { UserSummary } from './types'

const at = (day: number, h: number, m: number, month = 8) => new Date(2026, month, day, h, m).toISOString()
const NOW = new Date(2026, 8, 24, 14, 37).getTime()

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'

// No browser or system name can be spelled from these characters.
const NOISE = Array.from({ length: 500 }, (_, i) => 'qzxj7/;.(_'[(i * i * 7 + i * 3) % 10]).join('')

function user(over: Partial<UserSummary> = {}): UserSummary {
  return { id: 'u2', username: 'anna', role: 'user', createdAt: at(1, 9, 0), hasLocalPassword: true, sso: false, ...over }
}

const held = (over: Partial<NonNullable<UserSummary['heldSignIn']>> = {}) => ({
  at: at(24, 14, 31),
  outcome: 'refused',
  userAgent: IPHONE_SAFARI,
  country: 'PT',
  ...over,
})

describe('browserName', () => {
  it.each([
    ['Safari on iPhone', IPHONE_SAFARI],
    ['Safari on iPad', 'Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.7 Mobile/15E148 Safari/604.1'],
    ['Safari on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'],
    ['Firefox on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'],
    ['Firefox on Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'],
    ['Firefox on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15'],
    ['Chrome on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1'],
    ['Edge on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/138.0 Mobile/15E148 Safari/605.1.15'],
    ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36'],
    ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Mobile Safari/537.36'],
    ['Chrome on ChromeOS', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36'],
    ['Edge on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36 Edg/138.0'],
    ['Opera on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0 Safari/537.36 OPR/121.0'],
  ])('reads %s', (want, userAgent) => {
    expect(browserName(userAgent)).toBe(want)
  })

  it('names the one part it knows', () => {
    expect(browserName('Firefox/140.0')).toBe('Firefox')
    expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows')
  })

  it.each([
    ['nothing sent', undefined],
    ['an empty string', ''],
    ['markup', '<img src=x>'],
    ['500 characters of noise', NOISE],
    ['a tool', 'curl/8.14.1'],
  ])('says nothing for %s', (_, userAgent) => {
    expect(browserName(userAgent)).toBe('')
  })

  it('gives only names from the list when markup comes with a real browser', () => {
    expect(browserName('<img src=x> (Windows NT 10.0) Firefox/140.0 <b>hello</b>')).toBe('Firefox on Windows')
  })
})

describe('lockLine', () => {
  it('says when a lockout ends', () => {
    expect(lockLine(user({ lockedUntil: at(24, 14, 46) }), NOW)).toEqual({
      text: 'locked until 14:46 — too many failed sign-ins',
      dim: 'lifts itself at 14:46',
    })
  })

  it('says when a disabled sign-in comes back, with the day in front', () => {
    expect(lockLine(user({ disabledUntil: at(25, 9, 12) }), NOW)).toEqual({
      text: 'disabled until tomorrow 09:12 — 50 failed sign-ins in a row',
      dim: 'lifts itself then',
    })
  })

  it('gives the disabled line when both hold', () => {
    const line = lockLine(user({ lockedUntil: at(24, 14, 46), disabledUntil: at(25, 9, 12) }), NOW)
    expect(line?.text).toBe('disabled until tomorrow 09:12 — 50 failed sign-ins in a row')
  })

  it('falls back to the lockout once the disabled time has passed', () => {
    const line = lockLine(user({ lockedUntil: at(24, 14, 46), disabledUntil: at(24, 14, 30) }), NOW)
    expect(line?.text).toBe('locked until 14:46 — too many failed sign-ins')
  })

  it('is nothing once the time is reached, or when there is no lockout', () => {
    const anna = user({ lockedUntil: at(24, 14, 46) })
    expect(lockLine(anna, new Date(2026, 8, 24, 14, 45).getTime())).not.toBeNull()
    expect(lockLine(anna, new Date(2026, 8, 24, 14, 46).getTime())).toBeNull()
    expect(lockLine(user(), NOW)).toBeNull()
  })
})

describe('heldLine', () => {
  const PASSWORD_END = 'everything entered was right, then it stopped here'

  it.each([
    ['browser and country', held(), `held 14:31 — Safari on iPhone, from Portugal; ${PASSWORD_END}`],
    ['no country', held({ country: undefined }), `held 14:31 — Safari on iPhone; ${PASSWORD_END}`],
    ['no readable browser', held({ userAgent: 'curl/8.14.1' }), `held 14:31 — from Portugal; ${PASSWORD_END}`],
    ['neither', held({ userAgent: undefined, country: undefined }), `held 14:31 — ${PASSWORD_END}`],
    ['markup for a browser', held({ userAgent: '<img src=x>' }), `held 14:31 — from Portugal; ${PASSWORD_END}`],
    ['noise for a browser', held({ userAgent: NOISE, country: undefined }), `held 14:31 — ${PASSWORD_END}`],
    ['a country code nobody has', held({ country: 'QQ' }), `held 14:31 — Safari on iPhone, from QQ; ${PASSWORD_END}`],
  ])('with %s', (_, heldSignIn, text) => {
    expect(heldLine(user({ heldSignIn }), NOW)).toEqual({ text, dim: '' })
  })

  it('speaks of the SSO sign-in for an account with no password here', () => {
    const line = heldLine(user({ sso: true, hasLocalPassword: false, heldSignIn: held() }), NOW)
    expect(line?.text).toBe('held 14:31 — Safari on iPhone, from Portugal; the SSO sign-in went through, then stopped here')
  })

  it('does not for an account with both', () => {
    const line = heldLine(user({ sso: true, hasLocalPassword: true, heldSignIn: held() }), NOW)
    expect(line?.text).toBe(`held 14:31 — Safari on iPhone, from Portugal; ${PASSWORD_END}`)
  })

  it('puts the day in front when it was not today', () => {
    expect(heldLine(user({ heldSignIn: held({ at: at(23, 14, 31) }) }), NOW)?.text).toMatch(/^held yesterday 14:31 — Safari/)
    // The day and month follow the reader's locale.
    expect(heldLine(user({ heldSignIn: held({ at: at(2, 14, 31) }) }), NOW)?.text).toMatch(/^held (2 Sept?|Sept? 2) 14:31 — Safari/)
  })

  it('goes by the calendar day, not by 24 hours', () => {
    const earlyMorning = new Date(2026, 8, 24, 1, 5).getTime()
    expect(heldLine(user({ heldSignIn: held({ at: at(23, 23, 50) }) }), earlyMorning)?.text).toMatch(/^held yesterday 23:50 — /)
  })

  it('is nothing without a held sign-in', () => {
    expect(heldLine(user(), NOW)).toBeNull()
  })
})
