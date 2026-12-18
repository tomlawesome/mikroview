// SPDX-License-Identifier: AGPL-3.0-only
//
// The fall's own boundaries (#616): a band per boundary, where a
// boundary is a (chain, inInterface, outInterface) triple actually
// referenced by pushed firewall rules.
//
// This is a deliberately narrower reading of the record's "boundary
// (group-pair + direction), the same boundaries the coverage model
// (#392) and topography use" than the ratified design calls for. #392 is
// explicitly undesigned ("design input, not a work package") and its
// build is deferred to #485 (the topography), which #616 marks out of
// scope -- so there is no named-network-group model (LAN/SRV/GUEST/IOT,
// or a WAN interface) anywhere in mikroview to derive bands from. Rather
// than invent one (a product/config decision squarely for design, not
// this delegation), this reads the one boundary identity mikroview
// already has honestly: the interface pair a rule or event actually
// carries. See the PR description for the deviation this records.
//
// Amended by Fable's 2026-08-29 review (#616 comment) after the base
// version above shipped:
//
//   (a) A pushed rule's srcAddressList (e.g. "lan") is real,
//       operator-assigned evidence of a named group -- unlike the WAN/
//       guest/iot taxonomy, which nothing in mikroview names, this one
//       sometimes IS pushed. Where present, it replaces the interface
//       name on that side of the label. There is no dstAddressList in
//       RouterOS's own schema (ingest.FilterRule only carries a
//       src-side list name; the destination side is a raw address, not
//       a named list) -- the review comment's "srcAddressList/
//       dstAddressList" is read as "whichever address-list evidence
//       exists", which today is only ever the source side.
//   (b) Ordering is semantic, not alphabetical: input-chain/WAN-facing
//       bands first, observed forward bands next, dark (and
//       unknown-coverage) bands last, alphabetical within each class.
//       "WAN-facing" is realised as RouterOS's own `chain === 'input'`
//       (traffic addressed to the router itself) rather than guessing
//       which interface is "the" WAN -- a real distinction already in
//       the data, not an invented one.
//
// Coverage reuses internal/engine/coverage.go's own rule (mirrored here
// client-side rather than added as a new endpoint): only ever claim a
// definite answer. A boundary is 'dark' only when rules were pushed,
// they do reference this exact (chain, inInterface, outInterface), and
// none of them log -- otherwise 'unknown', which the UI renders as
// silence rather than a guess.

import { untrack } from 'svelte'
import { fetchDevices, fetchRouterNat, fetchRouterRules, fetchWatchlistEntries, type RouterFilterRule, type RouterNatRule } from './api'
import { appState } from './state.svelte'
import { operatorRules } from './dynamicRule'
import type { ClientEvent, WatchlistBoundary, WatchlistEntry } from './types'

type BoundaryCoverage = 'unknown' | 'dark' | 'observed'

export interface FallBoundary {
  key: string
  chain: string
  inInterface: string
  outInterface: string
  // The evidence this boundary was named from, if any -- '' when no
  // pushed rule for this boundary carried a src-address-list. Kept
  // alongside inInterface/outInterface (not replacing them) so the UI
  // can still say "ether1" in the aria-label/click-through even when the
  // header shows "lan".
  srcAddressList: string
  label: string
  // #1196: the log-prefix slugs that name this boundary outright. A slug
  // is the middle field of mikroview's own log-prefix convention
  // ("A|lan-wan|", internal/routeros/prefix.go), and a live event carries
  // it as its ruleLabel -- so where exactly one pushed rule wears a slug,
  // an event wearing the same one came from that rule and belongs here,
  // no interface reasoning needed. A slug several rules share (the bulk
  // tagging's action-only "A|accept|") names no single boundary and is
  // left out rather than guessed at.
  slugs: string[]
  coverage: BoundaryCoverage
  // The band's epithet, from the pushed rules' own comments -- the
  // logging rule's comment wins, else the first non-empty one. Real
  // operator-written words ("household", "iot egress"), never invented.
  epithet: string
}

/**
 * boundaryKeyOf is the one key both a pushed FilterRule and a live
 * FirewallEvent are grouped by, so Fall.svelte can bucket real traffic
 * into the same boundaries boundariesFromRules computed from the rule
 * tables. `''` reads as "any"/unset on either side, matching how
 * RouterOS itself leaves an interface unscoped on many rules -- the key
 * is the boundary's identity, and boundaryMatcher below is where that
 * "any" is actually honoured when an event is placed (#1196).
 */
