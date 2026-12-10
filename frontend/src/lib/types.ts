// SPDX-License-Identifier: AGPL-3.0-only

// The pushed-table shapes are declared beside their readers in api.ts.
export type { RouterIPAddress, RouterTable } from './api'

// Mirrors internal/store/event.go's JSON tags.
//
// accept/drop/reject are filter-table verdicts; log is a rule that logs
// without deciding the packet's fate; marked is a mangle mark rule
// (mark-connection / mark-routing / mark-packet) and natted is address
// translation (masquerade / src-nat / dst-nat / redirect). unknown means
// the parser genuinely could not tell -- see internal/store/event.go for
// what it will and will not infer. Adding a member here is a
// deliberately loud change: every Record<Action, ...> in the UI stops
// type-checking until it has a label and a color. See #437.
export type Action = 'accept' | 'drop' | 'reject' | 'log' | 'marked' | 'natted' | 'unknown'

export interface FirewallEvent {
  id: number
  time: string
  deviceId: string
  sourceIp: string
  action: Action
  ruleLabel: string
  // ruleName is a user-configured friendly display name for ruleLabel
  // (see docs/configuration.md's "Friendly names") -- undefined if none
  // is configured. ruleLabel stays the raw value for filtering/grouping.
  ruleName?: string
  chain: string
  inInterface?: string
  outInterface?: string
  connState?: string
  protocol?: string
  srcMac?: string
  srcIp?: string
  srcPort?: number
  dstIp?: string
  dstPort?: number
  // srcHostName/dstHostName are the same friendly-name relationship as
  // ruleName, but for srcIp/dstIp.
  srcHostName?: string
  dstHostName?: string
  // srcPortName/dstPortName (issue #109): same friendly-name
  // relationship, but for srcPort/dstPort -- undefined whenever the port
  // is 0/absent or has no matching entity. Unlike ruleName/hostName,
  // there is no config.yaml fallback source for these (see
  // internal/naming.Resolver.Port's doc comment): an entity is the only
  // way a port ever gets a name.
  srcPortName?: string
  dstPortName?: string
  natIp?: string
  natPort?: number
  natRaw?: string
  srcCountry?: string
  dstCountry?: string
  length?: number
  flags?: string
  raw: string
  // rawTruncated marks `raw` as having been cut to the server's cap
  // (store.MaxRawBytes). Set only for lines far longer than any real
  // RouterOS line, so the row can say so rather than presenting a
  // shortened line as though it were what the router sent.
  rawTruncated?: boolean
}

// A FirewallEvent as held in the client-side buffer, stamped with the
// browser's own receipt time. Used for age-based display expiry (see
// lib/retention.svelte.ts) instead of the event's own `time` field, for
// the same reason the backend windows on its own receipt clock rather
// than the RouterOS device's self-reported one: a device's clock isn't
// guaranteed accurate, but "when this browser got it" always is.
export interface ClientEvent extends FirewallEvent {
  receivedAt: number
}

// Mirrors internal/device/registry.go's Info, plus internal/api/rest.go's
// handleDevices-computed `status` (see that file's deviceView/deviceStatus).
export interface Device {
  id: string
  name: string
  sourceIp: string
  configured: boolean
  firstSeen: string
  lastSeen: string
  eventCount: number
  // status (issue #98): "live" (an event within the configured staleness
  // threshold), "stale" (LastSeen is older than that threshold), or
  // "never_seen" (configured, but zero events ever received). Computed
  // server-side, read-time, on every GET /api/devices -- always fresh,
  // never a value this client itself has to derive or keep in sync.
  status: 'live' | 'stale' | 'never_seen'
  // routerosVersion (issue #675's router cards) is what this device last
  // reported on a routerstate push -- empty until its first push
  // arrives, same absence-is-not-evidence convention as everything else
  // routerstate-derived.
  routerosVersion?: string
  // routerosStanding (#436) is how that reported version compares to the
  // dialect table's covered range -- 'below-minimum' or 'ahead-of-review'
  // are the only two cases the wizard's warning ever speaks to. Omitted
  // (not 'unknown') until a version has been reported, the same
  // absence-is-not-evidence convention routerosVersion already uses.
  routerosStanding?: 'below-minimum' | 'reviewed' | 'ahead-of-review'
  // multihomedCandidates (#442) is present only on a configured device
  // that has received nothing while undeclared devices stream: the
  // source addresses those undeclared devices arrive from, in id order,
  // from the server's Registry.MultihomedCandidates. Candidates, never
  // a diagnosis -- the server cannot know which arriving address (if
  // any) is the same router on another of its interfaces, and neither
  // can this client. The wizard's step 2 and the fleet cards read it.
  multihomedCandidates?: string[]
  // nameSource (#600) is where `name` above came from, in
  // internal/naming's own vocabulary: 'config-device' for a name
  // config.yaml decides (which no rename can out-rank), 'entity' for a
  // stored rename, 'none' when the raw id is what shows. Served with
  // the name so a reader gets the fact and the reason together, the way
  // GET /api/naming/provenance reports a host name's origin.
  nameSource?: NameSource
  // setup (#1241) is the router-side half of the upgrade contract: what
  // this router last reported of the logging setup the wizard pasted on
  // it, judged against what the current wizard would paste. Mirrors
  // internal/setup.RouterSetup. Absent only on a server built without a
  // setup ledger -- "never reported" is itself an answer, never a
  // missing field.
  setup?: RouterSetupReport
  // acceptedIp (#1281) is the one address this router's logs are
  // accepted from: the address the enrol line arrived from. Absent
  // until a router has enrolled, which is exactly what the wizard's
  // Send logs step waits for -- lines from any other address are
  // refused (see RefusedSender below).
  acceptedIp?: string
  // enrolledAt is when that line arrived, for the step's arrived
  // observation ("Enrolled at 192.168.88.1 · 14:02").
  enrolledAt?: string
  // enrolment is the token standing for this router: whether one is
  // minted and waiting to be used, and when it lapses. Absent on a
  // router nobody is currently enrolling.
  enrolment?: DeviceEnrolment
  // registeredAt is when the router was accepted: since #1493 it is set
  // together with acceptedIp and enrolledAt, and always equals
  // enrolledAt. No longer independent of acceptedIp -- the old Register
  // step (#1291) folded into acceptance of the enrol line.
  registeredAt?: string
  // loggingLeftovers (#1373) is what else this router last reported
  // sending logs to MikroView from -- another action, or a RouterOS
  // built-in (memory, remote, disk, echo) repointed here -- left running
  // by a setup MikroView's own wizard has since moved past. Empty or
  // absent means nothing was found; setup above answers a different
  // question ("is mikroview's own action current"), so a router can
  // carry a leftover here while setup reads "current".
  loggingLeftovers?: LoggingLeftover[]
}

// Mirrors internal/setup.LoggingLeftover (#1373): one action still
// sending logs to this instance from an earlier setup, and the exact
// RouterOS commands that fix it -- reset for one of RouterOS's four
// built-ins, remove (rules first) for anything else.
export interface LoggingLeftover {
  name: string
  builtin: boolean
  description: string
  commands: string[]
}

// DeviceEnrolment is the enrolment token's standing as GET /api/devices
// reports it (#1281). Never the token itself: that is shown once, by
// the response that minted it, and the server keeps only its hash.
interface DeviceEnrolment {
  pending: boolean
  expiresAt?: string
}

// EnrolmentToken is what POST /api/devices/{id}/enrolment answers with
// (#1281) -- the value the wizard writes into its last logging line,
// and the moment it lapses. Shown once; re-minting is Reroll.
export interface EnrolmentToken {
  token: string
  expiresAt: string
}

// RefusedSender mirrors an entry of GET /api/devices/refused (#1281):
// an address whose syslog lines were dropped because it is not any
// router's enrolled address. A fact to read, never a thing to accept --
// there is no accept control anywhere, by ruling: an address is
// accepted only by a router presenting a token.
export interface RefusedSender {
  ip: string
  firstSeen: string
  lastSeen: string
  lines: number
  // note (#1373) is set only when this address belongs to an enrolled
  // router -- it appears in that router's own pushed /ip/address table
  // -- so the card can say whose other address this is rather than
  // leave it as an unexplained "refused".
  note?: string
}

// Mirrors internal/setup.RouterSetup (#1241). scriptVersion is what the
// router's own script reported (0 when it never has); currentVersion is
// routeros.WizardVersion, so a reader can say "script v3, current v5"
// without asking a second question.
interface RouterSetupReport {
  standing: 'current' | 'behind' | 'never reported'
  scriptVersion: number
  currentVersion: number
  reportedAt?: string
}

// Mirrors an entry of GET /api/devices' `unattributed` list (#1170):
// a syslog source no router has claimed -- it matches no configured
// devices[].sourceIp, and no single router's pushed /ip/address table
// carries it. Deliberately NOT a Device and never widened into one: it
// is a source, not a router, so nothing here may count it as one.
// `lines` is how many lines have arrived from that address. explanation
// is present only in the one case that needs a sentence -- two routers
// have both pushed the address as their own, so nothing can tell which
// of them sent those lines.
export interface UnattributedSource {
  address: string
  lines: number
  firstSeen: string
  lastSeen: string
  explanation?: string
}

// Mirrors internal/device.MACEntry's JSON shape (GET /api/devices/macs,
// issue #675) -- one persisted MAC address' first/last-seen history and
// the IP it was last paired with. lastIp is what the Entities page's
// named-things table joins against a host entity's own IP key; absent
// when this MAC has never been paired with one.
export interface MACRegistryEntry {
  mac: string
  firstSeen: string
  lastSeen: string
  lastIp?: string
}

// Mirrors internal/store/query.go's Result.
export interface EventsResult {
  events: FirewallEvent[]
  hasMore: boolean
  windowStart: string
  serverTime: string
}

// Mirrors internal/store/ring.go's RuleCount.
export interface RuleCount {
  rule: string
  count: number
}

// Mirrors internal/store/ring.go's TimeBucket.
export interface TimeBucket {
  time: string
  byAction: Partial<Record<Action, number>>
}

// Mirrors internal/store/ring.go's HourTop (#644 round 21's top
// port/top talker table columns, served by GET /api/stats/tops). talker
// and port are absent exactly when complete is false, or when the
// minute genuinely held nothing to count -- either way, the table shows
// an em dash rather than treating an absent field as zero.
export interface HourTopBucket {
  time: string
  talker?: string
  port?: string
  complete: boolean
}

// Mirrors internal/api/rest.go's handleHealthz response. version is the
// build-time-stamped short commit SHA ("dev" for a plain local build) --
// the same value `mikroview -version` prints, and the only place a
// running deployment's build is checkable without host/container
// access.
export interface Healthz {
  status: string
  time: string
  uptime: string
  uptimeSeconds: number
  version: string
  // geoip (#1198): whether a country database is actually open. Country
  // flags degrade silently to blank with none configured -- the same
  // blank a quiet buffer with no public traffic yet would show -- so this
  // is what lets the country filter and the Settings > ingest card tell
  // the two apart instead of both just staying quiet.
  geoip: boolean
  // geoSource (#1352): which of the three country sources is live, or
  // null when none has loaded yet. Every signed-in user needs it, not
  // only admins: the fall's foot credits DB-IP only while it is the one
  // in use.
  geoSource?: GeoSourceName | null
  // mode (#1347): "setup-only" when the config file was refused at
  // start-up and the server is serving only sign-in and the config
  // editor. Absent on a normal start (and on an older server).
  mode?: 'setup-only' | string
}

