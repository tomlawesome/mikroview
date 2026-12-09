// SPDX-License-Identifier: AGPL-3.0-only

import { parseAddress, parseCidr, type ParsedCidr } from './addressMatch'
import { homeNetworks } from './homeNetworks.svelte'

// formatTime / formatHM: `fallback` is what a value that does not parse
// (missing, empty, junk) reads as. None given: the text as given, so a
// ledger or table never hides what arrived; '' for sentences that must
// not carry junk.
export function formatTime(iso: string | undefined, fallback?: string): string {
  const d = new Date(iso ?? '')
  if (!iso || Number.isNaN(d.getTime())) return fallback ?? iso ?? ''
  return d.toLocaleTimeString(undefined, { hour12: false })
}

// The stream's time column (#644's squared columns). Milliseconds, not
// just seconds: at real event rates several rows share a second, and the
// order the table shows is decided below one -- whole-second stamps make
// distinct arrivals read as simultaneous.
export function formatTimeMs(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.toLocaleTimeString(undefined, { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`
}

export function formatAddr(ip?: string, port?: number): string {
  if (!ip) return '—'
  return port ? `${ip}:${port}` : ip
}

// The browser's copy of the server's inside/outside rule
// (internal/ipscope, (*Scope).IsPublic): an IPv4-mapped IPv6 address is
// unmapped first; then not public if private (RFC 1918, fc00::/7),
// loopback, unspecified, link-local unicast (the 169.254 block, fe80::/10),
// link-local multicast (the 224.0.0.x block and ffX2:: of any flags) or
// inside the configured networks.home, IPv4 or IPv6. Anything
// else that parses is public (bar the whole of 0/8, which the browser has
// always refused and the server's rule does not) -- documentation ranges, CGNAT, other
// multicast and 64:ff9b::/96 included, as on the server. The shared
// fixture internal/ipscope/testdata/is_public_cases.json holds both to
// the same answers (#1486).
//
// Used client-side to decide whether the investigate affordance is worth
// showing and which interface is a router's WAN, not as a security
// boundary (the backend re-checks regardless). It reads the address with
// the one grammar (parseAddress, #1518): an address the server would
// reject as malformed -- 999.1.1.1, a leading zero such as 192.0.2.010 --
// is not public, so is not offered a lookup button.
export function isPublicIp(ip?: string): boolean {
  if (!ip) return false
  const addr = parseAddress(ip)
  if (!addr) return false
  let family: 4 | 6 = addr.family
  let v = addr.value
  if (family === 6 && v >> 32n === 0xffffn) {
    family = 4
    v &= 0xffffffffn
  }
  if (family === 4) {
    const a = Number(v >> 24n)
    const b = Number((v >> 16n) & 0xffn)
    if (a === 10) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 127) return false
    if (a === 169 && b === 254) return false
    if (a === 0) return false // this-network 0/8; the server's rule has only 0.0.0.0
    if (v >> 8n === 0xe00000n) return false // the 224.0.0.x block
  } else {
    const top = Number(v >> 112n) // first two bytes
    if (v === 0n || v === 1n) return false
    if ((top & 0xfe00) === 0xfc00) return false // fc00::/7
    if ((top & 0xffc0) === 0xfe80) return false // fe80::/10
    if ((top & 0xff0f) === 0xff02) return false // ffX2::/16
  }
  return !homeNetworks.cidrs.some((c) => c.family === family && inCidr(v, family, c))
}

function inCidr(v: bigint, family: 4 | 6, c: ParsedCidr): boolean {
  const width = family === 4 ? 32n : 128n
  const shift = width - BigInt(c.prefix)
  return v >> shift === c.base >> shift
}

// setHomeNetworks installs networks.home from GET /api/networks (#1481).
// Both families, as the server's (*Scope).InHome reads them; unparsable
// entries are skipped (the server has already validated the list).
export function setHomeNetworks(cidrs: string[]): void {
  homeNetworks.cidrs = cidrs.map(parseCidr).filter((c): c is ParsedCidr => c !== null)
}

// Converts an ISO 3166-1 alpha-2 country code (e.g. "US") to its flag
// emoji by combining Unicode regional indicator symbols -- no image
// assets or lookup table needed. Returns '' for anything that isn't
// exactly two letters (missing/unresolved GeoIP data).
export function countryFlag(code?: string): string {
  if (!code || code.length !== 2) return ''
  const upper = code.toUpperCase()
  if (!/^[A-Z]{2}$/.test(upper)) return ''
  const REGIONAL_INDICATOR_A = 0x1f1e6
  const points = [...upper].map((c) => REGIONAL_INDICATOR_A + (c.charCodeAt(0) - 65))
  return String.fromCodePoint(...points)
}

export function formatHM(iso: string | undefined, fallback?: string): string {
  const d = new Date(iso ?? '')
  if (!iso || Number.isNaN(d.getTime())) return fallback ?? iso ?? ''
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
}

// formatDayMonth renders a date as a bare day and short month -- "2
// Sept" in a UK locale, "Sep 2" in a US one. For the returning-flag
// cards (#640), which say when a pair was last judged ("you checked this
// on 2 Sept and found it fine"): the day is what the operator needs to
// place the event, and a clock time would imply a precision the sentence
// is not making a claim about.
//
// Locale-driven like every other helper here (formatTime, formatHM),
// rather than a hand-built month table: the browser already knows how
// this reader writes a date. Returns the original string unchanged if it
// does not parse, same as its neighbours.
export function formatDayMonth(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function formatEps(eps: number): string {
  if (eps < 1) return eps.toFixed(1)
  return Math.round(eps).toString()
}

// formatDurationShort renders a duration in seconds as a compact
// "primary unit + secondary unit" string -- "2m 52s", "5h 33m", "3d 4h".
// Two significant units is enough precision for an at-a-glance estimate,
// and dropping to one once the duration reaches days avoids a "3d 4h 12m
// 08s" string nobody needs.
export function formatDurationShort(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  const d = Math.floor(h / 24)
  return `${d}d ${h % 24}h`
}

// formatUptimeDaysHours renders a duration in seconds as days and hours
// only -- "12 d 4 h" -- for the account menu's foot, where uptime sits
// beside the version: "0.9 · AGPL-3.0 · up 12 d 4 h".
//
// Two units, and no smaller one, is the ratified design rather than a
// simplification (round 37, accepted by the owner 2026-09-02): "a
// ticking second is a clock, not a fact". The counter underneath still
// advances every second; reading only these two units off it means the
// rendered string changes once an hour, so a menu left open does not
// twitch. Both units always appear, so the string keeps one shape.
export function formatUptimeDaysHours(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  const days = Math.floor(s / 86_400)
  const hours = Math.floor((s % 86_400) / 3600)
  return `${days} d ${hours} h`
}

// parseGoDurationSeconds reads a Go time.Duration.String() value (the
// wire format internal/engine's ValidateParams normalizes a "duration"
// param to -- see validateDurationParam's `d.String()` -- e.g. "1m0s",
// "500ms", "1h30m0s") into seconds, fractions kept. Used by the port-scan
// window row (#677) to show/edit a definition's window param as a plain
// second count ("60 s") rather than Go's compound notation. Reads every
// unit Go prints: h m s ms µs (also us, μs) ns. Text that is not a
// duration gives 0.
export function parseGoDurationSeconds(s: string): number {
  const re = /(\d+(?:\.\d+)?)(h|ms|µs|μs|us|ns|m|s)/g
  let total = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const v = parseFloat(m[1])
    switch (m[2]) {
      case 'h':
        total += v * 3600
        break
      case 'm':
        total += v * 60
        break
      case 's':
        total += v
        break
      case 'ms':
        total += v / 1000
        break
      case 'µs':
      case 'μs':
      case 'us':
        total += v / 1e6
        break
      case 'ns':
        total += v / 1e9
        break
    }
  }
  return total
}

// wholeDaysSince is the number of whole days from iso to nowMs, taking the
// clock as an argument so a caller can be tested without faking Date. A
// date that does not parse, or one in the future, is 0 -- never NaN or
// negative.
export function wholeDaysSince(iso: string, nowMs: number): number {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return 0
  return Math.max(0, Math.floor((nowMs - then) / 86_400_000))
}

// formatDaysSince renders how long ago iso was as a whole-day count --
// "4 d", or "under a day" for anything still inside the first 24h.
// Mirrors EngineRoom.svelte's own quietFor day-count convention (same
// Math.floor-of-whole-days reasoning: "quiet 3 d" there, "signed in 4
// d" here for #677's sessions row) rather than introducing a second way
// to say the same kind of thing.
export function formatDaysSince(iso: string): string {
  const days = wholeDaysSince(iso, Date.now())
  return days >= 1 ? `${days} d` : 'under a day'
}

// formatBufferDepth summarizes how full the server's in-memory event ring
// (store.maxEvents) is and, once full, roughly how far back it reaches at
// the current rate -- the two facts an operator needs to tell "the ring
// is comfortably covering my retention window" from "it wrapped
// minutes ago and I'd have no way to know" (issue #244).
//
// The ring (internal/store/ring.go) is fixed-capacity: once count reaches
// capacity, every new event overwrites the oldest. So "how far back" is
// only a meaningful question once it's full -- before that, count *is*
// the entire history held since boot (or since Clear), not a fraction of
// a longer one.
//
// eventsPerSecond is a 10s rolling average (see Store.Stats), so below
// roughly one event per ten seconds the estimate is dominated by that
// window's own noise rather than the real rate -- reporting "buffer
// full" without a duration in that case is honest where a wildly
// swinging number would not be.
export function formatBufferDepth(capacity: number, count: number, eventsPerSecond: number): string {
  if (capacity <= 0) return ''
  if (count < capacity) {
    const pct = Math.round((count / capacity) * 100)
    return `${pct}% of buffer used`
  }
  if (eventsPerSecond < 0.1) return 'buffer full'
  return `holding last ${formatDurationShort(capacity / eventsPerSecond)}`
}

// ageParts is the one s/m/h/d age ladder: whole seconds in (floored,
// clamped at 0), the largest unit that fits out, by the 60/60/24 floor
// steps. Each caller words the result itself (suffix, spacing, what a
// few seconds are called).
export function ageParts(seconds: number): { n: number; unit: 's' | 'm' | 'h' | 'd' } {
  const s = Math.floor(Math.max(0, seconds))
  if (s < 60) return { n: s, unit: 's' }
  const m = Math.floor(s / 60)
  if (m < 60) return { n: m, unit: 'm' }
  const h = Math.floor(m / 60)
  if (h < 24) return { n: h, unit: 'h' }
  return { n: Math.floor(h / 24), unit: 'd' }
}

// calendarDaysApart is how many whole calendar days `thenMs` is before
// `nowMs` in this browser's local time (negative for a `then` after
// `now`): 23:59 read at 00:01 the next day is 1, not 0.
export function calendarDaysApart(thenMs: number, nowMs: number): number {
  const startOfDay = (ms: number): number => {
    const x = new Date(ms)
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  }
  return Math.round((startOfDay(nowMs) - startOfDay(thenMs)) / 86_400_000)
}

// noun picks the singular or plural word by count (singular at exactly
// 1); counted puts the number in front of it.
export function noun(n: number, singular: string, plural = `${singular}s`): string {
  return n === 1 ? singular : plural
}

export function counted(n: number, singular: string, plural?: string): string {
  return `${n} ${noun(n, singular, plural)}`
}

// formatRelative renders how long ago `iso` was, as a short "Xs/Xm/Xh/Xd
// ago" string -- used where "how long ago" reads faster at a glance than
// an exact clock time (see formatHM/formatTime for that instead), e.g.
// the Fleet view's last-seen column. `nowMs` is a parameter rather than
// read from Date.now() internally so a caller driven by a reactive
// ticking clock (e.g. appState.now) re-renders this on the same cadence
// as everything else, instead of each call site free-running its own
// timer. Returns the original string unchanged if it doesn't parse, and
// never a negative duration (a lastSeen a few ms ahead of `nowMs` due to
// clock skew between client and server reads as "just now", not
// "-1s ago").
export function formatRelative(iso: string, nowMs: number): string {
  const age = ageSince(iso, nowMs)
  if (!age) return iso
  if (age.unit === 's' && age.n < 5) return 'just now'
  return `${age.n}${age.unit} ago`
}

// ageSince is the shared front half of formatRelative and formatSpacedAge:
// the age of `iso` at `nowMs` in ageParts' steps, never negative, or null
// when `iso` does not parse.
function ageSince(iso: string, nowMs: number): ReturnType<typeof ageParts> | null {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  return ageParts(Math.max(0, nowMs - t) / 1000)
}

// formatSpacedAge renders how long ago `iso` was in round 30's own
// duration idiom -- a bare "<number> <unit>", no "ago" suffix -- which
// is what the record writes wherever a table column answers "how long
// ago" rather than "when". Entities is the worked example: round 38's
// `#ent` writes `412 d`, `2 m`, `19 m` down first seen/last seen, `2 s`
// and `12 s` down the rules view's last fired, and `now` for anything
// that has just happened (`the-whole.html` #et-hosts/#et-rules/
// #et-ports). Same spaced-letter shape as the scene bar's own span
// picker (`15 m`/`1 h`/`24 h`/`14 d`) and the docket's age column.
//
// Distinct from formatRelative above, which keeps the "Xm ago" phrasing
// for prose that reads as a sentence (Fleet's "last heard ... — quiet is
// a fact, not a fault"), and from Flags.svelte's own age formatter,
// which never says "now": round 30's flags table has no sub-minute row
// and its comment records that seconds there read "N s" instead (#688).
// That is Flags' own wording over the shared step, ageParts.
export function formatSpacedAge(iso: string, nowMs: number): string {
  const age = ageSince(iso, nowMs)
  if (!age) return iso
  if (age.unit === 's' && age.n < 5) return 'now'
  return `${age.n} ${age.unit}`
}

// formatLastHeard renders Fleet's and Entities' "last heard" line in
// round 38's cutover (`the-whole.html`'s device card: "last heard
// Tuesday 21:14"), which round 30's plain formatRelative left as a bare
// "3d ago" -- fine for "how long", useless for "which day", the same gap
// AuditLog's formatWhen and Watchlist's matchWhen each closed locally for
// their own tables. This is that rule, shared, for prose rather than a
// table cell:
//
//   - under an hour: formatSpacedAge's short form ("12 m") -- freshness,
//     not a clock, is the fact worth a glance here.
//   - later than an hour but still today: the clock time alone ("21:14").
//   - within the last 7 calendar days: weekday name + time
//     ("Tuesday 21:14").
//   - older: day + short month + time ("2 Sep 21:14"), formatDayMonth's
//     own rendering with the clock time appended.
//
// Calendar days throughout, not 24h windows, so a device last heard from
// at 23:59 read at 00:01 the next day is "yesterday's weekday", not
// "today". Locale-driven like every other helper here: toLocaleDateString
// with `undefined` lets the browser pick how this reader writes a
// weekday and a month, rather than a hand-built name table.
export function formatLastHeard(iso: string, nowMs: number): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return iso
  const deltaMs = Math.max(0, nowMs - t)
  if (deltaMs < 3_600_000) return formatSpacedAge(iso, nowMs)

  const d = new Date(t)
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
  const dayDiff = calendarDaysApart(t, nowMs)
  if (dayDiff <= 0) return time
  if (dayDiff <= 6) return `${d.toLocaleDateString(undefined, { weekday: 'long' })} ${time}`
  return `${formatDayMonth(iso)} ${time}`
}

// rawTooltip is the verbatim router log line as shown on hover, plus a
// note when the server cut it.
//
// The line is the one thing in a row that is meant to be exactly what
// the router sent, so a shortened one that says nothing would be a
// quiet lie. Truncation only happens above the server's cap
// (store.MaxRawBytes, 2 KiB), which is roughly five times the longest
// genuine RouterOS line -- so in practice this note appears only for
// deliberately oversized input. See #285.
export function rawTooltip(raw: string, truncated?: boolean): string {
  return truncated ? `${raw}\n\n[truncated — the line sent was longer than MikroView stores]` : raw
}

// listenPort takes the port out of one of the server's own listen
// addresses -- ":6514", "0.0.0.0:6514", "[::]:6514" -- where the router
// needs the port, not the bind address. For those only: never for the
// operator's setup address, which can be a bare IPv6 literal with no port;
// the server splits that one (instance.addressHost, #1507).
export function listenPort(listenAddr: string): string {
  const colon = listenAddr.lastIndexOf(':')
  return colon === -1 ? listenAddr : listenAddr.slice(colon + 1)
}
