// SPDX-License-Identifier: AGPL-3.0-only

// Step 4 of the setup wizard, Tag firewall rules (#1384): the rule list
// proposed from the push, and the block that tags what was ticked.
// Pure functions of the pushed filter table, so the proposal and the
// commands stay testable without a browser.
//
// The proposal is read from MikroView's own copy of the router's rule
// table (the push; never the router itself -- the invariant in docs/decisions/observe-never-probe.md).
// A rule is proposed when it logs nothing and sits on a boundary no
// rule logs on -- "a rule, but no line" -- with the boundary named in
// the fall's own words as why it matters. Coverage is about boundaries,
// not accepts versus denies (docs/decisions/scope-and-companion-projects.md, "Why MikroView suggests"), so
// an accept on a dark boundary is proposed exactly as a drop is.
//
// The tagging commands mirror the server's own per-rule tagging render
// (internal/api/tunelogging.go's matcherFor and buildTuneLoggingCommands):
// a rule is addressed by its comment when that comment is unique in the
// table, by RouterOS's own id otherwise, and not at all when the push
// carries neither (#1627). Undo finds it by its tag instead
// (undoBlock). The prefix is the server's (#1529):
// the rules endpoint hands back the per-rule log-prefix Go assigns each
// rule (internal/routeros/prefixrule.go), the same one Log every rule
// writes, so the browser carries it and never slugs a rule itself.

import type { RouterFilterRule } from './api'
import { boundariesFromRules, boundaryKeyOf, logPrefixSlug } from './fall.svelte'
import { isDynamicRule } from './dynamicRule'
import { quoteScript } from './routerosQuote'

export interface TuneRule {
  // The push's own 0-based position, dynamic rows counted (#1577): a key
  // for this list, never an address on the router.
  ordinal: number
  // RouterOS's id for the rule, as pushed; unset when the push sent "" or
  // the proposal came from an older setup block.
  id?: string
  chain: string
  action: string
  // The rule's own comment; '' when it has none.
  comment: string
  // True when the server replaced an unsafe character in the comment
  // (#1632): it is then not the router's text, so never a matcher.
  commentAltered?: boolean
  // Why it matters: the boundary this rule sits on, in the fall's words.
  why: string
  // The full log-prefix the block sets ("D|fwd-drop|").
  prefix: string
  boundaryKey: string
  // True for a rule proposed because it still logs under the setup
  // guide's class prefix (renamed), false for one that logs nothing on
  // a dark boundary (#1529).
  renames: boolean
}

export interface TuneProposal {
  // Every rule the push read, disabled ones included.
  total: number
  // Rules that already log.
  alreadyLog: number
  rules: TuneRule[]
}

// quoteScript lives in ./routerosQuote (#1529); re-exported so existing
// imports keep working.
export { quoteScript } from './routerosQuote'

// quoteValue is quoteScript with every byte outside printable ASCII
// written as RouterOS's `\` and two hex digits, as the server's
// export.Quote does (#1628): a pasted terminal line may not carry a raw
// accented letter or line break to the router as the bytes it holds.
function quoteValue(s: string): string {
  return quoteScript(s).replace(/[^\x20-\x7E]+/g, (run) =>
    Array.from(new TextEncoder().encode(run), (b) => '\\' + b.toString(16).toUpperCase().padStart(2, '0')).join(''),
  )
}

// matcherFor addresses a rule the way the server's own render does:
// `[find comment="…"]` when the comment is set and unique in the table
// (dynamic rows included, #1577), otherwise by RouterOS's id, narrowed by
// the pushed chain and action because an id can be reused after a reboot
// (#1627). An empty chain or action is left out, never filled in. '' when
// the rule has neither a comment of its own nor an id. A comment the server
// cleaned (commentAltered, #1632) is never used, and takes no part in
// whether another rule's comment is unique.
export function matcherFor(
  rules: readonly Pick<RouterFilterRule, 'comment' | 'commentAltered'>[],
  rule: Pick<RouterFilterRule, 'comment' | 'chain' | 'action' | 'commentAltered'> & { id?: string },
): string {
  if (
    rule.comment &&
    !rule.commentAltered &&
    rules.filter((r) => !r.commentAltered && r.comment === rule.comment).length <= 1
  ) {
    return `[find comment=${quoteValue(rule.comment)}]`
  }
  if (!rule.id) return ''
  const chain = rule.chain ? ` chain=${quoteValue(rule.chain)}` : ''
  const action = rule.action ? ` action=${quoteValue(rule.action)}` : ''
  return `[find where .id=${rule.id}${chain}${action}]`
}

