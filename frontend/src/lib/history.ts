// SPDX-License-Identifier: AGPL-3.0-only
//
// The on-disk history's switch (#910, round 42's `#set` disk group,
// docs/design/concepts/round-42/disk.html). The memory group reads as a
// bar for what is held and a track for what is allowed; the disk group
// is the same two things one storey down, and every change that would
// delete something is a proposal until a link that names the deletion
// is taken. Turning off deletes nothing (#1354): the files stay until an
// admin deletes them, behind a second click and their password.
//
// The arithmetic and the sentences live here rather than in
// DiskControl.svelte so the wording can be asserted without standing up
// a browser -- memory.ts's own reasoning. Bytes throughout; days are
// whole days.

import type { HistoryHeld, HistorySettings, PersistenceInfo } from './types'
import { TRACK_X0, TRACK_X1, formatHours, formatSize } from './memory'

// The doubling scale runs from the served minDays at the track's left
// end to the served maxDays at its right (#1512): the server owns both
// bounds (internal/retention) and this file keeps no copy of either,
// so every helper below is passed them.
const TRACK_W = TRACK_X1 - TRACK_X0
const MIB = 1024 * 1024

/**
 * dayX places a day figure along the track: round 42's doubling scale
 * from the served minimum to the served maximum, x = 8 + 500 *
 * log2(v / min) / log2(max / min) (build.py's tx, which has min = 1). A
 * figure outside the range -- one already in force from before a bound
 * moved -- is drawn at the nearer end, not off it.
 */
export function dayX(days: number, minDays: number, maxDays: number): number {
  const d = clampDays(days, minDays, maxDays)
  const span = Math.log2(maxDays / minDays)
  if (!(span > 0)) return TRACK_X0
  return TRACK_X0 + (TRACK_W * Math.log2(d / minDays)) / span
}

/** daysAtX is the inverse: the whole day a track position proposes. */
export function daysAtX(x: number, minDays: number, maxDays: number): number {
  const fraction = Math.min(1, Math.max(0, (x - TRACK_X0) / TRACK_W))
  return clampDays(Math.round(minDays * Math.pow(maxDays / minDays, fraction)), minDays, maxDays)
}

function clampDays(days: number, minDays: number, maxDays: number): number {
  if (!Number.isFinite(days)) return minDays
  return Math.min(maxDays, Math.max(minDays, Math.round(days)))
}

/** stepDays is one arrow key: one day, so every figure is reachable. */
export function stepDays(days: number, direction: 1 | -1, minDays: number, maxDays: number): number {
  return clampDays(days + direction, minDays, maxDays)
}

/** pageStepDays is one Page Up or Page Down: a doubling on a doubling scale. */
export function pageStepDays(days: number, direction: 1 | -1, minDays: number, maxDays: number): number {
  return clampDays(direction > 0 ? days * 2 : days / 2, minDays, maxDays)
}

/** The marks under the rail: every doubling from 2 d to 256 d, as drawn. */
export const DAY_TICKS = [2, 4, 8, 16, 32, 64, 128, 256]

/**
 * capDays is where a byte cap runs out at today's rate -- the dashed
 * mark on the track -- or null when there is no rate to reckon from.
 * Cut down rather than rounded: 1 GiB at 30 MiB a day is ~34 days, not
 * 35, because the 35th would not fit.
 */
export function capDays(maxBytes: number, bytesPerDay: number): number | null {
  if (!(bytesPerDay > 0) || !(maxBytes > 0)) return null
  return Math.max(1, Math.floor(maxBytes / bytesPerDay))
}

/** bytesForDays is what a number of days needs at today's rate. */
function bytesForDays(days: number, bytesPerDay: number): number {
  return Math.max(0, days) * Math.max(0, bytesPerDay)
}

/** mibOf is a byte cap as the whole MiB the inline field edits. */
export function mibOf(bytes: number): number {
  return Math.max(1, Math.round(bytes / MIB))
}