// Mirrors internal/api/rest.go's handleStats response.
export interface Stats {
  total: number
  byAction: Partial<Record<Action, number>>
  topRules: RuleCount[]
  timeSeries: TimeBucket[]
  eventsPerSecond: number
  capacity: number
  count: number
  windowSeconds: number
  // How far back the buffer actually reaches, as opposed to how far back
  // it was configured to: null when it holds nothing. Not the same as a
  // query's windowStart, which is the configured retention -- capacity
  // eviction moves this one and leaves that one alone (#703).
  oldestHeld: string | null
  // When this process started observing, and when the snapshot its
  // counters were restored from was taken (#795). Mirrors
  // internal/store.Stats: `restoredTo` is absent on a cold start rather
  // than null, so its presence *is* the answer to "was this a warm
  // restart"; `liveSince` is optional here only so an older server that
  // does not send it leaves the statement off rather than rendering an
  // invalid date. See lib/provenance.ts for the one place they are read.
  liveSince?: string
  restoredTo?: string
  connectedClients: number
  // How detection is keeping up, and what it never saw at all (#1109).
  // The engine checks events straight out of the event buffer, in order,
  // so falling behind loses nothing -- behind/behindSeconds is a backlog
  // it will work through, and the readout says so. outrun is the real
  // gap: events that left the buffer before checking reached them, so no
  // detector ever saw them and no flag could be raised from them.
  // Optional because a server built without an engine omits it, and
  // because zeros are a real answer that such a server cannot give.
  engine?: { behind: number; behindSeconds: number; outrun: number }
  // The event buffer's budget, the range it may be moved within, and
  // what the process is actually costing (#796) -- mirrors
  // internal/api.StoreSettings. Optional so a test fixture or an older
  // server that does not send it leaves the memory control absent
  // rather than drawing a slider over undefined bounds.
  memory?: StoreMemory
  // Syslog listener saturation -- mirrors internal/syslog.ListenerStats.
  // Optional so an older server (or a test fixture) that does not send
  // it simply shows nothing rather than rendering NaN.
  syslog?: SyslogListenerStats
}

// Mirrors internal/api.StoreSettings (#796). Every figure is in bytes.
export interface StoreMemory {
  // store.maxMemory in effect right now.
  maxMemory: number
  // The ends of the slider. See internal/config.MaxMemoryCeiling for the
  // headroom rule that produced max.
  min: number
  max: number
  // What max is a share of -- the cgroup limit if the server is in one,
  // otherwise the machine's RAM. Zero when the server could read
  // neither, in which case the track's right-hand end says the ceiling
  // is a conservative default rather than naming a total nobody knows.
  hostTotal: number
  // internal/config.AssumedBytesPerEvent, so a proposed budget turns
  // into an event count without a second copy of that constant here.
  bytesPerEvent: number
  // What the server process currently holds from the operating system.
  resident: number
  // Whether the figure came from the settings store rather than
  // config.yaml.
  stored: boolean
}

// GET/PUT /api/settings/history (#910, round 42's disk group). Every
// byte figure is in bytes; days are whole days.
export interface HistorySettings {
  // Whether a key file is mounted. Without one nothing is kept on disk
  // whatever `enabled` says, and the group draws no control at all.
  keyed: boolean
  enabled: boolean
  // The days allowed. Normally minDays-maxDays; a figure above maxDays
  // that was already in force is kept, never clamped (#1512).
  days: number
  // The byte cap applied alongside days -- whichever is reached first
  // lets the oldest day go.
  maxBytes: number
  // What is actually on disk right now, or null when nothing is.
  held: HistoryHeld | null
  // True when the cap, not the days, is what decides the window.
  capped: boolean
  // Today's rate on disk, bytes per day once compressed. 0 when there is
  // no rate to reckon from yet, in which case every "at today's rate"
  // phrase is left off rather than invented.
  bytesPerDay: number
  // The bounds a new figure must sit within, from the server
  // (internal/retention), as StoreMemory carries min and max: the
  // slider's range is these, not a copy kept here.
  minDays: number
  maxDays: number
  minBytes: number
}

// The three country sources (#1352). Precedence is fixed server-side,
// never chosen here: IPinfo beats MaxMind beats DB-IP.
export type GeoSourceName = 'dbip' | 'ipinfo' | 'maxmind'

// One source's download state, as GET /api/settings/geo reports it.
// Timestamps are ISO strings or null; lastError is the server's own
// words, already stripped of any key.
export interface GeoSourceStatus {
  loaded: boolean
  fetchedAt: string | null
  nextRefresh: string | null
  lastError: string | null
}

// A source that needs a key: whether one is stored, and who stored it
// when. The key itself never comes back.
export interface GeoKeyedSourceStatus extends GeoSourceStatus {
  keySet: boolean
  setAt: string | null
  setBy: string | null
}

// GET /api/settings/geo (admin), and the answer to every PUT/DELETE
// under it.
export interface GeoSettings {
  source: GeoSourceName | null
  sources: {
    dbip: GeoSourceStatus
    ipinfo: GeoKeyedSourceStatus
    maxmind: GeoKeyedSourceStatus
  }
}

// GET /api/geo/lookup?ip= (any signed-in user): an address's country
// and network owner, each null when the loaded source does not know.
export interface GeoLookup {
  country: string | null
  asn: number | null
  asName: string | null
}

export interface HistoryHeld {
  // How many day files are on disk.
  days: number
  // The oldest and newest day files' dates, YYYY-MM-DD.
  oldest: string
  newest: string
  bytes: number
}

// Mirrors internal/syslog.ListenerStats. The connection pool is finite,
// and filling it means a router MikroView is meant to be watching gets
// turned away with its log lines never arriving -- a silent blackout,
// which used to be visible only as a repeated line in the container log.
export interface SyslogListenerStats {
  inUse: number
  capacity: number
  // How many slots only routers listed under `devices:` in config.yaml
  // may use. 0 when no devices are declared, since holding capacity back
  // for nobody would only shrink the pool.
  reservedForConfigured: number
  rejected: number
  // Above zero means a *declared* router was turned away, which is the
  // condition worth showing rather than saturation on its own.
  rejectedConfigured: number
  // Syslog messages discarded because the ingest channel was full --
  // real router records that were received and then thrown away.
  dropped: number
  // Continuation reads discarded from a message over the 64 KiB
  // per-message limit -- a read, not a message (#1203): one over-long
  // run can cross the cap many times before a delimiter turns up. The
  // commoner cause by far is a RouterOS router whose logging action
  // lacks remote-log-format=syslog; a genuinely foreign sender is
  // possible but rarer. See loss.oversized.runs for the same activity
  // counted as runs instead of reads.
  oversized: number
  // The most recently rejected declared hosts, most-recent-first,
  // bounded server-side (see internal/syslog.maxRejectedConfiguredHosts).
  // #995: this is what lets the orange banner name the locked-out
  // router instead of only counting it. Empty when nothing declared has
  // been turned away.
  rejectedConfiguredHosts: string[]
  // The source of the most recent oversized message -- what the
  // ingest-loss banner's "Oversized messages" row names. Empty string
  // until the first oversized message.
  oversizedHost: string
  // #1234: all-time count of duplicate sightings across every source --
  // the same arriving-raw-line already logged once from that source
  // within a very short window (see loss.duplicate for the windowed,
  // per-source view). Optional so a test fixture predating #1234 leaves
  // the duplicate-detection drawer row inactive rather than throwing.
  duplicateSightings?: number
  // #1015: the freshness signal the totals above cannot give -- a total
  // that stopped growing is indistinguishable from one that never grew.
  // Optional so an older server (or a test fixture) that predates this
  // field leaves every drawer row inactive rather than throwing.
  loss?: SyslogIngestLoss
}

// One counter's freshness, as the server computes it against its own
// per-counter window (5 min for dropped/rejectedConfigured, 60s for
// rejected/oversized -- internal/syslog/tcp_listener.go). `active` is
// computed when the request is served (now - lastAt <= window), so the
// frontend never computes a rate of its own. `lastAt` is null when the
// counter has never moved.
interface IngestLossCounter {
  recent: number
  lastAt: string | null
  active: boolean
}

// rejectedConfigured's hosts gain a lastAt each server-side, but the
// top-level list keeps its existing shape and bound of 8 -- only the
// most-recent-first ordering is sent here, unchanged.
interface IngestLossHostsCounter extends IngestLossCounter {
  hosts: string[]
}

// oversized's host is present only while its own lastAt is within the
// window -- absent rather than the empty string SyslogListenerStats.
// oversizedHost above uses, so a stale host name is never shown as if
// it were current.
export interface IngestLossHostCounter extends IngestLossCounter {
  host?: string
  // declared (#1203) is whether host names a device the operator
  // declared under `devices:` -- computed server-side (internal/syslog
  // already has that address list) so the banner never needs its own
  // copy of it. False whenever host is absent.
  declared: boolean
  // runs (#1203) is the current episode's count of over-long *runs*,
  // not discarded reads -- one run can span many reads (a single
  // stalled RouterOS logging action can discard tens of thousands of
  // reads), so this is the honest number for "how many times has this
  // happened", unlike `recent` above which still counts reads.
  runs: number
  // setupDrift (#1205) is true when a sustained run of oversized
  // activity is coming from a declared device -- almost always a
  // router still missing remote-log-format=syslog. Optional so the
  // (unrelated) oversized-banner fixtures committed for #1203 don't
  // all need updating just to add a field they never read.
  setupDrift?: boolean
  // copyCount (#1234) is the apparent number of copies a duplicated
  // logging rule is producing -- the most common multiplicity among a
  // drifting source's recent duplicate sightings. Only ever set on the
  // duplicate entry.
  copyCount?: number
}

// Mirrors GET /api/stats' new `syslog.loss` block (internal/syslog.
// ListenerStats.Loss). Nothing here is a rate -- see each field's own
// comment above.
export interface SyslogIngestLoss {
  dropped: IngestLossCounter
  rejectedConfigured: IngestLossHostsCounter
  // Freshness of the *total* rejected-connection counter (tcpRejected),
  // which counts every refusal, declared or not -- the server keeps no
  // separate "undeclared-only" counter. This is still the right signal
  // for the drawer's "Undeclared sources" row: rejectedConfigured
  // already carries its own freshness for the declared-router subset,
  // so a lockout alone does not hold this row open once the undeclared
  // traffic that also matters here has stopped.
  rejected: IngestLossCounter
  oversized: IngestLossHostCounter
  // duplicate (#1234) reports a source whose mikroview logging block
  // looks pasted more than once: the same raw line arriving several
  // times over from one router. host/copyCount are only present while
  // active is true. Optional so fixtures predating #1234 keep
  // compiling without it.
  duplicate?: IngestLossHostCounter
}

// Mirrors internal/api/auth.go's sessionResponse.
export interface AuthSession {
  setupRequired: boolean
  authenticated: boolean
  username?: string
  role?: 'admin' | 'user' | 'viewer'
  // False once the account signs in only through the identity provider.
  // Gates whether "Connect SSO" is offered -- there is nothing left to
  // convert otherwise.
  hasLocalPassword?: boolean
  // True once this account has an SSO identity attached. Separate from
  // hasLocalPassword since #1252: the admin keeps its password through
  // a link, so "has a password" no longer answers "is there anything
  // left to connect". Absent on an older server, read as false.
  ssoConnected?: boolean
  // True while an administrator's reset (#1251) is still outstanding:
  // this session signed in with the one-time code and may reach nothing
  // but the set-a-new-password screen until it has. Absent on an older
  // server, which is read as false -- the safe direction, since a server
  // that does not know about the flag has no route to enforce it either.
  mustChangePassword?: boolean
  // True while #1253's forced enrolment is still outstanding (#1336): a
  // local account with no active second factor, whose session may reach
  // nothing but the four enrolment routes until it holds one. Absent on
  // an older server, read as false -- same reasoning as
  // mustChangePassword above.
  mustEnrolSecondFactor?: boolean
  // #1582: sent only while mustEnrolSecondFactor is true. The sign-in
  // password is under 5 minutes old, so the first factor needs no password
  // again. Absent at any other time, read as false.
  passwordFresh?: boolean
  // #1202, gauntlet's session body. mustEnrolPasskey: an admin held at the
  // passkey door until one is registered; adminPasskeyRequired: the admin
  // passkey rule is in force on this deployment; resumable: a timed-out
  // session could be resumed with the password alone (not used in
  // v0.7.0). Gauntlet omits them when false; absent reads as false.
  mustEnrolPasskey?: boolean
  adminPasskeyRequired?: boolean
  resumable?: boolean
  ssoAvailable: boolean
  // This session's own start (#677's sessions row: "signed in 4 d") --
  // when this login happened, not when the account was created. Absent
  // while unauthenticated, and on an older server that predates it.
  signedInSince?: string
  // Whether this account has an active authenticator-app factor (#1249).
  // Absent on an older server, read as false -- there is nothing to be
  // wrong about, since a server that predates the feature cannot have
  // activated one either. Drives AccountMenu's "Authenticator app · on"
  // and which screen its overlay opens on.
  hasTOTP?: boolean
  // #1250: this account's passkeys, and whether this deployment can use
  // them at all. `status` mirrors the server's own availability check
  // (`publicUrl` unset/an IP/http -- see docs/plans/passkeys-second-
  // factor.md), computed once at boot rather than per-account, so it is
  // the same for every session. `origin` is present only when `status`
  // is `ready` -- PasskeysOverlay compares it against `location.origin`
  // to catch a capable browser sitting at the wrong address. Absent on
  // an older server, read as no passkeys and `unset` -- the safe
  // direction, since a server that predates the feature has no route to
  // register one either.
  passkeys?: {
    count: number
    status: 'ready' | 'unset' | 'ip' | 'insecure'
    origin?: string
    // #1202: whether passkey-alone sign-in is on (off in v0.7.0, #1443).
    signIn?: boolean
  }
}

