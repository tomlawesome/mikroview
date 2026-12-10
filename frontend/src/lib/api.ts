// SPDX-License-Identifier: AGPL-3.0-only

import { NO_ANSWER, wordsForStatus } from './plainWords'
import { parseAddress, parseCidr } from './addressMatch'
import type { OffBaseline } from './baseline'
import type { ConfigProblem } from './configProblems.svelte'
import type { Upgrade } from './upgrade.svelte'
import type { ConfigUpgradeResponse } from './configUpgrade'
import type {
  ApiToken,
  ConfigCarryForwardResult,
  ConfigEditorOpen,
  ConfigEditorSummary,
  ConfigSnapshot,
  ConfigSnapshotsList,
  ConfigValidateResult,
  AuditResult,
  AuthSession,
  BackupTransport,
  CoverageEvidence,
  DecommissionResponse,
  DecommissionWatch,
  Definition,
  DefinitionCondition,
  DefinitionParamSchema,
  DetectorScope,
  Device,
  EnrolmentToken,
  RefusedSender,
  UnattributedSource,
  DroplistEntry,
  DroplistResponse,
  Entity,
  EntityType,
  Exclusion,
  NameProvenance,
  EventsResult,
  Filters,
  FirewallEvent,
  Flag,
  FlagTimeBucket,
  Healthz,
  HostDossier,
  HourTopBucket,
  MACRegistryEntry,
  PasswordResetCode,
  AllowedSignIn,
  PersistenceInfo,
  PreferencesRecord,
  ReplayResult,
  ReputationResult,
  RouterBackupDiff,
  RouterBackupRouter,
  RouterBackupsResponse,
  RouterBackupSwitchState,
  RouterBackupText,
  PasskeySummary,
  RuleUsage,
  VaultLock,
  SetupCommandsRequest,
  SetupCommandsResponse,
  Stats,
  StoreMemory,
  HistorySettings,
  GeoLookup,
  GeoSettings,
  SetupMark,
  SetupStatus,
  Suggestion,
  SuggestionStatus,
  TotpEnrollment,
  TuneLoggingAnalyseRequest,
  TuneLoggingAnalyseResponse,
  TuneLoggingRenderRequest,
  TuneLoggingRenderResponse,
  UserSummary,
  Verdict,
  WatchlistAddressListRef,
  WatchlistBoundary,
  WatchlistEntry,
  WatchlistCoverage,
  WatchlistIdentity,
  WatchlistMatch,
  WatchlistPermittedDest,
} from './types'

// Thrown instead of a plain Error by every fetch* function below --
// carries the HTTP status so a caller (App.svelte's polling effect) can
// tell a session-expiry 401 apart from any other failure and bounce to
// the login view, without api.ts itself needing to import lib/auth.svelte.ts
// (which imports api.ts -- keeping this one-directional avoids a
// circular import).
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// #1362: an open tab across an upgrade (or a warm-started session) can
// have a real, signed-in session that requireAuth (internal/api/auth.go)
// now refuses on every route but a handful, because the account has no
// second factor or is stuck at a forced password change. Before this,
// every such call just threw its 403 and each view showed it as an
// ordinary error -- "Could not read the pushed rule tables: fetchDevices:
// 403" instead of routing to the screen that actually gets the account
// out. Detected here, in the one fetch path every call in this file goes
// through, on the X-Auth-Gate header gauntlet's gate sets -- never on the prose body, which stays free to reword and
// stays indistinguishable from a genuine "you're not allowed to do that"
// 403 (a viewer on an admin route) otherwise.
export type ForcedAuthGate = 'must-change-password' | 'must-enrol-factor' | 'must-enrol-passkey'

// #1202: gauntlet names the door header X-Auth-Gate.
const FORCED_AUTH_GATE_HEADER = 'X-Auth-Gate'

// Registered once by auth.svelte.ts, which is the only thing that knows
// what to do with a fresh session -- api.ts deliberately never imports
// it (see ApiError's own comment above for why that direction has to
// stay one-way).
let forcedAuthGateHandler: ((gate: ForcedAuthGate, session: AuthSession) => void) | null = null

export function onForcedAuthGate(handler: (gate: ForcedAuthGate, session: AuthSession) => void): void {
  forcedAuthGateHandler = handler
}

// #1363: registered once by main.ts wiring freshnessState -- same
// one-way reasoning as forcedAuthGateHandler above, so this file never
// has to import freshness.svelte.ts (which itself imports fetchHealthz
// from here).
let freshnessSignalHandler: (() => void) | null = null

export function onFreshnessSignal(handler: () => void): void {
  freshnessSignalHandler = handler
}

// De-dupes a burst of calls that all hit the gate in the same tick (a
// poll and a load firing together) into a single re-check, rather than
// one GET /api/auth/session per failed call.
let forcedAuthGateRecheck: Promise<void> | null = null

function triggerForcedAuthGateRecheck(gate: ForcedAuthGate): void {
  if (forcedAuthGateRecheck) return
  forcedAuthGateRecheck = (async () => {
    try {
      const session = await fetchAuthSession()
      forcedAuthGateHandler?.(gate, session)
    } catch {
      // Can't even reach /api/auth/session -- leave the call that
      // triggered this to surface its own 403 as an ordinary error
      // rather than hiding a real outage behind silence.
    } finally {
      forcedAuthGateRecheck = null
    }
  })()
}

// Every request this file makes goes through this -- shadowing the
// global name rather than adding a wrapper call at each of this file's
// fetch call sites, so a route added later gets the same guard for free
// without anyone having to remember it. globalThis.fetch is looked up
// fresh on every call rather than bound once here, so a test that
// vi.stubGlobal('fetch', ...) after this module is already imported
// still takes effect.
async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // No second argument when there is no init: a caller's stub (and a
  // test asserting on the exact call) sees a bare GET as a bare GET.
  const res = await (init === undefined ? globalThis.fetch(input) : globalThis.fetch(input, init))
  // res.headers is a plain field on plenty of this file's own test
  // stubs (a bare { ok, status, json, text } object standing in for a
  // real fetch Response), never populated because nothing before this
  // needed it -- optional chaining here rather than assuming every
  // caller's stub carries a real Headers.
  if (res.status === 403) {
    const gate = res.headers?.get?.(FORCED_AUTH_GATE_HEADER)
    if (gate === 'must-change-password' || gate === 'must-enrol-factor' || gate === 'must-enrol-passkey') {
      triggerForcedAuthGateRecheck(gate)
    }
  }
  // #1363: any of these can mean the server was upgraded mid-session --
  // a route the new build dropped or renamed (404), a session the
  // reshuffle invalidated (401/403), or the new process still coming up
  // (5xx). freshnessSignalHandler itself only ever acts on this once
  // per tab; called unconditionally here so this file does not have to
  // track that.
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status >= 500) {
    freshnessSignalHandler?.()
  }
  return res
}

// #1202, #1502: every API error is an RFC 9457 Problem Details body
// (application/problem+json: type, title, status, detail) -- gauntlet's
// with a type link, mikroview's own routes with type about:blank. A
// proxy in front may still answer plain text, so that is read too.
// readError reads either: `detail` is what to show, and `kind` is the
// anchor of the problem `type` ("invalid-credentials", "step-expired")
// -- gauntlet's errors.md says to branch on that, never on the words.
// `kind` is empty for about:blank and for a plain-text body.
interface ReadError {
  detail: string
  kind: string
}

async function readError(res: Response): Promise<ReadError> {
  let text = ''
  try {
    text = await res.text()
  } catch {
    // the body was already consumed, or the connection dropped
  }
  const contentType = res.headers?.get?.('Content-Type') ?? ''
  if (contentType.includes('problem+json')) {
    try {
      const p = JSON.parse(text) as { type?: unknown; detail?: unknown }
      const type = typeof p.type === 'string' ? p.type : ''
      const hash = type.lastIndexOf('#')
      return { detail: typeof p.detail === 'string' ? p.detail : '', kind: hash >= 0 ? type.slice(hash + 1) : '' }
    } catch {
      // not JSON after all: shown as text below
    }
  }
  return { detail: text, kind: '' }
}

// What the operator reads for a failed response: a problem's detail, or
// a plain text body (from a proxy in front) as it is.
async function errorText(res: Response): Promise<string> {
  return (await readError(res)).detail
}

async function serverSaid(res: Response): Promise<string> {
  // A body that could not be read leaves the status's own words below.
  const body = (await errorText(res)).trim()
  if (body && body.length <= 200 && !body.startsWith('<')) return body
  return wordsForStatus(res.status)
}

// Every mutating request goes through this -- sets the CSRF mitigation
// header the backend requires once auth is active (internal/api's
// csrfHeaderName; a no-op while auth is inactive, but always sent since
// the frontend can't know which state it's in ahead of the response).
// Same-origin `fetch()` already includes cookies by default, so no
// explicit `credentials` option is needed.
// send is fetch for the four mutating helpers below, with the one
// failure fetch reports by throwing -- the connection dropped, the
// server restarting, DNS gone -- turned into the refusal shape every
// caller already handles: a non-ok Response whose body says what
// happened. Left to throw, it escaped the caller's `await` with its busy
// flag still set: "minting…", "adding…", "saving…" stuck until a reload,
// no error shown, no way to try again. #1218 audit finding 7 guarded
// three call sites by hand (AuthSetup, SSOLinkOverlay, LogEveryRule);
// the v0.6.0 audit found the same shape in Droplist, EngineRoom,
// Entities and the wizard's command refresh. One guard here reaches all
// of them and every site written later. 503 is the nearest honest
// status: nothing was done, and trying again may work.
async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (err) {
    void err
    return new Response(NO_ANSWER, { status: 503 })
  }
}

async function postJSON(url: string, body: unknown = {}): Promise<Response> {
  return send(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    body: JSON.stringify(body),
  })
}

// extra merges into the request init -- #1283's preferences flush is the
// caller that needs it (now via patchJSON below, since that flush is a
// PATCH), passing { keepalive: true } so a write fired from a pagehide
// handler survives the page already being torn down (the same guarantee
// sendBeacon gives, without giving up PUT/JSON).
async function putJSON(url: string, body: unknown = {}, extra: RequestInit = {}): Promise<Response> {
  return send(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    body: JSON.stringify(body),
    ...extra,
  })
}

// PATCH, for a route that edits part of something the server already
// holds (a kept backup's comment, #1126; the caller's changed
// preference keys, #1283) rather than the whole thing. extra is putJSON's
// own { keepalive: true } escape hatch, needed here too since
// lib/preferences.svelte.ts's pagehide flush now goes through PATCH.
async function patchJSON(url: string, body: unknown = {}, extra: RequestInit = {}): Promise<Response> {
  return send(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    body: JSON.stringify(body),
    ...extra,
  })
}