export function boundaryKeyOf(chain: string, inInterface: string | undefined, outInterface: string | undefined): string {
  return `${chain}|${inInterface ?? ''}|${outInterface ?? ''}`
}

export type LogPrefixAction = 'accept' | 'drop' | 'reject' | 'log' | 'marked' | 'natted'

/**
 * LOG_PREFIX_ACTIONS is the one front-end definition of the log-prefix
 * action codes: the set internal/routeros/prefix.go's actionFromCode
 * accepts (A D R L M N), with Go's store.Action strings (#1529).
 */
export const LOG_PREFIX_ACTIONS: Readonly<Record<string, LogPrefixAction>> = {
  A: 'accept',
  D: 'drop',
  R: 'reject',
  L: 'log',
  M: 'marked',
  N: 'natted',
}

/**
 * decodeLogPrefix is internal/routeros/prefix.go's stripPrefix: at least
 * two characters, the second a '|', the first a known action code, and a
 * second '|' later. The label is the text between the first and second
 * bar (possibly empty); whatever follows the second bar is not part of
 * it. Anything else -- a third-party prefix, or none -- is null, so no
 * half-string that nothing will ever equal gets read out of it.
 */
export function decodeLogPrefix(prefix: string): { action: LogPrefixAction; label: string } | null {
  if (prefix.length < 2 || prefix[1] !== '|') return null
  const action = Object.hasOwn(LOG_PREFIX_ACTIONS, prefix[0]) ? LOG_PREFIX_ACTIONS[prefix[0]] : undefined
  if (!action) return null
  const end = prefix.indexOf('|', 2)
  if (end < 0) return null
  return { action, label: prefix.slice(2, end) }
}

/** logPrefixSlug is the label decodeLogPrefix reads out of a pushed rule's log-prefix, or '' when there is none. */
export function logPrefixSlug(prefix: string | undefined): string {
  return (prefix && decodeLogPrefix(prefix)?.label) || ''
}

/** The part of a live FirewallEvent the fall matches a boundary on. */
interface MatchableEvent {
  chain: string
  inInterface?: string
  outInterface?: string
  ruleLabel?: string
}

export interface FallMatcher {
  /** The boundary key this event belongs to, or '' when none does. */
  keyFor(e: MatchableEvent): string
  /** Whether any pushed boundary shares this chain. */
  chainIsPushed(chain: string): boolean
}

// How many interfaces a boundary actually names -- 0, 1 or 2. The
// tie-break for "most specific wins" below.
function namedInterfaces(b: FallBoundary): number {
  return (b.inInterface ? 1 : 0) + (b.outInterface ? 1 : 0)
}

/**
 * boundaryMatcher answers which boundary a live event belongs to (#1196).
 *
 * Before this, the fall compared `chain|in|out` for exact equality on
 * both sides. A real router's rules mostly do not name their interfaces
 * at all -- they scope by address list, connection state, port, or
 * nothing -- so the rule side keys as `forward||` while the event keys
 * as `forward|bridge|ether1`, the two never meet, and nearly every
 * event lands in the unmatched lane while its own lane reads zero.
 *
 * So a blank interface on the rule side reads as "any", which is what
 * RouterOS means by it and what boundaryKeyOf's own comment has always
 * promised:
 *
 *   - a boundary catches an event in its chain when every interface it
 *     does name is the one the event carries;
 *   - where several boundaries fit, the one naming the most interfaces
 *     wins, so a rule written for this exact pair keeps its traffic
 *     instead of losing it to the catch-all above it;
 *   - a tie between two equally specific fits falls to key order, so an
 *     event lands in the same lane on every poll rather than moving;
 *   - a unique log-prefix slug outranks all of it: that is the rule
 *     naming itself, not an inference from interfaces.
 *
 * What is left in the unmatched lane is traffic in a chain no pushed
 * rule mentions, or in a chain whose rules all name other interfaces.
 */