// Mirrors internal/api's userSummary. Deliberately not the server's
// full auth.User -- that carries a password hash, and this type exists
// so there is nothing on the client side to accidentally render.
export interface UserSummary {
  id: string
  username: string
  role: 'admin' | 'user' | 'viewer'
  createdAt: string
  lastLogin?: string
  hasLocalPassword: boolean
  sso: boolean
  // Whether this account has an active authenticator-app factor (#1249).
  // Absent on an older server, read as false, same reasoning as
  // AuthSession.hasTOTP above. Never true for an SSO account -- the
  // server never lets one enrol -- so EngineRoom needs no separate
  // sso-and-totp case; the clear button simply never has anything to
  // clear there.
  hasTOTP?: boolean
  // How many passkeys this account holds (#1250). Absent on an older
  // server, read as 0 -- same reasoning as hasTOTP above. Never nonzero
  // for an SSO account, same reasoning too.
  passkeyCount?: number
  // #1202: an admin with no passkey yet, held at the passkey door under
  // the admin passkey rule. Gauntlet omits it when false; absent reads as false.
  heldForPasskey?: boolean
  // #1445, #1446: each is sent only while it holds. The list is re-read
  // every minute at most, so the screen compares the three times with its
  // own clock too (lib/holds.ts).
  lockedUntil?: string
  disabledUntil?: string
  allowedUntil?: string
  heldSignIn?: HeldSignIn
}

// A sign-in that was held: every credential was right, but MikroView did
// not recognise the browser or country (#1446). userAgent is whatever the
// browser sent and is never shown as it is (lib/holds.ts's browserName).
interface HeldSignIn {
  at: string
  outcome: string
  userAgent?: string
  country?: string
}

// Mirrors gauntlet's answer to POST /api/auth/users/{id}/allow-sign-in (#1446).
export interface AllowedSignIn {
  username: string
  allowedUntil: string
}

// Mirrors internal/api/auth.go's totp enrol response (#1249): the
// otpauth:// URI AuthenticatorOverlay both draws as a QR code and shows
// as text beside it -- the secret lives in the URI's own `secret` query
// param, extracted client-side rather than sent twice.
export interface TotpEnrollment {
  uri: string
  // #1476: the code to draw, one '0'/'1' string per row (dark = '1'),
  // square, at least 21 rows. Validated where it is drawn (QrCode.svelte).
  qr?: string[]
}

// Mirrors internal/api/passkey.go's row shape for GET /api/auth/passkeys
// (#1250) -- one per registered credential, feeding PasskeysOverlay's
// list step. `id` is the credential ID, base64url per the design (the
// same encoding WebAuthn's own JSON helpers use, so it never needs
// decoding client-side). `stale` is true when this passkey's stored RPID
// no longer matches the deployment's current one (see the design's
// "publicUrl changes" section) -- excluded from login, still deletable.
export interface PasskeySummary {
  id: string
  name: string
  createdAt: string
  lastUsedAt?: string
  transports: string[]
  stale: boolean
  rpId: string
}

// Mirrors internal/api/auth.go's resetPasswordResponse -- the response
// to an admin reset, and the only place the code exists in clear. It is
// not stored and cannot be fetched again: a second reset issues a new
// code and kills this one.
export interface PasswordResetCode {
  username: string
  // Grouped xxxx-xxxx-xxxx-xxxx for reading aloud. The server accepts it
  // back in any case, with or without the dashes.
  code: string
  expiresAt: string
}

// Mirrors internal/api/tokens.go's tokenResponse. value is present only
// in the response to creating a token (see api.ts's createToken) --
// never on a listed token, and never recoverable afterward.
export interface ApiToken {
  id: string
  name: string
  // Mirrors internal/auth.TokenKind: "api" is a read-only token,
  // "ingest" a RouterOS push token scoped to one device (#186/#326).
  kind: 'api' | 'ingest'
  // Set only on ingest tokens -- the config.yaml device id the token
  // speaks for.
  device?: string
  createdAt: string
  lastUsedAt?: string
  // #1202: when the token stops working (RFC 3339). Absent on a token
  // that never expires.
  expiresAt?: string
  value?: string
}

// Mirrors internal/reputation/reputation.go's Result.
export interface ReputationResult {
  ip: string
  ports?: number[]
  hostnames?: string[]
  vulns?: string[]
  tags?: string[]
  abuseScore?: number
  totalReports?: number
  countryCode?: string
  isp?: string
  // usageType/isTor (issue #58): AbuseIPDB-only, same as abuseScore --
  // absent when that source isn't configured or has nothing to report.
  usageType?: string
  isTor?: boolean
  // netClass (issue #114): mikroview's own local attribution of the IP to
  // a Tor exit / VPN / datacenter / privacy relay, from the network-class
  // feeds. Present only on a live lookup (not on a flag's captured
  // reputation snapshot), and only when the IP matched a listed range.
  // Display context, never a score.
  netClass?: NetClass
}

interface NetClass {
  category: string
  source: string
  label: string
  detail?: string
  // Pre-rendered "Label (Detail)", so the UI does not reassemble it.
  display: string
}

// Mirrors internal/flags.Flag's JSON tags.
export type FlagType =
  | 'port_scan'
  | 'activity_spike'
  | 'critical_port'
  | 'global_spike'
  | 'distributed_brute_force'
  | 'outbound_anomaly'
  | 'internal_recon'
  | 'rule_spike'
  | 'repeated_drops'
  | 'low_slow_scan'
  | 'off_hours_activity'
  | 'device_silence'
  // new_device (issue #103 phase 1): raised directly from the ingest
  // path (main.go), not through internal/detect like every other flag
  // type above -- see internal/flags.TypeNewDevice. This is exactly the
  // divergence DetectorName's doc comment below used to warn about: it
  // has no corresponding detector-settings entry (no on/off toggle, no
  // scope), so it must NOT be added to DetectorName.
  | 'new_device'
  // stale_rule (issue #102): raised by a standalone periodic sweep (see
  // internal/detect.StaleRuleDetector), not the generic per-event
  // detector-enable/scope pipeline every DetectorName-backed type goes
  // through -- same "no matching detector-settings entry" exception as
  // new_device above, not an oversight.
  | 'stale_rule'
  // unexpected_mail_sender (issue #108): a LAN source, untagged
  // "trusted-mail-sender" in the entities store, originating an
  // outbound connection to an external destination on an SMTP port (25,
  // 465, 587) -- see internal/flags.TypeUnexpectedMailSender. Always on
  // and deterministic (no threshold/window to tune), so like
  // new_device/stale_rule above it has no matching DetectorName entry.
  | 'unexpected_mail_sender'
  // known_bad_ip (issue #113 Part B): a source IP matching a locally-
  // cached CIDR range from a vetted threat-intel feed (Spamhaus DROP/
  // EDROP by default -- see internal/blocklist's doc comment). Raised
  // directly from internal/detect.Observe on a deterministic list-
  // membership check, not gated by DetectorName/Scope -- same "no
  // matching detector-settings entry" exception as new_device/stale_rule
  // above.
  | 'known_bad_ip'

// The definition ids the engine room's watchers station carries
// hand-written copy for (lib/detectorCopy.ts). No longer a closed set of
// everything the server evaluates: GET /api/definitions lists every
// shipped definition, including the five that were always-on passes
// before the engine port gave them an envelope (unexpected_mail_sender,
// stale_rule, known_bad_ip, netclass, reputation). A definition whose id
// is not in this union still renders -- from the server's own name and
// description -- so the station can never silently omit something that
// is actually evaluating. See EngineRoomWatchers.svelte.
type DetectorName =
  | 'port_scan'
  | 'activity_spike'
  | 'critical_port'
  | 'global_spike'
  | 'distributed_brute_force'
  | 'outbound_anomaly'
  | 'internal_recon'
  | 'rule_spike'
  | 'repeated_drops'
  | 'low_slow_scan'
  | 'off_hours_activity'
  | 'device_silence'

// Mirrors internal/detect.ListMode.
export type ListMode = '' | 'allow' | 'deny'

// Mirrors internal/detect.Scope's JSON tags. See that type's doc
// comment (and docs/configuration.md's "Per-detector toggles" section)
// for exactly which fields each detector consults.
export interface DetectorScope {
  hosts?: string[]
  hostsMode?: ListMode
  ports?: number[]
  portsMode?: ListMode
  classification?: Scope
  rules?: string[]
  rulesMode?: ListMode
}

// One detection definition as the detector-settings page needs it,
// projected from GET /api/definitions' own envelope (see Definition
// below). name is the definition's id -- the same string the old
// /api/detectors endpoint keyed on, so a deployment's saved scope and
// the page's hand-written copy both still line up -- while label and
// description carry the server's own operator-facing text, which is the
// only copy that exists for a definition this page has no entry for.
export interface DetectorSettings {
  name: string
  label: string
  description?: string
  enabled: boolean
  scope: DetectorScope
  // Carried through from Definition.learning (#639) -- see that field's
  // doc comment.
  learning?: LearningState
  // Carried through from Definition.params/paramSchema (#677's
  // port-scan window row, the detector's own numeric tuning -- distinct
  // from scope above, which restricts what the detector *watches*
  // rather than the threshold it fires at).
  params?: Record<string, unknown>
  paramSchema?: DefinitionParamSchema[]
  // Carried through from Definition.provenance.origin (#787). The
  // editing panel needs it because two of its actions are only offered
  // where the server can perform them: a shipped definition's name
  // belongs to the binary that ships the logic and cannot be renamed,
  // and reset only means something for one that has stock params to go
  // back to.
  origin?: DefinitionOrigin
  // Whether any param currently differs from what the definition shipped
  // with -- Definition.distance flattened to the one bit the bench shows
  // (#787), so a row can say it has been tuned without the panel open.
  overridden?: boolean
  // Carried through from Definition.detection (#829). The bench's
  // conditions editor renders it, and its presence is also what tells a
  // row apart from a shipped detector whose structure is Go.
  detection?: DefinitionDetection
  // Carried through from Definition.family (#829) -- what the family
  // picker shows as chosen, and the ink the whole drawer wears.
  family?: string
  // Carried through from Definition.structure (#829): a shipped
  // declarative detector's own conditions, read off its builder. Present
  // only on a shipped row, and its presence is what tells the bench which
  // of the two clones a shipped row offers -- a server-side copy that
  // arrives carrying the conditions, or a draft that carries the scope
  // and the numbers and asks for the conditions to be written.
  structure?: DefinitionDetection
}

// Mirrors internal/api's definitionView (issue #407) -- one definition
// as the definitions API serves it: the whole engine envelope, plus the
// four things a caller cannot derive from it (whether this binary can
// evaluate it, how far its params are from the shipped defaults, whether
// it can answer a replay question, and -- for an expectation -- whether
// anything can actually feed it).
type DefinitionIntent = 'detection' | 'expectation'
type DefinitionKind = 'declarative' | 'programmatic'
type DefinitionOrigin = 'shipped' | 'custom'