// everyPacket: a rule whose connection-state names established or
// related logs a line per packet rather than per connection (#1230).
// The wizard's own bulk block sets exactly these to log=no, so they are
// not proposed here either.
function everyPacket(rule: RouterFilterRule): boolean {
  return (rule.connectionState ?? []).some((s) => s === 'established' || s === 'related')
}

// proposeRules is the step's lead and its list: how many rules the push
// read, how many already log, and the rules that log nothing on a
// boundary nobody watches -- each with its boundary and the prefix the
// block would give it -- plus the rules the server says still wear the
// setup guide's class prefix (`renames`, D|drop|), which name every rule
// of their action at once. `prefixes` is the rules endpoint's own map,
// ordinal to prefix; a rule it gives no prefix (an action MikroView
// cannot read back, such as tarpit) is never proposed. A dynamic row
// (#1577: fasttrack's dummy rule) is RouterOS's, not the operator's: it
// is left out of the counts, the boundaries and the proposal.
export function proposeRules(
  pushed: readonly RouterFilterRule[],
  prefixes: Readonly<Record<string, string>>,
  renames: readonly number[] = [],
): TuneProposal {
  const rules = pushed.filter((r) => !isDynamicRule(r))
  const boundaries = boundariesFromRules([...rules], rules.length > 0)
  const byKey = new Map(boundaries.map((b) => [b.key, b]))
  const rename = new Set(renames)
  const out: TuneRule[] = []
  for (const r of rules) {
    const prefix = Object.hasOwn(prefixes, r.ordinal) ? prefixes[r.ordinal] : ''
    if (r.disabled === true || everyPacket(r) || !prefix) continue
    const key = boundaryKeyOf(r.chain, r.inInterface, r.outInterface)
    const b = byKey.get(key)
    let why: string
    let renames = false
    if (!r.log && b && b.coverage === 'dark') why = b.label
    else if (rename.has(r.ordinal)) {
      why = `shares its name with every ${r.action} rule`
      renames = true
    } else continue
    out.push({
      ordinal: r.ordinal,
      id: r.id || undefined, // the wire sends "" for a rule with no id
      chain: r.chain,
      action: r.action,
      comment: r.comment,
      ...(r.commentAltered ? { commentAltered: true } : {}),
      why,
      prefix,
      boundaryKey: key,
      renames,
    })
  }
  return { total: rules.length, alreadyLog: rules.filter((r) => r.log).length, rules: out }
}

// tagBlock is the second paste: one `set` line per ticked rule, in
// table order. `set` rather than `add`, so pasting it again sets the
// same thing again -- "Safe to paste again; it sets, never adds." A rule
// that cannot be addressed (matcherFor) gets no line.
export function tagBlock(table: readonly Pick<RouterFilterRule, 'comment' | 'commentAltered'>[], chosen: readonly TuneRule[]): string {
  return [...chosen]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((r) => ({ matcher: matcherFor(table, r), prefix: r.prefix }))
    .filter((r) => r.matcher !== '')
    .map((r) => `/ip firewall filter set ${r.matcher} log=yes log-prefix=${quoteValue(r.prefix)}`)
    .join('\n')
}

// undoBlock is the ledger's Undo for tagged rules: logging switched back
// off and the prefix cleared, one line per distinct tag. A rule is found by
// the tag it carries, never by its position or comment (#1547): the pushed
// table may be older than the router's, and a rule that moved still has its
// tag, while one that was removed or renamed matches nothing
// (docs/routeros-verification-logs/7.23.3-find.log). An empty tag gets no
// line: log-prefix="" would match every rule without a prefix.
export function undoBlock(prefixes: readonly string[]): string {
  return [...new Set(prefixes)]
    .filter((p) => p !== '')
    .map((p) => `/ip firewall filter set [find where !dynamic log-prefix=${quoteValue(p)}] log=no log-prefix=""`)
    .join('\n')
}

// taggedInPush is what the push itself witnesses of tagging: the enabled
// rules logging under the convention's prefix (<ACTION>|<slug>|, the same
// logPrefixSlug the fall matches lines with), whoever set them -- this
// wizard's tagging block, or docs/routeros-setup.md step 3 by hand. The
// ledger reads it when a reopened run has no memory of its own Copy
// (A2-F7), and the Undo for that row clears the tags these carry.
export function taggedInPush<T extends Pick<RouterFilterRule, 'log' | 'logPrefix' | 'disabled'>>(rules: readonly T[]): T[] {
  return rules.filter((r) => r.disabled !== true && r.log && logPrefixSlug(r.logPrefix) !== '')
}