export function boundaryMatcher(boundaries: FallBoundary[]): FallMatcher {
  const chains = new Set<string>()
  const bySlug = new Map<string, string>()
  for (const b of boundaries) {
    chains.add(b.chain)
    for (const slug of b.slugs) bySlug.set(slug, b.key)
  }
  // Sorted once, so keyFor below can take the first fit it walks into
  // and every event sees the same order.
  const ordered = [...boundaries].sort((a, b) => namedInterfaces(b) - namedInterfaces(a) || a.key.localeCompare(b.key))
  return {
    chainIsPushed: (chain: string) => chains.has(chain),
    keyFor(e: MatchableEvent): string {
      const named = e.ruleLabel ? bySlug.get(e.ruleLabel) : undefined
      if (named) return named
      const inIf = e.inInterface ?? ''
      const outIf = e.outInterface ?? ''
      for (const b of ordered) {
        if (b.chain !== e.chain) continue
        if (b.inInterface && b.inInterface !== inIf) continue
        if (b.outInterface && b.outInterface !== outIf) continue
        return b.key
      }
      return ''
    },
  }
}

function boundaryLabel(chain: string, inIf: string, outIf: string, srcAddressList: string): string {
  // #1196: an address list is a list of hosts, not a host -- a list
  // called "servers" printed bare in the interface's place reads as one
  // machine. Saying "(list)" is the whole difference between a lane the
  // operator can place and one they misread.
  const inSide = srcAddressList ? `${srcAddressList} (list)` : inIf
  if (inSide && outIf) return `${inSide} → ${outIf}`
  if (inSide) return `${inSide} · ${chain}`
  if (outIf) return `${chain} · ${outIf}`
  return chain
}

// bandClass sorts input-chain/WAN-facing bands first, observed forward
// (or output) bands next, and dark/unknown-coverage bands last -- the
// review's ordering amendment (b). RouterOS's `input` chain is traffic
// addressed to the router itself, a real distinction already in the
// data; nothing here guesses which interface is "the" WAN.
function bandClass(chain: string, coverage: BoundaryCoverage): 0 | 1 | 2 {
  if (chain === 'input') return 0
  if (coverage === 'observed') return 1
  return 2
}

// BoundaryRule is the shape boundariesFromRules groups by -- both
// RouterFilterRule and RouterNatRule satisfy it as-is. #695: a live
// srcnat/dstnat event carries the same chain/in/out fields as a filter
// event (internal/routeros/parser.go ~200-239), so a NAT rule buckets
// into the same boundaryKeyOf key a filter rule would, no separate
// scheme. RouterNatRule carries neither `log` (only an operator-set
// logPrefix, #445) nor `srcAddressList` -- both read as absent here,
// which is the honest answer: NAT rules alone on a boundary can only
// ever make it 'dark', never 'observed', and never rename its label.
interface BoundaryRule {
  chain: string
  inInterface?: string
  outInterface?: string
  comment?: string
  log?: boolean
  srcAddressList?: string
  logPrefix?: string
  dynamic?: boolean
}

/**
 * boundariesFromRules groups pushed filter and NAT rules by the (chain,
 * inInterface, outInterface) they actually carry, and answers coverage
 * per group with the same "only a definite answer" rule
 * internal/engine/coverage.go uses for a watchlist entry. Exported (not
 * just used internally) so it is unit-testable without a DOM.
 */