/** bytesOfMib is the inline field's figure back in bytes, or null when it is not a number of MiB. */
export function bytesOfMib(text: string): number | null {
  const n = Number(text.trim())
  if (!Number.isFinite(n) || n < 1 || n % 1 !== 0) return null
  return n * MIB
}

// --- dates -----------------------------------------------------------------
//
// The server names days as YYYY-MM-DD, the date of the file. They are
// handled as calendar days rather than instants so a day never shifts
// with the reader's timezone: "7 Aug" on disk is 7 Aug wherever it is
// read from.

function parseDay(ymd: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return null
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
}

/** addDays moves a YYYY-MM-DD by whole days; an unparseable day is returned as is. */
export function addDays(ymd: string, n: number): string {
  const p = parseDay(ymd)
  if (!p) return ymd
  const t = Date.UTC(p.y, p.m - 1, p.d + n)
  return new Date(t).toISOString().slice(0, 10)
}

/**
 * dayLabel writes a day the way round 42 writes it, "7 Aug": a bare day
 * and short month in the reader's locale, format.ts's formatDayMonth
 * convention. `locale` is for tests; the app passes nothing.
 */
export function dayLabel(ymd: string, locale?: string): string {
  const p = parseDay(ymd)
  if (!p) return ymd
  return new Date(p.y, p.m - 1, p.d).toLocaleDateString(locale, { day: 'numeric', month: 'short' })
}

function nDays(n: number): string {
  return n === 1 ? '1 day' : `${n} days`
}

/**
 * overCapNote is the card's note for a days figure above the served
 * maximum, or null when there is none (#1512, owner 2026-11-27): "1000
 * days are set — more than the 365 this slider reaches, so it sits at
 * its end. …". A figure already in force is honoured, never clamped, so
 * the note says what keeps it and what would replace it.
 */
export function overCapNote(days: number, maxDays: number): string | null {
  if (!(days > maxDays)) return null
  return (
    `${nDays(days)} are set — more than the ${maxDays} this slider reaches, so it sits at its end. ` +
    `Changing the cap or turning history off and on keeps ${nDays(days)}; moving the slider sets a new figure of up to ${maxDays}.`
  )
}

// --- the row on the right ----------------------------------------------------

/**
 * heldRow is the "on disk" row: "27 days · since 7 Aug · 812 MiB —
 * filling", "— full" when the cap is what decides, and nothing after the
 * size when the days allowed are all on disk. Reads what is held, never
 * the proposal: dragging changes what is allowed, not what is there.
 */
export function heldRow(s: HistorySettings, locale?: string): string | null {
  if (!s.held) return null
  if (!s.enabled) return keptRow(s.held, locale)
  const parts = `${nDays(s.held.days)} · since ${dayLabel(s.held.oldest, locale)} · ${formatSize(s.held.bytes)}`
  return parts + heldSuffix(s)
}

/**
 * keptRow is the "on disk" row while history is off and files are still
 * there (#1354): "27 days · 7 Aug – 2 Sep · 812 MiB — kept on disk; turn
 * history on with the same key to use them". Both ends of the range,
 * because nothing is being added at the newest end any more.
 */
function keptRow(held: HistoryHeld, locale?: string): string {
  const range =
    held.oldest === held.newest
      ? dayLabel(held.oldest, locale)
      : `${dayLabel(held.oldest, locale)} – ${dayLabel(held.newest, locale)}`
  return `${nDays(held.days)} · ${range} · ${formatSize(held.bytes)} — kept on disk; turn history on with the same key to use them`
}

/** The delete action's three faces (#1354): at rest, armed, and asking for the password. */
export const DELETE_FILES_LABEL = 'Delete history files'

export function deleteArmedLabel(days: number): string {
  return `confirm — delete ${nDays(days)}`
}

export function deletePasswordLabel(days: number): string {
  return `Your password, to delete ${nDays(days)} of history`
}

function heldSuffix(s: HistorySettings): string {
  if (!s.held) return ''
  if (s.capped) return ' — full'
  if (s.held.days < s.days) return ' — filling'
  return ''
}