// One param's declared type/bounds/description, so a tuning control is
// rendered from the server's declaration rather than from a second copy
// of every definition's knobs written in TypeScript -- the duplication
// the evaluation-engine ADR exists to remove, which re-listing them here
// would simply move up a layer.
export interface DefinitionParamSchema {
  name: string
  type: 'int' | 'duration' | 'float' | 'portList' | 'hostList' | 'stringList' | 'enum' | 'bool'
  description: string
  unit?: string
  required?: boolean
  min?: number
  max?: number
  enumValues?: string[]
}

interface DefinitionProvenance {
  origin: DefinitionOrigin
  shippedParams?: Record<string, unknown>
}

// A definition either produces a replay receipt or declares why it never
// can; known is false only when the server could not build it at all.
// Kept as three fields rather than collapsed into one, because "cannot
// build" and "can never answer" are different facts and showing the
// second for the first would state a property nobody established.
interface DefinitionReplayability {
  known: boolean
  capable: boolean
  reason?: string
}

// What one replay covered (internal/api's windowView, engine.Window).
// Mandatory on a receipt and never omitted: a count without the window it
// was counted over is the overclaim #403's contract exists to rule out.
// duration is a Go duration string ("4h12m0s") -- read it with
// parseGoDurationSeconds, the same way a duration param is read.
interface ReplayWindow {
  start: string
  end: string
  duration: string
  eventCount: number
}

// One emission a replay would have produced (internal/api's sampleView),
// bounded server-side -- see ReplayReceipt.sampleTruncated.
interface ReplaySample {
  at: string
  target: string
  detail: string
  ports?: number[]
  hosts?: string[]
  labels?: string[]
  provisional: boolean
}

// The answer when the corpus was long enough to answer honestly
// (internal/api's receiptView, engine.Receipt).
//
// The two truncation flags are separate facts and not interchangeable:
// corpusTruncated means the corpus read was cut short, so emissionCount
// is a floor rather than a total; sampleTruncated means only that the
// listed sample is bounded, with emissionCount still exact.
export interface ReplayReceipt {
  window: ReplayWindow
  emissionCount: number
  sample: ReplaySample[]
  sampleTruncated: boolean
  corpusTruncated: boolean
  anyProvisional: boolean
}

// The answer when it could not be answered honestly (internal/api's
// declineView, engine.Decline): the corpus held less traffic than the
// definition's window needs. corpusSpan and definitionWindow are Go
// duration strings, like ReplayWindow.duration.
interface ReplayDecline {
  reason: string
  corpusSpan: string
  definitionWindow: string
}

// Exactly one of receipt or decline is set, mirroring engine.Result's own
// structural either/or -- a caller has to handle the decline rather than
// reading a short corpus as a receipt with a suspiciously small count.
export interface ReplayResult {
  receipt?: ReplayReceipt
  decline?: ReplayDecline
  // The same replay run again with the definition's live params -- the
  // number the candidate above is being compared against, "currently: 41"
  // beside "would have fired 3 times" (#786). Receipt-or-decline exactly
  // like the outer result, because it is the same kind of answer; it
  // never carries a `current` of its own.
  //
  // Present only where the request carried a candidate. With an empty
  // candidate the receipt above already *is* the current number, so the
  // server omits this rather than repeating it.
  current?: ReplayResult
}

export interface Definition {
  id: string
  name: string
  description?: string
  intent: DefinitionIntent
  kind: DefinitionKind
  enabled: boolean
  scope?: DetectorScope
  params?: Record<string, unknown>
  paramSchema?: DefinitionParamSchema[]
  provenance: DefinitionProvenance
  available: boolean
  // Present only where a param differs from what the definition shipped
  // with -- an empty object and an absent key both mean "stock".
  distance?: Record<string, { shipped?: unknown; current?: unknown }>
  replay: DefinitionReplayability
  // Set only for an expectation definition; see WatchlistCoverage.
  coverage?: WatchlistCoverage
  // The operator-facing entry an expectation converts back to. Absent
  // for a detection definition.
  expectation?: WatchlistEntry
  // The structure an operator-authored detector carries: its match
  // conditions and the aggregation around them (#502). Absent for a
  // shipped definition, whose structure is Go in the binary, and for an
  // expectation, whose structure is fixed. Threshold and window are not
  // here -- they are ordinary params, tuned through the same editor as
  // every other definition's.
  detection?: DefinitionDetection
  // The flag family an operator filed a custom detector under (#829) --
  // the ink its flags wear on the docket, the fall and the map. Absent
  // for a shipped definition, whose family the palette already holds by
  // definition id, and for a custom one nobody has filed yet.
  family?: string
  // A shipped declarative detector's own match structure, read back off
  // the builder that assembled it (#829). Read-only: writing it back
  // changes nothing. Absent for a custom detection, which carries
  // `detection` instead, and for a shipped detector whose logic is Go
  // with no conditions in it to report.
  structure?: DefinitionDetection
  // What this definition costs the ingest path. Set only where an
  // operator chose the conditions that decide it.
  dispatch?: DefinitionDispatch
  // Baseline warm-up state (#639) -- absent entirely for a definition
  // with no warm-up concept (LearningReporter not implemented). See
  // LearningState's own doc comment for what each field means and
  // EngineRoomWatchers.svelte for the five states this renders as.
  learning?: LearningState
}

// Mirrors internal/api's baselineFloorView JSON shape (#639) -- the
// minimum history a baseline-backed definition needs before a key can be
// trusted. Each field carries `omitempty` server-side: a dimension the
// floor does not bind (BaselineFloor's own Go doc comment) is omitted
// entirely rather than sent as a meaningless 0, so absent and 0 both
// mean "no floor on this dimension" and must be treated identically.
// MinDuration renders as days, MinSamples as samples, both together
// where both bind (off_hours).
export interface LearningFloor {
  minDurationSeconds?: number
  minSamples?: number
}

// Mirrors internal/engine.LearningProgress's JSON shape -- how far the
// single furthest-along not-yet-ready key has gotten.
interface LearningProgress {
  observedForSeconds: number
  samples: number
}

// Mirrors internal/engine.LearningState's JSON shape (#639): one
// definition's baseline warm-up status, aggregated live across every
// key the running engine currently holds -- not a persisted, possibly
// stale, view (see the issue's "ask the live engine" architecture
// decision). floor is always present, including when keys is 0.
// nearest is omitted both when every observed key is ready and when no
// key has been observed at all, so a caller must check keys/ready
// before treating an absent nearest as "everything is ready."
export interface LearningState {
  floor: LearningFloor
  keys: number
  ready: number
  nearest?: LearningProgress
}

// The condition language, unchanged from the one expectations and
// shipped detectors already use -- there is no second one.
export interface DefinitionCondition {
  field: string
  operator: string
  values: string[]
}

export interface DefinitionDetection {
  conditions: DefinitionCondition[]
  key: string
  counting: string
  distinctField?: string
  // The sentence a raised flag shows. Its placeholders are a closed set
  // the server validates when the definition is created.
  detailTemplate: string
}

// alwaysConsulted is true when the definition's conditions give the
// engine's dispatch index nothing to narrow on, so it is evaluated
// against every event rather than only the ones that could match. Such a
// detector is accepted rather than refused -- reason says what it costs.
interface DefinitionDispatch {
  alwaysConsulted: boolean
  reason?: string
}

// What GET /api/definitions returns alongside the definitions: whether
// the pushed filter tables every coverage answer was derived from can
// honestly be treated as all of them (#367). When complete is false,
// every definite negative has already been downgraded to 'unknown'
// server-side, and this is the only place a caller can see why.
export interface CoverageEvidence {
  complete: boolean
  missingDevices?: string[]
}

// Mirrors internal/entities.Entity's JSON tags (issue #107). type is
// deliberately a plain string, not a closed union, mirroring the
// backend's own "extensible, not a fixed enum" choice (internal/
// entities.Store never validates Type); 'host'/'rule'/'port' below are
// just the values this UI knows how to label/discover today, not a
// validation allowlist -- an arbitrary string still round-trips fine.
export type EntityType = 'host' | 'rule' | 'port' | 'device' | (string & {})

export interface Entity {
  type: EntityType
  key: string
  label?: string
  tags?: string[]
}

// Mirrors internal/api's nameProvenanceResponse (issue #413): where the
// name currently shown for one row token comes from, and whether saving
// a label for it here would change anything.
//
// `editable` is the field the inline editor is built around. The owner
// ruled on 2026-08-22 that RouterOS keeps winning (#186 step 4c), so a
// label saved for a host the router already names is stored and then
// never displayed. POST /api/entities cannot tell the caller that -- the
// write really did succeed -- so the editor asks this first and renders
// an explanation instead of an input when the answer is false. `source`
// says which pushed table holds the winning name and `router` says on
// which device, because "change it on the router" is not actionable
// without both.
type NameSource =
  | 'none'
  | 'entity'
  | 'config'
  // config-device is a device display name declared in config.yaml's
  // devices block (#600). Its own value rather than 'config' because
  // the editability answer is the opposite one: a config.yaml alias for
  // a host or rule is a fallback a label out-ranks, a declared device
  // name wins and the editor refuses the edit.
  | 'config-device'
  | 'router-dns-static'
  | 'router-dhcp-lease'
  | 'router-wireguard-peer'
  | 'router'

export interface NameProvenance {
  type: EntityType
  key: string
  device?: string
  // name is what is displayed today, '' when nothing names the key.
  name: string
  source: NameSource
  // label is the operator's own saved label for this key, reported even
  // when a router-pushed name out-ranks it -- so the editor can say
  // "your label is not what is shown" rather than presenting an empty
  // field over the top of one that exists.
  label: string
  editable: boolean
  router?: string
}

// Mirrors internal/audit.Entry's JSON tags (issue #112) -- one recorded
// admin-privileged mutation (user created, entity upserted/deleted, API
// token created/revoked, detector setting changed, flag exclusion
// removed). action is deliberately a plain string, not a closed union,
// same "extensible, not gatekept client-side" reasoning EntityType above
// already follows for the backend's own internal/audit.Entry.Action.
export interface AuditEntry {
  id: number
  timestamp: string
  actor: string
  action: string
  target: string
  detail?: string
}

// Mirrors internal/audit.Result's JSON tags -- the response to
// GET /api/audit, same HasMore-signals-truncation shape as EventsResult.
export interface AuditResult {
  entries: AuditEntry[]
  hasMore: boolean
}

// Mirrors internal/rules.Usage's JSON tags (issue #103) -- one rule
// label's lifetime firing record, served by GET /api/rules. Used by the
// Entities panel (issue #109) as the "discovered but unnamed rules"
// source: every rule label mikroview has ever seen fire, independent of
// whether it currently has an entity/label.
export interface RuleUsage {
  rule: string
  firstSeen: string
  lastSeen: string
  count: number
}

// Mirrors internal/flags.NATInfo's JSON tags.
interface NATInfo {
  ip?: string
  port?: number
  raw?: string
}

// Mirrors internal/flags.HostPort's JSON tags -- one (destination host,
// destination port) combination actually observed together on a single
// event (issue #654). Never build this by crossing Evidence.hosts against
// Evidence.ports: those are independent sets, and pairing every host with
// every port implies combinations that were never seen (see #654 -- the
// motivating case is a future watchlist draft that would otherwise offer
// to permit connections the device never made).
export interface HostPort {
  host: string
  port: number
}

// Mirrors internal/flags.Evidence's JSON tags -- structured supporting
// detail beyond a flag's free-text `detail` string. Which fields a given
// flag actually has depends on its type; see internal/detect.Scope's
// doc comment (or docs/configuration.md) for exactly which.
interface Evidence {
  ports?: number[]
  hosts?: string[]
  nat?: NATInfo
  // pairs/pairsTotal/pairsTotalIsFloor (#654): critical_port, and since
  // #641 outbound_anomaly and internal_recon, whose pairs are what an
  // expected verdict permits and what a "watch for this" draft is built
  // from. pairs is capped the same way ports/hosts are (see
  // internal/engine's maxEvidencePairs); pairsTotal is the distinct-pair
  // count before that display cap, present only when the cap actually
  // truncated the list -- absent (undefined) means pairs is already the
  // complete set. A consumer must check pairsTotal, not just
  // pairs.length, before treating the list as complete (issue #654's
  // "never silently truncate" requirement).
  //
  // pairsTotal is itself bounded (internal/engine's
  // maxEvidencePairsTracked, a resource-safety cap independent of the
  // display cap -- see that constant's own doc comment for why an
  // exact count isn't worth an unbounded map): past that second
  // ceiling, pairsTotal stops growing and pairsTotalIsFloor is true,
  // meaning pairsTotal is a lower bound ("at least this many"), not the
  // real count. A consumer must render that case as "50 of 200+", never
  // a flat "50 of 200" -- see pairsTruncated/pairsTruncationLabel in
  // lib/evidencePairs.ts.
  pairs?: HostPort[]
  pairsTotal?: number
  pairsTotalIsFloor?: boolean
  // srcMac (#654): currently only port_scan and repeated_drops, and only
  // when the triggering event's source was a local device -- absent for
  // every other detector and for an external source. Lets a consumer
  // identify the device by MAC (stable across a DHCP lease change)
  // instead of by IP.
  srcMac?: string
}