export function boundariesFromRules(allRules: BoundaryRule[], anyRulesPushed: boolean): FallBoundary[] {
  // The fasttrack dummy row is not an operator rule (#1590).
  const rules = operatorRules(allRules)
  const byKey = new Map<
    string,
    {
      chain: string
      inInterface: string
      outInterface: string
      sawLog: boolean
      srcAddressList: string
      slugs: string[]
      epithet: string
      epithetFromLog: boolean
    }
  >()
  // A slug only identifies a rule if exactly one rule wears it, so the
  // whole table has to be counted before any boundary can claim one.
  const slugCounts = new Map<string, number>()
  for (const r of rules) {
    const slug = logPrefixSlug(r.logPrefix)
    if (slug) slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1)
  }
  for (const r of rules) {
    const inIf = r.inInterface ?? ''
    const outIf = r.outInterface ?? ''
    const key = boundaryKeyOf(r.chain, inIf, outIf)
    let entry = byKey.get(key)
    if (!entry) {
      entry = {
        chain: r.chain,
        inInterface: inIf,
        outInterface: outIf,
        sawLog: false,
        srcAddressList: '',
        slugs: [],
        epithet: '',
        epithetFromLog: false,
      }
      byKey.set(key, entry)
    }
    if (r.log) entry.sawLog = true
    if (r.comment && (!entry.epithet || (r.log && !entry.epithetFromLog))) {
      entry.epithet = r.comment
      entry.epithetFromLog = !!r.log
    }
    // First non-empty address-list name wins and sticks -- rules on the
    // same boundary naming the same list is the expected case, and a
    // real disagreement is rarer than a rule further down the table
    // simply not bothering to repeat it.
    if (!entry.srcAddressList && r.srcAddressList) entry.srcAddressList = r.srcAddressList
    const slug = logPrefixSlug(r.logPrefix)
    if (slug && slugCounts.get(slug) === 1) entry.slugs.push(slug)
  }
  const list: FallBoundary[] = []
  for (const [key, e] of byKey) {
    const coverage: BoundaryCoverage = anyRulesPushed ? (e.sawLog ? 'observed' : 'dark') : 'unknown'
    list.push({
      key,
      chain: e.chain,
      inInterface: e.inInterface,
      outInterface: e.outInterface,
      srcAddressList: e.srcAddressList,
      slugs: e.slugs,
      label: boundaryLabel(e.chain, e.inInterface, e.outInterface, e.srcAddressList),
      coverage,
      epithet: e.epithet,
    })
  }
  list.sort((a, b) => {
    const ca = bandClass(a.chain, a.coverage)
    const cb = bandClass(b.chain, b.coverage)
    if (ca !== cb) return ca - cb
    return a.label.localeCompare(b.label)
  })
  return list
}

// Round 3's revalidated lane set (the record's starting palette; a
// full theme pass revisits). Where a pushed rule names its address
// list with one of the round's own network names, that boundary keeps
// the round's colour for it; other observed boundaries take lanes in
// adjacency order. Shared by the fall's band headers and the atlas
// overlay's zones so one boundary wears one colour everywhere.
const FALL_LANES = ['var(--lane-lan)', 'var(--lane-srv)', 'var(--lane-guest)', 'var(--lane-iot)']
const FALL_LANE_BY_NAME: Record<string, string> = {
  lan: 'var(--lane-lan)',
  srv: 'var(--lane-srv)',
  guest: 'var(--lane-guest)',
  iot: 'var(--lane-iot)',
}

/** laneColors maps boundary key → lane colour ('' for dark/unknown). */
export function laneColors(boundaries: FallBoundary[]): Map<string, string> {
  const m = new Map<string, string>()
  let i = 0
  for (const b of boundaries) {
    if (b.coverage === 'observed') m.set(b.key, FALL_LANE_BY_NAME[b.srcAddressList] ?? FALL_LANES[i++ % FALL_LANES.length])
    else m.set(b.key, '')
  }
  return m
}

// #1697: the lane a live event belongs to, for the Stream row's dot. The fall's own matcher and laneColors decide it
// (no second matcher); the answer is remembered per distinct four-field key until the boundaries are replaced.
let laneMemoFor: FallBoundary[] | null = null
let laneMemoMatch: FallMatcher | null = null
let laneMemoColors: Map<string, string> = new Map()
const laneMemo = new Map<string, string>()

/** laneNameFor: 'lan' | 'srv' | 'guest' | 'iot' for an event that crosses an observed boundary, '' for none. */
export function laneNameFor(e: MatchableEvent): string {
  const bs = fallState.boundaries
  if (bs !== laneMemoFor) {
    laneMemoFor = bs
    laneMemoMatch = boundaryMatcher(bs)
    laneMemoColors = laneColors(bs)
    laneMemo.clear()
  }
  const k = `${e.chain}|${e.inInterface ?? ''}|${e.outInterface ?? ''}|${e.ruleLabel ?? ''}`
  let v = laneMemo.get(k)
  if (v === undefined) {
    const key = laneMemoMatch!.keyFor(e)
    const colour = key ? (laneMemoColors.get(key) ?? '') : ''
    v = /^var\(--lane-([a-z]+)\)$/.exec(colour)?.[1] ?? ''
    laneMemo.set(k, v)
  }
  return v
}

/**
 * The reach gesture, shared by the fall's bands and the atlas overlay's
 * zones: open Stream with the filters filled by the act of clicking
 * (#438's model). A port joins the filter set when the click named one.
 */
export function openBoundaryInStream(b: FallBoundary, port?: number) {
  appState.setFilter('interface', b.inInterface || b.outInterface || '')
  appState.setFilter('chain', b.chain)
  if (typeof port === 'number' && port > 0) appState.setFilter('port', String(port))
  appState.view = 'live'
}