/** capMark is the dashed mark's own line: "~34 d — where 1 GiB runs out at today's rate". */
export function capMark(
  maxBytes: number,
  bytesPerDay: number,
  maxDays: number,
): { days: number; label: string } | null {
  const days = capDays(maxBytes, bytesPerDay)
  if (days === null || days > maxDays) return null
  return { days, label: `~${days} d — where ${formatSize(maxBytes)} runs out at today's rate` }
}

// --- proposals ---------------------------------------------------------------

/**
 * Round 42's states: the section classes disk.html switches on `#set`,
 * plus round 43's `dfail` -- the settings GET did not answer, so the
 * group is one row saying so rather than absent.
 */
export type DiskPhase = 'rest' | 'dshrink' | 'dgrow' | 'dcap' | 'dcapped' | 'dstopped' | 'dnokey' | 'dfail'

/** Which of those a proposal puts the group in. */
type ProposalKind = 'dshrink' | 'dgrow' | 'dcap'

export interface DiskProposal {
  kind: ProposalKind
  /** What would be sent: the whole switch, since one call carries all three. */
  enabled: boolean
  days: number
  maxBytes: number
  /** The consequence sentence, without the links after it. */
  sentence: string
  /** The link that takes it: "delete 13 days", or "apply" when nothing would go. */
  applyLabel: string
  /** The link that does not: "keep all 27", "keep 30 days", "keep 1 GiB". */
  keepLabel: string
  /**
   * How many held days the bar dims, oldest first, or null when nothing
   * on disk would go. Equal to held.days when all of it would.
   */
  cut: number | null
  /** The oldest day the proposal keeps, YYYY-MM-DD, or null when it keeps none. */
  newOldest: string | null
  /** The bar's own line beside the cut: "20 Aug — the oldest that 14 days would keep". */
  cutLabel: string | null
}

export interface ProposalOptions {
  locale?: string
}

/**
 * Where the oldest surviving day falls when `kept` of the held days
 * survive: the newest day and the kept-1 before it. An estimate by
 * calendar arithmetic, which is what "at today's rate" already admits.
 */
function survivors(held: HistoryHeld, kept: number, what: string, locale?: string) {
  const deletes = held.days - kept
  if (kept <= 0) {
    return { cut: held.days, newOldest: null, deletes, cutLabel: `all ${held.days} days would let go` }
  }
  const newOldest = addDays(held.newest, -(kept - 1))
  return {
    cut: deletes,
    newOldest,
    deletes,
    cutLabel: `${dayLabel(newOldest, locale)} — the oldest that ${what} would keep`,
  }
}

function letsGo(deletes: number, newOldest: string | null, locale?: string): string {
  if (newOldest === null) return `all ${nDays(deletes)} let go`
  return deletes === 1
    ? `the day before ${dayLabel(newOldest, locale)} lets go`
    : `the ${deletes} days before ${dayLabel(newOldest, locale)} let go`
}

/**
 * proposeDays is the track's sentence. Fewer days:
 *
 *   "14 days holds ~420 MiB at today's rate — the 13 days before 20 Aug
 *    let go — delete 13 days · keep all 27"
 *
 * More days:
 *
 *   "90 days would need ~2.7 GiB at today's rate; the 1 GiB cap would
 *    hold ~34 of them — apply · keep 30 days"
 *
 * Null when the figure is the one in effect. Without a rate the "at
 * today's rate" clauses are left off rather than invented.
 */
