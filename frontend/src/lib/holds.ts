// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445, #1446: the words the people section has for an account that
// cannot sign in -- locked out, disabled, or a sign-in held because
// MikroView does not recognise the browser or country. Pure; EngineRoom
// draws them.
import { formatDayMonth, formatHM } from './format'
import { countryName } from './geo'
import type { UserSummary } from './types'

// First match wins, so the order matters: Edge and Opera also say Chrome,
// and every one of them but Firefox also says Safari.
const BROWSERS: [RegExp, string][] = [
  [/\b(Edg|EdgA|EdgiOS)\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
]
const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
]

// A name from the lists above and nothing else: the string is whatever
// the person at the door chose to send, so no part of it is ever shown.
export function browserName(userAgent?: string): string {
  const find = (list: [RegExp, string][]) => list.find(([re]) => re.test(userAgent ?? ''))?.[1]
  return [find(BROWSERS), find(SYSTEMS)].filter(Boolean).join(' on ')
}

// An absent or unreadable time is never after now.
export function isAfter(iso: string | undefined, nowMs: number): boolean {
  return !!iso && new Date(iso).getTime() > nowMs
}

// The clock time, with the day in front unless it is today.
function when(iso: string, nowMs: number): string {
  const at = new Date(iso)
  const now = new Date(nowMs)
  const dayFromNow = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toDateString()
  const day = at.toDateString()
  const time = formatHM(iso)
  if (day === dayFromNow(0)) return time
  if (day === dayFromNow(1)) return `tomorrow ${time}`
  if (day === dayFromNow(-1)) return `yesterday ${time}`
  return `${formatDayMonth(iso)} ${time}`
}

export type Lock = 'disabled' | 'locked' | null

// A disabled sign-in outlasts a lockout, so it is the one worth saying.
export function lockOf(user: UserSummary, nowMs: number): Lock {
  if (isAfter(user.disabledUntil, nowMs)) return 'disabled'
  return isAfter(user.lockedUntil, nowMs) ? 'locked' : null
}

// A line in three parts, so that the time can be set apart on the page;
// `dim` is the quieter tail.
export interface HoldParts {
  before: string
  time: string
  after: string
  dim: string
}

export function lockParts(user: UserSummary, nowMs: number): HoldParts | null {
  const lock = lockOf(user, nowMs)
  if (lock === 'disabled') {
    // 50 is gauntlet's MaxConsecutiveLoginFailures, pinned by
    // internal/api/failed_signin_limit_test.go.
    return {
      before: 'disabled until ',
      time: when(user.disabledUntil!, nowMs),
      after: ' — 50 failed sign-ins in a row',
      dim: 'lifts itself then',
    }
  }
  if (lock === 'locked') {
    return {
      before: 'locked until ',
      time: when(user.lockedUntil!, nowMs),
      after: ' — too many failed sign-ins',
      dim: `lifts itself at ${formatHM(user.lockedUntil)}`,
    }
  }
  return null
}

export function heldParts(user: UserSummary, nowMs: number): HoldParts | null {
  const held = user.heldSignIn
  if (!held) return null
  const from = held.country ? `from ${countryName(held.country)}` : ''
  const who = [browserName(held.userAgent), from].filter(Boolean).join(', ')
  const end =
    user.sso && !user.hasLocalPassword
      ? 'the SSO sign-in went through, then stopped here'
      : 'everything entered was right, then it stopped here'
  return { before: 'held ', time: when(held.at, nowMs), after: ` — ${who ? `${who}; ` : ''}${end}`, dim: '' }
}

export interface HoldLine {
  text: string
  dim: string
}

const asLine = (p: HoldParts | null): HoldLine | null => p && { text: p.before + p.time + p.after, dim: p.dim }

export const lockLine = (user: UserSummary, nowMs: number) => asLine(lockParts(user, nowMs))
export const heldLine = (user: UserSummary, nowMs: number) => asLine(heldParts(user, nowMs))

const list = (things: string[]) =>
  things.length < 2 ? things.join('') : `${things.slice(0, -1).join(', ')} and ${things[things.length - 1]}`

// What the row says the account signs in with, for the line after an
// unlock: "password, authenticator app and passkey".
export function signsInWith(user: UserSummary): string {
  const passkeys = user.passkeyCount ?? 0
  return list([
    ...(user.hasLocalPassword ? ['password'] : []),
    ...(user.hasTOTP ? ['authenticator app'] : []),
    ...(passkeys > 0 ? [passkeys > 1 ? 'passkeys' : 'passkey'] : []),
  ])
}