// Mirrors internal/flags.Exclusion's JSON tags -- one recorded
// expectation for a (Type, Target) pair (#640; read by
// ExpectationsLedger.svelte). id is the same flagID(Type, Target) key a
// Flag's own id already uses.
export interface Exclusion {
  id: string
  type: FlagType
  target: string
  // #640 turned an exclusion into a sized expectation, and these three
  // are what the ledger (ExpectationsLedger.svelte) reads. All optional
  // because the Go side omits them when empty and because an entry
  // recorded before #640 genuinely has none.
  //
  // size is the measure recorded when the expectation was made -- the
  // firing the operator judged normal. Absent (not zero) means the
  // detector declares no size, which is the older, blunter "ignore this
  // host on this detector": the row reads "any size" rather than "up
  // to 0", which is the opposite meaning.
  size?: number
  // How many firings this expectation has suppressed -- the ledger's
  // evidence that it is earning its place.
  absorbed?: number
  // When the expectation was first recorded, RFC 3339.
  since?: string
}

// An operator's judgement of a flag (#640), set via
// POST /api/flags/{id}/verdict. Every flag ends as one of these four --
// there is no way to dismiss one without a judgement:
//
//   - 'expected': normal for this host, at this size. Clears, and
//     records an expectation that absorbs further firings within 1.5x
//     the size this one had.
//   - 'checked': looked at, fine this time. Clears, suppresses nothing,
//     and is remembered so a re-fire can say when it was checked.
//   - 'investigate': of concern, being looked at. The one verdict that
//     leaves the flag open; the row then offers expected or resolved.
//   - 'resolved': dealt with, normally by a firewall change. Clears, and
//     deliberately does not suppress -- if it comes back, the fix was
//     not what was intended.
export type Verdict = 'expected' | 'checked' | 'investigate' | 'resolved'

export interface Flag {
  id: string
  type: FlagType
  target: string
  detail: string
  count: number
  firstSeen: string
  lastSeen: string
  cleared: boolean
  clearedAt?: string
  // 0-100, present only for detectors that make a statistical judgment
  // call rather than a deterministic threshold crossing (currently just
  // activity_spike's per-host baseline) -- absent means "not scored," not
  // "zero confidence."
  confidence?: number
  // A reputation snapshot captured *at raise time* (not fetched live) --
  // only present for single-IP detectors with a reputation key
  // configured. Reuses ReputationResult rather than a separate type.
  reputation?: ReputationResult
  // The target's ISO 3166-1 alpha-2 country code, from the same GeoIP
  // lookup already applied to the underlying event -- absent for an
  // internal target or when GeoIP isn't configured.
  country?: string
  // Structured supporting evidence -- see Evidence's own doc comment.
  // Absent/empty for detectors with nothing beyond `detail` to show.
  evidence?: Evidence
  // Mirrors internal/flags.Flag.Provisional (#642): true for a flag
  // raised while its judgement's baseline had not yet cleared its
  // history floor -- a z-score existed but was not yet trusted. Absent
  // (omitempty on the wire) is the common case and means settled, same
  // "absence is the default" convention verdict/confidence above
  // already follow. Fixed at episode start, same as firstSeen -- it does
  // not flip to false in place if the same episode's baseline later
  // clears its floor (see internal/flags.Store.add's own doc comment).
  provisional?: boolean
  // Verdict/verdictBy/verdictAt (#638, #640): all three present together
  // or all absent -- absent means never judged, not "judged with no
  // opinion." verdictBy is the account that judged it; verdictAt is
  // RFC3339.
  verdict?: Verdict
  verdictBy?: string
  verdictAt?: string
  // priorVerdict/priorVerdictAt (#640): the checked or resolved
  // judgement this pair carried the last time it was cleared, kept
  // across the re-fire that resets `verdict`. Present only on a flag
  // that has come back after one of those two verdicts -- which is
  // exactly when the card says "you checked this on 2 Sept and found it
  // fine" or "resolved on 2 Sept -- it's back".
  priorVerdict?: Verdict
  priorVerdictAt?: string
  // note/priorNote (#1232): the operator's own reason for the verdict,
  // written in the drawer before the verdict was clicked, and the one
  // the remembered priorVerdict carried. Both always optional -- absent
  // is the ordinary case, and a verdict never requires one. The note
  // belongs to the verdict: it is discarded when the verdict is undone,
  // and carried to priorNote on a revival exactly as verdict is carried
  // to priorVerdict.
  note?: string
  priorNote?: string
  // size/expectedSize (#640): this firing's own size (the measure the
  // detector compares against its threshold -- distinct ports for
  // port_scan, and so on), and the size an expectation for this pair had
  // recorded when this firing broke past it. expectedSize is present
  // only on a firing an expectation refused to absorb, so its presence
  // is exactly the "expected up to 30, saw 120" case. Both absent for a
  // detector that declares no size.
  size?: number
  expectedSize?: number
}

// Mirrors internal/flags.FlagTimeBucket's JSON tags -- same shape
// convention as TimeBucket above, but counting newly-raised flag
// episodes by Type instead of raw events by Action. byType omits types
// with a zero count for a given minute.
export interface FlagTimeBucket {
  time: string
  byType: Partial<Record<FlagType, number>>
}

// Mirrors internal/matchlog.Identity's JSON tags (#243) -- a device's
// resolved identity, MAC-preferred with an IP fallback. At least one
// field is populated wherever this appears as evidence (a matched
// event's own identity); either or both may be empty when it appears as
// an entry's *scope* instead (unscoped means "any source").
export interface WatchlistIdentity {
  mac?: string
  ip?: string
}

// Mirrors internal/watchlist.PermittedDest's JSON tags.
export interface WatchlistPermittedDest {
  destIp: string
  port: number
}

// Mirrors internal/watchlist.ObservedDest's JSON tags -- one candidate
// destination/port pair seen while an inverted entry was Observing, not
// yet promoted or dismissed.
interface WatchlistObservedDest {
  destIp: string
  port: number
  firstSeen: string
  lastSeen: string
  count: number
}

// Mirrors internal/watchlist.Window's JSON tags (#680): when an entry is
// expected to see traffic.
//
// start/end are "HH:MM" clock times, and both carry `omitzero`
// server-side -- 00:00 is the zero value, so a midnight-to-six window
// arrives as `{end: "06:00"}` with no start at all. A missing one means
// 00:00; never read absence as "no window".
//
// end <= start means the window runs into the following date, which is
// the normal case rather than the edge: 22:00-06:00 is one night across
// two dates. days is empty for "every day", 0 = Sunday, and filters on
// the date the window *opened*. zone is an IANA name, empty meaning UTC,
// and is the only local-time concept anywhere in mikroview -- every other
// timestamp in this file is UTC.
export interface WatchWindow {
  start?: string
  end?: string
  days?: number[]
  zone?: string
}

// Mirrors internal/watchlist.NightState. Three states, and the third is
// the point: "not observed" is a night mikroview was down for, or one
// where no rule was logging the pathway. It must never be rendered as
// "empty" -- that would present an absence of ours as a fact about the
// network.
type WatchNightState = 'kept' | 'empty' | 'not observed'

// Mirrors internal/watchlist.Night's JSON tags -- one occurrence of the
// window and what happened in it. first/count carry `omitzero`/`omitempty`
// server-side and are only meaningful on a kept night.
export interface WatchNight {
  opened: string
  state: WatchNightState
  first?: string
  count?: number
}

// Mirrors internal/watchlist.Ring's JSON tags -- the recorded break in a
// run of kept nights, written at the moment it broke. Absent entirely
// when the ring is intact. `since` is the close of the first empty window
// in the current run. The coverage-derived break (no rule logs this
// pathway) is a different kind of broken and is not this: it comes from
// live router state and arrives on the definition's own `coverage`.
interface WatchRing {
  broken?: boolean
  since?: string
  reason?: string
}

// Mirrors internal/watchlist.AddressListRef's JSON tags -- the router
// address list an entry is scoped to, set when it was created by
// accepting an address-list suggestion (internal/api/suggest.go's
// KindAddressList branch, #1077). Full-replace on PUT, like source/
// destIp/ports/boundary below, not a leave-alone pointer like window --
// see internal/api's expectationRequest.SourceList doc comment. A caller
// that edits any other field must resend this unchanged or the entry
// loses its list scope (#1077).
export interface WatchlistAddressListRef {
  device?: string
  list?: string
}

// Mirrors internal/watchlist.Boundary's JSON tags (#806) -- the boundary
// a watcher is scoped to, keyed exactly as fall.svelte.ts's own
// boundaryKeyOf(chain, inInterface, outInterface). Absent (the server's
// `omitzero` zero value: every field empty) means unscoped -- matching
// isn't restricted to one band, coverage stays estate-wide, and the fall
// makes no per-band claim about this entry's ring.
export interface WatchlistBoundary {
  chain?: string
  inInterface?: string
  outInterface?: string
}

// Mirrors internal/watchlist.Entry's JSON tags (#243) -- see that type's
// own doc comment for the full non-inverted/inverted matching rules.
// ports/invert/includeStructuralNoise/observing/permitted/observed all
// carry `omitempty` server-side, so any of them may be entirely absent
// from a response rather than present with a zero value (empty
// array/false) -- code reading these must treat absence and "present
// but empty/false" identically, never assume a key exists.
export interface WatchlistEntry {
  id: string
  name?: string
  // Read back from the owning definition's own `enabled`, same as name
  // above -- it is an envelope property, not part of the entry itself,
  // but the only one the broken-ring predicate (#546) needs, so it rides
  // along here rather than in a second id-keyed map. Only enabled
  // expectations count toward "broken": an operator who switched a watch
  // off is not promising mikroview can see it.
  enabled: boolean
  source?: WatchlistIdentity
  // The router address list this entry is scoped to, if any -- see
  // WatchlistAddressListRef's own doc comment (#1077). omitzero
  // server-side, so absent means unscoped, same as an all-empty value.
  sourceList?: WatchlistAddressListRef
  destIp?: string
  ports?: number[]
  invert?: boolean
  // Only meaningful when invert is true. omitempty server-side, so a
  // false value is absent entirely, not present-and-false -- treat
  // absence and false identically (see the doc comment above).
  observing?: boolean
  includeStructuralNoise?: boolean
  permitted?: WatchlistPermittedDest[]
  observed?: WatchlistObservedDest[]
  // The watch window and its nightly memory (#680). All three carry
  // `omitzero`/`omitempty` server-side: an entry with no window has none
  // of them, which is what a row renders as "always".
  window?: WatchWindow
  nights?: WatchNight[]
  ring?: WatchRing
  // #806: the boundary this entry is scoped to, if any -- see
  // WatchlistBoundary's own doc comment.
  boundary?: WatchlistBoundary
  createdAt: string
}

// Mirrors internal/matchlog.Tuple's JSON tags -- what a match was
// actually recorded under: the matching event's own resolved identity
// (never the entry's, possibly-unscoped, Source), the destination it
// reached, and the port.
interface WatchlistMatchTuple {
  source: WatchlistIdentity
  destIp: string
  port: number
}