export function proposeDays(s: HistorySettings, proposed: number, opts: ProposalOptions = {}): DiskProposal | null {
  const days = clampDays(proposed, s.minDays, s.maxDays)
  if (days === s.days) return null
  const rate = s.bytesPerDay > 0
  const cap = formatSize(s.maxBytes)
  const base = { enabled: s.enabled, days, maxBytes: s.maxBytes }

  if (days > s.days) {
    let sentence: string
    if (rate) {
      const need = formatSize(bytesForDays(days, s.bytesPerDay))
      const fits = capDays(s.maxBytes, s.bytesPerDay) ?? days
      sentence =
        fits < days
          ? `${nDays(days)} would need ~${need} at today's rate; the ${cap} cap would hold ~${fits} of them`
          : `${nDays(days)} would need ~${need} at today's rate, within the ${cap} cap`
    } else {
      sentence = `${nDays(days)}, under the ${cap} cap; no rate yet to say how much of it that needs`
    }
    return {
      ...base,
      kind: 'dgrow',
      sentence,
      applyLabel: 'apply',
      keepLabel: `keep ${nDays(s.days)}`,
      cut: null,
      newOldest: null,
      cutLabel: null,
    }
  }

  const holds = rate
    ? `${nDays(days)} holds ~${formatSize(bytesForDays(days, s.bytesPerDay))} at today's rate`
    : nDays(days)
  if (!s.held || days >= s.held.days) {
    return {
      ...base,
      kind: 'dshrink',
      sentence: `${holds} — nothing on disk lets go`,
      applyLabel: 'apply',
      keepLabel: `keep ${nDays(s.days)}`,
      cut: null,
      newOldest: null,
      cutLabel: null,
    }
  }
  const sv = survivors(s.held, days, nDays(days), opts.locale)
  return {
    ...base,
    kind: 'dshrink',
    sentence: `${holds} — ${letsGo(sv.deletes, sv.newOldest, opts.locale)}`,
    applyLabel: `delete ${nDays(sv.deletes)}`,
    keepLabel: `keep all ${s.held.days}`,
    cut: sv.cut,
    newOldest: sv.newOldest,
    cutLabel: sv.cutLabel,
  }
}

/**
 * proposeCap is the inline field's sentence:
 *
 *   "512 MiB holds ~17 days at today's rate — the 10 days before 17 Aug
 *    let go — delete 10 days · keep 1 GiB"
 *
 * The bite is an estimate from today's rate, bounded by the days allowed
 * and by what is actually on disk: a cap above what is held deletes
 * nothing whatever the rate says, and one below it deletes at least a
 * day. Null when the figure is the one in effect.
 */
export function proposeCap(s: HistorySettings, maxBytes: number, opts: ProposalOptions = {}): DiskProposal | null {
  // Never below the served minimum (#1512): no proposal, so nothing
  // under it can be applied or sent.
  if (!(maxBytes > 0) || maxBytes < s.minBytes || maxBytes === s.maxBytes) return null
  const rate = s.bytesPerDay > 0
  const size = formatSize(maxBytes)
  const base = { enabled: s.enabled, days: s.days, maxBytes, kind: 'dcap' as const }
  const keepLabel = `keep ${formatSize(s.maxBytes)}`
  const fits = capDays(maxBytes, s.bytesPerDay)
  const holds = fits === null ? size : `${size} holds ~${Math.min(fits, s.days)} days at today's rate`

  const nothing = !s.held || maxBytes >= s.held.bytes
  if (nothing) {
    return {
      ...base,
      sentence: `${holds} — nothing on disk lets go`,
      applyLabel: 'apply',
      keepLabel,
      cut: null,
      newOldest: null,
      cutLabel: null,
    }
  }
  const held = s.held as HistoryHeld
  if (!rate) {
    return {
      ...base,
      sentence: `${size} is less than the ${formatSize(held.bytes)} on disk — the oldest days let go until it fits`,
      applyLabel: 'apply',
      keepLabel,
      cut: null,
      newOldest: null,
      cutLabel: null,
    }
  }
  // At least one day goes: the cap is below what is held, however the
  // rate rounds.
  const kept = Math.min(fits as number, s.days, held.days - 1)
  const sv = survivors(held, kept, size, opts.locale)
  return {
    ...base,
    sentence: `${holds} — ${letsGo(sv.deletes, sv.newOldest, opts.locale)}`,
    applyLabel: `delete ${nDays(sv.deletes)}`,
    keepLabel,
    cut: sv.cut,
    newOldest: sv.newOldest,
    cutLabel: sv.cutLabel,
  }
}