// Same CSRF mitigation header as postJSON/putJSON -- DELETE isn't a
// "safe" method either (see internal/api's isSafeMethod), so it's
// required here too. body is optional: most DELETE endpoints identify
// their target via the URL path (a plain ID), but /api/entities
// identifies which record to remove via a JSON body instead (see
// internal/api's handleEntitiesDelete) -- an arbitrary entity Key never
// has to round-trip through a URL at all this way.
async function deleteJSON(url: string, body?: unknown): Promise<Response> {
  return send(url, {
    method: 'DELETE',
    headers:
      body === undefined
        ? { 'X-Requested-With': 'mikroview' }
        : { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

// asAddressOrCidr returns v trimmed, if that trimmed form is something
// store.Query.IP (internal/store/query.go) already understands on its
// own -- a bare IP or a CIDR block, matched server-side against src OR
// dst -- or null otherwise (a name, a label fragment, which has no
// server-side equivalent at all).
//
// Returns the normalised (trimmed) string rather than a plain boolean so
// the value that was validated is necessarily the value that gets sent.
// A boolean-returning check, with the caller then forwarding the
// original untrimmed field, was this function's first version -- and it
// shipped a real bug: a pasted address with trailing whitespace (e.g.
// " 203.0.113.5 ") passed the check but was sent padded, which fails both
// parseQuery's net.ParseIP and net.ParseCIDR, dropping matchesFilters to
// its exact-string-equal fallback -- which no event's address can equal,
// so the "server-filtered baseline" comes back empty while the
// client-side matcher (which does trim) leaves the existing rows looking
// fine. Silently wrong, not visibly broken. Returning the validated
// string itself removes the class of bug rather than just this instance.
function asAddressOrCidr(v: string): string | null {
  const trimmed = v.trim()
  return parseAddress(trimmed) || parseCidr(trimmed) ? trimmed : null
}

// Exported so lib/state.svelte.ts can build the same query-param shape for
// the URL bar (see App.svelte's filter-sync effect) without duplicating
// the "which filter fields are non-empty" logic.
//
// This is also what refetchWithFilters() sends to GET /api/events, and
// that request is not a nice-to-have: state.svelte.ts's own doc comment
// calls it the "actually complete" layer, because internal/store/query.go
// scans the *whole* retained buffer newest-to-oldest and fills its
// 500-event limit with events that already match the query (see that
// file's Query loop, matchesFilters called before the `len(matched) >=
// limit` check) -- not just the 500 most recent overall. Sending nothing
// for an address filter would silently swap that for "the 500 most recent
// events, address unfiltered", which can starve out a selective address
// that only appears further back than 500 events of unrelated traffic.
//
// So: whichever of srcQuery/dstQuery parses as a plain IP or CIDR is sent
// as `ip` too (internal/api/rest.go's parseQuery, unchanged) -- store.Query.IP
// matches either side, so it is always a *superset* of what the
// client-side matcher (lib/addressMatch.ts) then narrows to for its own
// side. Never a false negative, only ever "the server did slightly less
// narrowing than the one field alone needed". If both boxes hold an
// address, only one can be forwarded (the store's `ip` param carries a
// single value) -- srcQuery wins arbitrarily, matching the row's own
// left-to-right column order; either choice is still a valid superset,
// since the client re-applies both sides' matchers regardless of what the
// server already excluded.
//
// Everything else this issue added -- srcQuery/dstQuery holding a name or
// label fragment, srcCountry/dstCountry, and text in the Port box -- has
// no server-side match at all: parseQuery has no concept of a resolved
// label, a GeoIP country code, or a port's display name. Those still
// round-trip through the URL for bookmarking, but the request they
// produce is genuinely broader (the 500 most recent events, that one
// field unfiltered) until a future change teaches store.Query/parseQuery
// about them -- this issue's contract was the bar, not the query engine.
// refetchWithFilters() re-applies the full client-side filter to
// whatever comes back regardless, so nothing unfiltered ever reaches the
// screen; the cost is confined to how deep into the retained buffer a
// label/country/text-port search can actually reach.
export function buildQuery(filters: Partial<Filters> & { limit?: number; sinceId?: number }): string {
  const params = new URLSearchParams()
  if (filters.device) params.set('device', filters.device)
  if (filters.action) params.set('action', filters.action)
  if (filters.protocol) params.set('protocol', filters.protocol)
  if (filters.chain) params.set('chain', filters.chain)
  if (filters.interface) params.set('interface', filters.interface)
  if (filters.srcQuery) params.set('srcQuery', filters.srcQuery)
  if (filters.dstQuery) params.set('dstQuery', filters.dstQuery)
  const srcAddr = filters.srcQuery ? asAddressOrCidr(filters.srcQuery) : null
  const dstAddr = filters.dstQuery ? asAddressOrCidr(filters.dstQuery) : null
  if (srcAddr) {
    params.set('ip', srcAddr)
  } else if (dstAddr) {
    params.set('ip', dstAddr)
  }
  // Only forwarded when it parses as the plain integer parseQuery expects
  // (see internal/api/rest.go) -- #438 lets this field hold text (a
  // service name, an operator label), and the server 400s on anything it
  // can't strconv.Atoi, which would turn a text port search into a failed
  // refetch (appState.fetchFailed) instead of the client-side-only match
  // it should be.
  if (filters.port && /^\d+$/.test(filters.port)) params.set('port', filters.port)
  if (filters.srcScope) params.set('srcScope', filters.srcScope)
  if (filters.dstScope) params.set('dstScope', filters.dstScope)
  if (filters.srcCountry) params.set('srcCountry', filters.srcCountry)
  if (filters.dstCountry) params.set('dstCountry', filters.dstCountry)
  if (filters.rule) params.set('rule', filters.rule)
  if (filters.rule && filters.ruleRegex) params.set('ruleRegex', 'true')
  if (filters.limit) params.set('limit', String(filters.limit))
  if (filters.sinceId) params.set('sinceId', String(filters.sinceId))
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export async function fetchEvents(
  filters: Partial<Filters> & { limit?: number; sinceId?: number } = {},
): Promise<EventsResult> {
  const res = await fetch(`/api/events${buildQuery(filters)}`)
  if (!res.ok) throw new ApiError(`fetchEvents: ${res.status}`, res.status)
  return res.json()
}

// fetchEventsWindow is fetchEvents' own since/until window (already
// parsed server-side by internal/api/rest.go's parseQuery -- see
// store.Query.Since/Until), kept separate from buildQuery/fetchEvents
// rather than adding since/until to Filters: those params round-trip
// through the URL for a bookmarked/shared filter set, and a time window
// is not a filter a person sets and keeps -- it is the fall's (#616) own
// SPAN control asking for a longer look than the client-buffered events
// in appState.events cover.
export async function fetchEventsWindow(params: {
  since?: string
  until?: string
  limit?: number
}): Promise<EventsResult> {
  const qs = new URLSearchParams()
  if (params.since) qs.set('since', params.since)
  if (params.until) qs.set('until', params.until)
  if (params.limit) qs.set('limit', String(params.limit))
  const q = qs.toString()
  const res = await fetch(`/api/events${q ? `?${q}` : ''}`)
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// fetchFlagEpisode is the docket drawer's bounded look at a flag's own
// events (#633): the #29 around+window lookback centred on the flag's
// lastSeen, narrowed to whatever the flag's target maps onto (ip, port,
// rule or device -- the same mapping Flags.svelte's open-in-stream
// uses). global_spike and new_device pass no narrowing at all, which is
// honest for both: a network-wide surge *is* everything in the window,
// and a MAC target has no server-side match (see buildQuery's comment).
export async function fetchFlagEpisode(params: {
  ip?: string
  port?: string
  rule?: string
  device?: string
  around: string
  window: string
  limit?: number
}): Promise<EventsResult> {
  const qs = new URLSearchParams()
  if (params.ip) qs.set('ip', params.ip)
  if (params.port) qs.set('port', params.port)
  if (params.rule) qs.set('rule', params.rule)
  if (params.device) qs.set('device', params.device)
  qs.set('around', params.around)
  qs.set('window', params.window)
  if (params.limit) qs.set('limit', String(params.limit))
  const res = await fetch(`/api/events?${qs}`)
  if (!res.ok) throw new ApiError(`fetchFlagEpisode: ${res.status}`, res.status)
  return res.json()
}

export async function fetchDevices(): Promise<Device[]> {
  const res = await fetch('/api/devices')
  if (!res.ok) throw new ApiError(`fetchDevices: ${res.status}`, res.status)
  const body = await res.json()
  return body.devices ?? []
}

// fetchNetworks reads networks.home (#1481), the configured inside
// ranges isPublicIp honours alongside the private ones.
export async function fetchNetworks(): Promise<string[]> {
  const res = await fetch('/api/networks')
  if (!res.ok) throw new ApiError(`fetchNetworks: ${res.status}`, res.status)
  const body = await res.json()
  return body.home ?? []
}

// createDevice is the router ledger's first step (#1284): naming a
// router is what creates it, so the name field and the create are one
// act. Admin-only server-side, same gate as every other write here.
export async function createDevice(name: string): Promise<Device | string> {
  const res = await postJSON('/api/devices', { name })
  if (res.ok) return res.json()
  return (await errorText(res)) || `createDevice: ${res.status}`
}

// mintEnrolment mints the short-lived token the Send logs step writes
// into its last logging line (#1281). Re-minting is what Reroll does --
// the same call, which is why there is no second endpoint for it. The
// value comes back once; the server keeps only its hash.
export async function mintEnrolment(
  device: string,
  password: string,
  expectedAddress: string,
): Promise<EnrolmentToken | string> {
  const res = await postJSON(`/api/devices/${encodeURIComponent(device)}/enrolment`, {
    password,
    expectedAddress,
  })
  if (res.ok) return res.json()
  return (await errorText(res)) || `mintEnrolment: ${res.status}`
}

// rebindEnrolment points a pending enrolment window at a different
// address without touching the token (#1291, ruling 23a) -- the
// one-click recovery when the operator named the wrong address and
// their router was turned away at accept. The token keeps its value
// and expiry, so nothing is pasted into the router a second time. The
// server only accepts an address already in the refused-senders list.
export async function rebindEnrolment(device: string, address: string): Promise<string | null> {
  const res = await postJSON(`/api/devices/${encodeURIComponent(device)}/enrolment/address`, {
    address,
  })
  if (res.ok) return null
  return (await errorText(res)) || `rebindEnrolment: ${res.status}`
}

// burnEnrolment retires a minted token without using it. No surface
// reaches for it yet -- the ledger's own Reroll re-mints rather than
// burning, and closing the modal deliberately leaves a live token
// standing, because a router still on its way to enrolling is progress
// the record says closing must not lose. Kept as the typed client for
// the endpoint the contract defines.
export async function burnEnrolment(device: string): Promise<string | null> {
  const res = await deleteJSON(`/api/devices/${encodeURIComponent(device)}/enrolment`)
  if (res.ok) return null
  return (await errorText(res)) || `burnEnrolment: ${res.status}`
}

// deleteDevice removes a router this registry itself created -- Create
// or a pushing ingest token, never a config.yaml declaration, which the
// server refuses with ErrDeviceConfigured (#1369). Clears its enrolled
// address and any pending enrolment token along with it; its events are
// untouched. Same null-on-success, message-on-failure shape as
// burnEnrolment above.
export async function deleteDevice(device: string): Promise<string | null> {
  const res = await deleteJSON(`/api/devices/${encodeURIComponent(device)}`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteDevice: ${res.status}`
}

// fetchRefusedSenders reads the addresses whose lines were dropped for
// not being any router's enrolled address (#1281). Read by the wizard's
// Send logs step while it waits, and by the fleet's own strip.
export async function fetchRefusedSenders(): Promise<RefusedSender[]> {
  const res = await fetch('/api/devices/refused')
  if (!res.ok) throw new ApiError(`fetchRefusedSenders: ${res.status}`, res.status)
  const body = await res.json()
  // The contract is a bare array; the envelope form is read too so this
  // does not break if the endpoint grows one, the way /api/devices has.
  return Array.isArray(body) ? body : (body.refused ?? [])
}

// fetchUnattributedSources serves the other half of the one device
// registry (#1170): GET /api/devices' `unattributed` list -- the syslog
// sources no router has claimed, which the server no longer invents a
// device row for. fetchDevices above deliberately keeps its exact
// signature, so every existing caller and test mock stays untouched.
export async function fetchUnattributedSources(): Promise<UnattributedSource[]> {
  const res = await fetch('/api/devices')
  if (!res.ok) throw new ApiError(`fetchUnattributedSources: ${res.status}`, res.status)
  const body = await res.json()
  return body.unattributed ?? []
}

// fetchDeviceMACs serves the persisted MAC-registry history (issue #675:
// internal/device.MACRegistry via GET /api/devices/macs) -- the source
// for the Entities page's named-things table's mac/first-seen/last-seen
// columns, joined client-side against a host entity's own IP key by
// MACRegistryEntry.lastIp.
export async function fetchDeviceMACs(): Promise<MACRegistryEntry[]> {
  const res = await fetch('/api/devices/macs')
  if (!res.ok) throw new ApiError(`fetchDeviceMACs: ${res.status}`, res.status)
  const body = await res.json()
  return body.macs ?? []
}

// fetchRules serves every rule label mikroview has ever seen fire (issue
// #103's internal/rules.Store, via GET /api/rules) -- issue #109's
// "discovered but unnamed rules" source for the Entities panel, the same
// role fetchDevices already plays for auto-discovered hosts.
export async function fetchRules(): Promise<RuleUsage[]> {
  const res = await fetch('/api/rules')
  if (!res.ok) throw new ApiError(`fetchRules: ${res.status}`, res.status)
  const body = await res.json()
  return body.rules ?? []
}

export async function fetchHealthz(): Promise<Healthz> {
  const res = await fetch('/api/healthz')
  if (!res.ok) throw new ApiError(`fetchHealthz: ${res.status}`, res.status)
  return res.json()
}

export async function fetchStats(): Promise<Stats> {
  const res = await fetch('/api/stats')
  if (!res.ok) throw new ApiError(`fetchStats: ${res.status}`, res.status)
  return res.json()
}

// fetchStatsTops serves #644 round 21's top-port/top-talker table
// columns (internal/api/rest.go's handleStatsTops) -- deliberately a
// separate call from fetchStats, not folded into it: see that handler's
// own doc comment for why. Fetched only by Metrics.svelte, on its own
// interval scoped to while that page is open, rather than riding
// App.svelte's global STATS_REFRESH_MS poll that runs regardless of
// which page is showing.
export async function fetchStatsTops(): Promise<HourTopBucket[]> {
  const res = await fetch('/api/stats/tops')
  if (!res.ok) throw new ApiError(`fetchStatsTops: ${res.status}`, res.status)
  const body = await res.json()
  return body.tops ?? []
}

// The device dossier (#410): everything mikroview already knows about
// one address, assembled server-side. Never a 404 -- an address nobody
// has heard of comes back as a dossier that says so, block by block --
// so any non-2xx here is a real failure and the card offers try again.
export async function fetchHostDossier(ip: string): Promise<HostDossier> {
  const res = await fetch(`/api/hosts/${encodeURIComponent(ip)}/dossier`)
  if (!res.ok) throw new ApiError(`fetchHostDossier: ${res.status}`, res.status)
  return res.json()
}

export async function lookupIp(ip: string): Promise<ReputationResult> {
  const res = await fetch(`/api/lookup/ip/${encodeURIComponent(ip)}`)
  if (!res.ok) throw new ApiError(`lookupIp: ${res.status}`, res.status)
  return res.json()
}

// The pushed firewall rule / NAT tables (issue #186 step 4) -- read from
// mikroview's own local store, never the router. `available: false`
// means that device has never pushed this table, which the UI shows as
// "no data pushed yet" rather than an empty table pretending to be real.
export interface RouterFilterRule {
  ordinal: number
  // RouterOS's own .id for the rule ("*1A"), which a rule with no comment
  // of its own is found by (#1627). Absent or '' from an older setup block.
  id?: string
  comment: string
  chain: string
  action: string
  srcAddressList: string
  logPrefix: string
  // Whether this rule logs at all -- internal/engine/coverage.go's own
  // "only ever claim a definite answer" truth, reused by the fall (#616)
  // to tell a dark (unlogged) boundary from a merely quiet one instead of
  // guessing.
  log: boolean
  // #408's schema fields. Optional because a router whose push script
  // predates them sends nothing. The interfaces and dstPort/protocol
  // feed the topography's policy edges (#628); the rest is typed so the
  // data is not lost on the way in.
  connectionState?: string[]
  inInterface?: string
  outInterface?: string
  // RouterOSPortSpec on the wire: a single port serialises as a JSON
  // number, a list or range as the string RouterOS prints ("80,443").
  dstPort?: number | string
  protocol?: string
  srcAddress?: string
  dstAddress?: string
  // Optional for the same reason as the fields above: a push made before
  // #701 asked for it sends nothing, and absent must not read as
  // "disabled". Counting enabled rules therefore tests `=== true`
  // rather than falsiness.
  disabled?: boolean
  // packets/bytes (#435 decision 4, contract §1) are RouterOS's own
  // counters for this rule -- kept whether or not it logs, which is what
  // lets Log every rule show "fired N times" as the cost of switching
  // logging on before it is switched on. Optional for the same reason as
  // the fields above: a push predating #435 sends nothing.
  packets?: number
  bytes?: number
  // A row RouterOS made itself (#1577): with fasttrack on, a "special
  // dummy rule to show fasttrack counters" sits first in the table.
  // /export leaves it out; it stays in the push so the table arrives
  // whole, and is never proposed. Absent from an older
  // push script, which reads as false.
  dynamic?: boolean
}

// The NAT record's full rule anatomy (#408) plus the operator-set
// log-prefix (#445). The two feed the popup's two different answers:
// logPrefix names the rule outright when the operator tagged it, and the
// anatomy is what an *untagged* translation is narrowed against -- see
// lib/natMatch.ts. Everything below `action` is optional because a push
// script predating either change simply sends nothing, which the popup
// reports as such rather than treating an absent field as a mismatch.
export interface RouterNatRule {
  ordinal: number
  comment: string
  chain: string
  action: string
  logPrefix?: string
  toAddresses?: string
  toPorts?: string
  dstPort?: string
  protocol?: string
  inInterface?: string
  outInterface?: string
  srcAddress?: string
  dstAddress?: string
  disabled?: boolean
  dynamic?: boolean
}

// The pushed /ip/address table (issue #627) -- an interface's own
// configured address, distinct from RouterFilterRule/RouterNatRule and
// from the ARP/DHCP tables' observed-elsewhere addresses.
export interface RouterIPAddress {
  address: string
  network: string
  interface: string
  comment: string
}

export interface RouterTable<T> {
  available: boolean
  updatedAt?: string
  rules: T[]
  // The filter table's only (#1529): the per-rule log-prefix the server
  // assigns each rule, keyed by ordinal ('' for a rule with no code), and
  // the ordinals still wearing their action's class prefix (D|drop|).
  // Absent when nothing was pushed.
  prefixes?: Record<string, string>
  renames?: number[]
}

export async function fetchRouterRules(device: string): Promise<RouterTable<RouterFilterRule>> {
  const res = await fetch(`/api/routeros/${encodeURIComponent(device)}/rules`)
  if (!res.ok) throw new ApiError(`fetchRouterRules: ${res.status}`, res.status)
  return res.json()
}

export async function fetchRouterNat(device: string): Promise<RouterTable<RouterNatRule>> {
  const res = await fetch(`/api/routeros/${encodeURIComponent(device)}/nat`)
  if (!res.ok) throw new ApiError(`fetchRouterNat: ${res.status}`, res.status)
  return res.json()
}

export async function fetchRouterAddresses(device: string): Promise<RouterTable<RouterIPAddress>> {
  const res = await fetch(`/api/routeros/${encodeURIComponent(device)}/addresses`)
  if (!res.ok) throw new ApiError(`fetchRouterAddresses: ${res.status}`, res.status)
  return res.json()
}

// fetchRouterWireguard and fetchRouterPPPActive are #866's own readers
// of issue #874's ingest: the city's footbridges (lib/tunnels.svelte.ts)
// are the first caller of either.
export async function fetchRouterWireguard(device: string): Promise<RouterWireguardTunnels> {
  const res = await fetch(`/api/routeros/${encodeURIComponent(device)}/wireguard`)
  if (!res.ok) throw new ApiError(`fetchRouterWireguard: ${res.status}`, res.status)
  return res.json()
}

export async function fetchRouterPPPActive(device: string): Promise<RouterPPPActive> {
  const res = await fetch(`/api/routeros/${encodeURIComponent(device)}/ppp-active`)
  if (!res.ok) throw new ApiError(`fetchRouterPPPActive: ${res.status}`, res.status)
  return res.json()
}

// Per-tunnel state derived server-side from the pushed WireGuard tables
// (issue #874, City 9's ingest side): a peer is "up" when its last
// handshake was under three minutes old at push time, an interface is
// "up" if any of its peers is, and "unknown" means the wireguard-peer
// kind has never been pushed for this device at all -- never a guessed
// down. A peer belongs to the interface its own pushed "interface"
// property names; a push script old enough to omit that property leaves
// every peer unattributed, and the server then lists every peer under
// every interface rather than none (see the doc comment on
// wireguardInterfaceView). The city's WireGuard footbridges read this
// through tunnels.svelte.ts (#866); #877 draws the same state as the
// topography's tunnel node.
export interface RouterWireguardPeer {
  publicKey: string
  allowedAddress: string[]
  endpointAddress: string
  comment: string
  lastHandshake?: string
  currentEndpointAddress?: string
  rx?: number
  tx?: number
  disabled?: boolean
  state: 'up' | 'down'
  since?: string
}

export interface RouterWireguardInterface {
  name: string
  comment: string
  publicKey: string
  listenPort: number
  state: 'up' | 'down' | 'unknown'
  peers: RouterWireguardPeer[]
}

export interface RouterWireguardTunnels {
  available: boolean
  updatedAt?: string
  peersAvailable: boolean
  peersUpdatedAt?: string
  interfaces: RouterWireguardInterface[]
}

// One currently active /ppp/active session (issue #874) -- covers
// L2TP, PPTP, SSTP and OVPN alike, all surfaced through the same
// RouterOS menu. A row exists here only while RouterOS considers the
// session active, so presence in this list is itself the up signal; a
// tunnel name a caller already knows about from elsewhere that is not
// present here reads as down.
export interface RouterPPPSession {
  name: string
  service: string
  address: string
  callerId: string
  uptime: string
  state: 'up'
  since?: string
}

export interface RouterPPPActive {
  available: boolean
  updatedAt?: string
  sessions: RouterPPPSession[]
}

// Mirrors internal/api/flags.go's handleFlagsList response: the flag
// list plus the last hour of newly-raised-episode counts by type (see
// FlagTimeBucket) for the metrics page -- one endpoint, same convention
// GET /api/stats already uses for its own timeSeries field.
export interface FlagsResponse {
  flags: Flag[]
  timeSeries: FlagTimeBucket[]
  // Whether any enabled detection is still warming (#768) -- the
  // learning shelf's "why is mikroview silent" signal, carried on this
  // response since the owner moved it off GET /api/definitions
  // (2026-09-02). undefined means the server could not say (no live
  // engine wired, or an older build): the shelf then makes no claim
  // rather than a false one.
  baselinesWarming?: boolean
}

export async function fetchFlags(): Promise<FlagsResponse> {
  const res = await fetch('/api/flags')
  if (!res.ok) throw new ApiError(`fetchFlags: ${res.status}`, res.status)
  const body = await res.json()
  return {
    flags: body.flags ?? [],
    timeSeries: body.timeSeries ?? [],
    // Left undefined unless the server actually sent a boolean --
    // absence is its own answer here, never coerced to false.
    baselinesWarming: typeof body.baselinesWarming === 'boolean' ? body.baselinesWarming : undefined,
  }
}

// clearAllFlags clears every currently-active flag in one request
// (issue #198's "Clear all"). It records no judgement and no
// expectation, and there is no bulk variant that does (see
// internal/flags.Store.ClearAll's doc comment for why). Returns how many
// were actually cleared, so the caller can refresh() rather than guess.
export async function clearAllFlags(): Promise<number> {
  const res = await postJSON('/api/flags/clear-all')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  const body = await res.json()
  return body.cleared ?? 0
}

// clearIngestLoss (#1015) zeroes the four server-side ingest-loss
// totals, their episodes and lastAt, and both host records -- the
// drawer's "Clear all". Same role gate and CSRF header as
// clearAllFlags/postJSON above (internal/api/flags.go:212-217's pattern,
// reused for internal/api's ingest-loss handler).
export async function clearIngestLoss(): Promise<void> {
  const res = await postJSON('/api/syslog/loss/clear')
  if (!res.ok) throw new ApiError(`clearIngestLoss: ${res.status}`, res.status)
}

// setFlagVerdict (#640) records an operator's judgement, and is the only
// way one flag leaves the inbox: expected, checked and resolved clear it
// server-side as part of the same request, investigate does not, and
// expected additionally records the expectation that suppresses further
// firings of the pair (see the Verdict type for the semantics). Returns
// the updated flag so the caller can reconcile its optimistic guess
// (verdictBy in particular) against the server's canonical value.
//
// Sent at once, not deferred behind Undo's window -- see
// flagsState.judgeAndClear's own doc comment for why an earlier,
// deferred version of this call lost verdicts silently on a reload.
// note (#1232) is whatever the operator had written in the drawer's box
// when they clicked the verdict, and is always optional: it travels in
// the same request so there is never a moment where the judgement is
// recorded and the reason for it is not.
export async function setFlagVerdict(id: string, verdict: Verdict, note = ''): Promise<Flag> {
  const res = await postJSON(`/api/flags/${encodeURIComponent(id)}/verdict`, { verdict, note })
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// updateFlagNote (#1232) edits the note on a flag that already carries a
// verdict -- the owner's "we should be able to edit". Sending "" is how
// the words are taken back. Same access tier as setFlagVerdict above;
// 404s on an unknown id, and 409s on a flag with no verdict for the note
// to belong to, which the drawer never offers a box for.
export async function updateFlagNote(id: string, note: string): Promise<Flag> {
  const res = await putJSON(`/api/flags/${encodeURIComponent(id)}/note`, { note })
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// deleteFlagVerdict (#638) is Undo: removes the verdict, un-clears the
// flag and -- for an expected verdict -- withdraws the expectation it
// recorded (#640). Same access tier as setFlagVerdict above; 404s on an
// unknown id, same as every other per-flag endpoint in this file.
// The path is "verdict/{id}", mirroring definitions/tokens rather than
// the POST above: net/http.ServeMux refuses to register
// DELETE /api/flags/{id}/verdict alongside a literal-then-wildcard
// sibling under /api/flags/, since a path matching both makes neither
// pattern more specific.
export async function deleteFlagVerdict(id: string): Promise<Flag> {
  const res = await deleteJSON(`/api/flags/verdict/${encodeURIComponent(id)}`)
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// fetchExpectations/forgetExpectation (#640) back the expectations
// ledger on the watchers station -- every expectation this deployment
// has recorded, with its size, absorbed count and age. Viewer-readable
// and user-writable, because the operator who can say Expected can take
// it back.
export async function fetchExpectations(): Promise<Exclusion[]> {
  const res = await fetch('/api/flags/expectations')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  const body = await res.json()
  return body.expectations ?? []
}

// Returns null on success and the server's own refusal text otherwise,
// the same convention updateDefinition/resetDefinition use, so the row
// can show what the server said rather than a status code. 404 is a
// real answer here (the entry was already forgotten elsewhere), not a
// silent success -- see internal/api's handleExpectationForget.
export async function forgetExpectation(id: string): Promise<string | null> {
  const res = await deleteJSON(`/api/flags/expectations/${encodeURIComponent(id)}`)
  if (res.ok) return null
  return (await errorText(res)) || `forgetExpectation: ${res.status}`
}

export async function fetchAuthSession(): Promise<AuthSession> {
  const res = await fetch('/api/auth/session')
  if (!res.ok) throw new ApiError(`fetchAuthSession: ${res.status}`, res.status)
  return res.json()
}

// register/login return the error message text on failure (shown
// directly in the form) rather than throwing -- a wrong password is an
// expected, common outcome for these two calls, not an exceptional one.
//
// #1415: the first admin also needs the one-time setup code the server
// printed in its log. A wrong one is a 401 whose plain body is the
// screen's own copy, shown unchanged like every other refusal here.
export async function register(username: string, password: string, setupCode: string): Promise<string | null> {
  const res = await postJSON('/api/auth/register', { username, password, setupCode })
  if (res.ok) return null
  return (await errorText(res)) || `register: ${res.status}`
}

// A correct password on an account holding an active second factor
// (#1249) does not sign the caller in: handleAuthLogin sets a short-lived
// pending cookie instead of a session and answers with the methods still
// owed, never a 4xx -- the password itself was right. login() below
// tells that apart from a plain failure by reading the body only once
// the request has already succeeded.
export interface LoginPendingFactor {
  secondFactor: string[]
  // #1250: present iff 'passkey' is listed in secondFactor -- the origin
  // this account's passkeys were registered under, so AuthScreen can
  // decide whether *this* browser, at *this* address, can actually use
  // one before offering the button (see lib/passkeys.svelte.ts's
  // capability check).
  passkeyOrigin?: string
}

export async function login(username: string, password: string): Promise<LoginPendingFactor | string | null> {
  const res = await postJSON('/api/auth/login', { username, password })
  if (!res.ok) {
    const { detail, kind } = await readError(res)
    return kind === 'sign-in-refused' ? SIGN_IN_HELD : detail || `login: ${res.status}`
  }
  // Ordinary success carries no body -- res.json() would throw on the
  // empty string, which the catch below reads as "nothing pending",
  // same as an older server that predates this field entirely.
  const body = await res.json().catch(() => null)
  // #1250: an account whose only factor is a stale passkey answers with
  // an *empty* secondFactor array rather than omitting it -- the design
  // is explicit that the password still never creates a session there.
  // So the presence of the array is what means "pending", not its
  // length; a length check here used to read that empty-list case as an
  // ordinary success, which would have opened the app on a password
  // alone.
  if (body && Array.isArray(body.secondFactor)) {
    return { secondFactor: body.secondFactor, passkeyOrigin: body.passkeyOrigin }
  }
  return null
}

// submitLoginFactor is the second step (#1249): POST /api/auth/login/factor,
// carried by the pending cookie login() above triggered rather than any
// session -- there isn't one yet. A recovery code is accepted in the same
// box; the server tells the two apart, not this call.
//
// #1446: a right code from a browser or country the account does not
// remember signs nobody in while it holds a usable passkey. That answer is
// LoginProve, and the passkey finishes it (beginPasskeyProve below).
export interface LoginProve {
  prove: 'passkey'
  passkeyOrigin?: string
}

export async function submitLoginFactor(code: string): Promise<LoginProve | string | null> {
  const res = await postJSON('/api/auth/login/factor', { code })
  if (!res.ok) return loginStepRefusal(res, 'submitLoginFactor')
  let body: Partial<LoginProve> | null = null
  try {
    body = await res.json()
  } catch {
    // no body: signed in, as login() above reads it
  }
  return body?.prove ? { prove: 'passkey', passkeyOrigin: body.passkeyOrigin } : null
}

// #1446: what login and the factor step answer when every credential was
// right but the sign-in was held (gauntlet's 403 #sign-in-refused). A
// sentinel, never shown: the door has its own words for it.
export const SIGN_IN_HELD = 'sign-in held'

// The sentinel loginStepRefusal returns once the 5-minute pending-login
// cookie has already expired or was never sent (gauntlet's #step-expired)
// -- exported so authState can tell that apart from an ordinary wrong code
// or a refused passkey assertion (both 401 too, from the same route,
// with no other distinguishing signal) and bounce back to the password
// form instead of leaving the code box up with no session left to
// complete.
export const PENDING_LOGIN_EXPIRED = 'sign in again'

// #1202 U11: on login/factor a #step-expired answering a PASSKEY assertion
// means only the passkey ceremony lapsed -- the pending login still holds,
// so the caller starts the passkey step again (login/factor/begin). A
// begin answering #step-expired is PENDING_LOGIN_EXPIRED: the login is gone.
export const PASSKEY_STEP_EXPIRED = 'That passkey prompt ran out of time. Trying your passkey again.'

// #1202: gauntlet marks the same refusal with a problem type ending
// #step-expired, whatever its detail says; PENDING_LOGIN_EXPIRED is the
// sentinel handed on to the caller. Decided by the type alone, so a plain
// wrong-code refusal is never mistaken for an expired step.
async function loginStepRefusal(res: Response, name: string): Promise<string> {
  const { detail, kind } = await readError(res)
  if (kind === 'step-expired') return PENDING_LOGIN_EXPIRED
  if (kind === 'sign-in-refused') return SIGN_IN_HELD
  return detail || `${name}: ${res.status}`
}

// #1202: what the enrolment calls answer (as text, not thrown) when
// gauntlet says a step of the setup ran out: problem type #step-expired
// -- the scanned secret older than ten minutes, the passkey ceremony
// gone, or the held first factor deleted after ten minutes unconfirmed.
// Nothing was saved; the way on is to begin the setup again. Compared by
// identity (===) the way PENDING_LOGIN_EXPIRED is, so callers can tell it
// from an ordinary refusal's words.
export const STEP_EXPIRED = 'That setup ran out of time, so nothing was saved. Please start again.'

// beginPasskeyLogin/submitPasskeyLoginAssertion are the passkey half of
// the same second step (#1250), carried by the same pending cookie as
// submitLoginFactor above -- the two are alternatives, not a sequence.
// The begin response is the go-webauthn library's own
// protocol.CredentialAssertion JSON, {"publicKey": <request options>} --
// handed straight to PublicKeyCredential.parseRequestOptionsFromJSON by
// lib/passkeys.svelte.ts, never hand-decoded here.
export interface PasskeyCeremonyBegin {
  publicKey: unknown
}

export async function beginPasskeyLogin(): Promise<PasskeyCeremonyBegin | string> {
  const res = await postJSON('/api/auth/login/factor/begin')
  if (res.ok) return res.json()
  return loginStepRefusal(res, 'beginPasskeyLogin')
}

// assertion is credential.toJSON() from navigator.credentials.get() --
// the browser's own AuthenticationResponseJSON shape, forwarded as-is.
export async function submitPasskeyLoginAssertion(assertion: unknown): Promise<string | null> {
  const res = await postJSON('/api/auth/login/factor', { assertion })
  if (res.ok) return null
  const refusal = await loginStepRefusal(res, 'submitPasskeyLoginAssertion')
  return refusal === PENDING_LOGIN_EXPIRED ? PASSKEY_STEP_EXPIRED : refusal
}

// #1446: the passkey that settles a held sign-in, after a code or after
// SSO. The same two calls as the pair above on their own routes, with the
// same two meanings of #step-expired. The cookie set at the hold says
// which sign-in it is, so nothing here names an account.
export async function beginPasskeyProve(): Promise<PasskeyCeremonyBegin | string> {
  const res = await postJSON('/api/auth/login/prove/begin')
  if (res.ok) return res.json()
  return loginStepRefusal(res, 'beginPasskeyProve')
}

export async function submitPasskeyProve(assertion: unknown): Promise<string | null> {
  const res = await postJSON('/api/auth/login/prove', { assertion })
  if (res.ok) return null
  const refusal = await loginStepRefusal(res, 'submitPasskeyProve')
  return refusal === PENDING_LOGIN_EXPIRED ? PASSKEY_STEP_EXPIRED : refusal
}

// #1446: the one-time code MikroView writes to its log when it holds the
// only admin who could act. Sent as typed (the server takes it with or
// without dashes, in either case) and alone: the cookie names the sign-in.
export const ESCAPE_EXPIRED = 'That code has run out, or none was written for this browser. Sign in again first.'

export async function submitEscapeCode(code: string): Promise<string | null> {
  const res = await postJSON('/api/auth/login/escape', { code })
  if (res.ok) return null
  const refusal = await loginStepRefusal(res, 'submitEscapeCode')
  return refusal === PENDING_LOGIN_EXPIRED ? ESCAPE_EXPIRED : refusal
}

// The sentinel enrolTOTP and beginPasskeyRegistration return for a wrong
// password (gauntlet's #invalid-credentials; #1418, #1422) -- exported so enrolTOTP/beginPasskeyRegistration below can tell
// that apart from the "session is gone" 401 they used to treat every 401
// as, the same way PENDING_LOGIN_EXPIRED lets submitLoginFactor tell its
// own two 401s apart.
export const INCORRECT_PASSWORD = 'incorrect password'

// #1582: the sentinel for a first-factor call made without a password once
// the 5-minute window has run out (gauntlet's #password-required). Not a
// wrong password: the screen falls back to asking for one, with no
// wrong-password wording.
export const PASSWORD_REQUIRED = 'password required'

function isPasswordRequired({ kind }: ReadError): boolean {
  return kind === 'password-required'
}

// #1202: gauntlet marks a wrong password at a re-check with a problem
// type ending #invalid-credentials, whatever its detail says. The type
// decides alone, so another 401 class whose detail happens to read
// "incorrect password" -- or #password-required, which is not a wrong
// password -- is never treated as one.
function isIncorrectPassword({ kind }: ReadError): boolean {
  return kind === 'invalid-credentials'
}

// The refusal of a forced-enrolment begin call: a wrong password and a
// missing one (#1582) come back as text for the form to show; any other 401
// is the session being gone and is thrown for the caller to route to sign-in.
async function forcedEnrolRefusal(res: Response, name: string): Promise<string> {
  if (res.status === 401) {
    const err = await readError(res)
    if (isIncorrectPassword(err)) return INCORRECT_PASSWORD
    if (isPasswordRequired(err)) return PASSWORD_REQUIRED
    throw new ApiError(err.detail.trim() || `${name}: ${res.status}`, res.status)
  }
  return (await errorText(res)) || `${name}: ${res.status}`
}

// enrolTOTP mints a pending secret and returns the otpauth:// URI to draw
// (#1249). Not active until confirmTOTP below verifies a code against
// it -- calling this again before confirming replaces the pending secret,
// which is what lets AuthenticatorOverlay's "scan didn't work, try again"
// just call it a second time rather than needing a dedicated retry route.
//
// #1582: inside the 5-minute window after sign-in the password may be left
// out; outside it, a missing password comes back as PASSWORD_REQUIRED.
//
// #1418/#1422: starting enrolment is gated by the caller's current
// password, re-checked on the same budget handleTOTPDelete already uses --
// a signed-in session alone must not be enough to mint this account's
// first factor (which also revokes every other session) from a stolen
// cookie. A wrong password or a spent re-check budget both come back as
// plain text (shown in the form, same as a wrong TOTP code), never
// thrown -- the one exception to the 401 rule below. Every *other* 401 is
// never "wrong credentials": unlike login/submitLoginFactor above, every
// one of the four forced-enrolment routes (this one and the other three
// below) requires an already-authenticated session before it does
// anything else, so any other 401 can only mean that session is gone
// (most often: a second device finished enrolling first, which ends every
// other session on the account). That case is thrown, not returned as
// text, so the forced-enrolment door -- which otherwise has no way out at
// all -- can send it to authState.handleUnauthorized() instead of
// stranding the caller on an error line with nothing else on screen.
export async function enrolTOTP(password?: string): Promise<TotpEnrollment | string> {
  const res = await postJSON('/api/auth/totp/enrol', { password })
  if (res.ok) return res.json()
  return forcedEnrolRefusal(res, 'enrolTOTP')
}

// #1250: recovery codes are minted once, by whichever factor -- TOTP
// confirm or passkey register-finish -- activates first, and never
// reissued by the other. confirmTOTP below used to return the codes
// bare, unconditionally minting; now it mints only if none exist yet,
// and alreadyIssued tells the overlay to say the existing ones still
// stand rather than rendering a blank list.
export interface TotpConfirmResult {
  recoveryCodes: string[] | null
  alreadyIssued: boolean
  // #1202: gauntlet holds the account's first second factor, with its
  // codes, until confirmRecoveryCodes below says the person saved them.
  // Gauntlet sends it only when true; absent reads as false.
  pendingConfirmation?: boolean
}

// confirmTOTP activates the pending secret (#1249). Also ends every
// other session for this account server-side, the same "if you thought
// someone else had it, this ends their access too" guarantee
// changePassword already gives.
export async function confirmTOTP(code: string): Promise<TotpConfirmResult | string> {
  const res = await postJSON('/api/auth/totp/confirm', { code })
  if (res.ok) {
    const body = await res.json()
    const result: TotpConfirmResult = {
      recoveryCodes: body.recoveryCodes ?? null,
      alreadyIssued: body.alreadyIssued ?? false,
    }
    if (body.pendingConfirmation === true) result.pendingConfirmation = true
    return result
  }
  // See enrolTOTP's own comment: a wrong code answers 400, never 401, so
  // a 401 here is the session dying -- except gauntlet's typed
  // #step-expired (the secret was set more than ten minutes ago), which
  // is the setup running out, not the session: start again (#1202).
  if (res.status === 401) {
    const err = await readError(res)
    if (err.kind === 'step-expired') return STEP_EXPIRED
    throw new ApiError(err.detail || `confirmTOTP: ${res.status}`, res.status)
  }
  return (await errorText(res)) || `confirmTOTP: ${res.status}`
}

// #1253's ruling: an account may remove its own last second factor --
// the server signs the caller out immediately when that leaves none
// (every session on the account revoked, this browser's included), and
// says so back rather than answering exactly as it would have for an
// ordinary removal that leaves another factor standing. Absent (an
// older server, or the ordinary case) reads as false -- the safe
// direction to be wrong in, since it only means AuthenticatorOverlay/
// PasskeysOverlay show the ordinary "turned off" screen for a session
// that in fact no longer exists, which the next request 401s out of
// anyway rather than silently misrepresenting anything.
export interface DisableFactorResult {
  signedOut: boolean
}

// disableTOTP is the user's own way to turn a factor off, password-gated
// like changePassword -- there is deliberately no web route that can do
// this without it (#1249's "no web route clears your own factor without
// the password"); a lost phone goes through the CLI recovery path instead.
export async function disableTOTP(password: string): Promise<DisableFactorResult | string> {
  const res = await deleteJSON('/api/auth/totp', { password })
  if (!res.ok) return (await errorText(res)) || `disableTOTP: ${res.status}`
  const body = await res.json().catch(() => null)
  return { signedOut: body?.signedOut === true }
}

// regenerateRecoveryCodes mints a fresh ten recovery codes for the
// signed-in caller's own account, password-gated exactly like
// disableTOTP above (#1331). Unlike confirmTOTP/finishPasskeyRegistration,
// which end every other session, this never does -- see the server's own
// handleRecoveryCodesRegenerate comment: the set of factors protecting
// the account hasn't changed, only the spare key that stands in for one
// of them.
export async function regenerateRecoveryCodes(password: string): Promise<string[] | string> {
  const res = await postJSON('/api/auth/recovery-codes', { password })
  if (res.ok) {
    const body = await res.json()
    return body.recoveryCodes ?? []
  }
  const err = await readError(res)
  if (res.status === 401 && isIncorrectPassword(err)) return INCORRECT_PASSWORD
  return err.detail || `regenerateRecoveryCodes: ${res.status}`
}

// confirmRecoveryCodes (#1202) tells gauntlet the person saved the codes
// a held first factor came with: POST /api/auth/recovery-codes/confirm
// with an empty body. Only then does the factor go live. Called only when
// confirmTOTP or finishPasskeyRegistration answered pendingConfirmation.
// Answers:
//   null           the factor is live.
//   STEP_EXPIRED   401 #step-expired: the hold ran out and was deleted.
//   other text     409: nothing is on hold (confirmed already, or gone).
// Both texts mean the same to the caller: the held setup is over, begin
// again. Everything else is thrown as an ApiError -- a 401
// #sign-in-required (or untyped 401) is the session being gone, and a
// 403, 429 or 5xx is a failure the person can retry from the same screen.
export async function confirmRecoveryCodes(): Promise<string | null> {
  const res = await postJSON('/api/auth/recovery-codes/confirm', {})
  if (res.ok) return null
  const err = await readError(res)
  if (res.status === 401 && err.kind === 'step-expired') return STEP_EXPIRED
  if (res.status === 409) return err.detail || `confirmRecoveryCodes: ${res.status}`
  throw new ApiError(err.detail.trim() || wordsForStatus(res.status), res.status)
}

// #1202 U8: gauntlet re-checks the calling admin's own password (a rate
// limited re-check) on an admin's actions on another account, and
// MikroView does before an unlock (#1445). How their refusals read, shared
// so they cannot drift apart:
//   INCORRECT_PASSWORD  401 #invalid-credentials, whatever its detail says.
//   other text          429 too many attempts; 409 own account, last admin
//                       or an SSO-only caller -- the server's reason.
// Any other 401 (#sign-in-required, or untyped) is the session being gone,
// not a wrong password, and is thrown for the caller to route to sign-in.
async function adminRecheckRefusal(res: Response, name: string): Promise<string> {
  if (res.status === 401) {
    const err = await readError(res)
    if (isIncorrectPassword(err)) return INCORRECT_PASSWORD
    throw new ApiError(err.detail.trim() || wordsForStatus(401), 401)
  }
  return (await errorText(res)) || `${name}: ${res.status}`
}

// clearUserTOTP is the admin's side of a lost phone (#1249): DELETE
// /api/auth/users/{id}/totp turns someone else's factor off, audited
// server-side. Takes the calling admin's own password (#1202 U8, see
// adminRecheckRefusal), sent in the body and nowhere else. Refused on the
// admin's own id -- see EngineRoom's people group, which never renders the
// button on that row in the first place.
export async function clearUserTOTP(id: string, password: string): Promise<string | null> {
  const res = await deleteJSON(`/api/auth/users/${encodeURIComponent(id)}/totp`, { password })
  if (res.ok) return null
  return adminRecheckRefusal(res, 'clearUserTOTP')
}

// fetchPasskeys feeds PasskeysOverlay's list step (#1250). Q5-F2: this
// used to return failure text like PasskeysOverlay's own mutating calls
// (renamePasskey, disablePasskey), which left a 401 here read as plain
// error prose instead of routing to sign-in the way every other list
// call in this file already does -- fetchDevices/fetchUsers's own shape,
// matched here.
export async function fetchPasskeys(): Promise<PasskeySummary[]> {
  const res = await fetch('/api/auth/passkeys')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// beginPasskeyRegistration/finishPasskeyRegistration wrap the two round
// trips of the registration ceremony (#1250). The begin response is the
// go-webauthn library's own protocol.CredentialCreation JSON --
// {"publicKey": <creation options>} -- handed straight to
// PublicKeyCredential.parseCreationOptionsFromJSON by
// lib/passkeys.svelte.ts, never hand-decoded here.
//
// #1418: gated by the caller's current password, same reasoning and same
// re-check budget as enrolTOTP's own comment above -- a passkey added to
// an account with no factor yet becomes its first factor too. A wrong
// password or a spent budget come back as plain text, same exception to
// the 401-means-session-gone rule below; an SSO-only account's 409 (no
// local password to check) is returned as text the same way.
export async function beginPasskeyRegistration(password?: string): Promise<PasskeyCeremonyBegin | string> {
  const res = await postJSON('/api/auth/passkeys/register/begin', { password })
  if (res.ok) return res.json()
  // Same reasoning as enrolTOTP's own comment: this is one of the four
  // forced-enrolment routes, all of which need an existing session, so any
  // other 401 here means that session is gone, not a ceremony refusal.
  return forcedEnrolRefusal(res, 'beginPasskeyRegistration')
}

// #1250, mirroring TotpConfirmResult above: recoveryCodes is null when
// this account's codes were already minted by an earlier factor.
export interface PasskeyRegistrationFinish {
  passkey: PasskeySummary
  recoveryCodes: string[] | null
  // #1202: as TotpConfirmResult.pendingConfirmation.
  pendingConfirmation?: boolean
}

// credential is credential.toJSON() from navigator.credentials.create()
// -- the browser's own RegistrationResponseJSON shape, forwarded as-is.
export async function finishPasskeyRegistration(
  credential: unknown,
  name: string,
): Promise<PasskeyRegistrationFinish | string> {
  const res = await postJSON('/api/auth/passkeys/register/finish', { credential, name })
  if (res.ok) return res.json()
  // Same reasoning as beginPasskeyRegistration's own comment -- and as
  // confirmTOTP's: a typed #step-expired (the ceremony ran out) is "start
  // again", not a dead session (#1202).
  if (res.status === 401) {
    const err = await readError(res)
    if (err.kind === 'step-expired') return STEP_EXPIRED
    throw new ApiError(err.detail || `finishPasskeyRegistration: ${res.status}`, res.status)
  }
  return (await errorText(res)) || `finishPasskeyRegistration: ${res.status}`
}

export async function renamePasskey(id: string, name: string): Promise<string | null> {
  const res = await patchJSON(`/api/auth/passkeys/${encodeURIComponent(id)}`, { name })
  if (res.ok) return null
  return (await errorText(res)) || `renamePasskey: ${res.status}`
}

// disablePasskey is the user's own way to remove one passkey,
// password-gated like disableTOTP -- there is deliberately no web route
// that can do this without it. Same #1253 signedOut contract as
// disableTOTP's own comment describes -- removing an account's last
// passkey with no authenticator app left standing signs the caller out
// immediately too.
export async function disablePasskey(id: string, password: string): Promise<DisableFactorResult | string> {
  const res = await deleteJSON(`/api/auth/passkeys/${encodeURIComponent(id)}`, { password })
  if (!res.ok) return (await errorText(res)) || `disablePasskey: ${res.status}`
  const body = await res.json().catch(() => null)
  return { signedOut: body?.signedOut === true }
}

// clearUserPasskeys is the admin's side of a lost device (#1250): DELETE
// /api/auth/users/{id}/passkeys turns every one of someone else's
// passkeys off, audited server-side -- mirrors clearUserTOTP above,
// including the admin's own password in the body (#1202 U8) and being
// refused on the admin's own id (EngineRoom never renders the button on
// that row in the first place).
export async function clearUserPasskeys(id: string, password: string): Promise<string | null> {
  const res = await deleteJSON(`/api/auth/users/${encodeURIComponent(id)}/passkeys`, { password })
  if (res.ok) return null
  return adminRecheckRefusal(res, 'clearUserPasskeys')
}

// Change the signed-in account's own password (#294 item 4). Returns
// error text on failure, like every other mutating wrapper here.
//
// The server takes no username: it acts on the session's own account,
// deliberately, so a body cannot point this at somebody else.
export async function changePassword(currentPassword: string, newPassword: string): Promise<string | null> {
  const res = await postJSON('/api/auth/password', { currentPassword, newPassword })
  if (res.ok) return null
  return (await errorText(res)) || `changePassword: ${res.status}`
}

// Returns error text on failure, like every other mutating wrapper
// here. It used to return void and ignore the status entirely -- the one
// exception among roughly 25 -- so a failed logout was indistinguishable
// from a successful one, and authState.logout() went on to clear the
// session locally while the server still had it.
export async function logout(): Promise<string | null> {
  const res = await postJSON('/api/auth/logout')
  if (res.ok) return null
  return (await errorText(res)) || `logout: ${res.status}`
}

// signOutEverywhere is #677's sessions row -- ends every session the
// caller holds, on every device, and the server immediately issues this
// tab a fresh one (see internal/api.handleAuthLogoutAll), so unlike
// logout() above this does not leave the caller signed out.
//
// #1202 U9: an account with a local password sends its own password in
// the body (a rate-limited re-check); an SSO-only account has none and
// sends no body at all. Refusals read as adminRecheckRefusal says: a 401
// #invalid-credentials is INCORRECT_PASSWORD, a 429 its detail, and any
// other 401 is the session being gone (thrown).
export async function signOutEverywhere(password?: string): Promise<string | null> {
  const res = password === undefined
    ? await postJSON('/api/auth/logout-all')
    : await postJSON('/api/auth/logout-all', { password })
  if (res.ok) return null
  return adminRecheckRefusal(res, 'signOutEverywhere')
}

// #1283: the signed-in user's own preferences record. No record yet
// reads as version 1 with an empty prefs object -- never a 404 -- so a
// caller never has to special-case "nothing saved yet".
export async function fetchMyPreferences(): Promise<PreferencesRecord> {
  const res = await fetch('/api/me/preferences')
  if (!res.ok) throw new ApiError(`fetchMyPreferences: ${res.status}`, res.status)
  return res.json()
}

// Merges record.prefs's keys into the stored record -- record.prefs
// holds only the keys that changed since the last successful save
// (lib/preferences.svelte.ts's flush()), not the caller's whole record,
// so two tabs saving different keys don't race each other off the
// server (#1283). keepalive lets the pagehide flush outlive the page
// unload that triggers it (see putJSON's own comment on `extra`).
export async function saveMyPreferences(record: PreferencesRecord, opts: { keepalive?: boolean } = {}): Promise<string | null> {
  const res = await patchJSON('/api/me/preferences', record, opts.keepalive ? { keepalive: true } : {})
  if (res.ok) return null
  return await serverSaid(res)
}

// role chooses between the two tiers this call can create (#653).
// Admin is still not among them: mikroview has one, and the server
// refuses a request for a second (see auth.ErrSingleAdmin). Moving that
// role is CLI-only and recovery-key gated (`mikroview -transfer-admin`).
export async function createUser(
  username: string,
  password: string,
  role: 'user' | 'viewer' = 'user',
): Promise<string | null> {
  const res = await postJSON('/api/auth/users', { username, password, role })
  if (res.ok) return null
  return (await errorText(res)) || `createUser: ${res.status}`
}

export async function fetchUsers(): Promise<UserSummary[]> {
  const res = await fetch('/api/auth/users')
  if (!res.ok) throw new ApiError(`fetchUsers: ${res.status}`, res.status)
  return (await res.json()) ?? []
}

// deleteUser takes the calling admin's own password (#1202 U8), sent in
// the body and nowhere else; see adminRecheckRefusal for the refusals.
//
// #1202 U12: a 500 #partially-completed means the account WAS deleted but
// its tokens could not be revoked; USER_DELETED_TOKENS_REMAIN is the
// message for the admin, and the caller must refresh its list.
export const USER_DELETED_TOKENS_REMAIN =
  "That account was deleted, but its tokens could not be revoked. Please revoke that account's tokens by hand."

export async function deleteUser(id: string, password: string): Promise<string | null> {
  const res = await deleteJSON(`/api/auth/users/${encodeURIComponent(id)}`, { password })
  if (res.ok) return null
  if (res.status === 500) {
    const err = await readError(res)
    return err.kind === 'partially-completed' ? USER_DELETED_TOKENS_REMAIN : err.detail || `deleteUser: ${res.status}`
  }
  return adminRecheckRefusal(res, 'deleteUser')
}

// resetUserPassword is the admin's way back in for somebody who has lost
// their password (#1251). It returns the one-time code on success and
// error text otherwise, the same shape createToken uses -- and for the
// same reason: the successful answer is a credential that exists in this
// response and nowhere else. Nothing here may store it, log it or put it
// in a URL; show it once and let it go. Also takes the calling admin's own
// password (#1202 U8), likewise only in the body.
export async function resetUserPassword(id: string, password: string): Promise<PasswordResetCode | string> {
  const res = await postJSON(`/api/auth/users/${encodeURIComponent(id)}/reset-password`, { password })
  if (res.ok) return res.json()
  return adminRecheckRefusal(res, 'resetUserPassword')
}

// unlockUser lifts a lockout or a disabled sign-in (#1445). How the
// account signs in is untouched, and a held sign-in stays held.
export async function unlockUser(id: string, password: string): Promise<string | null> {
  const res = await postJSON(`/api/auth/users/${encodeURIComponent(id)}/unlock`, { password })
  if (res.ok) return null
  return adminRecheckRefusal(res, 'unlockUser')
}

// allowNextSignIn lets the account's next sign-in through from any browser
// or country, once, until the time it answers with (#1446). Lifts no lockout.
export async function allowNextSignIn(id: string, password: string): Promise<AllowedSignIn | string> {
  const res = await postJSON(`/api/auth/users/${encodeURIComponent(id)}/allow-sign-in`, { password })
  if (res.ok) return res.json()
  return adminRecheckRefusal(res, 'allowNextSignIn')
}

// setNewPasswordAfterReset is the far end of that flow, for a session
// established with a reset code. Deliberately separate from
// changePassword above rather than a variant of it with an empty
// current password: there is no current password in this state (the
// stored hash is unmatchable, and the code is already spent), so a call
// that looks like it is supplying one would be misleading at every
// reading.
export async function setNewPasswordAfterReset(newPassword: string): Promise<string | null> {
  const res = await postJSON('/api/auth/password', { newPassword })
  if (res.ok) return null
  return (await errorText(res)) || `setNewPasswordAfterReset: ${res.status}`
}

// The one definitions surface (issue #407), replacing /api/detectors and
// /api/watchlist/entries wholesale -- both are gone server-side, with no
// alias and no friendlier-error stub, so nothing below may fall back to
// them. A shipped detector and a watchlist expectation are the same
// thing to the engine, and they are one list here for the same reason:
// two endpoints over one thing is what let a detector's enabled flag and
// an entry's scope drift into two answers to the same question.
export async function fetchDefinitions(): Promise<{
  definitions: Definition[]
  coverageEvidence: CoverageEvidence
}> {
  const res = await fetch('/api/definitions')
  if (!res.ok) throw new ApiError(`fetchDefinitions: ${res.status}`, res.status)
  const body = await res.json()
  return {
    definitions: body.definitions ?? [],
    coverageEvidence: body.coverageEvidence ?? { complete: false },
  }
}

// updateDefinition sends only the fields it is given. Every field is
// optional server-side and an absent one means "leave this alone", so a
// caller toggling `enabled` cannot silently clear a definition's scope
// by not sending one.
export interface DefinitionUpdate {
  name?: string
  enabled?: boolean
  scope?: DetectorScope
  params?: Record<string, unknown>
  expectation?: WatchlistEntryRequest
  // The flag family a custom detector is filed under (#829); the empty
  // string clears the filing. Absent leaves it alone, like every other
  // field here.
  family?: string
  // A custom detector's structure -- its conditions and the aggregation
  // around them -- as the conditions editor saves it (#829). Threshold
  // and window are deliberately not in here: they are ordinary params
  // and go up under `params` above, so there is one door onto each value
  // rather than two.
  detection?: DefinitionStructureUpdate
}

export interface DefinitionStructureUpdate {
  conditions: DefinitionCondition[]
  key: string
  counting: string
  distinctField?: string
  detailTemplate: string
}

export async function updateDefinition(id: string, req: DefinitionUpdate): Promise<Definition | string> {
  const res = await putJSON(`/api/definitions/${encodeURIComponent(id)}`, req)
  if (res.ok) return await res.json()
  return (await errorText(res)) || `updateDefinition: ${res.status}`
}

// resetDefinition discards every param override in one call, putting a
// shipped definition back to exactly what it shipped with. Clearing
// every override and "reset to default" are the same state server-side,
// not two operations that could fall out of sync.
export async function resetDefinition(id: string): Promise<Definition | string> {
  const res = await postJSON(`/api/definitions/${encodeURIComponent(id)}/reset`)
  if (res.ok) return await res.json()
  return (await errorText(res)) || `resetDefinition: ${res.status}`
}

// cloneDefinition copies an expectation definition into a new one with
// its own identity. Refused server-side for a shipped detection
// definition, whose logic is compiled into the binary and keyed by its
// own id -- a copy of one would evaluate nothing.
export async function cloneDefinition(id: string, name?: string): Promise<Definition | string> {
  const res = await postJSON(`/api/definitions/${encodeURIComponent(id)}/clone`, { name: name ?? '' })
  if (res.ok) return await res.json()
  return (await errorText(res)) || `cloneDefinition: ${res.status}`
}

// fetchNameProvenance asks where the name shown for one token comes
// from, and whether labelling it here would take effect (issue #413).
// Admin-only, like the entity store it reads and the pencil that calls
// it. Always ask before offering an editable field: see NameProvenance.
//
// device scopes the router-pushed layer only, and only host names have
// one -- a rule or port lookup passes '' and loses nothing.
export async function fetchNameProvenance(
  type: EntityType,
  key: string,
  device: string,
): Promise<NameProvenance> {
  const params = new URLSearchParams({ type, key })
  if (device) params.set('device', device)
  const res = await fetch(`/api/naming/provenance?${params}`)
  if (!res.ok) throw new ApiError(`fetchNameProvenance: ${res.status}`, res.status)
  return await res.json()
}

// fetchEntities/upsertEntity/deleteEntity: admin-only CRUD over
// internal/entities' persisted (type, key) -> label/tags store (issue
// #107) -- the shared foundation a future mail-sender allowlist and
// UI-managed IP/port/rule aliasing both build on.
export async function fetchEntities(): Promise<Entity[]> {
  const res = await fetch('/api/entities')
  if (!res.ok) throw new ApiError(`fetchEntities: ${res.status}`, res.status)
  const body = await res.json()
  return body.entities ?? []
}

// upsertEntity creates a new entity, or replaces an existing one in
// place, identified by (type, key) -- used for both "add" and "edit" in
// the admin panel, mirroring the backend's own single Upsert primitive.
export async function upsertEntity(entity: Entity): Promise<string | null> {
  const res = await postJSON('/api/entities', entity)
  if (res.ok) return null
  return (await errorText(res)) || `upsertEntity: ${res.status}`
}

export async function deleteEntity(type: string, key: string): Promise<string | null> {
  const res = await deleteJSON('/api/entities', { type, key })
  if (res.ok) return null
  return (await errorText(res)) || `deleteEntity: ${res.status}`
}

// Admin-only CRUD over internal/watchlist's persisted entry set (#243) --
// what Control Ports grew into. Unlike Entities' single Upsert primitive,
// creating and updating are two separate endpoints server-side (an
// entry's id is server-generated, not an operator-chosen key), so this
// mirrors that split rather than forcing one shared function.

// WatchlistEntryRequest is the expectation block internal/api's
// expectationRequest accepts -- deliberately narrower than
// WatchlistEntry itself: observing/permitted/observed are never settable
// here, only through their own dedicated endpoints below, so a plain
// edit cannot silently wipe an entry's accumulated observations. name
// rides beside it on create, and is not part of the block itself.
export interface WatchlistEntryRequest {
  name?: string
  source?: WatchlistIdentity
  // The router address list this entry is scoped to, if any (#1077,
  // mirrors internal/watchlist.AddressListRef) -- full-replace like
  // source/destIp/ports/boundary below, so a caller editing any other
  // field must read this back off the entry it is editing and resend it
  // unchanged, or the entry silently loses its list scope. See
  // WatchlistAddressListRef's own doc comment.
  sourceList?: WatchlistAddressListRef
  destIp?: string
  ports?: number[]
  invert?: boolean
  includeStructuralNoise?: boolean
  // The (chain, inInterface, outInterface) boundary this entry is scoped
  // to, if any (#806, mirrors internal/watchlist.Boundary). Absent or
  // every field empty means unscoped, full-replace like source/destIp/
  // ports above -- see internal/api's expectationRequest.Boundary doc
  // comment for why this is not a leave-alone-on-PUT field like window.
  boundary?: WatchlistBoundary
}

// expectationBlock splits a request into the two halves the definitions
// API takes: the entry's own matching data, and the name that lives on
// the definition envelope around it.
function expectationBlock(req: WatchlistEntryRequest) {
  return {
    source: req.source ?? {},
    sourceList: req.sourceList ?? {},
    destIp: req.destIp ?? '',
    ports: req.ports ?? [],
    invert: req.invert ?? false,
    includeStructuralNoise: req.includeStructuralNoise ?? false,
    boundary: req.boundary ?? {},
  }
}

// Returns the entries and, alongside them, what can be said about
// whether anything is able to feed each one (#274). Keyed by entry id
// rather than folded into the entry: coverage is derived from what
// routers have pushed right now, not a property of the entry itself.
export async function fetchWatchlistEntries(): Promise<{
  entries: WatchlistEntry[]
  coverage: Record<string, WatchlistCoverage>
}> {
  const { definitions } = await fetchDefinitions()
  const entries: WatchlistEntry[] = []
  const coverage: Record<string, WatchlistCoverage> = {}
  for (const d of definitions) {
    if (d.intent !== 'expectation' || !d.expectation) continue
    // The definition's own name is the envelope's, not the entry's --
    // the entry carries a copy for rendering, but the server is the one
    // that decides it (an entry created with no name gets a generated
    // one), so it is read back from the definition rather than assumed.
    entries.push({ ...d.expectation, name: d.name, enabled: d.enabled })
    if (d.coverage) coverage[d.id] = d.coverage
  }
  return { entries, coverage }
}

export async function createWatchlistEntry(req: WatchlistEntryRequest): Promise<WatchlistEntry | string> {
  const res = await postJSON('/api/definitions', {
    name: req.name ?? '',
    intent: 'expectation',
    kind: 'declarative',
    expectation: expectationBlock(req),
  })
  if (res.ok) return definitionEntry(await res.json())
  return (await errorText(res)) || `createWatchlistEntry: ${res.status}`
}

export async function updateWatchlistEntry(id: string, req: WatchlistEntryRequest): Promise<WatchlistEntry | string> {
  const result = await updateDefinition(id, { name: req.name ?? '', expectation: expectationBlock(req) })
  if (typeof result === 'string') return result
  return definitionEntry(result)
}

export async function deleteWatchlistEntry(id: string): Promise<string | null> {
  const res = await deleteJSON(`/api/definitions/${encodeURIComponent(id)}`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteWatchlistEntry: ${res.status}`
}

// createCustomDetection creates an operator-authored detector from what
// the conditions editor has in it (#829). Used where cloning could not
// be: a shipped detector whose matching is Go carries no conditions to
// copy, so its copy is written here and created on the first Save rather
// than existing server-side half-built.
export async function createCustomDetection(req: {
  name: string
  family?: string
  detection: DefinitionStructureUpdate & { threshold: number; window: string }
}): Promise<Definition | string> {
  const res = await postJSON('/api/definitions', {
    name: req.name,
    intent: 'detection',
    kind: 'declarative',
    family: req.family ?? '',
    detection: req.detection,
  })
  if (res.ok) return await res.json()
  return (await errorText(res)) || `createCustomDetection: ${res.status}`
}

// deleteDefinition removes an operator-authored detector. Shipped
// definitions are never deleted, only ever paused (engine.Definition's
// own invariant), and the server refuses one -- so the bench only ever
// offers this on a custom row.
export async function deleteDefinition(id: string): Promise<string | null> {
  const res = await deleteJSON(`/api/definitions/${encodeURIComponent(id)}`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteDefinition: ${res.status}`
}

// definitionEntry pulls the operator-facing entry out of a definition
// response. The entry is always present for an expectation definition;
// the fallback exists so a shape change surfaces as an entry with no
// fields rather than as a thrown TypeError inside a Svelte render.
function definitionEntry(d: Definition): WatchlistEntry {
  return { ...(d.expectation ?? { id: d.id, createdAt: '' }), name: d.name, enabled: d.enabled }
}

// promoteWatchlistDestinations moves the given destination/port pairs
// from an inverted expectation's Observed candidate list into its
// Permitted allow-list -- a pair not previously observed is still
// accepted, the same "deliberate choice, not an
// error" contract the backend documents.
export async function promoteWatchlistDestinations(
  id: string,
  destinations: WatchlistPermittedDest[],
): Promise<WatchlistEntry | string> {
  const res = await postJSON(`/api/definitions/${encodeURIComponent(id)}/promote`, { destinations })
  if (res.ok) return definitionEntry(await res.json())
  return (await errorText(res)) || `promoteWatchlistDestinations: ${res.status}`
}

// setWatchlistObserving flips whether an inverted expectation is in
// observe mode -- the raw mechanism only; see the handler's own doc
// comment for why nothing here judges when to call it.
export async function setWatchlistObserving(id: string, observing: boolean): Promise<WatchlistEntry | string> {
  const res = await postJSON(`/api/definitions/${encodeURIComponent(id)}/observing`, { observing })
  if (res.ok) return definitionEntry(await res.json())
  return (await errorText(res)) || `setWatchlistObserving: ${res.status}`
}

// setWatchlistEnabled pauses or resumes a watchlist entry (#676's
// ratified "pause watch"/"resume watch" drawer actions) -- the
// definition's own `enabled` flag (already read back as
// WatchlistEntry.enabled, see its own doc comment), sent through the
// same generic PUT every other definition edit uses. Unlike Observing,
// pausing has no entry-specific side effect, so no dedicated route
// exists or is needed here.
export async function setWatchlistEnabled(id: string, enabled: boolean): Promise<WatchlistEntry | string> {
  const result = await updateDefinition(id, { enabled })
  if (typeof result === 'string') return result
  return definitionEntry(result)
}

// fetchWatchlistMatches answers a windowed query over the persisted
// match log for one source device (internal/matchlog's own query
// contract) -- mac and/or ip identify the source; at least one is
// required (mirroring matchlog.Identity's MAC-preferred rule), since/
// until/limit are all optional. Session-gated like every other read
// here (accessUser, not admin-only -- see internal/api's authzMatrix),
// since this is also the read-only-API-token-reachable correlation
// surface #243 exists for.
export async function fetchWatchlistMatches(params: {
  mac?: string
  ip?: string
  since?: string
  until?: string
  limit?: number
}): Promise<WatchlistMatch[]> {
  const q = new URLSearchParams()
  if (params.mac) q.set('mac', params.mac)
  if (params.ip) q.set('ip', params.ip)
  if (params.since) q.set('since', params.since)
  if (params.until) q.set('until', params.until)
  if (params.limit) q.set('limit', String(params.limit))
  const res = await fetch(`/api/matches?${q.toString()}`)
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  const body = await res.json()
  return body.matches ?? []
}

// fetchRecentMatches asks the other question the match log answers: not
// "what has this device done" but "what has broken recently" -- the most
// recent matches across every entry, newest (by lastSeen) first (#586,
// for the Matches tab of #584).
//
// Same route, a different mode: entries=all, which internal/api's
// handleMatchesQuery refuses to combine with mac or ip (see its doc
// comment -- "no identity" must never quietly become "every device").
// So this is a separate function rather than another optional field on
// fetchWatchlistMatches: the two parameter sets are mutually exclusive
// server-side, and a single signature that can express an illegal
// request is one a caller can send by accident.
//
// until is the paging cursor and filters on *firstSeen*, exclusively
// (matchlog's file and Postgres backends both do: `first_seen < until`).
// See matches.svelte.ts for what that means for "load older".
export async function fetchRecentMatches(params: {
  since?: string
  until?: string
  limit?: number
}): Promise<WatchlistMatch[]> {
  const q = new URLSearchParams({ entries: 'all' })
  if (params.since) q.set('since', params.since)
  if (params.until) q.set('until', params.until)
  if (params.limit) q.set('limit', String(params.limit))
  const res = await fetch(`/api/matches?${q.toString()}`)
  if (!res.ok) throw new ApiError(`fetchRecentMatches: ${res.status}`, res.status)
  const body = await res.json()
  return body.matches ?? []
}

// Admin-only review surface over internal/suggest's candidate pool
// (#243 slice 5) -- watchlist entries suggested from data RouterOS has
// already pushed. Every candidate id routinely contains a raw NUL byte
// (see Suggestion's own doc comment in types.ts), so every path below
// goes through encodeURIComponent, the same convention
// deleteWatchlistEntry etc. already use for their own ids.

export async function fetchSuggestions(status?: SuggestionStatus): Promise<Suggestion[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : ''
  const res = await fetch(`/api/suggestions${q}`)
  if (!res.ok) throw new ApiError(`fetchSuggestions: ${res.status}`, res.status)
  const body = await res.json()
  return body.candidates ?? []
}

// acceptSuggestion turns an Off candidate into a real watchlist entry --
// see internal/api's handleSuggestionsAccept for exactly what entry
// shape results per candidate kind. Returns both the updated candidate
// and the entry it became.
export async function acceptSuggestion(
  id: string,
): Promise<{ candidate: Suggestion; entry: WatchlistEntry } | string> {
  const res = await postJSON(`/api/suggestions/${encodeURIComponent(id)}/accept`)
  if (res.ok) return await res.json()
  return (await errorText(res)) || `acceptSuggestion: ${res.status}`
}

export async function hideSuggestion(id: string): Promise<Suggestion | string> {
  const res = await postJSON(`/api/suggestions/${encodeURIComponent(id)}/hide`)
  if (res.ok) return await res.json()
  return (await errorText(res)) || `hideSuggestion: ${res.status}`
}

export async function unhideSuggestion(id: string): Promise<Suggestion | string> {
  const res = await postJSON(`/api/suggestions/${encodeURIComponent(id)}/unhide`)
  if (res.ok) return await res.json()
  return (await errorText(res)) || `unhideSuggestion: ${res.status}`
}

// resetSuggestions is #243 slice 5's "nuke" action: permanently deletes
// every watchlist entry and starts over from a fresh look at the router.
// confirm must be sent true (see internal/api's handleSuggestionsReset)
// -- there is no accidental-call path here, by design.
export async function resetSuggestions(): Promise<Suggestion[] | string> {
  const res = await postJSON('/api/suggestions/reset', { confirm: true })
  if (res.ok) {
    const body = await res.json()
    return body.candidates ?? []
  }
  return (await errorText(res)) || `resetSuggestions: ${res.status}`
}

// Admin-only read-only API token management (issue #101) -- see
// internal/api/tokens.go. createToken's response is the only place the
// raw bearer value is ever returned; fetchTokens never includes it.
export async function fetchTokens(): Promise<ApiToken[]> {
  const res = await fetch('/api/tokens')
  if (!res.ok) throw new ApiError(`fetchTokens: ${res.status}`, res.status)
  const body = await res.json()
  return body.tokens ?? []
}

export async function createToken(
  name: string,
  kind: 'api' | 'ingest',
  device: string | undefined,
  password: string,
): Promise<ApiToken | string> {
  // Omitting kind means read-only server-side; sending it explicitly
  // keeps what the operator chose in the dialog and what goes on the
  // wire identical. device is required for ingest and rejected
  // otherwise -- the server enforces it, the dialog mirrors it.
  //
  // #1202: the admin's own password goes with every token (a token
  // outlives the session that minted it). A router's ingest token must not stop reporting on an
  // anniversary, so it asks never to expire; an API token sends no
  // expiresAt and gets the server's one-year default.
  const body: Record<string, string> = device ? { name, kind, device, password } : { name, kind, password }
  if (kind === 'ingest') body.expiresAt = 'never'
  const res = await postJSON('/api/tokens', body)
  if (res.ok) return res.json()
  return (await errorText(res)) || `createToken: ${res.status}`
}

export async function revokeToken(id: string): Promise<string | null> {
  const res = await deleteJSON(`/api/tokens/${encodeURIComponent(id)}`)
  if (res.ok) return null
  return (await errorText(res)) || `revokeToken: ${res.status}`
}

// fetchAuditLog serves a windowed slice of the admin-action audit log
// (issue #112) -- admin-only (see internal/api/audit.go's callerIsAdmin
// gate, the same strict check fetchEntities/fetchTokens use). No
// filter/pagination UI yet (limit defaults server-side to the most
// recent 200 entries, see internal/audit.defaultLimit) -- this is a
// simple, read-only accountability list, not a searchable log viewer.
export async function fetchAuditLog(): Promise<AuditResult> {
  const res = await fetch('/api/audit')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// startSSOLink connects the signed-in account to an SSO identity: for
// every role but admin that converts the account to SSO-only, and for
// the admin it adds SSO alongside the password it keeps (#1252).
// POST, not a navigation, so the CSRF header applies -- a
// GET-initiated flow could be triggered cross-site (see
// internal/api/oidc.go's handleOIDCLinkStart). Returns the provider URL
// for the caller to navigate to, or an error message.
//
// The account is the session's, never the body's; the body carries only
// the caller's own password (#1202 U10, a rate-limited re-check), in the
// body and nowhere else. The one caller is SSOLinkOverlay.svelte, for an
// account already in the app: a first-run admin cannot call this
// (gauntlet holds a new local account at the must-enrol-factor door,
// which does not admit this path), so AuthSetup.svelte sends it here via
// the account menu instead. A 401 #invalid-credentials is
// INCORRECT_PASSWORD, a 429 and the two 409s their detail.
export async function startSSOLink(password: string): Promise<{ url: string } | string> {
  const res = await postJSON('/api/auth/oidc/link', { password })
  if (!res.ok) return adminRecheckRefusal(res, 'startSSOLink')
  return res.json()
}

// The guided setup wizard's view of what has landed (#320). Admin-only
// server-side; the menu entry is gated the same way.
//
// address is the wizard's typed setup address (#1507): the server judges
// certificate coverage for it. Empty or omitted sends no parameter, and
// the server uses the stored address.
export async function fetchSetupStatus(address?: string): Promise<SetupStatus> {
  const res = await fetch(address ? `/api/setup/status?address=${encodeURIComponent(address)}` : '/api/setup/status')
  if (!res.ok) throw new ApiError(`fetchSetupStatus: ${res.status}`, res.status)
  return res.json()
}

// fetchPersistence is #677's settings persistence row: which backend
// (file directory, or Postgres) this deployment's persisted stores
// actually use. Admin-gated server-side, same reasoning as
// /api/config/problems -- a non-admin's 403 surfaces as a thrown
// ApiError here, same as every other admin-only GET this file wraps
// (see fetchTokens/fetchUsers above), for the caller to swallow.
export async function fetchPersistence(): Promise<PersistenceInfo> {
  const res = await fetch('/api/persistence')
  if (!res.ok) throw new ApiError(`fetchPersistence: ${res.status}`, res.status)
  return res.json()
}

// #1520: the banner and notice stores' requests live here, so they get
// the forced-auth-gate recheck and the freshness signal like every other
// call. A refusal throws ApiError; the stores catch it to stay silent.
export async function fetchConfigProblems(): Promise<{ problems?: ConfigProblem[] }> {
  const res = await fetch('/api/config/problems')
  if (!res.ok) throw new ApiError(`fetchConfigProblems: ${res.status}`, res.status)
  return res.json()
}

export async function fetchUpgrade(): Promise<Upgrade> {
  const res = await fetch('/api/upgrade')
  if (!res.ok) throw new ApiError(`fetchUpgrade: ${res.status}`, res.status)
  return res.json()
}

export async function acknowledgeUpgrade(): Promise<Upgrade> {
  const res = await postJSON('/api/upgrade/acknowledge')
  if (!res.ok) throw new ApiError(`acknowledgeUpgrade: ${res.status}`, res.status)
  return res.json()
}

// fetchDownload is a GET whose Response the caller reads itself (export.ts's
// downloadFromUrl needs the status and the body as a blob); a network
// failure throws.
export function fetchDownload(url: string): Promise<Response> {
  return fetch(url)
}

// fetchSetupCommands renders the wizard's RouterOS command blocks
// server-side (#436) -- selected by the row covering the router's
// version (derived or picked), so the client never re-derives which
// dialect applies. address is the only required field; the rest are
// omitted rather than sent empty (kinds/token before step 4 has
// anything to embed, version before one is known), matching what
// JSON.stringify already does with `undefined` properties.
export async function fetchSetupCommands(
  req: SetupCommandsRequest,
): Promise<SetupCommandsResponse | string> {
  const res = await postJSON('/api/setup/commands', req)
  if (res.ok) return res.json()
  return (await errorText(res)) || `fetchSetupCommands: ${res.status}`
}

// markSetupStep records that a setup step was skipped or forced past
// (#487) -- admin-only server-side, matching the modal it is written
// from.
//
// `note` is what had not arrived at the moment of the decision, in the
// wizard's own words, which is what lets a forced-past line explain a
// silence somewhere else later. Who did it is deliberately not a
// parameter: the server takes the actor from the session, so the ledger
// cannot be signed with somebody else's name.
export async function markSetupStep(
  step: number,
  outcome: 'skipped' | 'forced',
  note: string,
): Promise<SetupMark | string> {
  const res = await postJSON('/api/setup/mark', { step, outcome, note })
  if (res.ok) return res.json()
  return (await errorText(res)) || `markSetupStep: ${res.status}`
}

// saveSetupAddress records the wizard header field's answer (#1213):
// what address a router can reach this instance on. Admin-only
// server-side, matching markSetupStep beside it -- every RouterOS
// command the wizard renders downstream is written against whatever
// this stores.
export async function saveSetupAddress(address: string): Promise<string | null> {
  const res = await postJSON('/api/setup/address', { address })
  if (res.ok) return null
  return (await errorText(res)) || `saveSetupAddress: ${res.status}`
}

// saveSetupBackupTransport records how step 6's script delivers its
// backup (#955): over SFTP to the drop box, or in slices through the
// ingest channel for an HTTPS-only install. Admin-only server-side, the
// same gate as saveSetupAddress above -- and stored there rather than in
// this browser, because the choice belongs to the deployment: the next
// operator to open the wizard, on any machine, is offered the step their
// install actually uses.
export async function saveSetupBackupTransport(transport: BackupTransport): Promise<string | null> {
  const res = await putJSON('/api/setup/backup-transport', { transport })
  if (res.ok) return null
  return (await errorText(res)) || `saveSetupBackupTransport: ${res.status}`
}

// fetchConfigUpgrade is #1218's "N new settings are available" notice --
// admin-only, same gate as the two setup writes above, since there is
// no read-only wizard for a viewer to reach it alongside.
export async function fetchConfigUpgrade(): Promise<ConfigUpgradeResponse> {
  const res = await fetch('/api/config/upgrade')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

// CoverageDeclaration mirrors internal/coverage.Declaration -- an
// admin's on-record statement that a given boundary-direction pair
// (`key`, e.g. "ether1|bridge1") is intentionally, not accidentally,
// quiet (issue #630/#392). `declaredBy`/`declaredAt` are always
// server-set, never sent by the client.
export interface CoverageDeclaration {
  key: string
  reason: string
  declaredBy: string
  declaredAt: string
}

// fetchCoverageDeclarations/putCoverageDeclaration/deleteCoverageDeclaration:
// CRUD over internal/coverage's persisted declaration store. Reading is
// open to any signed-in user (same tier as fetchDefinitions); writing is
// admin-only server-side, same gate as upsertEntity/deleteEntity above.
export async function fetchCoverageDeclarations(): Promise<CoverageDeclaration[]> {
  const res = await fetch('/api/coverage/declarations')
  if (!res.ok) throw new ApiError(`fetchCoverageDeclarations: ${res.status}`, res.status)
  const body = await res.json()
  return body.declarations ?? []
}

// putCoverageDeclaration creates a new declaration, or replaces an
// existing one in place, identified by key -- mirroring the server's own
// single PUT-as-upsert primitive (see internal/api's handleCoveragePut).
export async function putCoverageDeclaration(
  key: string,
  reason: string,
): Promise<CoverageDeclaration | string> {
  const res = await putJSON(`/api/coverage/declarations/${encodeURIComponent(key)}`, { reason })
  if (res.ok) return res.json()
  return (await errorText(res)) || `putCoverageDeclaration: ${res.status}`
}

export async function deleteCoverageDeclaration(key: string): Promise<string | null> {
  const res = await deleteJSON(`/api/coverage/declarations/${encodeURIComponent(key)}`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteCoverageDeclaration: ${res.status}`
}

// HostMarkKind: what an operator said about a quiet host (#1016).
// 'intended' means quiet on purpose and stays said; 'dismissed' means
// take it off the map, and the server clears it by itself the next time
// that host appears in the feed.
export type HostMarkKind = 'intended' | 'dismissed'

// HostMark mirrors internal/hosts.Mark. `by`/`at` are always server-set,
// never sent by the client, same convention as CoverageDeclaration's
// `declaredBy`/`declaredAt` above.
export interface HostMark {
  kind: HostMarkKind
  reason?: string
  by: string
  at: string
}

// Host mirrors internal/hosts.Host -- one host the syslog feed has
// shown, keyed `"<iface>|<ip>"`. `lastSeen` is what tells the map how
// long a host has been quiet; `label` is the last hostname seen for the
// address and may be absent, because a host nothing names is still a
// host.
export interface Host {
  key: string
  iface: string
  ip: string
  label?: string
  firstSeen: string
  lastSeen: string
  events: number
  mark?: HostMark
}

/** One value this instance has actually observed for a filter field
 *  (#1226), and the window it has been seen across. */
export interface SeenValue {
  value: string
  firstSeen: string
  lastSeen: string
}

/** The seen-values register's two lists. `interface` is one list, not
 *  two: the interface filter matches an event on its in *or* out
 *  interface, so there is one filter and one menu behind it. */
export interface SeenValues {
  proto: SeenValue[]
  interface: SeenValue[]
}

// fetchSeenValues: the values this instance has actually seen for the
// two filter fields that have no list anywhere else (#1226). Open to any
// signed-in user, same tier as fetchHosts below -- a viewer needs it to
// set a filter at all.
//
// Both fields come back in one response: the lists are small, the filter
// strip draws both menus at once, and a second round trip for the second
// menu would buy nothing.
export async function fetchSeenValues(): Promise<SeenValues> {
  const res = await fetch('/api/seen-values')
  if (!res.ok) throw new ApiError(`fetchSeenValues: ${res.status}`, res.status)
  const body = await res.json()
  const fields = body.fields ?? {}
  return { proto: fields.proto ?? [], interface: fields.interface ?? [] }
}

// fetchHosts/putHostMark/deleteHostMark: the host presence register
// (#1016). Reading is open to any signed-in user, same tier as
// fetchCoverageDeclarations above; both writes are user tier
// server-side and audit-logged.
export async function fetchHosts(): Promise<Host[]> {
  const res = await fetch('/api/hosts')
  if (!res.ok) throw new ApiError(`fetchHosts: ${res.status}`, res.status)
  const body = await res.json()
  return body.hosts ?? []
}

// putHostMark creates or replaces the mark on one host, identified by
// key -- the server's own single PUT-as-upsert primitive (see
// internal/api's handleHostMarkPut). `reason` is required for
// 'intended' and optional for 'dismissed'.
export async function putHostMark(
  key: string,
  kind: HostMarkKind,
  reason = '',
): Promise<Host | string> {
  const res = await putJSON(`/api/hosts/${encodeURIComponent(key)}/mark`, { kind, reason })
  if (res.ok) return res.json()
  return (await errorText(res)) || `putHostMark: ${res.status}`
}

export async function deleteHostMark(key: string): Promise<string | null> {
  const res = await deleteJSON(`/api/hosts/${encodeURIComponent(key)}/mark`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteHostMark: ${res.status}`
}

// ─────────────────────────────────────────────────────────────────────
// Settings (#796)
//
// Appended as its own delimited block at the end of the file, rather
// than slotted in beside a related function, so this file's other
// in-flight changes and this one do not land on the same lines.
// ─────────────────────────────────────────────────────────────────────

// setStoreMaxMemory sets the event buffer's size on the running server:
// it stores the figure and resizes the ring, oldest events first when
// the new size is smaller. There is no matching read -- the current
// figure and its bounds ride GET /api/stats, so the memory group's
// slider and the count beside it are always one snapshot.
//
// Admin-only server-side (internal/api's handleStoreSettingsUpdate); a
// viewer or user is never offered the drag in the first place, so a 403
// here means a stale page rather than a normal path.
//
// Returns the server's new state on success, or its own words on
// failure -- the same shape putCoverageDeclaration above uses, so the
// caller can show the reason it was refused rather than a status code.
export async function setStoreMaxMemory(bytes: number): Promise<StoreMemory | string> {
  const res = await putJSON('/api/settings/store', { maxMemory: bytes })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `setStoreMaxMemory: ${res.status}`
}

// fetchHistorySettings reads the on-disk history's switch, window and
// what is held right now (#910, round 42's disk group). A non-admin's
// refusal surfaces as a thrown ApiError for the caller to swallow, the
// same shape as fetchPersistence above.
export async function fetchHistorySettings(): Promise<HistorySettings> {
  const res = await fetch('/api/settings/history')
  if (!res.ok) throw new ApiError(`fetchHistorySettings: ${res.status}`, res.status)
  return res.json()
}

// setHistorySettings turns the on-disk history on or off and sets its
// days and byte cap in one call: the server applies the new window at
// once, deleting the oldest days it no longer allows, which is why a
// shrink only ever calls this from a link that names the deletion.
// Turning off deletes nothing (#1354) -- see deleteHistoryFiles.
//
// Admin-only server-side. Returns the server's new state on success, or
// its own words on refusal -- setStoreMaxMemory's shape -- so the group
// can show why rather than a status code.
export async function setHistorySettings(body: {
  enabled: boolean
  days: number
  maxBytes: number
}): Promise<HistorySettings | string> {
  const res = await putJSON('/api/settings/history', body)
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `setHistorySettings: ${res.status}`
}

// --- Country and network owner (#1352) -------------------------------------
//
// fetchGeoSettings reads the Engine Room's "country and network owner"
// card: which source is live, and each source's download state. Admin-
// only server-side; a non-admin's refusal surfaces as a thrown ApiError
// for the caller to swallow, fetchHistorySettings' shape.
export async function fetchGeoSettings(): Promise<GeoSettings> {
  const res = await fetch('/api/settings/geo')
  if (!res.ok) throw new ApiError(`fetchGeoSettings: ${res.status}`, res.status)
  return res.json()
}

// The geo routes answer a refusal as {"error": "..."} rather than a bare
// line, so the words are pulled out of that before falling back to the
// body as text -- the same "the server's own words" rule
// setHistorySettings keeps.
async function geoRefusal(res: Response, name: string): Promise<string> {
  const body = (await errorText(res)).trim()
  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim()
  } catch {
    // not JSON: the body itself, below
  }
  return body || `${name}: ${res.status}`
}

// The four key writes. Each answers the whole GET shape, so the card
// redraws from the server's word rather than guessing; a refusal comes
// back as the server's own sentence. The key is sent once and never
// read back.
export async function setGeoIpinfoToken(token: string): Promise<GeoSettings | string> {
  const res = await putJSON('/api/settings/geo/ipinfo', { token })
  if (res.ok) return res.json()
  return geoRefusal(res, 'setGeoIpinfoToken')
}

export async function removeGeoIpinfoToken(): Promise<GeoSettings | string> {
  const res = await deleteJSON('/api/settings/geo/ipinfo')
  if (res.ok) return res.json()
  return geoRefusal(res, 'removeGeoIpinfoToken')
}

export async function setGeoMaxmindKey(accountId: string, licenseKey: string): Promise<GeoSettings | string> {
  const res = await putJSON('/api/settings/geo/maxmind', { accountId, licenseKey })
  if (res.ok) return res.json()
  return geoRefusal(res, 'setGeoMaxmindKey')
}

export async function removeGeoMaxmindKey(): Promise<GeoSettings | string> {
  const res = await deleteJSON('/api/settings/geo/maxmind')
  if (res.ok) return res.json()
  return geoRefusal(res, 'removeGeoMaxmindKey')
}

// geoLookup asks for one address's country and network owner, on
// demand: the owner is never carried on events (the stream holds
// thousands and the owner is read only when someone asks -- #1352's
// Fable call), so the popover, the dossier and the flag's tooltip each
// ask here. Answers are kept in a small map so hovering the same flag
// twice asks once; a request in flight is shared the same way. A failure
// is not kept, so the next hover asks again. Resolves null on any
// failure -- every caller simply shows nothing more.
const GEO_LOOKUP_CAP = 500
const geoLookupCache = new Map<string, Promise<GeoLookup | null>>()

export function geoLookup(ip: string): Promise<GeoLookup | null> {
  const hit = geoLookupCache.get(ip)
  if (hit) return hit
  const pending = (async () => {
    try {
      const res = await fetch(`/api/geo/lookup?ip=${encodeURIComponent(ip)}`)
      if (!res.ok) throw new ApiError(`geoLookup: ${res.status}`, res.status)
      return (await res.json()) as GeoLookup
    } catch {
      geoLookupCache.delete(ip)
      return null
    }
  })()
  geoLookupCache.set(ip, pending)
  // A Map iterates in insertion order, so the first key is the oldest.
  if (geoLookupCache.size > GEO_LOOKUP_CAP) {
    const oldest = geoLookupCache.keys().next().value
    if (oldest !== undefined) geoLookupCache.delete(oldest)
  }
  return pending
}

// For tests: forget every kept answer.
export function clearGeoLookupCache(): void {
  geoLookupCache.clear()
}

// deleteHistoryFiles deletes every retained history file an off history
// left on disk (#1354), password-gated like disableTOTP: the one way
// retained history is deleted wholesale. Returns the server's new state,
// or its own words on refusal (a wrong password, history still on) so
// the card can show them and keep the field open.
export async function deleteHistoryFiles(password: string): Promise<HistorySettings | string> {
  const res = await deleteJSON('/api/settings/history/files', { password })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `deleteHistoryFiles: ${res.status}`
}

// fetchRouterBackups reads Settings' "router backups" group (#394,
// round 44): what has arrived per router, and the missed-push
// arithmetic (internal/api's handleRouterBackupsList). Admin-only
// server-side -- a non-admin's 403 surfaces as a thrown ApiError for
// the caller to swallow, same shape as fetchPersistence/
// fetchHistorySettings above.
export async function fetchRouterBackups(): Promise<RouterBackupsResponse> {
  const res = await fetch('/api/router-backups')
  if (!res.ok) throw new ApiError(`fetchRouterBackups: ${res.status}`, res.status)
  return res.json()
}

// setRouterBackupSwitch opens or closes the router-backup SFTP drop box
// (#1361). Password is only sent, and only required, when opening --
// opening a second listening port from a browser is exactly the action a
// stolen session should not be able to take unattended; closing needs an
// admin but no password, the deleteHistoryFiles/setHistorySettings
// shape: the server's own words on refusal (wrong password, port
// already in use), the server's new state on success.
export async function setRouterBackupSwitch(open: boolean, password?: string): Promise<RouterBackupSwitchState | string> {
  const res = await putJSON('/api/settings/router-backups', open ? { open, password } : { open })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `setRouterBackupSwitch: ${res.status}`
}

// routerBackupDownloadUrl is the admin download link for one half of a
// generation's pair -- a plain same-origin GET the browser navigates
// to, session cookie included automatically, so there is no need to
// pull the file through this module just to trigger a save. The server
// (internal/api's handleRouterBackupDownload) writes the audit entry
// when the request actually lands, not when the link is merely drawn.
export function routerBackupDownloadUrl(device: string, generation: string, kind: 'backup' | 'rsc'): string {
  return `/api/router-backups/${encodeURIComponent(device)}/${encodeURIComponent(generation)}/${kind}`
}

// Reading one stored export, and comparing two (#895). Both are pulled
// through this module rather than navigated to, unlike the download
// above: the answer is shown on the page, not saved, so the caller
// needs the body and the server's own words when it refuses. Same
// `T | string` failure shape as the controls below.

export async function fetchRouterBackupText(
  device: string,
  generation: string,
): Promise<RouterBackupText | string> {
  const res = await fetch(
    `/api/router-backups/${encodeURIComponent(device)}/${encodeURIComponent(generation)}/text`,
  )
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `fetchRouterBackupText: ${res.status}`
}

export async function fetchRouterBackupDiff(
  device: string,
  from: string,
  to: string,
): Promise<RouterBackupDiff | string> {
  const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  const res = await fetch(`/api/router-backups/${encodeURIComponent(device)}/diff?${q}`)
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `fetchRouterBackupDiff: ${res.status}`
}

// The vault passphrase's four controls (#1115, #956): unlock, lock, set
// and remove, each admin-only server-side and each returning the same
// VaultLock the GET above carries, so RouterBackups.svelte never has to
// infer the new state from which of these it just called -- only from
// what came back. Failure surfaces as the server's own words, the same
// `T | string` shape setStoreMaxMemory/setHistorySettings use above.

export async function unlockRouterBackupVault(passphrase: string): Promise<VaultLock | string> {
  const res = await postJSON('/api/router-backups/unlock', { passphrase })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `unlockRouterBackupVault: ${res.status}`
}

export async function lockRouterBackupVault(): Promise<VaultLock | string> {
  const res = await postJSON('/api/router-backups/lock', {})
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `lockRouterBackupVault: ${res.status}`
}

export async function setRouterBackupPassphrase(passphrase: string): Promise<VaultLock | string> {
  const res = await postJSON('/api/router-backups/passphrase', { passphrase })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `setRouterBackupPassphrase: ${res.status}`
}

export async function removeRouterBackupPassphrase(passphrase: string): Promise<VaultLock | string> {
  const res = await deleteJSON('/api/router-backups/passphrase', { passphrase })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `removeRouterBackupPassphrase: ${res.status}`
}

// changeRouterBackupPassphrase re-wraps the vault's key under a new
// passphrase in one call (#1222), rather than a remove followed by a
// set: two calls leave the vault with no passphrase at all if the
// second never runs.
export async function changeRouterBackupPassphrase(current: string, passphrase: string): Promise<VaultLock | string> {
  const res = await putJSON('/api/router-backups/passphrase', { current, passphrase })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `changeRouterBackupPassphrase: ${res.status}`
}

// The keep controls (#1126): mark one stored backup as one to hold on
// to with a comment saying why, rewrite that comment, or release it
// back into the cycling ten. Each returns the router's whole block, so
// RouterBackups.svelte renders what the vault now holds rather than
// what the call was expected to do -- the same reasoning as the
// VaultLock controls above, and the same `T | string` failure shape.

function keepUrl(device: string, generation: string): string {
  return `/api/router-backups/${encodeURIComponent(device)}/${encodeURIComponent(generation)}/protect`
}

export async function keepRouterBackup(
  device: string,
  generation: string,
  comment: string,
): Promise<RouterBackupRouter | string> {
  const res = await postJSON(keepUrl(device, generation), { comment })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `keepRouterBackup: ${res.status}`
}

export async function releaseRouterBackup(device: string, generation: string): Promise<RouterBackupRouter | string> {
  const res = await deleteJSON(keepUrl(device, generation))
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `releaseRouterBackup: ${res.status}`
}

export async function setRouterBackupComment(
  device: string,
  generation: string,
  comment: string,
): Promise<RouterBackupRouter | string> {
  const res = await patchJSON(keepUrl(device, generation), { comment })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `setRouterBackupComment: ${res.status}`
}

// fetchDroplist reads Settings' "drop list" group (#1225, #461): the
// router-pulled block list, its confirming routers, the pull key and
// the printed setup card. Admin-only server-side, same shape as
// fetchRouterBackups above.
export async function fetchDroplist(address: string): Promise<DroplistResponse> {
  const res = await fetch(`/api/droplist?address=${encodeURIComponent(address)}`)
  if (!res.ok) throw new ApiError(`fetchDroplist: ${res.status}`, res.status)
  return res.json()
}

// createDroplistEntry adds one address to the list -- 409 ("already
// listed") and a 400 validation message both surface as the plain
// string a caller shows inline, same T | string shape as
// createWatchlistEntry above. A 201 can carry a `warning` alongside the
// entry (e.g. the address falls inside the router's own ranges) --
// still a success, not an error.
export async function createDroplistEntry(req: {
  cidr: string
  reason: string
  flagID?: string
}): Promise<(DroplistEntry & { warning?: string }) | string> {
  const res = await postJSON('/api/droplist', req)
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `createDroplistEntry: ${res.status}`
}

export async function deleteDroplistEntry(cidr: string): Promise<string | null> {
  const res = await deleteJSON(`/api/droplist/${encodeURIComponent(cidr)}`)
  if (res.ok) return null
  return (await errorText(res)).trim() || `deleteDroplistEntry: ${res.status}`
}

// mintDroplistKey replaces any previous pull key with a fresh one --
// the only place the key's cleartext value is ever returned, and only
// once (#1225's one-time reveal). scheduler comes back with the real
// key already filled in, unlike the placeholder version fetchDroplist's
// own setup.scheduler carries. password is the admin's own, re-checked
// by the server before anything is minted (#1447): a wrong one comes
// back as the server's error text and leaves the old key working.
export async function mintDroplistKey(
  address: string,
  password: string,
): Promise<{ key: string; createdAt: string; scheduler: string } | string> {
  const res = await postJSON('/api/droplist/key', { address, password })
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `mintDroplistKey: ${res.status}`
}

export async function revokeDroplistKey(): Promise<string | null> {
  const res = await deleteJSON('/api/droplist/key')
  if (res.ok) return null
  return (await errorText(res)).trim() || `revokeDroplistKey: ${res.status}`
}

// ===========================================================================
// Definitions editor (issues #787, #786)
//
// The two reads the watchers station's in-place editing panel needs
// beyond the list it already fetches, and the replay its Try button
// asks for (#786) -- a POST that writes nothing. The writes it drives
// (updateDefinition, resetDefinition, cloneDefinition) are defined
// further up beside fetchDefinitions and are not duplicated here.
// ===========================================================================

// fetchDefinitionSchema reads every param schema this deployment's
// definitions declare, keyed by definition id (GET
// /api/definitions/schema, internal/api's handleDefinitionsSchema).
//
// This is the one source the editor renders its typed threshold/window
// fields from -- deliberately not the paramSchema copy that also rides on
// each definition in the list response. Both carry the same server value
// today, and reading the dedicated endpoint is what keeps that true: a
// control built from whichever copy happened to be in hand is how two
// answers to "what does this param accept" start to drift, which is the
// duplication docs/decisions/evaluation-engine.md section 4 exists to
// remove.
export async function fetchDefinitionSchema(): Promise<Record<string, DefinitionParamSchema[]>> {
  const res = await fetch('/api/definitions/schema')
  if (!res.ok) throw new ApiError(`fetchDefinitionSchema: ${res.status}`, res.status)
  const body = await res.json()
  return body.schemas ?? {}
}

// getDefinition reads one definition by id, with its provenance and its
// distance from stock (GET /api/definitions/{id}). Used to re-read a
// single row after an edit rather than re-listing every definition and
// recomputing coverage evidence to see one changed threshold.
export async function getDefinition(id: string): Promise<Definition> {
  const res = await fetch(`/api/definitions/${encodeURIComponent(id)}`)
  if (!res.ok) throw new ApiError(`getDefinition: ${res.status}`, res.status)
  return await res.json()
}

// replayDefinition re-runs one definition over the retained event corpus
// with candidate params, and answers what it would have done (POST
// /api/definitions/{id}/replay, internal/api's handleDefinitionsReplay).
// Writes nothing: the definition the engine evaluates is untouched.
//
// A decline -- "the corpus is shorter than this definition's window, so
// this question cannot be answered honestly" -- comes back as a *value*
// on ReplayResult, not as a thrown error and not as a receipt of zero.
// It is an honest limit of the traffic held, and the one thing a caller
// must not do is show it as a failure: "it would have fired zero times"
// and "this cannot be asked yet" are different answers, which is why
// engine.Result keeps them structurally apart (#403) and why this
// wrapper does too.
//
// A genuine refusal (no corpus, not user-tier, a candidate param this
// definition's replay does not accept) is still the string every other
// definitions writer returns, so one `typeof result === 'string'` check
// separates "the server would not do it" from "here is the answer".
//
// Where params carries a candidate, the answer also carries `current`:
// the same replay over the same corpus with the definition's live params,
// so a candidate's count can be read against the one it would replace
// (#786). It is receipt-or-decline like the answer around it, and the
// server omits it entirely for an empty candidate -- the receipt is then
// the current number already.
export async function replayDefinition(
  id: string,
  params: Record<string, unknown>,
): Promise<ReplayResult | string> {
  const res = await postJSON(`/api/definitions/${encodeURIComponent(id)}/replay`, { params })
  if (res.ok) return await res.json()
  return (await errorText(res)) || `replayDefinition: ${res.status}`
}

// ===========================================================================
// Log every rule (#435; the page was "Tune logging" until #1134, which
// left these two endpoint paths and the names that mirror them alone)
//
// The upload never leaves this pair of calls: the export text is sent in
// the request body and nothing else in this file ever holds onto it (see
// LogEveryRule.svelte's own doc comment for how the component honours
// that). Both endpoints share the fixed contract's shape -- a `rejected`
// reason is a *value* in a normal 200 response body (see the contract's
// §3 sample, `"rejected": null // or {"reason": "..."}`), not a thrown
// error, so callers read it off the response rather than a caught
// ApiError. The `T | string` convention below is only for the request
// itself failing (network, body-limit, a non-2xx the parser never got to
// classify) -- the same convention fetchSetupCommands/markSetupStep use.
// ===========================================================================

export async function fetchTuneLoggingAnalyse(
  req: TuneLoggingAnalyseRequest,
): Promise<TuneLoggingAnalyseResponse | string> {
  const res = await postJSON('/api/tune-logging/analyse', req)
  if (res.ok) return res.json()
  return (await errorText(res)) || `fetchTuneLoggingAnalyse: ${res.status}`
}

// fetchTuneLoggingRender asks for the same diff twice over: the
// annotated export (download first, per the record) and the line-by-line
// `set` commands, both derived from the same selected rule ids. A 500
// here (the logging-only check failing server-side) is not expected to
// happen -- see the contract §4 -- and is surfaced through the same
// string-error path as any other failure rather than a dedicated shape,
// since the frontend has no remedy for it beyond reporting it.
export async function fetchTuneLoggingRender(
  req: TuneLoggingRenderRequest,
): Promise<TuneLoggingRenderResponse | string> {
  const res = await postJSON('/api/tune-logging/render', req)
  if (res.ok) return res.json()
  const text = await errorText(res)
  // The server's 400 refusals answer {"rejected":{"reason":"..."}}: show the reason.
  try {
    const reason = (JSON.parse(text) as { rejected?: { reason?: unknown } }).rejected?.reason
    if (typeof reason === 'string' && reason) return reason
  } catch {
    // plain text: shown as it is
  }
  return text || `fetchTuneLoggingRender: ${res.status}`
}

// ─────────────────────────────────────────────────────────────────────
// Baseline (#1016, round 49)
//
// Appended as its own delimited block at the end of the file, for the
// reason the settings block above gives: this file's other in-flight
// changes and this one should not land on the same lines.
// ─────────────────────────────────────────────────────────────────────

// OffBaselineResponse is the wire shape of GET /api/baseline/off: the
// OffBaseline document the drawing code works with, plus the host quiet
// window.
//
// That window rides along because it is a threshold, not a host: it
// belongs with the other two this endpoint already carries, and the
// alternative was a second request on every page load to fetch one
// number. It is deliberately outside `config`, so a caller reading
// config.days/config.of sees exactly the two-field object baseline.ts
// declares.
export interface OffBaselineResponse extends OffBaseline {
  hostQuietAfterMs: number
}

// BaselineLineRecord is the whole stored line, which the expected
// endpoints echo back on success. Wider than OffBaselineLine: it carries
// the recurrence bookkeeping the register decides with, which the map
// does not draw.
export interface BaselineLineRecord {
  key: string
  srcIp: string
  dstIp: string
  port?: number
  proto?: string
  days: number
  anchor: number
  firstSeen: string
  lastSeen: string
  countToday: number
  firstSeenToday?: string
  outcomeToday?: 'accept' | 'drop'
  expected?: { reason: string; by: string; at: string }
}

// fetchOffBaseline reads today's off-baseline lines -- the lines seen
// today that are not on the established pattern -- with the threshold
// that judged them and how many there are.
//
// There is deliberately no call for the established lines: the server
// has no endpoint serving them, because on a busy network they are the
// entire traffic set (see internal/api's handleBaselineOff). Absence
// from this list is what "established" means on the client.
//
// Throws on failure like fetchHosts, rather than returning a string:
// this is a read the map retries on its own schedule, and the caller
// that swallows the failure is baselineState.refresh.
export async function fetchOffBaseline(): Promise<OffBaselineResponse> {
  const res = await fetch('/api/baseline/off')
  if (!res.ok) throw new ApiError(`fetchOffBaseline: ${res.status}`, res.status)
  return res.json()
}

// putBaselineExpected records that a line is meant to be there, with the
// reason the operator gave. The server stamps who and when from the
// session, never from this body, and the line reads established from
// then on.
//
// `reason` is required -- the server refuses an empty one with a 400,
// which arrives here as the error string.
export async function putBaselineExpected(
  key: string,
  reason: string,
): Promise<BaselineLineRecord | string> {
  const res = await putJSON(`/api/baseline/${encodeURIComponent(key)}/expected`, { reason })
  if (res.ok) return res.json()
  return (await errorText(res)) || `putBaselineExpected: ${res.status}`
}

// deleteBaselineExpected withdraws that statement, putting the line back
// to whatever its own recurrence says it is -- which may well be
// off-baseline again on the next read.
export async function deleteBaselineExpected(key: string): Promise<string | null> {
  const res = await deleteJSON(`/api/baseline/${encodeURIComponent(key)}/expected`)
  if (res.ok) return null
  return (await errorText(res)) || `deleteBaselineExpected: ${res.status}`
}

// ─────────────────────────────────────────────────────────────────────
// The two filters on the living topology (#1018, round 53)
//
// Appended as its own delimited block for the reason the two blocks
// above give: this file's other in-flight changes and this one should
// not land on the same lines.
// ─────────────────────────────────────────────────────────────────────

// PortCandidate is one chip in the picker. `count` is how many logged
// lines named the port in the window and `named` whether a pushed
// filter rule scopes to it -- a port with count 0 and named true is a
// door nothing has knocked at, which is exactly the thing worth asking
// about.
export interface PortCandidate {
  port: number
  proto: string
  count: number
  named: boolean
}

// PortRib is one direction of one boundary pair on the selected port.
// `out` is empty for a line the router logged with no out-interface --
// the ordinary shape of a forward drop, and the reason the map draws
// that direction dying at the router rather than reaching anywhere.
export interface PortRib {
  in: string
  out: string
  events: number
  accepts: number
  drops: number
  refusedBy?: string
}

export interface PortHost {
  ip: string
  name?: string
  events: number
  accepts: number
  drops: number
}

// PortDoor is a pushed filter rule that *names* the port, seen or not.
// Policy, never traffic: the map draws it in its own vocabulary (two
// posts across a rib) so it can never be read as a line that happened.
export interface PortDoor {
  device: string
  label: string
  ordinal: number
  action: string
  chain: string
  in?: string
  out?: string
  dstPort: string
  who: string
  comment?: string
}

export interface PortsResponse {
  generatedAt: number
  windowSeconds: number
  candidates: PortCandidate[]
  selection?: { ports: number[]; proto: string; label: string }
  events: number
  accepts: number
  drops: number
  lines: number
  ribs: PortRib[]
  hosts: PortHost[]
  doors: PortDoor[]
}

// fetchPorts asks where a port is used. With no ports it asks only what
// the picker should offer, which is the same request the map makes when
// the pill is first opened.
export async function fetchPorts(ports: number[], proto: string): Promise<PortsResponse> {
  const qs = new URLSearchParams()
  if (ports.length > 0) qs.set('port', ports.join(','))
  if (proto) qs.set('proto', proto)
  const res = await fetch(`/api/ports${qs.size > 0 ? `?${qs}` : ''}`)
  if (!res.ok) throw new ApiError(`fetchPorts: ${res.status}`, res.status)
  return res.json()
}

// ─────────────────────────────────────────────────────────────────────
// The "seen serving" lens (#1320): a sibling to the port filter above,
// over the same living topology.
// ─────────────────────────────────────────────────────────────────────

// ServedPort is one port a host was seen answering on, in the window.
export interface ServedPort {
  port: number
  proto: string
  events: number
}

// ServingHost is one address seen serving in the window: what it
// answered on, busiest first, capped server-side with `more` carrying
// the rest -- the same shortlist-not-inventory shape PortCandidate's
// list takes.
export interface ServingHost {
  ip: string
  name?: string
  ports: ServedPort[]
  more: number
}

export interface ServingResponse {
  generatedAt: number
  windowSeconds: number
  hosts: ServingHost[]
}

// fetchServing asks which hosts the window saw actually answer, and on
// what. No selection to pass -- unlike the port filter, this lens has
// nothing to narrow, only to turn on.
export async function fetchServing(): Promise<ServingResponse> {
  const res = await fetch('/api/ports/serving')
  if (!res.ok) throw new ApiError(`fetchServing: ${res.status}`, res.status)
  return res.json()
}

// ─────────────────────────────────────────────────────────────────────
// The doors panel (#1319): what the WAN edge lets in, and where each
// door leads. Two facts kept apart the same way the port filter above
// keeps traffic and policy apart: WanDoor.to is nil for a door that
// ends at the router itself, set for one a dst-nat rule forwards
// through to a host; lastSeen is undefined where nothing arrived.
// ─────────────────────────────────────────────────────────────────────

export interface WanDoorHost {
  ip: string
  name?: string
}

export interface WanDoor {
  label: string
  ordinal: number
  dstPort: string
  proto?: string
  to?: WanDoorHost
  comment?: string
  lastSeen?: string
}

// One rule the endpoint could not place (A4-C1): it may be a door, but
// the push never carries a list's members or who an address is.
export interface WanUnjudged {
  label: string
  ordinal: number
  dstPort: string
  proto?: string
  to?: WanDoorHost
  comment?: string
  // The condition, verbatim: "in-interface-list=WAN".
  scope: string
}

export interface WanService {
  name: string
  port: number
  // "" means no restriction -- RouterOS's own reading of an empty
  // address property, carried straight through.
  address: string
}

export interface WanDeviceDoors {
  id: string
  name?: string
  wan: string
  doors: WanDoor[]
  // Optional: a server older than #1426 A4-C1 omits it; read as empty.
  unjudged?: WanUnjudged[]
  // null means the router has never pushed /ip/service (#1329) --
  // distinct from an empty, pushed table.
  services: WanService[] | null
  publicAddress?: string
}

export interface WanDoorsResponse {
  devices: WanDeviceDoors[]
}

// fetchWanDoors asks one device's own section of the doors panel. The
// backend has no notion of which interface faces the internet -- see
// wanedge.go's own comment -- so wan is supplied from the same
// deviceWans observation zones.svelte.ts already computes client-side.
export async function fetchWanDoors(device: string, wan: string): Promise<WanDoorsResponse> {
  const qs = new URLSearchParams({ device, wan })
  const res = await fetch(`/api/doors/internet?${qs}`)
  if (!res.ok) throw new ApiError(`fetchWanDoors: ${res.status}`, res.status)
  return res.json()
}

// TraceRequest names the one line to trace. Either form resolves to one
// event server-side: `event` where the caller holds an id (a stream
// row), and the pair/port where it does not (the map's own unplanned
// callout, which is a rolled-up pair rather than a single line).
export interface TraceRequest {
  event?: number
  in?: string
  out?: string
  port?: number
  proto?: string
  src?: string
  dst?: string
  // noOut asks for a line that never reached an out-interface at all --
  // the ordinary shape of a forward drop. Distinct from leaving `out`
  // unset, which means "any": a caller tracing the pair a callout names
  // would otherwise be free to land on a newer line that did leave the
  // router, and the drawing and the callout would then disagree about
  // what happened.
  noOut?: boolean
}

// TraceResponse is one hop through the router, as the router knows it.
// `found: false` is an honest miss -- the window holds nothing matching
// -- and is drawn as words, never as a path that went nowhere.
export interface TraceResponse {
  found: boolean
  verdict?: 'accepted' | 'refused'
  event?: FirewallEvent
  like: number
  srcSeen: number
  dstReached: number
  // sameLine is the list's SAME LINE column (round 56, A1): the line's
  // own events, newest first, the traced one included so it can be
  // marked, capped at eight.
  sameLine: FirewallEvent[]
  // sameMinute is the SAME MINUTE column: the source's other events in
  // the traced event's own clock minute, excluding anything already in
  // sameLine, newest first, capped at eight. sameMinuteTotal is the
  // exact count that is capped from.
  sameMinute: FirewallEvent[]
  sameMinuteTotal: number
}

export async function fetchTrace(req: TraceRequest): Promise<TraceResponse> {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(req)) {
    if (v === undefined || v === null || v === '' || v === false) continue
    // A flag travels as `1`, not as the word "true": the server reads
    // `noOut=1` and nothing else, so String(true) would be silently
    // ignored rather than refused.
    qs.set(k, v === true ? '1' : String(v))
  }
  const res = await fetch(`/api/trace?${qs}`)
  if (!res.ok) throw new ApiError(`fetchTrace: ${res.status}`, res.status)
  return res.json()
}

// ---------------------------------------------------------------------
// Decommission watches (#460): the offer, the answers, and the ghost's
// own actions. One GET for the whole surface -- see DecommissionResponse
// for why the offers and the watches travel together.
// ---------------------------------------------------------------------

export async function fetchDecommission(): Promise<DecommissionResponse> {
  const res = await fetch('/api/decommission')
  if (!res.ok) throw new ApiError(`fetchDecommission: ${res.status}`, res.status)
  return res.json()
}

// The "yes" answer. cleanWindow is a Go duration string and is omitted
// unless the operator changed it, so the server's configured default
// stays the one place that number lives.
export async function createDecommissionWatch(
  device: string,
  cidr: string,
  cleanWindow?: string,
): Promise<DecommissionWatch | string> {
  const res = await postJSON('/api/decommission/watches', { device, cidr, cleanWindow })
  if (res.ok) return res.json()
  return (await errorText(res)) || `createDecommissionWatch: ${res.status}`
}

// The "no" answer: the zone leaves at once and no watch is created.
export async function dismissDecommissionOffer(device: string, cidr: string): Promise<string | null> {
  const res = await postJSON('/api/decommission/dismiss', { device, cidr })
  if (res.ok) return null
  return (await errorText(res)) || `dismissDecommissionOffer: ${res.status}`
}

// Force-remove: the ghost leaves the map now, the watch goes on in the
// watchlist until it retires. The reason is required by the server (the
// #385 recorded-override pattern), so an empty one is refused there
// rather than being quietly padded here.
export async function forceRemoveDecommissionGhost(
  id: string,
  reason: string,
): Promise<DecommissionWatch | string> {
  const res = await postJSON(`/api/decommission/watches/${encodeURIComponent(id)}/force`, { reason })
  if (res.ok) return res.json()
  return (await errorText(res)) || `forceRemoveDecommissionGhost: ${res.status}`
}

// Round 55's undo: for the hour after a watch retires by itself, the
// retirement can be taken back and the ghost returns to the map.
export async function undoDecommissionRetirement(id: string): Promise<DecommissionWatch | string> {
  const res = await postJSON(`/api/decommission/watches/${encodeURIComponent(id)}/undo`)
  if (res.ok) return res.json()
  return (await errorText(res)) || `undoDecommissionRetirement: ${res.status}`
}

// Abandoning a watch outright -- distinct from retirement, which is the
// watch finishing its job, and from force-remove, which only takes it
// off the map. This is the "can only be forgotten from there" the card's
// force-remove warning promises (#1069), so it carries the same #385
// recorded-override reason force-remove does -- optional on the wire
// (an older caller with nothing to say still works), but the watchlist
// page always supplies one.
export async function deleteDecommissionWatch(id: string, reason?: string): Promise<string | null> {
  const res = await deleteJSON(`/api/decommission/watches/${encodeURIComponent(id)}`, reason ? { reason } : undefined)
  if (res.ok) return null
  return (await errorText(res)) || `deleteDecommissionWatch: ${res.status}`
}

// --- The config editor (#1347) -------------------------------------------
//
// All admin-only. Opening asks for the password again and unlocks
// Show secrets, Download and reading a snapshot for 15 minutes; once that
// lapses the three answer 401 with an X-Config-Reauth header, which is told
// apart here from a session that has actually ended (a plain 401) so the
// editor can ask for the password inline rather than bouncing to the
// sign-in page.

/** The editor's unlock has lapsed: ask for the password and try again. */
export interface ConfigReauth {
  reauth: true
}

// The header writeReauth (internal/api/configeditor.go) sets on a lapsed unlock.
const CONFIG_REAUTH_HEADER = 'X-Config-Reauth'

async function isReauth(res: Response): Promise<boolean> {
  if (res.status !== 401) return false
  return res.headers.get(CONFIG_REAUTH_HEADER) !== null
}

export async function openConfigEditor(password: string): Promise<ConfigEditorOpen | string> {
  const res = await postJSON('/api/config/editor/open', { password })
  if (res.ok) return res.json()
  return serverSaid(res)
}

// No password and no unlock: nothing this returns is secret, only facts
// about the file. What the Config card shows before the editor is opened.
export async function configEditorSummary(): Promise<ConfigEditorSummary | string> {
  const res = await fetch('/api/config/editor/summary')
  if (res.ok) return res.json()
  return serverSaid(res)
}

// Throws, like the other reads: the editor's Problems rail shows a
// failed check as its own line rather than as "no problems".
export async function validateConfig(text: string): Promise<ConfigValidateResult> {
  const res = await postJSON('/api/config/validate', { text })
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  const body = await res.json()
  return { problems: Array.isArray(body?.problems) ? body.problems : [] }
}

export async function carryForwardConfig(text: string): Promise<ConfigCarryForwardResult | string> {
  const res = await postJSON('/api/config/carry-forward', { text })
  if (!res.ok) return serverSaid(res)
  const body = await res.json()
  return {
    text: typeof body?.text === 'string' ? body.text : text,
    changes: Array.isArray(body?.changes) ? body.changes : [],
    problems: Array.isArray(body?.problems) ? body.problems : [],
  }
}

/** The server's own name for the file, from Content-Disposition. */
export function filenameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header)
  let name: string | null = null
  if (star) {
    try {
      name = decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch {
      name = null
    }
  }
  if (!name) {
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header)
    if (plain) name = (plain[2] ?? plain[1]).trim()
  }
  if (!name) return null
  // Never a path: the browser strips these too, but say so here.
  name = name.replace(/[/\\]/g, '_')
  return name || null
}

export interface ConfigDownload {
  filename: string | null
  blob: Blob
}

export async function downloadConfig(text: string): Promise<ConfigDownload | ConfigReauth | string> {
  const res = await postJSON('/api/config/download', { text })
  if (await isReauth(res)) return { reauth: true }
  if (!res.ok) return serverSaid(res)
  return { filename: filenameFromDisposition(res.headers?.get?.('Content-Disposition')), blob: await res.blob() }
}

export async function revealConfigSecrets(): Promise<{ secrets: Record<string, string> } | ConfigReauth | string> {
  const res = await fetch('/api/config/editor/reveal')
  if (await isReauth(res)) return { reauth: true }
  if (!res.ok) return serverSaid(res)
  const body = await res.json()
  return { secrets: body?.secrets && typeof body.secrets === 'object' ? body.secrets : {} }
}

// {available, reason, keep, snapshots} -- keep is how many of them
// MikroView keeps, for the card's and the panel's "the last N are kept".
// available and reason are not read: a server with no snapshot store
// answers with an empty list, which is what the card shows either way.
export async function fetchConfigSnapshots(): Promise<Pick<ConfigSnapshotsList, 'keep' | 'snapshots'>> {
  const res = await fetch('/api/config/snapshots')
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  const body = await res.json()
  return {
    keep: typeof body?.keep === 'number' ? body.keep : 0,
    snapshots: Array.isArray(body?.snapshots) ? body.snapshots : [],
  }
}

export async function createConfigSnapshot(text: string, note: string): Promise<string | null> {
  const res = await postJSON('/api/config/snapshots', { text, note })
  if (res.ok) return null
  return serverSaid(res)
}

export async function fetchConfigSnapshot(id: string): Promise<ConfigSnapshot | ConfigReauth | string> {
  const res = await fetch(`/api/config/snapshots/${encodeURIComponent(id)}`)
  if (await isReauth(res)) return { reauth: true }
  if (!res.ok) return serverSaid(res)
  return res.json()
}

export async function deleteConfigSnapshot(id: string): Promise<string | null> {
  const res = await deleteJSON(`/api/config/snapshots/${encodeURIComponent(id)}`)
  if (res.ok) return null
  return serverSaid(res)
}

// --- The blocklist builder (#1360) ---------------------------------------
//
// Admin-only server-side (internal/api/blocklist.go). The page builds a
// RouterOS block that makes a router fetch known-bad lists straight from
// their sources; MikroView never serves a list and never connects to the
// router. Every RouterOS line the page shows comes from these two calls.

export type BlocklistDirection = 'from' | 'both'
export type BlocklistRefresh = 'hourly' | '6h' | 'daily' | 'weekdays' | 'weekly'

export interface BlocklistRefreshChoice {
  value: BlocklistRefresh
  // The release that brought the choice, where the card tags it ("7.24").
  since?: string
}

export interface BlocklistCatalogueEntry {
  key: string
  name: string
  short: string
  url: string
  url6?: string
  terms: string
  caveat?: string
  default: boolean
  defaultDirection: BlocklistDirection
  ipv6: boolean
  refresh: BlocklistRefreshChoice[]
  refreshDefault: BlocklistRefresh
  // A **phrase** is the one the drawn card sets bold.
  facts: string
  guide: string
  flaggedByMikroView: boolean
  startTime: string
}

export interface BlocklistLedgerEntry {
  key: string
  state: 'off' | 'held' | 'below-floor'
  count: number
  count6: number
  loadedAt?: string
  firedToday: number | null
  flags24h: number | null
  rules?: string[]
  undo: string
}

export interface BlocklistBuilder {
  device: string
  deviceName: string
  devices: { id: string; name: string }[]
  routerosVersion: string
  reportedAt?: string
  reviewedVersion: string
  minimumVersion: string
  standing: 'ok' | 'below-floor' | 'no-push'
  pushCurrent: boolean
  catalogueDate: string
  catalogue: BlocklistCatalogueEntry[]
  leftOut: { name: string; why: string }[]
  lists: BlocklistLedgerEntry[]
  ownDroplist: { held: number; total: number; confirmedAt?: string; fetchedAt?: string }
  undoAll: string
  disableAll: string
  upgrade?: string
}

export interface BlocklistChoice {
  key: string
  direction: BlocklistDirection
  ipv6: boolean
  log: boolean
  refresh: BlocklistRefresh
}

export interface BlocklistSpan {
  text: string
  mark?: 'elided' | 'version'
}

export interface BlocklistPart {
  ordinal: number
  ink: string
  title: string
  note: BlocklistSpan[]
  shown: BlocklistSpan[][]
  fold?: BlocklistSpan[]
  commands: string
}

export interface BlocklistCommands {
  parts: BlocklistPart[]
  copyText: string
  blocked?: string[]
}

export async function fetchBlocklistBuilder(device: string): Promise<BlocklistBuilder> {
  const res = await fetch(`/api/blocklist/builder?device=${encodeURIComponent(device)}`)
  if (!res.ok) throw new ApiError(await serverSaid(res), res.status)
  return res.json()
}

export async function fetchBlocklistCommands(req: {
  device: string
  token?: string
  address?: string
  lists: BlocklistChoice[]
}): Promise<BlocklistCommands | string> {
  const res = await postJSON('/api/blocklist/builder/commands', req)
  if (res.ok) return res.json()
  return (await errorText(res)).trim() || `fetchBlocklistCommands: ${res.status}`
}