// Mirrors internal/matchlog.Record's JSON tags -- one watchlist match,
// evidence-first. event is the full matched FirewallEvent, exactly what
// the live view would have shown, not a summary. count > 1 means every
// occurrence after the first collapsed into this same record rather than
// being stored individually (see internal/matchlog's own doc comment on
// why -- the rate cap that stops a noisy entry from recreating the
// haystack this feature exists to avoid).
export interface WatchlistMatch {
  id: string
  entryId: string
  tuple: WatchlistMatchTuple
  event: FirewallEvent
  firstSeen: string
  lastSeen: string
  count: number
}

// Mirrors internal/suggest.Kind (#243 slice 5) -- what a candidate
// becomes if accepted. addressList is defined server-side but never
// actually generated yet (see that Kind's own Go doc comment), so it
// should never appear here in practice.
type SuggestionKind = 'device' | 'port' | 'addressList'

// Mirrors internal/suggest.Status -- see internal/suggest's package doc
// comment for what each value means and how it's reached. 'off' is the
// default for every newly generated candidate and the default review
// view.
export type SuggestionStatus = 'off' | 'on' | 'hide'

// Mirrors internal/suggest.Candidate's JSON tags. id routinely contains
// a raw NUL byte (the generator's internal join separator) -- always
// build API paths with encodeURIComponent(id), never string-concatenate
// it directly, or the request never reaches the server at all.
export interface Suggestion {
  id: string
  kind: SuggestionKind
  status: SuggestionStatus
  // Set once an accepted (status: 'on') candidate's generating
  // justification stops appearing in a later background sync -- the
  // rule or device it was suggested from changed or was removed. Never
  // auto-cleared except by that justification holding again; needs a
  // clear, hard-to-miss visual treatment, not a subtle one (#243 slice
  // 5 design: "a bright, hard-to-miss highlight").
  stale?: boolean
  name: string
  justification: string
  routerDevice: string
  source?: WatchlistIdentity
  ports?: number[]
  addressList?: string
  // Set once status is 'on': the real watchlist entry this became.
  entryId?: string
  firstSeen: string
  updatedAt: string
}

// Mirrors internal/store's Scope.
export type Scope = '' | 'internal' | 'external'

// #438 replaced the single "ip" box (matched src OR dst, either raw) with
// side-scoped srcQuery/dstQuery -- see lib/addressMatch.ts for what each
// accepts (label, IP or CIDR) and lib/state.svelte.ts's swapSourceDestination
// for how the two sides (plus their scope and country) swap together.
// srcCountry/dstCountry are the owner-ratified country section of that
// issue -- see lib/countryMatch.ts. Per the project's dev-stage norm
// (docs/development.md, "Removals are wholesale"), the retired `ip` field is not
// migrated: a saved preset or bookmarked URL that still carries it simply
// stops applying that half of its filter.
export interface Filters {
  device: string
  action: Action | ''
  protocol: string
  chain: string
  interface: string
  srcQuery: string
  dstQuery: string
  port: string
  srcScope: Scope
  dstScope: Scope
  srcCountry: string
  dstCountry: string
  rule: string
  ruleRegex: boolean
}

export function emptyFilters(): Filters {
  return {
    device: '',
    action: '',
    protocol: '',
    chain: '',
    interface: '',
    srcQuery: '',
    dstQuery: '',
    port: '',
    srcScope: '',
    dstScope: '',
    srcCountry: '',
    dstCountry: '',
    rule: '',
    ruleRegex: false,
  }
}

// Accepts only the two recognized scope values -- anything else
// (including missing/malformed) falls back to '' (any), mirroring
// internal/api's parseScope.
function parseScope(v: string | null): Scope {
  return v === 'internal' || v === 'external' ? v : ''
}

// Reconstructs a Filters object from a URL's query string, using the same
// param names lib/api.ts's buildQuery writes -- what makes a filtered view
// shareable/bookmarkable as a plain link. Unknown params are ignored.
export function filtersFromSearchParams(params: URLSearchParams): Filters {
  return {
    device: params.get('device') ?? '',
    action: (params.get('action') as Action | null) ?? '',
    protocol: params.get('protocol') ?? '',
    chain: params.get('chain') ?? '',
    interface: params.get('interface') ?? '',
    srcQuery: params.get('srcQuery') ?? '',
    dstQuery: params.get('dstQuery') ?? '',
    port: params.get('port') ?? '',
    srcScope: parseScope(params.get('srcScope')),
    dstScope: parseScope(params.get('dstScope')),
    srcCountry: params.get('srcCountry') ?? '',
    dstCountry: params.get('dstCountry') ?? '',
    rule: params.get('rule') ?? '',
    ruleRegex: params.get('ruleRegex') === 'true',
  }
}

// Mirrors internal/watchlist.CoverageState (#274 item 1): whether
// anything a router has pushed could actually feed a watchlist entry.
//
// 'unknown' is the default and by far the most common -- the router push
// is optional, so most deployments have nothing to answer from. The UI
// says nothing at all in that state; only the two definite negatives are
// worth an operator's attention, and a false one of those is worse than
// silence.
export type WatchlistCoverage = 'unknown' | 'covered' | 'no-logging' | 'out-of-scope'

// Mirrors internal/api's PersistenceInfo (#677's settings persistence
// row) -- which backend this deployment's persisted stores (flags,
// definitions, watchlist entries, entities, tokens/accounts) actually
// use right now.
//
// 'memory' is #853's third state: on the JSON path with no
// history.keyFile configured, flags, definitions, watchlist entries and
// entities don't persist at all -- there is no unencrypted mode to fall
// back to -- so calling it 'file' would overclaim what is actually
// happening. Accounts and tokens are the exception (#853 rule 6): they
// hold only one-way hashes, so they keep persisting to a plain file
// regardless of 'backend' here.
export interface PersistenceInfo {
  backend: 'file' | 'postgres' | 'memory'
  // The directory the JSON documents live under -- present only for
  // 'file'. Absent for 'postgres' (no filesystem path to report) and for
  // 'memory' (nothing but accounts and tokens is actually written there).
  dir?: string
}

// VaultLock (#1115, #956) is the optional admin passphrase's state --
// every control that touches it returns one, and the frontend always
// replaces what it shows from the object a call returned rather than
// inferring the new state from which call was made. Mirrors internal/
// api's vaultLockStatusResponse.
export interface VaultLock {
  passphraseSet: boolean
  // locked is the vault's own state: no private key held anywhere.
  locked: boolean
  // unlockedForYou is the narrower, session-scoped question: another of
  // the admin's own sign-ins can hold the unlock while this is false.
  unlockedForYou: boolean
  // minPassphraseLength lets the set/change form refuse early, before
  // the server has to say no to something it could have said first.
  minPassphraseLength: number
  // maxCommentLength is backupvault.MaxCommentRunes, served so the keep
  // form refuses an over-long comment early without carrying its own
  // copy of the number (#1510). Counted in characters (runes). The
  // server always sends it; optional so a lock object built without it
  // still type-checks, and the form then leaves the refusal to the
  // server.
  maxCommentLength?: number
  idleTimeoutSeconds: number
}

// GET /api/router-backups (#394, round 44's "router backups" group).
// Mirrors internal/api's routerBackupsResponse.
export interface RouterBackupsResponse {
  // False when the retention key is not open and usable -- #394's "no
  // key, no backups": the drop box refuses every login and routers is
  // always empty. False covers two different situations -- see
  // keyUnreadable, which says which one.
  enabled: boolean
  // keyUnreadable (#1264 finding 5): true when history.keyFile names a
  // file that exists but could not be read (unreadable, truncated,
  // wrong), as opposed to enabled being false because no key was
  // configured at all. Never render the two the same way -- telling an
  // operator with a broken key to mint a new one strands every backup
  // already encrypted under the old one, since minting overwrites the
  // file rather than repairing it.
  keyUnreadable: boolean
  routers: RouterBackupRouter[]
  totalGenerations: number
  totalRouters: number
  totalBytes: number
  // The SFTP drop box's own listening port ("arrive by"), a live read
  // (#1361): absent while the drop box is closed, present the moment an
  // admin opens it from Settings, with no reload needed.
  port?: string
  // The "deliver by" row (#1494): how the wizard's script delivers.
  transport: BackupTransport
  lock: VaultLock
  // True while the vault's own filesystem is nearly full (#1125): every
  // arrival now replaces the oldest generation instead of adding one.
  // Nothing is refused while it is true -- releasing a kept backup is
  // the one thing an admin can do here to free space (#1126).
  lowSpace?: boolean
}

// RouterBackupSwitchState is PUT /api/settings/router-backups' answer
// (#1361): the drop box's on/off control. Read back from the server's
// own state rather than from which call was made -- the same rule every
// other settings write in this file follows.
export interface RouterBackupSwitchState {
  open: boolean
  /** The port it is listening on, "" while closed. */
  port?: string
}

// One router's block (round 44's per-router strip). IntervalSeconds/
// LastArrival/Missed together carry the owner's 2026-09-05 decision:
// the interval is learned from arrivals, not the scheduler line the
// wizard printed, and a router with one push has neither.
export interface RouterBackupRouter {
  device: string
  generations: RouterBackupGeneration[] // oldest first
  // The kept pool (#1126), oldest first as well: generations an admin
  // marked with a comment saying why. They are not in generations, do
  // not count towards the ten, and only a release takes one out.
  protected?: RouterBackupGeneration[]
  intervalKnown: boolean
  intervalSeconds?: number
  lastArrival?: string
  missed: number
}

// One kept generation -- the shape round 44's strip and newest-pair
// line are drawn from. The size/arrival fields are absent for whichever
// half of the pair has not arrived yet, so "not here" reads differently
// from "zero bytes".
export interface RouterBackupGeneration {
  id: string
  backupArrivedAt?: string
  rscArrivedAt?: string
  backupBytes?: number
  rscBytes?: number
  // The .backup's header label ("plain" or "encrypted"), absent until
  // that half of this generation has arrived.
  header?: string
  // Carried only by an entry in a router's `protected` array (#1126):
  // why this one is kept, when that was said and by whom.
  comment?: string
  protectedAt?: string
  protectedBy?: string
}

// GET /api/router-backups/{device}/{generation}/text (#895): one
// generation's stored export, as mikroview kept it -- redacted at the
// point it arrived, so there is nothing here to hide at display time.
// `redacted` is the server saying its ingest pass had to take something
// out, so the screen can say so without reading the marker comment out
// of the text itself.
export interface RouterBackupText {
  device: string
  generation: string
  text: string
  lines: number
  redacted: boolean
}

// One line two stored exports do not share. `op` is '+' for a line the
// newer export has and the older did not, '-' the other way round; a
// line they share is not in the list at all. `line` is counted in
// whichever side owns it.
export interface RouterBackupDiffLine {
  op: '+' | '-'
  line: number
  text: string
}

// GET /api/router-backups/{device}/diff?from=&to= (#895): what changed
// between two of a router's stored exports, ignoring the date header
// RouterOS stamps on every one of them. `same` is the empty case said
// plainly, so the screen never has to read "no lines" as "nothing
// changed" on its own.
export interface RouterBackupDiff {
  device: string
  from: string
  to: string
  lines: RouterBackupDiffLine[]
  same: boolean
}

// GET /api/droplist (#1225, #461): the router-pulled block list, third
// of Settings' admin-only "what mikroview holds" groups alongside keys
// and router backups. Mirrors internal/api's droplistResponse.
export interface DroplistEntry {
  cidr: string
  addedBy: string
  addedAt: string
  reason: string
  // Set when the entry came from a flag's "block…" action -- the row's
  // "from flag" link opens that flag. Absent for an entry typed in by
  // hand.
  flagID?: string
}

// One router's own account of what it is holding, from the last
// address-list snapshot it pushed -- held/total let a mismatch (the
// router dropped some, or has more than mikroview knows about) read at
// a glance rather than as a bare count.
interface DroplistRouterHold {
  device: string
  held: number
  total: number
  confirmedAt: string
}

// The pull key's state -- present says whether the router can fetch the
// list at all; the rest is provenance for the key row, all absent until
// one is minted.
interface DroplistKeyInfo {
  present: boolean
  createdAt?: string
  createdBy?: string
  lastUsedAt?: string
}