/**
 * barLabel is the bar's line at rest: "7 Aug — the oldest day on disk",
 * or, when the cap is what decides, "9 Aug — the oldest the 768 MiB cap
 * keeps".
 */
export function barLabel(s: HistorySettings, locale?: string): string | null {
  if (!s.held) return null
  const day = dayLabel(s.held.oldest, locale)
  return s.capped ? `${day} — the oldest the ${formatSize(s.maxBytes)} cap keeps` : `${day} — the oldest day on disk`
}

/**
 * memoryHint is the stopped state's line under where the bar would be:
 * "nothing on disk — events live in memory only, ~9 h of them at today's
 * rate; on keeps those and every day after", or "nothing new is kept on
 * disk — …" while files from before are still there. The span is the
 * ring's real reach, oldestHeld to now, or left off when there is none.
 */
export function memoryHint(reachHours: number | null, heldOnDisk = false): string {
  const span = reachHours !== null && reachHours > 0 ? `, ~${formatHours(reachHours)} of them at today's rate` : ''
  // With files kept from before the switch went off (#1354) the disk is
  // not empty -- it is just not being written or read.
  const lead = heldOnDisk ? 'nothing new is kept on disk' : 'nothing on disk'
  return `${lead} — events live in memory only${span}; on keeps those and every day after`
}

/**
 * restartRow is the memory group's `on restart` row (round 43, #921):
 * the buffer alone, and what outlives it. The buffer always clears --
 * nothing refills the ring from disk, and the live scenes start empty
 * after a restart whatever the disk holds -- so every reading starts
 * the same way and the second clause is the disk group's state:
 *
 *   on:      "the buffer clears — the 27 days on disk stay; trying a
 *             watcher reads them"
 *   off:     "the buffer clears — nothing outlives it; days can be kept
 *             on disk below"
 *   no key:  "the buffer clears — nothing outlives it"
 *   unknown: "the buffer clears" (null: the GET refused or failed, or
 *             this caller may not ask)
 *
 * The reader is named because it is the only one: a watcher's try reads
 * disk then memory; the Fall and the stream read the buffer only.
 */
export function restartRow(s: HistorySettings | null): string {
  const clears = 'the buffer clears'
  if (!s) return clears
  if (!s.keyed) return `${clears} — nothing outlives it`
  if (!s.enabled) return `${clears} — nothing outlives it; days can be kept on disk below`
  const n = s.held?.days ?? 0
  if (n === 1) return `${clears} — the 1 day on disk stays; trying a detector reads it`
  if (n > 1) return `${clears} — the ${n} days on disk stay; trying a detector reads them`
  return `${clears} — what is on disk stays; trying a detector reads it`
}

/**
 * stateRow is the disk group's `state` row: the other thing kept on
 * disk, beside the key. Which backend the state store (flags,
 * definitions, watchlist entries, entities, tokens, accounts) actually
 * uses, from GET /api/persistence; null for a caller it refuses.
 *
 * 'memory' (#853) is what a JSON deployment with no key mounted reports:
 * flags, definitions, watchlist and entities refuse to persist rather
 * than write unencrypted, so those don't survive a restart. Accounts and
 * tokens are the exception (#853 rule 6): they hold only one-way hashes,
 * so they keep persisting to a plain file with no key, exactly as before
 * #853.
 */
export function stateRow(info: PersistenceInfo | null): string | null {
  if (!info) return null
  if (info.backend === 'postgres') return 'Postgres — flags, definitions, watchlist, entities, tokens'
  if (info.backend === 'memory') {
    return 'memory only — no key configured, so flags, definitions, watchlist and entities do not survive a restart (accounts and tokens still do, as one-way hashes)'
  }
  return `encrypted file store · ${info.dir ?? '—'} — flags, definitions, watchlist, entities, tokens`
}