// scopedBoundaryKey reads the boundaryKeyOf key an entry's Boundary
// names, or '' when the entry carries none. Every field empty (the
// server's omitzero zero value) is the unscoped case, not a boundary
// whose chain happens to be '' -- ValidateEntry refuses an interface
// without a chain server-side, so a chain-less, interface-bearing
// Boundary never arrives here in practice.
function scopedBoundaryKey(b: WatchlistBoundary | undefined): string {
  if (!b || (!b.chain && !b.inInterface && !b.outInterface)) return ''
  return boundaryKeyOf(b.chain ?? '', b.inInterface, b.outInterface)
}

/**
 * brokenWatchesByKey groups enabled, boundary-scoped, ring-broken
 * watchlist entries by the boundary they name (#806's join) -- the same
 * key bandsData buckets live traffic into, so a band can read WATCH
 * BROKEN on evidence that is genuinely about that boundary rather than
 * the estate. A disabled entry, an unscoped one, or one whose ring is
 * intact makes no appearance here and so no per-band claim. Exported
 * (not just used internally) so it is unit-testable without a DOM, the
 * same reasoning boundariesFromRules above documents.
 */
export function brokenWatchesByKey(entries: WatchlistEntry[]): Map<string, WatchlistEntry[]> {
  const m = new Map<string, WatchlistEntry[]>()
  for (const e of entries) {
    if (!e.enabled || !e.ring?.broken) continue
    const key = scopedBoundaryKey(e.boundary)
    if (!key) continue
    const list = m.get(key)
    if (list) list.push(e)
    else m.set(key, [e])
  }
  return m
}

class FallState {
  boundaries = $state<FallBoundary[]>([])
  // The watchlist entries alongside the rules, loaded on the same poll
  // (#806) -- brokenWatchesByKey above is the join that turns these into
  // a per-band WATCH BROKEN claim.
  entries = $state<WatchlistEntry[]>([])
  loading = $state(true)
  error = $state<string | null>(null)
  // #1697 step 12d: a line Stream's Line detail asked to see on the fall ("show on the fall"). The fall takes it when it
  // mounts, opens at 15 m and chooses it.
  lineToShow = $state<ClientEvent | null>(null)

  constructor() {
    // a handed line the fall did not take (the view moved on before it mounted) is dropped, so a later mount does not
    // open on a stale line
    $effect.root(() => {
      $effect(() => {
        if (appState.view !== 'fall' && untrack(() => this.lineToShow)) this.lineToShow = null
      })
    })
  }

  /** The line Stream handed over, once: reading it clears it. */
  takeLineToShow(): ClientEvent | null {
    const l = this.lineToShow
    this.lineToShow = null
    return l
  }

  async refresh() {
    try {
      const devices = await fetchDevices()
      // #695: NAT rules feed the same grouping filter rules do, so a
      // pushed srcnat/dstnat table gets a band too instead of every NAT
      // event falling through to "not in a pushed rule table".
      const [filterTables, natTables, watchlist] = await Promise.all([
        Promise.all(
          devices.map((d) =>
            fetchRouterRules(d.id).catch(
              () => ({ available: false, rules: [] as RouterFilterRule[] }) as const,
            ),
          ),
        ),
        Promise.all(
          devices.map((d) =>
            fetchRouterNat(d.id).catch(
              () => ({ available: false, rules: [] as RouterNatRule[] }) as const,
            ),
          ),
        ),
        // Non-fatal like the rule tables above: a watchlist read failing
        // must never take the fall's boundaries down with it, it just
        // means no band can make a WATCH BROKEN claim this poll.
        fetchWatchlistEntries().catch(() => ({ entries: [] as WatchlistEntry[], coverage: {} })),
      ])
      const rules: (RouterFilterRule | RouterNatRule)[] = []
      let anyAvailable = false
      for (const table of filterTables) {
        if (table.available) anyAvailable = true
        rules.push(...table.rules)
      }
      for (const table of natTables) {
        if (table.available) anyAvailable = true
        rules.push(...table.rules)
      }
      this.boundaries = boundariesFromRules(rules, anyAvailable)
      this.entries = watchlist.entries
      this.error = null
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    } finally {
      this.loading = false
    }
  }
}

export const fallState = new FallState()