// The setup card's four printed blocks -- never applied by mikroview,
// only ever copied and pasted onto the router by hand. scheduler carries
// the `<DROP-LIST-KEY>` placeholder here; POST /api/droplist/key's own
// response carries the same line with the real key filled in.
interface DroplistSetup {
  scheduler: string
  rule: string
  disableRule: string
  emptyList: string
}

export interface DroplistResponse {
  listName: string
  entries: DroplistEntry[]
  key: DroplistKeyInfo
  // Absent or empty when no router has pushed an address-list snapshot
  // yet -- distinct from an empty array meaning "reported and holds
  // nothing".
  routers?: DroplistRouterHold[]
  // False until some router has reported its own address ranges -- new
  // entries can't be checked against them until then.
  ownRangesKnown: boolean
  setup: DroplistSetup
}

// BackupTransport is how the router hands its backup over (#955) --
// the two values internal/setup will store and internal/routeros can
// render a script for.
export type BackupTransport = 'sftp' | 'https'

// Mirrors internal/api's setupStatus (#320). Everything here is an
// observation mikroview made on its own side -- it never connects to a
// router, so "did that step work" is answered by what arrived, not by
// asking the router.
export interface SetupStatus {
  instance: {
    tlsEnabled: boolean
    // tls.hosts as configured. Empty means the generated certificate
    // covers localhost/127.0.0.1 only, which is the most common reason
    // a router's first fetch fails.
    hosts: string[]
    // The list the certificate is actually issued for: hosts, or the
    // generated defaults when hosts is empty (#1507).
    effectiveHosts?: string[]
    // The server's answer to "does the certificate cover the address":
    // case-insensitive, and true when no certificate is in play. The
    // front end reads it and never compares names itself.
    certificateCoversAddress?: boolean
    // The stored address with any port removed; empty when none is set.
    addressHost?: string
    syslogPort: string
    syslogEnabled: boolean
    // The operator's own answer (#1213) to "what address can your
    // router reach mikroview on?" -- empty until they have answered
    // once. Persisted server-side beside the setup ledger's marks, so a
    // restart mid-wizard does not lose it.
    address: string
    // The server's own guesses at that answer: every address it is
    // bound to, on its own HTTPS port. Offered as candidates for the
    // field above, alongside the browser's own host -- never sent on
    // the operator's behalf.
    addressCandidates: string[]
    // How step 6's router script delivers its backup (#955): 'sftp'
    // through the drop box, or 'https' in /file read slices over the
    // ingest channel, for an install reachable only through its reverse
    // proxy. Stored server-side beside the address, because it is a
    // property of the deployment rather than of the browser looking at
    // the wizard. Never empty -- an install that has never chosen reads
    // as 'sftp'.
    backupTransport: BackupTransport
  }
  sources: {
    source: string
    caFetchedAt?: string
    syslogFirstSeenAt?: string
    syslogLastSeenAt?: string
  }[]
  devices: {
    device: string
    configured: boolean
    sourceIp: string
    events: number
    // Events whose action was decoded from a log-prefix. Zero with
    // events above zero means the rules log without the convention.
    decodedActions: number
    pushedKinds?: Record<string, string>
  }[]
  pushKinds: string[]
  // The claim ledger's own marks (#487) -- see SetupMark. Always
  // present, empty when nothing has been skipped or forced past.
  marks: SetupMark[]
  // The server's own witnesses (#1221) -- see SetupWitness. Always
  // present, empty for a step never yet seen satisfied.
  witnesses: SetupWitness[]
}

// Mirrors internal/setup.Mark (#487): the operator's own statement about
// a step that produced no evidence. The other half of the claim ledger,
// and served alongside the evidence because the surfaces that need it
// are not only the wizard -- an empty stream explains its own silence
// with the forced-past line that accounts for it.
export interface SetupMark {
  // 1-7, matching the wizard's seven steps.
  step: number
  // 'skipped' is quiet and moves on; 'forced' went past the heavy
  // warning and is recorded loudly. There is no third outcome: a step
  // with evidence needs no mark at all.
  outcome: 'skipped' | 'forced'
  // Resolved server-side from the session, never sent by the client.
  actor: string
  at: string
  // What had not arrived when the decision was made, as the wizard's own
  // observation line worded it.
  note?: string
}

// Mirrors internal/api's setupWitness (#1221): a step mikroview itself
// watched turn satisfied, kept as a floor under evidence that lives only
// in memory and so does not survive a restart. Unlike SetupMark, nobody
// decided this -- there is no actor, and no client can ever send one
// (internal/setup.NoteMark keeps refusing the outcome).
export interface SetupWitness {
  step: number
  // The fact observed at the moment this step was first seen satisfied,
  // in the present tense the live receipts elsewhere use -- see
  // witnessReceipt in lib/setupsteps.ts for how that becomes honestly
  // past tense once it is all a restart has left.
  receipt: string
  at: string
}

// --- RouterOS version-aware commands (#436) --------------------------
//
// Mirrors internal/routeros's response to POST /api/setup/commands. The
// commands themselves moved server-side with #436: the wizard used to
// generate RouterOS syntax itself (lib/setupsteps.ts before this issue),
// and now only renders what the server sends, selected by the row that
// covers the router's (derived or picked) version.

// RouterosStanding is how a version compares to the dialect table's
// covered range. 'unknown' is a version the table cannot speak to, and
// never appears for a row, picked or router entry the caller can render
// a name against without evidence.
type RouterosStanding = 'unknown' | 'below-minimum' | 'reviewed' | 'ahead-of-review'

// RouterosRow is one entry of the dialect table -- a version range this
// dialect's commands are the same across, how that row was verified, and
// any per-version note (e.g. 7.24.0's find-lookup bug).
interface RouterosRow {
  from: string
  to: string
  dialect: string
  verifiedBy: string
  note: string
}

// RouterosUpgrade is one "from version X onward, this affects Y" warning
// (#1344): a RouterOS change that persists from a release onward,
// whatever dialect row that release falls in. Separate axis from
// RouterosRow -- a row is a version range that renders the same
// commands, an upgrade is a change routers at or past From all carry.
export interface RouterosUpgrade {
  id: string
  from: string
  steps: string[]
  heading: string
  body: string
}

interface RouterosTable {
  minimum: string
  newest: string
  rows: RouterosRow[]
  upgrades: RouterosUpgrade[]
}

// PickedVersion is the operator's version pick echoed back with its
// standing, once the server has matched it against a row -- null when no
// version was sent (routeros.picked in the contract). upgrades is the
// IDs from RouterosUpgrade that apply to this version (#1344).
interface PickedVersion {
  version: string
  standing: RouterosStanding
  dialect: string
  upgrades: string[]
}

// RouterosWarningRouter is one router the response carries a version for
// (only those the server knows a version for at all), what it reports,
// how that compares to the table, and which upgrade warnings (#1344)
// apply to it.
export interface RouterosWarningRouter {
  id: string
  name: string
  routerosVersion: string
  standing: RouterosStanding
  upgrades: string[]
}

// CommandStep is one rendered block: the commands themselves, and any
// note that goes with this exact step (e.g. the 7.24.0 rule-tagging
// caveat) -- distinct from the router-standing warning, which is about
// the router's version generally rather than one step's content.
// blocked carries every reason a step's commands came back blank, as
// machine-readable keys (#1217) -- the server says which precondition
// is missing, the frontend owns the sentence it says about each one.
// Only backup/backupSchedule ever set this today: no-token, no-device,
// backups-off, no-retention-key, retention-key-unreadable (#1264 finding
// 5 -- a configured key that could not be read, distinct from
// no-retention-key's "none configured at all"). Undefined/empty means
// either the block is not blank, or it is blank for a reason not covered
// here (push and schedule's own token-and-kinds gate).
interface CommandStep {
  commands: string
  note: string
  blocked?: string[]
}

export interface SetupCommandsResponse {
  routeros: RouterosTable
  picked: PickedVersion | null
  routers: RouterosWarningRouter[]
  steps: {
    caTrust: CommandStep
    syslog: CommandStep
    ruleTagging: CommandStep
    push: CommandStep
    schedule: CommandStep
    // backup/backupSchedule are step 6's two blocks (#394, round 45),
    // rendered only once a device, a token, the drop box's port and a
    // configured retention key are all present -- see
    // internal/api/setupcommands.go's handleSetupCommands. Blank
    // (commands: '') is how the wizard reads "cannot be printed yet",
    // the same convention every other step's blank block already uses.
    backup: CommandStep
    backupSchedule: CommandStep
    // undo is the ledger's own Undo per row (#1385, "✓ · Where setup
    // stands"): the RouterOS lines that remove what caTrust/syslog/
    // schedule/backup(Schedule) above set up, read from the server's own
    // builders (internal/routeros/commands.go's Undo* functions) rather
    // than hand-written here. Unlike every block above, none of these
    // embed the address or a token, so they render unconditionally --
    // optional only so a test fixture built before #1385 still
    // typechecks; a real response always carries it.
    undo?: {
      caTrust: string
      syslog: string
      schedule: string
      backup: string
    }
  }
}

// SetupCommandsRequest is the POST /api/setup/commands body. Every field
// but address is optional -- kinds/token are omitted before step 4 has
// anything to embed, version is omitted until the operator has picked
// one or a router has reported, and device is omitted until step 4 or
// 6 has a router chosen (it names step 6's backup script is being
// rendered for; the push script needs no such field). address itself
// may be sent empty (#1213: the operator has not answered the wizard's
// header field yet) -- every block that embeds it then comes back
// blank with the "no-address" key on its own commandStep.blocked,
// rather than the request being refused.
export interface SetupCommandsRequest {
  address: string
  syslogPort?: string
  token?: string
  kinds?: string[]
  version?: string
  device?: string
  // enrolToken is the raw enrolment token minted for device (#1281),
  // echoed back so the server can write it into the block's last line.
  // Only a hash of it is stored, so the server cannot look it up; it
  // verifies this value against that hash and renders nothing if it
  // does not match device's current, unexpired token.
  enrolToken?: string
}

// --- Log every rule (#435) --------------------------------------------
//
// Mirrors internal/routeros/export and the two /api/tune-logging
// handlers (the #435 fixed contract). The upload never leaves this
// request/response pair -- nothing here is persisted, mirrored by the
// component that renders it (LogEveryRule.svelte) never writing the
// export text anywhere but its own component state.

// TuneLoggingObserving is how long mikroview has been watching this
// device -- present whether or not that is yet a full day (§2 of the
// contract: "advise, never lock, compute nothing early").
interface TuneLoggingObserving {
  since: string
  hours: number
}

// TuneLoggingRouterInfo is the export header's own version, read the
// same way #436's dialect table reads a device's reported version --
// reused RouterosStanding rather than a second enum for the same
// answer.
interface TuneLoggingRouterInfo {
  version: string
  standing: RouterosStanding
  dialect: string
}

// TuneLoggingRule is one /ip firewall filter `add` line from the
// uploaded export, with RouterOS's own packet/byte counters (#435
// decision 4) matched in from the latest push where the ordinal and
// chain+action agree.
export interface TuneLoggingRule {
  id: number
  chain: string
  action: string
  comment: string
  inInterface: string
  outInterface: string
  inInterfaceList: string
  outInterfaceList: string
  boundary: string
  crossesDark: boolean
  // everyPacket: this rule's connection-state names established or
  // related, so switching logging on writes a line per packet rather
  // than per connection (#1230). The row says so, and the rule starts
  // unticked whatever crossesDark says.
  everyPacket: boolean
  log: boolean
  logPrefix: string
  // prefix: the log-prefix Log every rule leaves this rule with -- its
  // per-rule one from the server, or the operator's own kept; '' for a
  // rule with no code and no prefix (#1529).
  prefix: string
  // renames: the rule still wears its action's class prefix (D|drop|),
  // which a render replaces with prefix; it starts ticked (#1529).
  renames: boolean
  packets: number
  bytes: number
  countersKnown: boolean
  line: number
}

// TuneLoggingRejection is why the parser would not proceed -- key
// material detected, meaning the upload was not `export hide-sensitive`
// (§5 of the contract).
interface TuneLoggingRejection {
  reason: string
}

export interface TuneLoggingAnalyseRequest {
  device: string
  export: string
  darkBoundaries: string[]
}