/** The link to the setup guide's own section on mounting a key. */
export const HOW_TO_MOUNT_URL =
  'https://github.com/tomlawesome/mikroview/blob/main/docs/configuration.md#on-disk-event-history-on-by-default'

/** Where the wizard tells the operator to write the key, on the host:
 *  the app folder's own keys/ (#1209, #1243). Beside data/, never inside
 *  it -- the rule is that the key must not live in the data store, which
 *  is what a backup of data/ alone carries. */
const KEY_DIR = 'mikroview/keys'
const KEY_FILE_PATH = `${KEY_DIR}/history.key`

/** The same file seen from inside the container, where the app folder is
 *  mounted read-only. MikroView reads this path with nothing set, so the
 *  wizard only quotes it to say what `history.keyFile` would name. */
const KEY_FILE_CONTAINER_PATH = '/etc/mikroview/keys/history.key'

/**
 * newHistoryKey mints a `history.keyFile` value in the browser: 32
 * random bytes, base64 -- the same shape as the setup guide's
 * `head -c 32 /dev/urandom | base64`, and comfortably past the 32-byte
 * floor retention.LoadKey enforces.
 *
 * In the browser, and only there (#1133). `history.keyFile` is not
 * editable from the app and never will be (#853), so there is no
 * endpoint that would accept a key and nothing here posts one: the
 * value exists in this tab until the operator saves it, and mikroview
 * first sees it in the file they mount. That is also why the wizard
 * cannot show it again.
 */
export function newHistoryKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

// The wizard's step 6 re-mints on every component init -- which used to
// mean every page reload, not just a fresh visit -- with the exact same
// "write this to keys/history.key" instructions each time. An operator
// who had already saved the first key, then reloaded before config.yaml
// picked it up and restarted (still `blocked`, so the step still
// shows), was handed a brand new key and told to overwrite the file
// that held the one they'd saved -- silently making every backup and
// event kept under the old key unreadable.
//
// sessionStorage is exactly the scope the step's own caveat already
// promises ("generated in this tab... never sent anywhere"): gone the
// moment the tab closes, unlike localStorage, but -- unlike plain
// component state -- still there after a reload of that same tab.
const SESSION_KEY_STORAGE_KEY = 'mikroview-wizard-history-key'

/** Returns the key this tab already minted for step 6, if any, instead
 * of a fresh one -- a reload must show what a previous mint here showed,
 * not quietly offer to overwrite it. Falls back to minting (and saving)
 * a new one on the first visit, or if storage is unavailable (private
 * browsing, disabled storage) -- the same fresh-key behaviour the step
 * always had before this fix, just no longer sessionStorage's problem
 * to solve. */
export function loadOrMintHistoryKey(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY_STORAGE_KEY)
    if (existing) return existing
  } catch {
    // Fall through to a fresh mint below.
  }
  const fresh = newHistoryKey()
  saveHistoryKeyForSession(fresh)
  return fresh
}

/** Persists whatever the field currently holds -- a fresh Reroll, or an
 * operator's own pasted key -- so the next reload in this tab shows that
 * value rather than reverting to an earlier mint. Best-effort: a storage
 * failure here just means the field falls back to component state alone,
 * not a thrown error the wizard has to handle. */
export function saveHistoryKeyForSession(key: string): void {
  try {
    sessionStorage.setItem(SESSION_KEY_STORAGE_KEY, key)
  } catch {
    // Best-effort, see above.
  }
}

/** Drops this tab's stored key once nothing needs it again -- the step
 * has left `blocked`, so the server has already read the mounted file
 * and a later reload cannot want the old value back (v0.6.0
 * pre-release audit, Security stage). Nothing cleared it before, so the
 * key stayed readable for the life of the tab: a logout and a second
 * login rehydrated it into the new session, possibly a different
 * operator's. Best-effort, for saveHistoryKeyForSession's reasons. */
export function forgetHistoryKeyForSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY_STORAGE_KEY)
  } catch {
    // Best-effort, see above.
  }
}