export interface TuneLoggingAnalyseResponse {
  ready: boolean
  observing: TuneLoggingObserving
  routeros: TuneLoggingRouterInfo
  rules: TuneLoggingRule[]
  rejected: TuneLoggingRejection | null
}

export interface TuneLoggingRenderRequest {
  device: string
  export: string
  selected: number[]
}

export interface TuneLoggingRenderResponse {
  annotated: string
  commands: string
  changed: number
  routeros: TuneLoggingRouterInfo
}

// ---- The device dossier (#410) --------------------------------------
//
// GET /api/hosts/{ip}/dossier, mirroring internal/dossier's Go types
// field for field. Two habits of that package survive into these types
// and matter when reading them: a `known: false` block means mikroview
// has nothing to say, not that the answer is "no"; and `absent` is the
// card's honesty list, naming in plain words everything the dossier
// could not answer.

interface DossierVendor {
  known: boolean
  name?: string
  oui?: string
  registry?: string
  private?: boolean
  subDelegated?: boolean
  reason?: string
}

interface DossierRegistryStatus {
  source?: string
  loaded: boolean
  entries: number
  fetchedAt?: string
  fromCache?: boolean
  stale?: boolean
  note?: string
}

interface DossierSeen {
  known: boolean
  firstSeen?: string
  firstSeenSource?: string
  lastSeen?: string
  events: number
  windowStart?: string
  interfaces?: string[]
  note?: string
}

interface DossierNames {
  known: boolean
  name?: string
  source?: string
  sourceNote?: string
  ownLabel?: string
  note?: string
}

interface DossierMac {
  known: boolean
  address?: string
  source?: string
  locallyAdministered: boolean
  locallyAdministeredNote?: string
  groupNote?: string
  vendor: DossierVendor
  registry: DossierRegistryStatus
  firstSeen?: string
  lastSeen?: string
  note?: string
}

interface DossierAddress {
  assignment: string
  note: string
  device?: string
  hostname?: string
  leaseMac?: string
  arpMac?: string
  consulted?: string[]
}

export interface DossierPeer {
  ip: string
  name?: string
  country?: string
  scope: string
  events: number
  ports?: number[]
  lastSeen: string
}

interface DossierPortUse {
  port: number
  protocol?: string
  name?: string
  direction: string
  events: number
  peers: number
  lastSeen: string
}

interface DossierCadence {
  known: boolean
  spanSeconds?: number
  meanGapSeconds?: number
  medianGapSeconds?: number
  shape?: string
  note?: string
}

interface DossierTraffic {
  known: boolean
  destinations?: DossierPeer[]
  talkers?: DossierPeer[]
  ports?: DossierPortUse[]
  moreDestinations?: number
  moreTalkers?: number
  morePorts?: number
  cadence: DossierCadence
  note?: string
}

interface DossierRuleMatch {
  label: string
  name?: string
  chain?: string
  action?: string
  device?: string
  comment?: string
  commentKnown: boolean
  events: number
  lastSeen: string
}

interface DossierFirewall {
  known: boolean
  rules?: DossierRuleMatch[]
  more?: number
  note?: string
}

interface DossierEvidence {
  signal: string
  detail: string
}

// Confidence is the backend's own word -- 'weak', 'fair' or 'strong'.
// It is rendered as that word and never as a number or a colour: the
// card narrows, it does not score.
interface DossierIdentity {
  suggested: boolean
  profile?: string
  label?: string
  confidence?: string
  because?: string
  evidence?: DossierEvidence[]
  alternatives?: string[]
  note: string
}

// A command for the operator to run. mikroview prints it and never
// runs it -- see internal/dossier.Probe for why that line exists.
interface DossierProbe {
  command?: string
  url?: string
  note: string
}

export interface HostDossier {
  ip: string
  generatedAt: string
  seen: DossierSeen
  names: DossierNames
  mac: DossierMac
  address: DossierAddress
  traffic: DossierTraffic
  firewall: DossierFirewall
  identity: DossierIdentity
  suggestedProbe?: DossierProbe
  absent?: string[]
}

// ---------------------------------------------------------------------
// Decommission watches (#460), as drawn in design round 55.
//
// A segment the router stopped carrying is offered to the operator:
// "watch the dead range for stragglers?", with a receipt replayed over
// the event ring. Say yes and the segment stays on both surfaces as a
// ghost, painted by its watch state, until six quiet hours retire it.
// These types mirror internal/api/decommission.go's JSON exactly.
// ---------------------------------------------------------------------

// Mirrors internal/decommission.State -- the watch's own vocabulary.
// 'draining' is a watch that has seen traffic and is counting its window
// again from the last line; the map paints it with 'broken', because to
// the operator both mean "this range is still talking".
type DecommissionState = 'holding' | 'draining' | 'broken' | 'retired'

// The ghost's ink is its watch state, and the map needs one state the
// watch does not have: 'none' is a segment that has left the router and
// been offered but not yet answered, so nothing is watched and the ghost
// is drawn in the plain dark ink. Round 55: grey before the watch
// starts, watch-purple holding, alarm-red broken.
export type GhostState = 'none' | 'holding' | 'broken'

// Mirrors internal/routerstate.KnownHost -- one address the router had a
// name for at the moment the range went. Frozen at that instant: the
// lease and ARP tables for a retired range drain away over the pushes
// that follow, so a name looked up later would be missing exactly when
// it is wanted. No entry means no name, never a guessed one.
interface DecommissionKnownHost {
  address: string
  name?: string
  source?: string
  seenAt: string
}

// Mirrors internal/api's decommissionReceiptView -- the replay behind
// the offer. Never the count alone: "would have caught 3" means nothing
// without the period it was counted over, which is why the span travels
// with it. Fable's 2026-09-09 ruling: the receipt replays whatever the
// ring holds up to 24 h and says the span it actually covered, and it is
// not tied to the 6 h clean window.
export interface DecommissionReceipt {
  emissionCount: number
  // Who the replay actually caught, most-seen first. "Would have caught
  // 3" is an abstraction until the operator sees which device it means,
  // which is why round 55 draws the addresses inside the sentence. Absent
  // where the replay retained no addresses, and a name is absent where no
  // push ever named that address.
  addresses?: { address: string; name?: string; count: number }[]
  start: string
  end: string
  duration: string
  eventCount: number
  truncated: boolean
}

// Shown instead of a receipt when there is nothing to replay against --
// an honest refusal rather than a flattering zero.
interface DecommissionDecline {
  reason: string
}

// Mirrors internal/api's decommissionOfferView -- one segment that has
// left the router, with the receipt that argues for watching it.
export interface DecommissionOffer {
  device: string
  cidr: string
  address: string
  interface: string
  name: string
  departedAt: string
  lastKnown?: DecommissionKnownHost[]
  coverage: WatchlistCoverage
  receipt?: DecommissionReceipt
  decline?: DecommissionDecline
  suggested: { cleanWindow: string }
}

// Mirrors internal/decommission.Sighting -- the most recent line that
// broke the watch, which is what the straggler callout and its card are
// drawn from. One sighting, not a list: a single straggler is the whole
// finding, so what the operator needs is the one that just happened.
export interface DecommissionSighting {
  address: string
  name?: string
  peer?: string
  protocol?: string
  port?: number
  interface?: string
  rule?: string
  action?: string
  at: string
}

// Mirrors internal/decommission.Watch plus internal/api's
// decommissionWatchView. cleanWindow and replaySpan are Go durations, so
// they arrive as nanoseconds; retiresIn is the server's own rendering of
// the remaining time, taken from the same computation as state so the
// countdown and the paint can never disagree.
export interface DecommissionWatch {
  id: string
  cidr: string
  device: string
  interface: string
  name: string
  createdAt: string
  cleanWindow: number
  lastTrafficAt?: string
  trafficCount: number
  covered: boolean
  detached: boolean
  forcedAt?: string
  forcedBy?: string
  forcedReason?: string
  retiredAt?: string
  // The frozen enrichment, copied from the departure at the moment the
  // offer was answered (internal/decommission.Straggler, the same shape
  // routerstate's KnownHost has).
  lastKnown?: DecommissionKnownHost[]
  replayCount: number
  replaySpan: number
  lastStraggler?: DecommissionSighting
  state: DecommissionState
  retiresIn: string
  coverage: WatchlistCoverage
  // When set, the retirement can still be taken back -- round 55's
  // "undo for the hour after". Absent on a watch that has not retired.
  undoableUntil?: string
}

// Mirrors internal/api's decommissionResponse. One call for the whole
// surface: an offer and a ghost are the same object one decision apart,
// so splitting them would mean two requests that can disagree about a
// segment mid-answer.
export interface DecommissionResponse {
  offers: DecommissionOffer[]
  watches: DecommissionWatch[]
  // #367's caveat, carried outward: false means at least one router
  // feeds events but never pushed its filter table, so "nothing is
  // logging this" cannot be trusted as a definite negative.
  evidenceComplete: boolean
}

// #1283: the one per-user preferences record, GET/PATCH at /api/me/preferences.
// The server stores prefs whole and never looks inside it -- lib/preferences.svelte.ts
// owns the keys within it (one per preference module: presets, topTalkers,
// altitudeStop, columns, groupMode, retention, metrics, deckOrder).
// A missing record reads as version 1 with an empty prefs object, never a
// 404. A PATCH's prefs carries only the keys that changed, not the whole
// record (the server merges them in).
//
// userId is set only on a GET response -- the caller's own account id, for
// lib/preferences.svelte.ts's one-time legacy-localStorage migration to bind
// itself to whichever account it runs for. Never sent on a PATCH.
export interface PreferencesRecord {
  version: number
  prefs: Record<string, unknown>
  userId?: string
}

// #1347: the config editor's API (internal/api, admin-only throughout).
// Field names follow the contract on the issue exactly.

/** The four-line header block at the top of a config MikroView wrote. */
interface ConfigHeader {
  schema: number
  writtenBy: string
  layout: number
}

/** POST /api/config/editor/open's answer. `text` is masked: each secret
 *  value is a `<<secret:key@id>>` placeholder, or the whole text is one
 *  `<<secret:file@id>>` when the secrets could not be told apart. */
export interface ConfigEditorOpen {
  text: string
  path: string
  changedSinceStart: boolean
  /** null for a file written before headers existed (before v0.7). */
  header: ConfigHeader | null
  /** The schema the server guessed from the keys a headerless file uses. */
  schemaGuess: number
  runningVersion: string
  runningSchema: number
}

/** GET /api/config/editor/summary's answer -- the same file facts as
 *  ConfigEditorOpen, minus the text, plus the snapshot count. No
 *  password and no unlock: this is what the Config card shows before
 *  the editor has ever been opened. */
export interface ConfigEditorSummary {
  path: string
  header: ConfigHeader | null
  schemaGuess: number
  runningVersion: string
  runningSchema: number
  snapshotCount: number
  changedSinceStart: boolean
}

/** One line the validator has something to say about. Named apart from
 *  configProblems.svelte.ts's ConfigProblem, which is the start-up
 *  banner's different shape. */
export interface ConfigEditorProblem {
  line: number
  key: string
  severity: 'fatal' | 'warning'
  message: string
}

export interface ConfigValidateResult {
  problems: ConfigEditorProblem[]
}

/** One thing Carry forward did to the text. */
export interface ConfigChange {
  kind: string
  key: string
  to: string
  line: number
  note: string
}

export interface ConfigCarryForwardResult {
  text: string
  changes: ConfigChange[]
  problems: ConfigEditorProblem[]
}

/** A kept copy of the config text, as GET /api/config/snapshots lists it. */
export interface ConfigSnapshotSummary {
  id: string
  when: string
  by: string
  schema: number
  /** The release its header named it for, "" for a headerless snapshot. */
  version: string
  /** 'manual' or 'before-carry-forward'. */
  why: string
  note?: string
}

/** GET /api/config/snapshots/{id}: the summary plus the text itself. */
export interface ConfigSnapshot extends ConfigSnapshotSummary {
  text: string
}

/** GET /api/config/snapshots' envelope: the list plus how many of them
 *  MikroView keeps. */
export interface ConfigSnapshotsList {
  keep: number
  snapshots: ConfigSnapshotSummary[]
}
