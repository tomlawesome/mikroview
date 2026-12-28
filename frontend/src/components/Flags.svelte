<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Behavioral flags raised by internal/detect (see docs/configuration.md's
  // "Behavioral flags" section) -- an interrogation aid, not an IPS: every
  // action here is a human reviewing and clearing a flag, never mikroview
  // acting on traffic itself.
  //
  // The ratified surface (#688, round 29's `#s7`): a table --
  // flag · where · evidence · count · age -- one row per open flag, each
  // row opening as a drawer beneath itself holding the story, the
  // episode's shape, the matched lines and the actions. Every flag type
  // wears its own family ink as a left stripe and mark ink, one unbroken
  // line running row into drawer. Ported from the record's own markup and
  // CSS (`.frow`/`.fmark`/`.openc`/`tr.drawer`/`.dwr-in`/`.story`/`.side`/
  // `.lines`/`.dwr-acts`), not from an impression of it; the peer
  // watchlist table (#676) reads as the same surface because it was
  // ported from the same scene.
  //
  // #780 (rounds 34-35) gave two of round 29's recorded gaps a home: the
  // verdicts live in every row's own `CALL IT` column
  // (`.vc`/`.vrow`/`.stamp`) rather than a drawer, and a called flag
  // stays in place, dimmed with its stamp and its undo, until the tab is
  // left -- the recently-cleared list, in place rather than a separate
  // page.
  //
  // #640 replaced what those chips say. A fresh flag offers
  // **expected · checked · investigate**; an investigated one offers
  // **expected · resolved**, since it is already open and being worked
  // on. All four are user-tier. The plain clear, the noise verdict and
  // the admin-only `never again` (with the exclusions body that reviewed
  // it) are gone: nothing is dismissed without a judgement, and expected
  // is what records an expectation now -- bounded by the size of the
  // firing being judged, not "never again" outright. A flag that has
  // been here before says so on its own row (see returningNoteFor).
  // #988 (round 47) gave three more of those gaps a home: the flags one
  // source raised inside one 30-minute window fold into a campaign row
  // that opens to its members (`tr.camp`/`tr.mem`/`tr.crule`), a
  // detector's confidence is shown only where a detector scored the flag
  // -- since #1231 (round 58) as a coloured rating in the drawer's side
  // column under the sparkline (`.conf`), not as a number on the row --
  // and a by-type strip above the column heads counts
  // what the table holds and filters it on a click (`.bytype`). The
  // density picker and the reputation snapshot stay absent: the
  // snapshot is one click away through the IP popover (owner,
  // 2026-09-06), and #691 has what else remains. The ledger of recorded
  // expectations is #640 part C.
  //
  // #1232 (round 59) gave the drawer its last band: a note box full
  // width across the bottom, below both columns and above the buttons
  // (`.note`/`.prior`). You write in it while you look at the flag and
  // then call it; what you wrote is carried with the verdict you chose
  // and read back in full when the flag returns.
  import { onMount, tick } from 'svelte'
  import { flagsState, extractSourceIp, buildCampaigns, targetParts } from '../lib/flags.svelte'
  import type { Campaign } from '../lib/flags.svelte'
  import { anyBaselineWarming } from '../lib/learningShelf'
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { fetchFlagEpisode, fetchExpectations } from '../lib/api'
  import { familyOf, worstFamilyOf, type FlagFamily } from '../lib/flagPalette'

  // a neutral hook for the family a flag belongs to ('hostile', 'scan', ...; 'custom' for an operator's own detector)
  const famId = (f: FlagFamily) => f.id
  import { FLAG_TYPE_ORDER, labelFor } from '../lib/metricsSeries'
  import { ageParts, countryFlag, formatDayMonth, formatHM, formatTime, isPublicIp } from '../lib/format'
  // #1199: the country flag beside the address and the IP lookup inside
  // the drawer, both already living on the Stream row/sheet
  // (EventRow.svelte, EventDetailSheet.svelte) -- reused rather than
  // reimplemented, same as e51193b2 did for the stream side (#1200).
  import IpInvestigateButton from './IpInvestigateButton.svelte'
  import FailureLine from './FailureLine.svelte'
  import { plainWords } from '../lib/plainWords'
  import { compareNumeric, compareText, matchesFilter } from '../lib/sortFilter'
  import type { SortDir } from '../lib/sortFilter'
  import { headlineFor, returningNoteFor, storyFor } from '../lib/flagNarrative'
  import { confidenceBand } from '../lib/confidenceBand'
  import { episodeShapeFor, RECENT_MS } from '../lib/episodeShape'
  import { groupPairsByHost, pairsTruncated, pairsTruncationLabel } from '../lib/evidencePairs'
  import { zonesState } from '../lib/zones.svelte'
  import { parseCidr, addressInCidr, isMacAddress } from '../lib/addressMatch'
  import { topologyNavState } from '../lib/topologyNav.svelte'
  import { droplistNavState } from '../lib/droplistNav.svelte'
  import { goToSection } from '../lib/sectionLink'
  import { scrollFades } from '../lib/scrollFades'
  import { watchDraftForFlag } from '../lib/watchDraft'
  import { viewportState } from '../lib/viewport.svelte'
  import type { Flag, FlagType, FirewallEvent, Verdict, Exclusion } from '../lib/types'

  // "watch this pathway" / "watch this source" (#761 item 3): a flag
  // writes the watchlist tab's draft for it rather than making the
  // operator retype what mikroview already knows. Both switch to the
  // watchlist tab through the same shared handoff Docket's `+ watch` and
  // #724's dial rows already use (topologyNav.svelte.ts) -- Watchlist's
  // own draft state is private to that component.
  //
  // "watch this source" fences the flag's own source -- an inverted
  // entry, scoped to that device, learning where it goes before
  // anything fires. Gated on watchWho: extractSourceIp resolving a
  // single source IP, or a new_device flag's MAC target (#1578),
  // which is narrower than isFilterable(): that also
  // covers rule_spike/stale_rule (target is a rule label),
  // distributed_brute_force (target is "port N") and device_silence
  // (target is a device id), none of which name a device to fence.
  // Falling back to the raw target for those would pre-fill the
  // draft's identity with a rule name or a bare port number -- a
  // confident-looking but wrong "who".
  function canWatchSource(f: Flag): boolean {
    return watchWho(f) !== null
  }

  // Who "watch this source" fences: the flag's source address, or the
  // MAC a new_device flag carries as its whole target (the watchlist
  // takes a MAC). "block…" needs an address, so it asks canBlock.
  function watchWho(f: Flag): string | null {
    return extractSourceIp(f.target) ?? (isMacAddress(f.target) ? f.target : null)
  }

  function canBlock(f: Flag): boolean {
    return extractSourceIp(f.target) !== null
  }

  // "watch this pathway" only ever fires for critical_port: it is the
  // one detector whose Evidence carries a real host:port destination
  // (evidence.pairs, #654) rather than a free-text sentence. Every other
  // type's `target`/`detail` is prose or a list with no single named
  // destination to expect -- guessing one from text would be inventing
  // evidence this page did not actually see, so those flags offer
  // `watch this source` only (and only when canWatchSource agrees).
  function canWatchPathway(f: Flag): boolean {
    return f.type === 'critical_port' && (f.evidence?.pairs?.length ?? 0) > 0
  }

  // The pathway's `toward`: the first evidence pair's host, and every
  // port evidence recorded against that same host -- the shape the
  // record's own draft `toward` field takes ("nas · :445, :139").
  function pathwayToward(f: Flag): string {
    const pairs = f.evidence?.pairs ?? []
    const host = pairs[0]?.host ?? ''
    const ports = pairs.filter((p) => p.host === host).map((p) => `:${p.port}`)
    return ports.length > 0 ? `${host} · ${ports.join(', ')}` : host
  }

  // Both are only ever wired to a button gated on canWatchSource/
  // canWatchPathway, so the source this reads has already been
  // confirmed to exist -- an address, or for watchThisSource a MAC.
  function watchThisSource(f: Flag) {
    const who = watchWho(f)
    if (!who) return
    topologyNavState.requestWatchDraft({ who, mode: 'fence' })
    appState.view = 'watchlist'
  }

  function watchThisPathway(f: Flag) {
    const who = extractSourceIp(f.target)
    if (!who) return
    topologyNavState.requestWatchDraft({ who, toward: pathwayToward(f), mode: 'expect' })
    appState.view = 'watchlist'
  }

  // "block…" (#1225, #461): the drawer's own handoff into the drop
  // list group, same shape as watchThisSource/watchThisPathway above but
  // for droplistNavState rather than topologyNavState -- gated on
  // canBlock, narrower than isFilterable() and than canWatchSource:
  // only a flag whose target resolves to a single source IP names an
  // address worth dropping (a MAC cannot go on the drop list). Admin-only,
  // since committing an address to the router's own pull list is a step
  // further than judging a flag -- every other drawer action here is
  // user-tier.
  function blockThis(f: Flag) {
    const ip = extractSourceIp(f.target)
    if (!ip) return
    const label = labelFor(f.type).toLowerCase()
    droplistNavState.requestDraft({ cidr: ip, reason: `${label} from ${ip}`, flagID: f.id })
    goToSection('engineroom/droplist')
  }

  // "watch for this" (#641): the offer that stays behind on a resolved
  // flag's undo line. A watcher is a tripwire finer than the detector --
  // the detector brings a resolved flag back only when the host
  // re-crosses its threshold, while a watch fires on the first line that
  // reappears, which is when you want to hear the block did not hold.
  //
  // Same handoff as the two above, with two additions the draft carries
  // back: the provenance of what was prefilled, and the fact that the
  // operator came from here, so saving *or* cancelling returns them to
  // the inbox rather than leaving them on the watchlist.
  //
  // Offered only where watchDraftForFlag can fill it honestly -- a flag
  // whose detector recorded no pairs has nothing to watch for, and the
  // drawer's own `watch this source` is still the way to watch the host
  // at large. Same gate-rather-than-empty-form grammar as
  // canWatchPathway above.
  function canWatchForThis(f: Flag): boolean {
    return watchDraftForFlag(f) !== null
  }

  function watchForThis(f: Flag) {
    const fill = watchDraftForFlag(f)
    if (!fill) return
    topologyNavState.requestWatchDraft(fill)
    appState.view = 'watchlist'
  }

  // Same gate the rail uses for the engine room's watchers station --
  // here it decides only whether the empty state offers the audit log,
  // which is admin-only. Every control on this page is user tier: #640
  // left no admin-gated flag action behind.
  const isAdminOrOpen = $derived(authState.state === 'authenticated' && authState.role === 'admin')
  // #653: judging a flag is a user-tier action -- a viewer may watch
  // what mikroview is seeing but not change what it shows. Absent rather
  // than disabled, the same grammar the rest of the app uses.
  const canEdit = $derived(authState.state === 'authenticated' && authState.canEdit)

  // lib/flags.svelte.ts's judge/clearAll calls optimistically update,
  // then roll back and *rethrow* on failure. Caught here so a transient 500 or an
  // expired session reads as an error rather than as a button that did
  // nothing. Reported the same way Watchlist and Entities report theirs.
  let error = $state<string | null>(null)

  function reportFailure(action: string, err: unknown) {
    error = `${action}: ${plainWords(err)}`
  }

  let expandedId: string | null = $state(null)

  // toggleExpanded is defined further down (#780), once verdictKind
  // exists for it to consult -- a judged-and-cleared row no longer opens
  // a drawer (see its own doc comment there).

  // The drawer's episode (#633, rounds 18-19/29): the flag's own events,
  // fetched once per flag on first open via the #29 around+window
  // lookback centred on lastSeen. Cached for the component's lifetime
  // rather than refetched per open -- a drawer that redraws its episode
  // differently each time it opens reads as noise, not evidence.
  let episodes = $state<Record<string, FirewallEvent[] | 'loading' | 'error'>>({})

  // What a flag's target is a filter *on*, per detector type -- the one
  // switch behind both the episode lookback's query params and the live
  // view's filter (#1519 folded episodeParams and filterToTarget, which
  // were this switch twice). The value comes from lib/flags.svelte.ts's
  // targetParts. Null for global_spike (the surge is the whole window)
  // and new_device (a MAC has no server-side match). Undefined for a
  // type this switch has no case for (a custom detection): the episode
  // is fetched unfiltered and "open in stream" opens the stream as it
  // is. A rule label or a device id is the whole target, never split.
  type TargetFilter = { key: 'ip' | 'port' | 'rule' | 'device'; value: string }

  function targetFilter(f: Flag): TargetFilter | null | undefined {
    const t = targetParts(f)
    switch (f.type) {
      case 'port_scan':
      case 'activity_spike':
      case 'critical_port':
      case 'outbound_anomaly':
      case 'internal_recon':
      case 'low_slow_scan':
      case 'off_hours_activity':
      case 'unexpected_mail_sender':
      case 'known_bad_ip':
      case 'repeated_drops':
        return { key: 'ip', value: t.source }
      case 'distributed_brute_force':
        return { key: 'port', value: t.port ?? t.source }
      case 'rule_spike':
      case 'stale_rule':
        return { key: 'rule', value: f.target }
      case 'device_silence':
        return { key: 'device', value: f.target }
      case 'global_spike':
      case 'new_device':
        return null
    }
  }

  function episodeParams(f: Flag): { ip?: string; port?: string; rule?: string; device?: string } {
    const tf = targetFilter(f)
    return tf ? { [tf.key]: tf.value } : {}
  }

  async function loadEpisode(f: Flag) {
    if (episodes[f.id]) return
    episodes[f.id] = 'loading'
    try {
      const res = await fetchFlagEpisode({ ...episodeParams(f), around: f.lastSeen, window: '30m', limit: 120 })
      episodes[f.id] = res.events
    } catch {
      episodes[f.id] = 'error'
    }
  }

  // #724's second click: a dial panel row's own destination, not just the
  // right tab. Consumed (cleared) the instant it's read -- same idiom as
  // topologyNavState.pendingDescend's own consumer in Topography.svelte --
  // so a later manual visit to this tab doesn't silently reopen a stale
  // drawer. Opens through loadEpisode directly, not a bare expandedId
  // assignment, since the row's drawer needs the same episode fetch a
  // click on the row itself triggers (Care, #724). Matched against
  // `active` (every open flag, not the filtered/sorted view) so a filter
  // box left over from an earlier visit can't hide the very row the dial
  // just promised to open; a flag cleared between the click and landing
  // here has nothing to match, so nothing opens -- never an error, never
  // a blank drawer.
  $effect(() => {
    const id = topologyNavState.pendingFlagId
    if (id === null) return
    topologyNavState.pendingFlagId = null
    // Either table can hold the promised row (#642): a dial can point
    // at a provisional flag as readily as a settled one.
    const f = active.find((x) => x.id === id) ?? provisionalActive.find((x) => x.id === id)
    expandedId = f?.id ?? null
    if (f) {
      // A member's drawer sits inside its campaign (#988), so the
      // campaign opens with it; nothing to do for a flag on its own.
      const c = grouped.campaigns.find((x) => x.flags.some((m) => m.id === f.id))
      if (c && !openCampaigns.includes(c.id)) openCampaigns = [...openCampaigns, c.id]
      loadEpisode(f)
    }
  })

  // #1201: the ⚑ mark's "several" case -- no single flag is the honest
  // choice, so the row hands this tab the source address to filter by
  // instead of one id (topologyNavState.pendingFlagsFilter). Consumed
  // instantly, same one-shot idiom as pendingFlagId just above.
  //
  // Nothing is opened here, not even when every matching flag cleared
  // between the click and landing (the race pendingFlagId's own comment
  // documents). The filtered table showing nothing is the true answer
  // -- those flags have been called since the click -- and opening the
  // newest flag from some other source instead would answer a question
  // the operator did not ask: they clicked one row's mark.
  $effect(() => {
    const address = topologyNavState.pendingFlagsFilter
    if (address === null) return
    topologyNavState.pendingFlagsFilter = null
    filters.where = address
  })

  // Tick positions for the episode strip, one per event, normalised
  // across the fetched span (the record's own geometry: 260-wide
  // viewBox, ticks inset 8px each side). A single event centres.
  function episodeTicks(events: FirewallEvent[]): number[] {
    const times = events
      .map((e) => new Date(e.time).getTime())
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => a - b)
    if (times.length === 0) return []
    const t0 = times[0]
    const span = times[times.length - 1] - t0
    return times.map((t) => (span === 0 ? 130 : 8 + ((t - t0) / span) * 244))
  }

  // One matched line, composed from the structured event the same way
  // the stream renders it -- raw lines are not retained, and composing
  // beats showing nothing.
  function eventLine(e: FirewallEvent): string {
    const io = [e.inInterface ? `in:${e.inInterface}` : '', e.outInterface ? `out:${e.outInterface}` : '']
      .filter(Boolean)
      .join(' ')
    const proto = e.protocol ? ` proto ${e.protocol.toUpperCase()}` : ''
    const src = e.srcIp ? `${e.srcIp}${e.srcPort ? `:${e.srcPort}` : ''}` : ''
    const dst = e.dstIp ? `${e.dstIp}${e.dstPort ? `:${e.dstPort}` : ''}` : ''
    const flow = src && dst ? `, ${src}->${dst}` : ''
    return `${formatTime(e.time)} ${e.action}|${e.ruleLabel}| ${e.chain}: ${io}${proto}${flow}`
  }

  // The labels are lib/metricsSeries.ts's wording record, already
  // imported above; this file carried a
  // second copy of the same sixteen entries until the v0.6.0 audit. The
  // record sets the flag column in caps; that is done in CSS, so the
  // label a filter matches on stays the label everything else in the
  // app uses.
  // labelFor (lib/metricsSeries.ts) turns a custom detection's type -- its
  // definition id -- into the detection's name once the definitions have
  // loaded ("Deleted detection" if it is gone), and gives any other type the
  // record does not hold back unchanged.

  // Ids this visit judged, kept in the settled or shelf table -- dimmed,
  // carrying their stamp -- rather than dropped the instant the server
  // marks them cleared (#780 item 2: "the recently-cleared list, in
  // place", staying until the tab is left). An investigate verdict needs
  // no entry here: it never sets `cleared`, so that row stays in
  // `active`/`provisionalActive` on its own.
  //
  // The list itself lives in flagsState (#961), not as this component's
  // own $state -- see flagsState.pinnedIds' doc comment for why a
  // component-local list does not survive the "watch for this" round
  // trip through the watchlist tab. onMount below clears it on a
  // genuinely fresh visit to this tab and leaves it alone on a return
  // from that detour, so a plain tab switch away and back still starts
  // the list over, same as #780 always meant.
  onMount(() => {
    if (topologyNavState.pendingFlagsReturn) {
      topologyNavState.pendingFlagsReturn = false
    } else {
      flagsState.clearPins()
    }
  })

  // Sorted by firstSeen (not the fetch response's lastSeen-desc order --
  // see internal/flags.Store.List()) so a flag's position is fixed the
  // moment it first appears. lastSeen updates on every re-fire, not just
  // creation, so sorting by it made an already-visible row you're
  // reading jump to the top of the list the instant it (or anything
  // else) re-fired on the next 5s poll. `flagsState.pinnedIds` keeps a
  // just-called row exactly here rather than letting `!f.cleared` drop
  // it (#780).
  const active = $derived(
    flagsState.list
      .filter((f) => !f.provisional && (!f.cleared || flagsState.pinnedIds.includes(f.id)))
      .sort((a, b) => new Date(b.firstSeen).getTime() - new Date(a.firstSeen).getTime()),
  )
  const cleared = $derived(flagsState.list.filter((f) => f.cleared))

  // The learning shelf's rows (#642): open *provisional* flags -- raised
  // while their judgement's baseline was still below its history floor,
  // so mikroview does not yet trust them. Kept out of `active` (and out
  // of flagsState.activeCount) so trusted and untrusted judgements are
  // never interleaved in one time-ordered list -- the issue's ruling.
  // Same fixed firstSeen order as the settled table, for the same
  // reason: a row must not jump mid-read when it re-fires. Same pinning
  // as `active` above once a shelf row is judged/cleared.
  const provisionalActive = $derived(
    flagsState.list
      .filter((f) => f.provisional && (!f.cleared || flagsState.pinnedIds.includes(f.id)))
      .sort((a, b) => new Date(b.firstSeen).getTime() - new Date(a.firstSeen).getTime()),
  )

  // "Any baseline warming" (#642, ruling amendment 1), read from the
  // flags poll itself since #768: GET /api/flags carries the answer, so
  // the shelf and the flags beside it come from one response and cannot
  // disagree while two polls are out of step. No second fetch, and no
  // role gate -- the field is viewer-readable like the rest of that
  // route (#653), so a viewer now gets the same explanation of the
  // silence anyone else does. Where the server does not answer at all
  // (no live engine) the signal is simply absent and the shelf makes no
  // claim, the app's grammar as before.
  const warming = $derived(anyBaselineWarming(flagsState))

  // The expectations ledger's own thinness (#640, the honesty line):
  // fetched once per mount, viewer-readable with no role gate. A failed
  // fetch is swallowed: absence of a claim, not a false one.
  let expectations = $state<Exclusion[] | null>(null)

  $effect(() => {
    fetchExpectations()
      .then((list) => {
        expectations = list
      })
      .catch(() => {})
  })

  // Fewer than five recorded expectations counts as "thin" -- the
  // early-noise line shows until then.
  const THIN_LEDGER = 5
  const ledgerThin = $derived(expectations !== null && expectations.length < THIN_LEDGER)

  // While the learning notice leads (#1598) the shelf is only its
  // provisional rows: no rows, no shelf, and no paragraphs of its own.
  const showShelf = $derived(warming ? provisionalActive.length > 0 : provisionalActive.length > 0 || ledgerThin)

  // The verdicts (#640, in #780's row column): offered on every open
  // row, settled or shelf -- the backend takes a verdict on any flag, so
  // this is not gated on `provisional` the way the old drawer-only
  // buttons were (#688's own recorded gap). A row's `CALL IT` cell shows
  // the flag's own verdict, or null while it is still unjudged. Every
  // judged state is now a real verdict on the flag, so there is nothing
  // to track client-side to know what a stamped row was called.
  function verdictKind(f: Flag): Verdict | null {
    return f.verdict ?? null
  }

  // A judged flag that was cleared by its verdict is done with: it wears
  // its stamp and its undo. An investigated one is not -- it is open and
  // being worked on, so its cell keeps offering chips (expected ·
  // resolved) instead.
  function isDone(kind: Verdict | null): boolean {
    return kind !== null && kind !== 'investigate'
  }

  // A cleared, judged row is inert (round 35's `close(r)`): its caret is
  // gone from the CALL IT cell (see the flagRows snippet below), so a
  // click elsewhere on the row must not still open a drawer nothing
  // points back to. An investigated row keeps both.
  function toggleExpanded(f: Flag) {
    if (isDone(verdictKind(f))) return
    expandedId = expandedId === f.id ? null : f.id
    if (expandedId === f.id) loadEpisode(f)
  }

  // The drawer's note box (#1232), while it is being typed. Write first,
  // judge second: the text exists on the client before any verdict does,
  // so it cannot live on the flag until one is chosen -- it is held here
  // by flag id and sent with the verdict click. Once a verdict exists the
  // flag itself carries the note and the box saves through editNote on
  // blur, so a draft here is only ever ahead of the server for as long
  // as the operator is still typing.
  let noteDrafts = $state<Record<string, string>>({})

  function noteText(f: Flag): string {
    return noteDrafts[f.id] ?? f.note ?? ''
  }

  // The box grows with what is in it and the drawer grows with the box,
  // everything below moving down (the owner's ruling: "the drawer just
  // gets taller vertically"). Height is set through the CSSOM rather
  // than a style attribute, which this app's CSP refuses (#659).
  function autogrow(el: HTMLTextAreaElement) {
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    el.addEventListener('input', fit)
    fit()
    return {
      destroy() {
        el.removeEventListener('input', fit)
      },
    }
  }

  // Saving an edit to a note a verdict already carries. Only after a
  // verdict: before one, what is in the box travels with the click that
  // makes it, so there is nothing to save yet.
  async function saveNote(f: Flag) {
    const text = noteText(f)
    if (!f.verdict || text === (f.note ?? '')) return
    error = null
    try {
      await flagsState.editNote(f.id, text)
      delete noteDrafts[f.id]
    } catch (err) {
      reportFailure('Could not save the note', err)
    }
  }

  async function callVerdict(f: Flag, verdict: 'expected' | 'checked' | 'resolved') {
    error = null
    // Pinned *before* the call, not after: flagsState.judgeAndClear
    // flips `cleared` optimistically the instant it runs, synchronously,
    // well before its own network request resolves. Pinning only on
    // success left a window where `!f.cleared` alone decided whether the
    // row stayed in `active`/`provisionalActive` -- it did not, so the
    // row (and the whole shelf section, if this was its last one)
    // vanished for the round trip and reappeared as a fresh element
    // once the response landed, rather than staying put for the flash.
    flagsState.pin(f.id)
    if (expandedId === f.id) expandedId = null
    // What was written in the drawer goes with the click (#1232). The
    // draft is dropped only once the call actually succeeds: on success
    // the flag carries the note, so a draft left behind would claim
    // there was still unsent work when there is not -- but deleting it
    // before the await, win or lose, threw away what the operator typed
    // on a failed call too, with judgeAndClear's own revert leaving
    // noteText(f) nothing to fall back to but the flag's pre-verdict
    // note. Held in `note` either way, so a retry sends the same text.
    const note = noteText(f)
    try {
      await flagsState.judgeAndClear(f.id, verdict, note)
      delete noteDrafts[f.id]
    } catch (err) {
      unpinIfOpen(f.id)
      reportFailure('Could not record the verdict', err)
    }
  }

  // A failed call must not unpin a row a later change (#1841) still shows
  // as judged. Cleared with no verdict (someone else cleared it) is not
  // judged here: that row leaves the table too.
  function unpinIfOpen(id: string) {
    const row = flagsState.list.find((x) => x.id === id)
    if (!(row?.cleared && row.verdict)) flagsState.unpin(id)
  }

  async function callInvestigate(f: Flag) {
    error = null
    const note = noteText(f)
    try {
      await flagsState.judgeInvestigate(f.id, authState.username ?? '', note)
      delete noteDrafts[f.id]
    } catch (err) {
      reportFailure('Could not record the verdict', err)
    }
  }

  async function undoCall(f: Flag) {
    error = null
    try {
      await flagsState.undoVerdict(f.id)
      // Not if a verdict clicked after this undo is still under way.
      unpinIfOpen(f.id)
      // Undoing the verdict discards its note (the owner's ruling), so
      // the box empties with it rather than holding words the server
      // has just dropped.
      delete noteDrafts[f.id]
    } catch (err) {
      // Left pinned: flagsState.undoVerdict reverts its own optimistic
      // reopen on failure, so the flag is still exactly as done as it
      // was before this click -- unpinning it here would drop the row
      // from the table out from under a stamp that is still true.
      reportFailure('Could not undo the verdict', err)
    }
  }

  // The honest cleared state (round 26, drawn as `.caempty` in round
  // 29): when nothing is open, say when the last clear happened rather
  // than pretending nothing ever fired. Null when no flag has ever been
  // cleared -- then "nothing open" is the whole truth and carries no
  // timestamp.
  const lastClearedAt = $derived.by((): string | null => {
    let latest: string | null = null
    for (const f of cleared) {
      if (f.clearedAt && (!latest || new Date(f.clearedAt) > new Date(latest))) latest = f.clearedAt
    }
    return latest
  })

  // The age column (#688, round 29/30's `#s7`): the record writes a bare
  // "<number> <unit>" -- no "ago" suffix, and no seconds unit ever
  // appears there (its youngest flag is `6 m`). That is the same
  // spaced-letter idiom the record uses for every other duration on the
  // scene (the scene-bar's own `15 m`/`1 h`/`24 h`/`14 d` span picker),
  // so seconds gets the same "N s" shape rather than "just now" or a
  // borrowed "Xs ago" -- sub-minute is still a number, not a phrase.
  // Local wording (#688: never "now") over the shared lib/format.ts step,
  // ageParts: formatRelative is the "ago" phrasing other views (Fleet's
  // last-seen) still want.
  function formatFlagAge(iso: string, nowMs: number): string {
    const t = new Date(iso).getTime()
    if (Number.isNaN(t)) return iso
    const deltaMs = Math.max(0, nowMs - t)
    const { n, unit } = ageParts(deltaMs / 1000)
    return `${n} ${unit}`
  }

  function clearedWhen(iso: string): string {
    const d = new Date(iso)
    const now = new Date()
    const sameDay =
      d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    return sameDay ? `today at ${formatHM(iso)}` : formatTime(iso)
  }

  // Every column sorts and filters (#649) -- the record's own table does
  // both from the column heads themselves: clicking a head sorts by it,
  // again to reverse, and the quiet dashed row inside the head group
  // narrows the list. Age defaults to newest-first, reproducing the
  // fixed order `active` used to be stuck with.
  type FlagSortKey = 'type' | 'where' | 'evidence' | 'count' | 'age'
  let sortKey = $state<FlagSortKey>('age')
  let sortDir = $state<SortDir>('asc')
  let filters = $state({ type: '', where: '', evidence: '', count: '', age: '' })

  // The by-type strip (#988, round 47): one cell per type with something
  // open, its count, and a bar of that count against the largest. It
  // counts what the table holds -- open, settled flags, not the engine
  // room's hourly episodes -- because a click on a cell filters this
  // table, and the two must agree. A judged row leaves the count the
  // moment its stamp lands; the strip is gone at zero.
  const byType = $derived.by(() => {
    const counts = new Map<FlagType, number>()
    for (const f of active) if (!isDone(verdictKind(f))) counts.set(f.type, (counts.get(f.type) ?? 0) + 1)
    const rank = (t: FlagType) => {
      const i = FLAG_TYPE_ORDER.indexOf(t)
      return i === -1 ? FLAG_TYPE_ORDER.length : i
    }
    const cells = [...counts].map(([type, n]) => ({ type, n }))
    cells.sort((a, b) => b.n - a.n || rank(a.type) - rank(b.type))
    return {
      cells,
      total: cells.reduce((n, c) => n + c.n, 0),
      max: Math.max(1, ...cells.map((c) => c.n)),
    }
  })

  // The picked cell: the FLAG filter reads the type's label so the
  // filter row says what the table is narrowed to, and typing anything
  // else there unpicks the cell (the effect below). A pick matches the
  // type exactly rather than by the label's substring, so "Port scan"
  // never also keeps "Low-and-slow port scan".
  let pickedType = $state<FlagType | null>(null)

  // The label the picked cell last wrote into the filter. Not reactive: it
  // only tells the effect below whether the text is still the pick's own.
  let pickedLabel = ''

  function pickType(t: FlagType) {
    pickedType = pickedType === t ? null : t
    pickedLabel = pickedType ? labelFor(pickedType) : ''
    filters.type = pickedLabel
  }

  // Typing over the filter unpicks; the pick's own label changing under it
  // (a custom detection's name arriving) moves the text along instead.
  $effect(() => {
    if (!pickedType) return
    if (filters.type !== pickedLabel) {
      pickedType = null
      return
    }
    const now = labelFor(pickedType)
    if (now !== pickedLabel) {
      pickedLabel = now
      filters.type = now
    }
  })

  // The last of a picked type judged away: nothing left to show, so the
  // pick clears rather than leaving an empty table under a dimmed strip.
  $effect(() => {
    if (pickedType && !byType.cells.some((c) => c.type === pickedType)) {
      pickedType = null
      filters.type = ''
    }
  })

  function toggleSort(key: FlagSortKey) {
    if (sortKey === key) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc'
    } else {
      sortKey = key
      sortDir = 'asc'
    }
  }

  function dirGlyph(key: FlagSortKey): string {
    if (sortKey !== key) return ''
    return sortDir === 'asc' ? '▲' : '▼'
  }

  // #1304 E9: matchesFilter's arguments are evaluated eagerly, so
  // `matchesFilter(formatFlagAge(x, appState.now), filters.age)` used to
  // read the clock on every flag/campaign, on every call, whether or not
  // an age filter was even set -- which made `rows` below (the whole
  // filter-and-sort pass) a dependency of the clock, rerunning in full on
  // every tick regardless of whether any flag or filter had actually
  // changed. Short-circuited: with no age filter (the common case), this
  // never touches appState.now at all.
  function ageMatches(lastSeen: string, query: string): boolean {
    return !query.trim() || matchesFilter(formatFlagAge(lastSeen, appState.now), query)
  }

  function flagMatches(f: Flag): boolean {
    return (
      (pickedType ? f.type === pickedType : matchesFilter(labelFor(f.type), filters.type)) &&
      matchesFilter(f.target, filters.where) &&
      matchesFilter(f.detail, filters.evidence) &&
      matchesFilter(String(f.count), filters.count) &&
      ageMatches(f.lastSeen, filters.age)
    )
  }

  // Campaigns (#988, round 47): the flags one source IP raised inside one
  // 30-minute window, whatever their types, fold into one row -- see
  // buildCampaigns for the rule. Built from `active` rather than the
  // filtered list so a filter can find a member inside a campaign whose
  // own row says nothing matching.
  const grouped = $derived(buildCampaigns(active))

  // The campaign row's own cells, as the filters and sorts read them: the
  // FLAG cell says campaign and how many, WHERE is the source, EVIDENCE
  // is one word per type inside then the span, COUNT the sum, AGE from
  // the oldest flag.
  const campaignTypes = (c: Campaign): FlagType[] => [...new Set(c.flags.map((f) => f.type))]
  const campaignLabel = (c: Campaign) => `campaign ${c.flags.length} flags`
  const campaignEvidence = (c: Campaign) =>
    `${campaignTypes(c)
      .map((t) => labelFor(t))
      .join(' ')} ${campaignSpan(c)}`

  // "13:28 → still arriving", or "13:28 → 13:50" once the last flag has
  // been quiet for RECENT_MS -- the same ten-minute clock the drawer's
  // episode shape keeps.
  function campaignSpan(c: Campaign): string {
    const end = new Date(c.lastSeen).getTime()
    const arriving = appState.now - end < RECENT_MS
    return `${formatHM(c.firstSeen)} → ${arriving ? 'still arriving' : formatHM(c.lastSeen)}`
  }

  // Same eager-argument trap as ageMatches above: campaignEvidence pulls
  // in campaignSpan's live "still arriving" check, so computing it
  // unconditionally would put the same clock dependency back via the
  // evidence filter instead of the age one.
  function evidenceMatches(c: Campaign, query: string): boolean {
    return !query.trim() || matchesFilter(campaignEvidence(c), query)
  }

  function campaignMatches(c: Campaign): boolean {
    return (
      (pickedType ? false : matchesFilter(campaignLabel(c), filters.type)) &&
      matchesFilter(c.ip, filters.where) &&
      evidenceMatches(c, filters.evidence) &&
      matchesFilter(String(c.count), filters.count) &&
      ageMatches(c.firstSeen, filters.age)
    )
  }

  // Which campaigns the operator has opened to their members. A click
  // toggles; a filter that matches only members opens the campaign to
  // just those regardless (see `rows`), and closing it again is the
  // filter's to clear.
  let openCampaigns = $state<string[]>([])

  function toggleCampaign(c: Campaign) {
    openCampaigns = openCampaigns.includes(c.id) ? openCampaigns.filter((id) => id !== c.id) : [...openCampaigns, c.id]
  }

  type Row = { kind: 'flag'; flag: Flag } | { kind: 'campaign'; campaign: Campaign; members: Flag[]; open: boolean }

  // The sort reads a campaign by its own cells, except age: a campaign
  // sits where its newest flag would, so it is as current as its last
  // flag even though the AGE column counts from its first.
  function compareFlags(a: Flag, b: Flag): number {
    switch (sortKey) {
      case 'type':
        return compareText(labelFor(a.type), labelFor(b.type), sortDir)
      case 'where':
        return compareText(a.target, b.target, sortDir)
      case 'evidence':
        return compareText(a.detail, b.detail, sortDir)
      case 'count':
        return compareNumeric(a.count, b.count, sortDir)
      case 'age':
        return compareAge(new Date(a.firstSeen).getTime(), new Date(b.firstSeen).getTime())
    }
  }

  // Elapsed time since firstSeen -- ascending means smallest elapsed
  // (newest) first, the default that reproduces the fixed order `active`
  // used to be stuck with.
  //
  // #1304 E9: `appState.now - aMs` vs `appState.now - bMs` used to read
  // the clock to compute this, but `now` is common to both sides of the
  // comparison and cancels out of it -- comparing elapsed time is the
  // same as comparing the timestamps directly (just flipped: smaller
  // elapsed is a *larger* timestamp). Written this way so sorting by age
  // never touches appState.now, which used to make the whole
  // filter-and-sort pass (`rows`) a clock dependency, rerunning on every
  // tick even when no flag or filter had changed.
  function compareAge(aMs: number, bMs: number): number {
    return compareNumeric(bMs, aMs, sortDir)
  }

  const newestMs = (c: Campaign) => Math.max(...c.flags.map((f) => new Date(f.firstSeen).getTime()))

  function rowSortText(r: Row): string {
    if (r.kind === 'flag') {
      const f = r.flag
      return sortKey === 'type' ? labelFor(f.type) : sortKey === 'where' ? f.target : f.detail
    }
    const c = r.campaign
    return sortKey === 'type' ? campaignLabel(c) : sortKey === 'where' ? c.ip : campaignEvidence(c)
  }

  function compareRows(a: Row, b: Row): number {
    switch (sortKey) {
      case 'count':
        return compareNumeric(a.kind === 'flag' ? a.flag.count : a.campaign.count, b.kind === 'flag' ? b.flag.count : b.campaign.count, sortDir)
      case 'age':
        return compareAge(
          a.kind === 'flag' ? new Date(a.flag.firstSeen).getTime() : newestMs(a.campaign),
          b.kind === 'flag' ? new Date(b.flag.firstSeen).getTime() : newestMs(b.campaign),
        )
      default:
        return compareText(rowSortText(a), rowSortText(b), sortDir)
    }
  }

  // A campaign shows when its own row matches, or when any flag inside
  // it does -- and when only members match, it opens to just those. A
  // flag on its own shows when it matches, as before.
  const rows = $derived.by((): Row[] => {
    const out: Row[] = []
    for (const f of grouped.singles) if (flagMatches(f)) out.push({ kind: 'flag', flag: f })
    for (const c of grouped.campaigns) {
      const own = campaignMatches(c)
      const hits = c.flags.filter(flagMatches)
      if (!own && hits.length === 0) continue
      const members = own ? [...c.flags] : hits
      members.sort(compareFlags)
      out.push({ kind: 'campaign', campaign: c, members, open: own ? openCampaigns.includes(c.id) : true })
    }
    out.sort(compareRows)
    return out
  })

  // The number of flags the filters leave, campaign members included --
  // what "no flags match" is deciding on.
  const shownCount = $derived(rows.reduce((n, r) => n + (r.kind === 'flag' ? 1 : r.members.length), 0))

  // Why these are one campaign, in a sentence under the row: the rule,
  // then -- when the same source has a flag outside the window -- the
  // nearest such flag and how far off it sits, so the other half of the
  // rule is visible on the same screen.
  //
  // #1304 E10: this used to be a function called once per rendered
  // campaign row, each call scanning the *entire* `active` list to find
  // its own nearest same-IP outsider -- with C campaigns open, that's C
  // full scans of every open flag on every render. activeBySourceIp
  // below groups every active flag by source IP in one pass; each
  // campaign then only walks the (typically tiny) group sharing its own
  // IP, and campaignRules builds every campaign's summary in that same
  // one pass rather than the template calling back in per row.
  const activeBySourceIp = $derived.by(() => {
    const byIp = new Map<string, Flag[]>()
    for (const f of active) {
      const ip = extractSourceIp(f.target)
      if (ip === null) continue
      const list = byIp.get(ip)
      if (list) list.push(f)
      else byIp.set(ip, [f])
    }
    return byIp
  })

  const campaignRules = $derived.by(() => {
    const out = new Map<string, { rule: string; outsider: string | null }>()
    for (const c of grouped.campaigns) out.set(c.id, campaignRuleFor(c))
    return out
  })

  function campaignRuleFor(c: Campaign): { rule: string; outsider: string | null } {
    const n = c.flags.length
    const rule = `one source, ${spellCount(n)} ${n === 1 ? 'flag' : 'flags'}, each inside 30 minutes of the last`
    const start = new Date(c.firstSeen).getTime()
    const end = new Date(c.lastSeen).getTime()
    let nearest: { flag: Flag; gapMs: number } | null = null
    for (const f of activeBySourceIp.get(c.ip) ?? []) {
      if (c.flags.includes(f)) continue
      const fs = new Date(f.firstSeen).getTime()
      const fe = new Date(f.lastSeen).getTime()
      const gapMs = fs > end ? fs - end : start - fe
      if (!nearest || gapMs < nearest.gapMs) nearest = { flag: f, gapMs }
    }
    if (!nearest) return { rule, outsider: null }
    const f = nearest.flag
    return {
      rule,
      outsider: `${c.ip}'s ${labelFor(f.type).toUpperCase()} at ${formatHM(f.firstSeen)} is ${formatFlagAge(new Date(appState.now - nearest.gapMs).toISOString(), appState.now)} from these, so it keeps its own row.`,
    }
  }

  // Small counts in words, the way the rule line reads ("three flags").
  function spellCount(n: number): string {
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
    return words[n] ?? String(n)
  }

  // The campaign's CALL IT (#988): a call on the row calls every flag
  // inside it, each through its own path, so each dims or stamps exactly
  // as it would alone. The row reads for the set only while every member
  // says the same thing -- undo one member on its own and the campaign
  // is back to offering chips for what is still open.
  function campaignKind(members: Flag[]): Verdict | null {
    const first = verdictKind(members[0])
    return first !== null && members.every((m) => verdictKind(m) === first) ? first : null
  }

  function campaignDone(members: Flag[]): boolean {
    return members.every((m) => isDone(verdictKind(m)))
  }

  async function callCampaign(c: Campaign, verdict: 'expected' | 'checked' | 'resolved') {
    // #1839: the campaign closes at the click, and the members are called
    // together, so the line beneath it shows the stamp at once. The
    // buttons that were clicked go with the call; focus moves to undo as
    // it appears (claimFocus).
    openCampaigns = openCampaigns.filter((id) => id !== c.id)
    if (viewportState.isNarrow) focusWanted = `cundo-${c.id}`
    await Promise.all(c.flags.filter((m) => !isDone(verdictKind(m))).map((m) => callVerdict(m, verdict)))
    // A failed call leaves no undo to focus: do not take the focus later.
    await tick()
    focusWanted = null
  }

  // The one element that should take focus as it appears (#1839), unless the
  // operator has moved on: the clicked button is gone, so nothing holds it.
  let focusWanted: string | null = null
  function claimFocus(node: HTMLElement) {
    if (node.id !== focusWanted) return
    focusWanted = null
    const at = document.activeElement
    if (!at || at === document.body || node.closest('tr')?.contains(at)) node.focus()
  }

  async function investigateCampaign(c: Campaign) {
    for (const m of c.flags) if (verdictKind(m) === null) await callInvestigate(m)
  }

  async function undoCampaign(c: Campaign) {
    // #1839: undo goes with the line beneath; focus goes back to the caret.
    if (viewportState.isNarrow) document.getElementById(`copen-${c.id}`)?.focus()
    await Promise.all(c.flags.filter((m) => isDone(verdictKind(m))).map((m) => undoCall(m)))
  }

  // What a flag's target actually *is* varies by detector -- most are a
  // plain source IP, but distributed_brute_force is keyed by port,
  // rule_spike/stale_rule by rule label, repeated_drops by
  // "ip -> port N", device_silence by a device ID, and global_spike has
  // no filterable target at all. new_device's target is a MAC address
  // (see internal/flags.TypeNewDevice) -- the live view's Filters has no
  // MAC field to filter on, so it's not filterable either.
  function isFilterable(f: Flag): boolean {
    return f.type !== 'global_spike' && f.type !== 'new_device'
  }

  function filterToTarget(f: Flag) {
    const tf = targetFilter(f)
    if (tf === null) return
    if (tf) appState.setFilter(tf.key === 'ip' ? 'srcQuery' : tf.key, tf.value)
    appState.view = 'live'
  }

  // "where" (#678): every named where is a link into the topography at
  // its sensible level, not the stream -- filterToTarget above is what
  // the drawer's "open in stream" still uses. extractSourceIp already
  // knows which target shapes are a single IP (see its own doc comment);
  // when one resolves to a zone mikroview has actually observed, this
  // hands that zone/host off to Topography.svelte's own reach (see
  // topologyNav.svelte.ts) so the map opens straight into it. A target
  // with no resolvable IP (a rule label, "global", a MAC, a port) or one
  // outside every known zone still lands on the map itself -- the map's
  // own "degrades honestly" stance, never a wrong guess.
  function openWhere(f: Flag) {
    openWhereIp(extractSourceIp(f.target))
  }

  // Whose usual the drawer's rating measures against (#1231; #988's
  // scored line before it): the host for a
  // per-source flag, the rule for a rule spike, the whole network for a
  // global one.
  function scoredSubject(f: Flag): string {
    if (f.type === 'global_spike') return "the network's"
    if (f.type === 'rule_spike' || f.type === 'stale_rule') return `rule ${f.target}'s`
    return `${extractSourceIp(f.target) ?? f.target}'s`
  }

  function openWhereIp(ip: string | null) {
    if (ip) {
      const zone = zonesState.zones.find((z) => {
        if (!z.cidr) return false
        const cidr = parseCidr(z.cidr)
        return cidr ? addressInCidr(ip, cidr) : false
      })
      if (zone) {
        const host = zone.hosts.find((h) => h.ip === ip)?.label ?? ip
        topologyNavState.requestHost(zone.id, host, ip)
      }
    }
    appState.view = 'topography'
  }

</script>

<div class="flags-page">
  <div class="flags scrollbar" use:scrollFades>
    {#if error}
      <FailureLine text={error} />
    {/if}

    <!-- No heading over the table (#697/#700): round 30 draws the flags
         panel as a bare table under the bar, and the count already
         lives in the bar's own ⚑ mark. The name survives for screen
         readers, where it is not competing for space. -->
    <!-- The learning notice (#1598, owner verdict 2b): while the server
         says baselines are warming, one notice leads the panel, ahead
         of the by-type strip, the table and "Nothing open". Not a flag,
         so neither alarm nor advisory ink: the shelf's hatch and the
         neutral rule. No dismiss -- it ends when the server says so. -->
    {#if warming}
      <div class="lnote" role="status">
        <div class="lmain">
          <b>MikroView is still learning what is normal here.</b>
          <span>Flags will be noisy until it has. Judge each flag and the inbox settles.</span>
        </div>
        {#if provisionalActive.length > 0}
          <a class="ljump" href="#learning-shelf"
            ><b>{provisionalActive.length} provisional</b> {provisionalActive.length === 1 ? 'flag' : 'flags'} on the learning shelf
            <i aria-hidden="true">↓</i></a
          >
        {/if}
      </div>
    {/if}

    <section aria-label="Active flags ({active.length})">
      {#if active.length === 0}
        <!-- The honest cleared state (round 26, drawn as `.caempty` in
             round 29's scene): zero open is a fact with a history, not a
             blank. When something was cleared, say when, and stand by
             the audit-log promise the clear-all bubble makes. -->
        <div class="caempty">
          <span class="cae-mark">✓</span>
          <div>
            <b>Nothing open.</b>
            {#if lastClearedAt}
              Cleared {clearedWhen(lastClearedAt)} — they keep their place{#if isAdminOrOpen}&nbsp;in the
                <button class="olink" onclick={() => (appState.view = 'audit')}>audit log</button>{/if}.
            {:else if provisionalActive.length > 0}
              <!-- "Nothing has been flagged yet" cannot sit above an
                   occupied shelf (#642, ruling amendment 3): something
                   plainly fired, it just is not trusted yet. -->
              What has fired so far is not yet trusted — it sits on the learning shelf below.
            {:else}
              Nothing has been flagged yet.
            {/if}
          </div>
        </div>
      {:else}
        <!-- Flags by type (#988, round 47): a strip across the table's
             width, above the column heads -- one labelled cell per type
             with something open, its count, and a single-hue bar of that
             count against the largest. Identity is the label, never the
             ink: the six family inks are a warm family that only the
             label tells apart (the round's validator failed a stacked
             bar on exactly that), so nothing here is decoded by colour
             alone. Click a cell and the table narrows to that type;
             again, and it clears. -->
        {#if byType.total > 0}
          <div class="bytype" aria-label="Open flags by type — click a type to filter the table to it">
            <span class="btl">by type · <b>{byType.total}</b> open</span>
            <!-- #1727 item 4: the total as a figure of its own, and (as
                 --share on each cell) each type's share of the open flags,
                 for a theme that sets the strip as a column; this
                 stylesheet hides the figure and reads no --share. -->
            <span class="by"><b>{byType.total}</b> <span class="lab">open flags</span></span>
            <div class="btcells" class:picked={pickedType !== null}>
              {#each byType.cells as cell (cell.type)}
                {@const fam = familyOf(cell.type)}
                <button
                  class="btc"
                  data-fam={famId(fam)}
                  class:on={pickedType === cell.type}
                  style="--ti: {fam.ink}; --share: {Math.round((100 * cell.n) / byType.total)}"
                  aria-pressed={pickedType === cell.type}
                  onclick={() => pickType(cell.type)}
                >
                  <span class="btn"><span><i>{fam.mark}</i>{labelFor(cell.type)}</span><b>{cell.n}</b></span>
                  <span class="btbar"><span style="width: {Math.round((100 * cell.n) / byType.max)}%"></span></span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
        <!-- The ratified table (#688, round 29's `#s7`): flag · where ·
             evidence · count · age, then the disclosure. Both the sort
             (the head) and the filter (the quiet dashed row beneath it)
             live in the head group, as the record's own table has
             them. -->
        <!-- #1727 item 4: the table's own page, so a theme can set it
             beside the by-type strip as a pane of its own -->
        <div class="flags-page">
        <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
        <table role="table" class="ftable">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">
                <button class="sorth" class:on={sortKey === 'type'} onclick={() => toggleSort('type')}>
                  flag <span class="dir">{dirGlyph('type')}</span>
                </button>
              </th>
              <th role="columnheader">
                <button class="sorth" class:on={sortKey === 'where'} onclick={() => toggleSort('where')}>
                  where <span class="dir">{dirGlyph('where')}</span>
                </button>
              </th>
              <th role="columnheader">
                <button class="sorth" class:on={sortKey === 'evidence'} onclick={() => toggleSort('evidence')}>
                  evidence <span class="dir">{dirGlyph('evidence')}</span>
                </button>
              </th>
              <th role="columnheader" class="num">
                <button class="sorth" class:on={sortKey === 'count'} onclick={() => toggleSort('count')}>
                  count <span class="dir">{dirGlyph('count')}</span>
                </button>
              </th>
              <!-- class="age" only so the head can carry #1150's width
                   floor beside COUNT's; it says nothing about alignment,
                   which is why it is not `num`. -->
              <th role="columnheader" class="age">
                <button class="sorth" class:on={sortKey === 'age'} onclick={() => toggleSort('age')}>
                  age <span class="dir">{dirGlyph('age')}</span>
                </button>
              </th>
              <!-- CALL IT (#780 item 1): no filter input under this head --
                   verdicts are given, not searched. Blank for a viewer,
                   who gets no chips to call anything with. -->
              <th role="columnheader" class="vc">{canEdit ? 'call it' : ''}</th>
            </tr>
            <tr role="row" class="filters">
              <td role="cell"><input bind:value={filters.type} placeholder={viewportState.isMobile ? 'flag type' : 'filter'} aria-label="Filter by flag type" /></td>
              <td role="cell"><input bind:value={filters.where} placeholder={viewportState.isMobile ? 'where' : 'filter'} aria-label="Filter by where" /></td>
              <td role="cell"><input bind:value={filters.evidence} placeholder={viewportState.isMobile ? 'evidence' : 'filter'} aria-label="Filter by evidence" /></td>
              <td role="cell"><input bind:value={filters.count} placeholder={viewportState.isMobile ? 'count' : 'filter'} aria-label="Filter by count" /></td>
              <td role="cell"><input bind:value={filters.age} placeholder={viewportState.isMobile ? 'age' : 'filter'} aria-label="Filter by age" /></td>
              <td role="cell"></td>
            </tr>
          </thead>
          {#if active.length > 0}
            <tbody role="rowgroup">
              {#if shownCount === 0}
                <tr role="row">
                  <td role="cell" class="empty" colspan="6">No flags match these filters.</td>
                </tr>
              {/if}
              {#each rows as r (r.kind === 'flag' ? r.flag.id : r.campaign.id)}
                {#if r.kind === 'flag'}
                  {@render flagRows(r.flag, false)}
                {:else}
                  {@render campaignRow(r.campaign, r.members, r.open)}
                  {#if r.open}
                    {#each r.members as m (m.id)}
                      {@render flagRows(m, false, true)}
                    {/each}
                  {/if}
                {/if}
              {/each}
            </tbody>
          {/if}
        </table>
        </div>
      {/if}
    </section>

    <!-- The learning shelf (#642): the bounded region for provisional
         flags, below the settled table -- an untrusted item never
         outranks a trusted one -- and never a fourth docket tab, which
         would hide the learning state from the very person reviewing
         flags. Present when it has rows, or, once no baseline is
         warming, while the ledger is thin (showShelf); absent
         otherwise, as everywhere else in the app (#653). -->
    {#if showShelf}
      <section class="shelf" id="learning-shelf" aria-label="Learning shelf ({provisionalActive.length} provisional)">
        <h2 class="shelf-head">
          learning
          {#if provisionalActive.length > 0}
            <span class="shelf-count">— {provisionalActive.length} provisional</span>
          {/if}
        </h2>
        <!-- "Honesty at the start" (#640): while the ledger is thin,
             the inbox says so, rather than leaving a noisy start
             unexplained until the operator has taught it enough to
             quiet down. -->
        {#if !warming && ledgerThin && expectations}
          <p class="shelf-honest">
            Flags will be noisy until MikroView has learned what is normal here — {expectations.length}
            {expectations.length === 1 ? 'expectation' : 'expectations'} recorded so far. Judge each flag and the inbox
            settles.
          </p>
        {/if}
        {#if provisionalActive.length > 0}
          <!-- The same five ratified columns as the settled table, so
               the two read as one surface; no sort or filter row -- a
               shelf is a holding area, not a second ledger. -->
          <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
          <table role="table" class="ftable">
            <thead role="rowgroup">
              <tr role="row" class="shelf-heads">
                <th role="columnheader">flag</th>
                <th role="columnheader">where</th>
                <th role="columnheader">evidence</th>
                <th role="columnheader" class="num">count</th>
                <th role="columnheader" class="age">age</th>
                <th role="columnheader" class="vc">{canEdit ? 'call it' : ''}</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {#each provisionalActive as f (f.id)}
                {@render flagRows(f, true)}
              {/each}
            </tbody>
          </table>
        {/if}
      </section>
    {/if}
  </div>
</div>

<!-- The verdict trio (#780, #640), in one place because #1150 draws it
     in two: the row's own CALL IT cell at desktop width, and the row's
     drawer below 1300px where that cell has no room left. A fresh flag
     offers expected · checked · investigate; one already being
     investigated offers expected · resolved, the two ways that story
     can end. Every click stops propagating -- in the cell it would
     toggle the drawer, in the drawer it would close it. -->
{#snippet verdictChips(f: Flag, kind: Verdict | null)}
  <span class="vrow">
    <button
      class="v expected"
      title="Normal for this host, at this size — clears the flag and stops it firing again below 1.5× this size"
      onclick={(ev) => {
        ev.stopPropagation()
        callVerdict(f, 'expected')
      }}><i>✓</i>expected</button
    >
    {#if kind === 'investigate'}
      <button
        class="v resolved"
        title="Dealt with — clears the flag; if the same circumstances recur it comes back"
        onclick={(ev) => {
          ev.stopPropagation()
          callVerdict(f, 'resolved')
        }}><i>✦</i>resolved</button
      >
    {:else}
      <button
        class="v checked"
        title="Looked at, fine this time — clears the flag, and a re-fire will say when you checked"
        onclick={(ev) => {
          ev.stopPropagation()
          callVerdict(f, 'checked')
        }}><i>~</i>checked</button
      >
      <button
        class="v investigate"
        title="Of concern — records the verdict; the flag stays open while you look"
        onclick={(ev) => {
          ev.stopPropagation()
          callInvestigate(f)
        }}><i>✱</i>investigate</button
      >
    {/if}
  </span>
{/snippet}

{#snippet flagRows(f: Flag, provisional: boolean, member: boolean = false)}
  {@const family = familyOf(f.type)}
  {@const open = expandedId === f.id}
  {@const ep = episodes[f.id]}
  {@const kind = verdictKind(f)}
  {@const returning = returningNoteFor(f)}
  <!-- #1199: extractSourceIp(f.target) is already this flag's one
       public-ish address -- the same value openWhere/watchThisSource/
       scoredSubject above key off -- so the flag beside "where" and the
       drawer's lookup button read off it rather than re-deriving it. -->
  {@const publicIp = extractSourceIp(f.target)}
  {@const flagEmoji = countryFlag(f.country)}
  <!-- A campaign's member (#988) is this same row, one step in, with a
       dash where the step is; its drawer is the round 29 drawer
       verbatim. -->
  <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
  <tr role="row"
    class="frow"
    data-fam={famId(family)}
    class:mem={member}
    class:open
    class:provisional
    class:struck={kind !== null}
    class:fdone={isDone(kind)}
    class:investigating={kind === 'investigate'}
    class:expected={kind === 'expected'}
    class:checked={kind === 'checked'}
    class:investigate={kind === 'investigate'}
    class:resolved={kind === 'resolved'}
    style="--ft: {family.ink}"
    onclick={() => toggleExpanded(f)}
  >
    <!-- The row carries the type alone (#1231, round 58). #988 put the
         detector's 0-100 here beside the type and #1167 put the word
         "scored" in front of it; the owner still read it as an event
         count -- a bare figure in the FLAG column, one column family
         away from COUNT's "26x". It is a rating, so it now lives in the
         drawer where there is room to say so and colour it (see the
         `.conf` block under the sparkline below). -->
    <td role="cell" class="fmark" title="{family.mark} {labelFor(f.type)}"
      >{family.mark} {labelFor(f.type)}{#if provisional}<span class="ptag">provisional</span>{/if}</td
    >
    <td role="cell" class="k">
      {#if isFilterable(f)}
        <button
          class="wl"
          title="Open {f.target} in the topography"
          onclick={(ev) => {
            ev.stopPropagation()
            openWhere(f)
          }}
        >
          {f.target}
        </button>
      {:else}
        <span class="wl-plain">network-wide</span>
      {/if}
      {#if flagEmoji}<span class="geo">{flagEmoji}</span>{/if}
    </td>
    <td role="cell" class="ev">
      {f.detail}
      {#if returning}
        <!-- A flag that has been here before says so where its evidence
             is (#640): the numbers an expectation recorded against what
             this firing actually did, or the date the last look reached
             a conclusion. See returningNoteFor for the wording, which is
             the issue's own. -->
        <span class="returned">{returning}</span>
      {/if}
    </td>
    <td role="cell" class="num">{f.count}×</td>
    <td role="cell" class="t">{formatFlagAge(f.lastSeen, appState.now)}</td>
    <td role="cell" class="vc">
      <!-- CALL IT (#780, #640): a stamp and its undo once the flag has
           been judged and cleared, chips while it is still open. A fresh
           flag offers expected · checked · investigate; one already
           being investigated offers expected · resolved, the two ways
           that story can end. A chip/undo click never toggles the
           drawer, same stopPropagation guard the "where" link and caret
           already use above. -->
      {#if isDone(kind)}
        <span class="vdone">
          <span class="stamp {kind}">{kind}</span>
          <button
            class="olink"
            onclick={(ev) => {
              ev.stopPropagation()
              undoCall(f)
            }}>undo</button
          >
          {#if kind === 'resolved' && canEdit && canWatchForThis(f)}
            <!-- "Resolved — undo · watch for this" (#641): the offer
                 rides on the line that already stays behind, so
                 resolving and setting a tripwire are one gesture rather
                 than two errands. Offered, never automatic -- the
                 operator can resolve and decline, and the flag stays
                 resolved either way. -->
            <span class="vsep" aria-hidden="true">·</span>
            <button
              class="olink"
              onclick={(ev) => {
                ev.stopPropagation()
                watchForThis(f)
              }}>watch for this</button
            >
          {/if}
        </span>
      {:else if canEdit && !viewportState.isNarrow}
        <!-- #1150: below 1300px this cell's chips (and the caret after
             them) were pushed off the right edge of the docket, so a
             flag could not be judged at that width at all. They move
             into the row's own drawer there -- the same three buttons
             from the same snippet, never a second set worded
             differently. -->
        {@render verdictChips(f, kind)}
      {/if}
      {#if !isDone(kind)}
        <!-- The row's one affordance (rounds 18-19/29): the
             chevron rotates rather than swapping glyphs, so the
             open state reads at a glance down a striped list.
             Dropped once a verdict clears the flag (#780 item 2,
             round 35's `close(r)`): a dimmed row is inert, beyond
             its stamp and undo. An investigated row keeps it -- the
             evidence is what someone is looking at. -->
        <button
          class="openc"
          aria-expanded={open}
          aria-label="{open ? 'Close' : 'Open'} the drawer for this flag"
          onclick={(ev) => {
            ev.stopPropagation()
            toggleExpanded(f)
          }}
        >
          ▸
        </button>
      {/if}
    </td>
  </tr>
  {#if open}
    <!-- The drawer (round 29): the story and the matched
         lines down the left, the episode's shape on the
         right, the actions across the foot. The type's
         stripe runs on through it unbroken. -->
    <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
    <tr role="row" class="drawer" class:provisional class:inc={member} style="--ft: {family.ink}">
      <td role="cell" colspan="6">
        <div class="dwr-in">
          {#if provisional}
            <!-- The label's meaning, in a sentence (#616:
                 worded, never shape alone). -->
            <p class="pwhy">
              provisional — its baseline was still warming when this fired, so MikroView does not yet trust
              the comparison behind it. Not counted as an open flag.
            </p>
          {/if}
          <!-- The headline and story (#678): plain-English
               writing generated per flag type from the
               evidence the flag already carries, not the raw
               evidence itself -- the headline stands alone
               as the drawer's first words, the story running
               on from it in sentences. See flagNarrative.ts. -->
          <p class="story">
            {#if f.verdict === 'investigate' && f.verdictAt}
              <!-- #780 item 3: the story leads with this rather
                   than only the row's chips carrying the news --
                   a flag arriving already under investigation
                   (from another session) reads the same way. -->
              <span class="called"
                >Being investigated since {formatHM(f.verdictAt)} by {f.verdictBy}. It stays open until it is called
                expected or resolved.</span
              >
            {/if}
            <b class="headline">{headlineFor(f)}</b> {storyFor(f)}
          </p>
          <div class="side">
            <span class="lab">the episode</span>
            {#if Array.isArray(ep) && ep.length > 0}
              <svg
                viewBox="0 0 260 34"
                preserveAspectRatio="none"
                role="img"
                aria-label="{ep.length} events, drawn on a strip of the half hour around last seen"
              >
                {#each episodeTicks(ep) as x, i (i)}
                  <line
                    x1={x}
                    y1="6"
                    x2={x}
                    y2="28"
                    stroke="var(--ft)"
                    stroke-width="2.5"
                    stroke-linecap="round"
                  />
                {/each}
              </svg>
            {/if}
            <!-- The episode's shape (#678): still arriving,
                 stopped, or intermittent -- derived from the
                 flag's own timestamps (the richer per-event
                 episode once it's fetched, the flag's
                 firstSeen/lastSeen before then). See
                 episodeShape.ts. -->
            <!-- #1231: the "· scored N" tail this line carried (#988)
                 went with the row's number -- the rating below says it
                 once, in full. -->
            <span class="span">{episodeShapeFor(f, ep, appState.now)}</span>
            {#if ep === 'loading'}
              <p class="ep-note">fetching the events…</p>
            {:else if ep === 'error'}
              <p class="ep-note">could not fetch the events</p>
            {:else if Array.isArray(ep) && ep.length === 0}
              <!-- Raw events are only retained in the
                   buffer; an old flag honestly says the
                   window has moved on rather than drawing an
                   empty strip. -->
              <p class="ep-note">no matching events still buffered</p>
            {/if}
            {#if f.confidence != null}
              <!-- The confidence rating (#1231, round 58's ratified
                   three-bands): where the detector's 0-100 lives now
                   that it has left the row. Under the sparkline because
                   it is the sparkline's number -- a caption to the
                   chart, not a verdict, which is what the why-line says
                   in as many words. Only where a detector scored the
                   flag (the baseline family); the other types show
                   nothing here, no dash and no word.
                   The number and the band word always travel with the
                   colour, so the band never rests on hue alone. -->
              {@const band = confidenceBand(f.confidence)}
              <div class="conf c-{band}" role="group" aria-label="confidence {f.confidence} of 100, {band}">
                <span class="clab">confidence</span>
                <span class="cval"><b>{f.confidence}</b><em>{band}</em></span>
                <span class="cbar" aria-hidden="true"><span style="width: {f.confidence}%"></span></span>
                <span class="cwhy"
                  >how far this sits from {scoredSubject(f)} usual × how much history backs that. The detector's
                  number, not a verdict.</span
                >
              </div>
            {/if}
          </div>
          {#if Array.isArray(ep) && ep.length > 0}
            <div class="lines">
              {#each ep.slice(0, 3) as e (e.id)}
                <div>{eventLine(e)}</div>
              {/each}
            </div>
          {/if}
          <!-- The per-host pairs (#654, restored by #791): the (host,
               port) combinations actually observed together, grouped
               one row per host -- never a flat host:port list, never
               two independent lists implying combinations that were
               never seen (#654's ruling; groupPairsByHost is its pure
               piece). 68fd460 dropped the panel in the round-29
               rebuild; #791 ruled it back in and placed it here,
               closing the left column: the story says what happened,
               the matched lines show it raw, and this list is the
               structured middle -- which doors were asked of which
               hosts. The label wears the record's own .lab idiom,
               same as "the episode" across the aisle. -->
          {#if f.evidence?.pairs?.length}
            {@const pairs = f.evidence?.pairs ?? []}
            {@const pairsTotal = f.evidence?.pairsTotal}
            <div class="evpairs">
              <span class="lab">the pairs, by host</span>
              {#each groupPairsByHost(pairs) as g (g.host)}
                <div class="ev-pair-row">
                  <span class="ev-host">{g.host}</span>
                  <span class="ev-ports">{g.ports.join(', ')}</span>
                </div>
              {/each}
              <!-- #750 group B item 3, the evidence-truncation line:
                   one foot closing the pairs list -- "12 of 340
                   pairs", or "12 of at least 340 pairs" when the
                   total is a floor, and no line at all when nothing
                   is cut. A foot above no pairs would disclose a
                   truncation of nothing, so it lands with the list
                   it closes. -->
              {#if pairsTruncated(pairs, pairsTotal)}
                <p class="ev-foot">{pairsTruncationLabel(pairs.length, pairsTotal ?? 0, f.evidence?.pairsTotalIsFloor)}</p>
              {/if}
            </div>
          {/if}

          <!-- What you wrote last time (#1232, round 59): a returning
               flag's own prior note, in full, introduced by the verdict
               and date the row's one-line returning sentence can only
               allude to. Read-back is a first-class requirement of the
               issue, so this renders for anyone who can open the
               drawer, editable or not. -->
          {#if f.priorNote}
            <div class="prior">
              <span class="plab"
                >you wrote last time · {f.priorVerdict}
                {f.priorVerdictAt ? formatDayMonth(f.priorVerdictAt) : ''}</span
              >
              <p>{f.priorNote}</p>
            </div>
          {/if}
          <!-- The note box (#1232, round 59's ratified drawing): a
               full-width band across the bottom of the drawer, below
               both columns and above the buttons -- the owner's own
               composition call, so it never competes with the
               confidence rating in the right column for space, and
               growing it pushes the buttons down rather than scrolling
               inside itself.
               Write first, judge second: this is not #640's retired
               "clear with a note", which asked after the decision. You
               write whatever you want and then click a verdict, which
               carries what is here. Always optional. -->
          {#if canEdit || f.note}
            <div class="note">
              <label class="nlab" for="note-{f.id}">note</label>
              <textarea
                id="note-{f.id}"
                rows="1"
                readonly={!canEdit}
                placeholder="why you're calling it what you're about to call it — optional"
                value={noteText(f)}
                use:autogrow
                oninput={(ev) => (noteDrafts[f.id] = ev.currentTarget.value)}
                onblur={() => saveNote(f)}
              ></textarea>
              {#if canEdit}
                <span class="nhint"
                  >kept with the verdict you choose next · editable later · goes if the verdict is undone</span
                >
              {/if}
            </div>
          {/if}

          <div class="dwr-acts">
            <!-- #1150: where the verdict lives below 1300px. First on
                 the foot line, ahead of the errands, because judging
                 the flag is what the drawer was opened to do. -->
            {#if canEdit && viewportState.isNarrow && !isDone(kind)}
              {@render verdictChips(f, kind)}
            {/if}
            <!-- #1199: the same IpInvestigateButton EventDetailSheet.svelte
                 mounts for Source/Destination, gated the same way
                 (isPublicIp) -- an internal target or a non-IP one
                 (a rule, a port, a device) shows nothing here. -->
            {#if publicIp && isPublicIp(publicIp)}<IpInvestigateButton ip={publicIp} />{/if}
            {#if isFilterable(f)}
              <button class="act" onclick={() => filterToTarget(f)}>open in stream ▸</button>
            {/if}
            {#if canEdit && canWatchPathway(f)}
              <button class="act" onclick={() => watchThisPathway(f)}>watch this pathway</button>
            {:else if canEdit && canWatchSource(f)}
              <button class="act" onclick={() => watchThisSource(f)}>watch this source</button>
            {/if}
            {#if isAdminOrOpen && canBlock(f)}
              <button class="act" onclick={() => blockThis(f)}>block…</button>
            {/if}
          </div>
        </div>
      </td>
    </tr>
  {/if}
{/snippet}

<!-- A campaign (#988, round 47): the flags one source raised inside one
     30-minute window, as one row wearing the worst flag's ink. FLAG names
     it and counts; WHERE is the source; EVIDENCE is one word per type
     inside, each in its own ink, then the span; COUNT is the sum; AGE is
     from the oldest flag. It has no drawer of its own -- a click opens it
     to its members, under a quiet line saying why they are one. -->
{#snippet campaignRow(c: Campaign, members: Flag[], open: boolean)}
  {@const types = campaignTypes(c)}
  {@const family = worstFamilyOf(types)}
  {@const kind = campaignKind(c.flags)}
  {@const done = campaignDone(c.flags)}
  {@const why = campaignRules.get(c.id) ?? { rule: '', outsider: null }}
  <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
  <tr role="row"
    class="frow camp"
    data-fam={famId(family)}
    class:open
    class:fdone={done}
    class:investigating={kind === 'investigate'}
    style="--ft: {family.ink}"
    aria-label="Campaign: {c.flags.length} flags from {c.ip} inside one 30-minute window"
    onclick={() => toggleCampaign(c)}
  >
    <td role="cell" class="fmark"><i class="cm">⁂</i> campaign<span class="cn">{c.flags.length} flags</span></td>
    <td role="cell" class="k">
      <button
        class="wl"
        title="Open {c.ip} in the topography"
        onclick={(ev) => {
          ev.stopPropagation()
          openWhereIp(c.ip)
        }}
      >
        {c.ip}
      </button>
    </td>
    <td role="cell" class="ev">
      {#each types as t (t)}
        <span class="tchip" style="color: {familyOf(t).ink}">{labelFor(t)}</span>
      {/each}
      <span class="cspan">{campaignSpan(c)}</span>
    </td>
    <td role="cell" class="num">{c.count}×</td>
    <td role="cell" class="t">{formatFlagAge(c.firstSeen, appState.now)}</td>
    <td role="cell" class="vc">
      <!-- The trio on a campaign row calls every flag inside it; the
           stamp then reads for the set (`all N`), and undo undoes them
           all. Opened, each member still carries its own trio, so one
           flag can be called differently -- and then the campaign's
           stamp no longer speaks for it. -->
      {#if !viewportState.isNarrow}
        <!-- #1839: up to 1300px the call moves to the line beneath the
             row (below), as an ordinary row's moves to its drawer (#1150);
             only the caret stays here. -->
        {#if done}
          {@render campaignStamp(c, kind)}
        {:else if canEdit}
          {@render campaignChips(c, kind, false)}
        {/if}
      {/if}
      <button
        id="copen-{c.id}"
        class="openc"
        aria-expanded={open}
        aria-label="{open ? 'Close' : 'Open'} the campaign to its {c.flags.length} flags"
        onclick={(ev) => {
          ev.stopPropagation()
          toggleCampaign(c)
        }}
      >
        ▸
      </button>
    </td>
  </tr>
  {#if open || (viewportState.isNarrow && done)}
    <!-- svelte-ignore a11y_no_redundant_roles (a theme that lays rows out as blocks makes browsers drop the table semantics) -->
    <tr role="row" class="crule" style="--ft: {family.ink}">
      <td role="cell" colspan="6">
        {#if open}{why.rule} — <b>one campaign</b>.{#if members.length < c.flags.length}
            Showing the {members.length === 1 ? 'one' : spellCount(members.length)} that {members.length === 1
              ? 'matches'
              : 'match'} the filters.{/if}{#if why.outsider}
            {why.outsider}{/if}{/if}
        {#if viewportState.isNarrow}
          <!-- #1839: the campaign's verdict, as an ordinary row's lives in
               its drawer (#1150). A called campaign closes but keeps this
               line, so the verdict stays in words. -->
          {#if done}
            {@render campaignStamp(c, kind)}
          {:else if canEdit}
            {@render campaignChips(c, kind, true)}
          {/if}
        {/if}
      </td>
    </tr>
  {/if}
{/snippet}

<!-- A campaign's verdict trio: calls every flag inside it. On the row from
     1301px; in the line beneath it up to 1300px, where it is one named
     group (#1839). -->
{#snippet campaignChips(c: Campaign, kind: Verdict | null, grouped: boolean)}
  <span
    class="vrow"
    role={grouped ? 'group' : undefined}
    aria-label={grouped ? `Call all ${c.flags.length} flags in this campaign` : undefined}
  >
    <button
      class="v expected"
      title="Normal for this host, at this size — clears every flag in the campaign"
      onclick={(ev) => {
        ev.stopPropagation()
        callCampaign(c, 'expected')
      }}><i>✓</i>expected</button
    >
    {#if kind === 'investigate'}
      <button
        class="v resolved"
        title="Dealt with — clears every flag in the campaign; if the same circumstances recur they come back"
        onclick={(ev) => {
          ev.stopPropagation()
          callCampaign(c, 'resolved')
        }}><i>✦</i>resolved</button
      >
    {:else}
      <button
        class="v checked"
        title="Looked at, fine this time — clears every flag in the campaign"
        onclick={(ev) => {
          ev.stopPropagation()
          callCampaign(c, 'checked')
        }}><i>~</i>checked</button
      >
      <button
        class="v investigate"
        title="Of concern — records the verdict on every flag in the campaign; they stay open while you look"
        onclick={(ev) => {
          ev.stopPropagation()
          investigateCampaign(c)
        }}><i>✱</i>investigate</button
      >
    {/if}
  </span>
{/snippet}

<!-- The stamp that reads for the set (`all N`) and undo for all of them. -->
{#snippet campaignStamp(c: Campaign, kind: Verdict | null)}
  <span class="vdone">
    {#if kind}<span class="stamp {kind}">{kind}</span>{/if}
    <span class="by">{kind ? `all ${c.flags.length}` : 'each called'}</span>
    <button
      id="cundo-{c.id}"
      use:claimFocus
      class="olink"
      onclick={(ev) => {
        ev.stopPropagation()
        undoCampaign(c)
      }}>undo</button
    >
  </span>
{/snippet}

<style>
  .flags-page {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /* #616's dark-not-quiet grammar, as the fall already draws it (its
       45-degree hatch pattern): the same claim -- absence of a trusted
       signal, not absence of traffic -- so the same shape, quiet enough
       to sit under the row's own inks. */
    --shelf-hatch: repeating-linear-gradient(
      45deg,
      transparent 0 5px,
      color-mix(in srgb, var(--fg-dim) 14%, transparent) 5px 6px
    );
  }

  .flags {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-14);
    display: flex;
    flex-direction: column;
    gap: var(--space-20);
  }

  /* Same treatment Watchlist and Entities give their own mutation
     errors, so a failed clear reads the same way everywhere. */


  /* The ratified table (round 29, `#s7`'s `.panel table`): the record's
     own geometry and inks, with this app's theme variables standing in
     for the mockup's --ink/--hair/--mono names. The peer watchlist table
     (#676) was ported from the same scene, so the two read as one
     surface. */
  .ftable {
    border-collapse: collapse;
    width: 100%;
    font-family: var(--font-mono);
    font-size: var(--text-120);
  }

  .ftable th,
  .ftable td {
    padding: var(--space-8) var(--space-12);
    text-align: left;
  }

  .ftable thead th {
    padding: 0 var(--space-12) var(--space-6);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .ftable thead th.num {
    text-align: right;
  }

  /* #1150: at 1100 the COUNT and AGE heads clipped to a single letter
     each -- they are the two narrowest columns, so the auto table layout
     took their width first and the words went with it. A floor under
     both, so the word sets the column's width instead of being cut to
     fit one. Deliberately not an ellipsis: a head that cannot be read
     cannot be sorted by, and these two are sort controls. */
  .ftable thead th.num,
  .ftable thead th.age,
  .shelf-heads th.num,
  .shelf-heads th.age {
    min-width: 76px;
  }

  /* `.panel thead th` in the record: the head *is* the sort control. A
     button rather than a click handler on the th, so it is reachable
     from the keyboard. */
  .sorth {
    background: transparent;
    border: none;
    padding: 0;
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-12);
    text-transform: uppercase;
    color: var(--fg-dim);
    white-space: nowrap;
    cursor: pointer;
  }

  .sorth:hover {
    color: var(--fg-muted);
  }

  .sorth.on {
    color: var(--fg);
  }

  .sorth .dir {
    display: inline-block;
    min-width: 8px;
    margin-left: var(--space-5);
    color: var(--accent);
    font-size: var(--text-90);
  }

  /* Every column doubles as a filter: the record's quiet dashed inline
     row under the heads (`.panel tr.filters`). */
  .ftable tr.filters td {
    padding: var(--space-2) var(--space-12) var(--space-8);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .ftable tr.filters input {
    width: 100%;
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-muted);
    padding: var(--space-2) 0;
    outline: none;
  }

  .ftable tr.filters input::placeholder {
    color: var(--fg-dim);
    opacity: 0.6;
  }

  .ftable tr.filters input:focus {
    border-bottom-color: var(--accent);
  }

  .ftable tbody td {
    color: var(--fg-muted);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .ftable tbody td.k {
    color: var(--fg);
  }

  .ftable tbody td.t {
    color: var(--fg-dim);
  }

  .ftable tbody td.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  /* CALL IT (#780): the trio/stamp and caret hug the row's own right
     edge, like the record's `.panel td.vc`.
     #1154: the head does not follow them there. Right-aligned it landed
     over the ▸ caret, a column's width away from the verdict chips it
     names, so it read as a label for the expander. Left-aligned it
     starts where the chips start. It also spells out the head
     typography the sort buttons carry in this table and .shelf-heads th
     carries in the other one -- without it this was the one head
     rendering as a plain bold `th`. */
  .ftable thead th.vc,
  .shelf-heads th.vc {
    text-align: left;
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-12);
    text-transform: uppercase;
    color: var(--fg-dim);
    white-space: nowrap;
  }

  .ftable tbody td.vc {
    width: 1%;
    white-space: nowrap;
    text-align: right;
  }

  .frow {
    cursor: pointer;
  }

  /* background-color, not the background shorthand: a provisional
     row's hatch rides in background-image and must survive hover and
     open (#642). */
  .frow:hover td {
    background-color: var(--bg-hover);
  }

  /* An open row hands its bottom edge to the drawer, so the two read as
     one block rather than as two stacked rows. */
  .frow.open td {
    background-color: var(--bg-hover);
    border-bottom-color: transparent;
  }

  /* The shelf's rows and drawers are hatched -- shape -- and every one
     also wears the worded .ptag/.pwhy -- label -- per #616: never
     meaning by colour (or texture) alone. */
  .frow.provisional td,
  tr.drawer.provisional > td {
    background-image: var(--shelf-hatch);
  }

  /* One unbroken line: row and drawer share the type's stripe, and the
     mark wears the same ink (`.ft-*` in the record -- six fixed hexes,
     carried here by lib/flagPalette.ts as --ft so a custom detector's
     accent ink works the same way). */
  .frow td:first-child,
  tr.drawer > td {
    box-shadow: inset 3px 0 0 var(--ft);
  }

  .fmark {
    font-weight: 700;
    white-space: nowrap;
    text-transform: uppercase;
  }

  /* The FLAG column is pinned (#988), so opening a campaign -- whose
     members step in 32px -- never moves WHERE or EVIDENCE. Must fit the
     longest built-in label stepped in, plus 1ch slack. In `ch` rather
     than a flat px (#1010: 248px was tuned against one host's guess at
     what `monospace` resolves to, and a different host's guess
     overflowed it by 10px) -- `ch` scales with the actual font,
     `--font-mono`'s own pinned Liberation Mono, on every host alike.
     32px step + 12px right padding + 10px badge gap = 54px; mark +
     space + "Known-bad IP (blocklist match)" + "100" + 1ch slack = 36ch.
     The "100" is slack now rather than a measurement: #1231 took the
     scored number out of the row, and round 58 leaves the column at the
     width round 47 ratified rather than retuning it. */
  .ftable thead th:first-child,
  .ftable tbody td.fmark {
    width: calc(54px + 36ch);
    min-width: calc(54px + 36ch);
  }

  /* #1719: the pin alone is 313px, and with the floors under COUNT and AGE
     the table could not get under 767px, so in a pane narrower than that
     (a window under about 850px) it ran off the side. Below 900px the pin
     lets go and the label wraps, as the evidence already does; opening a
     campaign may then shift WHERE and EVIDENCE a little, at those widths
     only. At 900px and wider nothing here applies. */
  @media (max-width: 899px) {
    .ftable thead th:first-child,
    .ftable tbody td.fmark {
      width: auto;
      min-width: 0;
    }

    .fmark {
      white-space: normal;
    }
  }

  /* ============================================================
     Campaigns (#988, round 47), ported from docs/design/concepts/
     round-47/build.py's tr.camp/.tchip/.cspan/tr.mem/tr.crule onto
     this app's tokens (--ink-3 -> --fg-dim, --hair -> --border).
     ============================================================ */
  tr.camp .fmark .cn {
    font-weight: 400;
    font-size: var(--text-105);
    color: var(--fg-dim);
    margin-left: var(--space-9);
    letter-spacing: 0;
    text-transform: none;
  }

  /* ⁂ is small in this face, so it gets its own size. */
  tr.camp .fmark .cm {
    font-style: normal;
    font-size: var(--text-160);
    line-height: 0;
    vertical-align: -2px;
    margin-right: var(--space-2);
  }

  /* #1839: the evidence wraps, as an ordinary flag's does; it was
     nowrap in round 47's mock-up, which made the whole table as wide as
     the longest list of types. */

  /* One word per type inside, in that type's ink (decorative: the label
     is the identity), then the span. */
  .tchip {
    font-weight: 600;
  }

  .tchip + .tchip::before,
  .cspan::before {
    content: ' · ';
    color: var(--fg-dim);
    font-weight: 400;
  }

  .cspan {
    color: var(--fg-dim);
  }

  tr.camp .openc {
    transform: none;
  }

  tr.camp.open .openc {
    transform: rotate(90deg);
  }

  tr.camp.open td {
    border-bottom-color: transparent;
  }

  /* The members: the same flag rows, one step in, a dash where the step
     is. ::after, because ::before on the first cell is the investigate
     lens. */
  tr.mem td:first-child {
    padding-left: 32px;
  }

  tr.mem td:first-child::after {
    content: '';
    position: absolute;
    left: 16px;
    top: 50%;
    width: 8px;
    height: 1px;
    background: var(--fg-dim);
    opacity: 0.6;
  }

  tr.mem td,
  tr.crule td,
  tr.drawer.inc > td {
    background-color: color-mix(in srgb, var(--fg) 3%, transparent);
  }

  tr.mem.open td {
    background-color: color-mix(in srgb, var(--fg) 5%, transparent);
  }

  /* Why these are one campaign: one quiet line under the campaign row,
     the ink line running on through it as it does through a drawer. */
  tr.crule td {
    padding: var(--space-6) var(--space-12) var(--space-6) 32px;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    font-weight: 400;
    color: var(--fg-dim);
    border-bottom: var(--stroke-1) solid var(--border);
    box-shadow: inset 3px 0 0 var(--ft);
  }

  /* #1839: the campaign's verdict, in the line beneath it up to 1300px;
     the buttons wrap if they must. */
  tr.crule .vrow {
    flex-wrap: wrap;
    margin: var(--space-6) 0 0 var(--space-12);
  }

  tr.crule .vdone {
    white-space: normal;
    flex-wrap: wrap;
  }

  tr.crule td b {
    color: var(--fg-muted);
    font-weight: 600;
  }

  /* A campaign called from its own row: the stamp reads for the set. */
  tr.camp .vdone .by {
    color: var(--fg-dim);
  }

  /* `.ftable tbody td` above sets the muted body ink at higher CSS
     specificity (class+type+type) than a bare `.fmark` (class alone)
     can beat, which is why the label text was landing on --fg-muted
     instead of its family ink even though --ft was already wired
     through onto the row. Round 30's label wears the flag's own
     severity colour (the record's `.ft-* .fmark` rule), matching the
     ratified six-hex palette in lib/flagPalette.ts -- only the
     selector's specificity needed fixing, not the colour source. */
  .ftable tbody td.fmark {
    color: var(--ft);
  }

  /* `.wl` in the record: a named where is a link, dotted underneath, and
     it goes into the topography rather than the stream (#678). */
  .wl {
    background: none;
    border: none;
    border-bottom: var(--stroke-1) dotted var(--border);
    padding: 0;
    font: inherit;
    color: var(--fg);
    cursor: pointer;
  }

  .wl:hover {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }

  .wl-plain {
    color: var(--fg-dim);
  }

  /* #1199: the country flag beside "where", the same dim/small treatment
     EventRow.svelte's own .geo uses beside the stream's address. */
  .geo {
    color: var(--fg-dim);
    font-size: var(--text-110);
  }

  .openc {
    background: transparent;
    border: none;
    color: var(--accent);
    font-size: var(--text-130);
    padding: var(--space-4) var(--space-8);
    cursor: pointer;
    transition: transform var(--motion-200);
  }

  .openc[aria-expanded='true'] {
    transform: rotate(90deg);
  }

  /* ============================================================
     CALL IT (#780, rounds 34-35): the verdict trio moves from the
     drawer into the row itself. Ported from docs/design/concepts/
     round-35/verdicts-in-row.html's .vrow/.stamp/tr.frow.struck/
     .vdone/the lens bar, mapped onto this app's own tokens the way
     EngineRoom.svelte's settings-doors port already does (--ok ->
     --accept); --now/--alarm/--hair-2 are this app's own names
     verbatim, so they carry over unchanged.
     ============================================================ */
  .vrow {
    display: inline-flex;
    gap: var(--space-6);
    vertical-align: middle;
    margin-right: var(--space-12);
  }

  .vrow button.v {
    --vc: var(--fg-muted);
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-muted);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    padding: var(--space-1) var(--space-9) var(--space-1) var(--space-7);
    cursor: pointer;
    line-height: 16px;
    transition:
      color var(--motion-150),
      border-color var(--motion-150),
      background var(--motion-150),
      transform var(--motion-150);
  }

  .vrow button.v i {
    font-style: normal;
    color: var(--vc);
    margin-right: var(--space-5);
    font-weight: 700;
  }

  .vrow button.v.expected {
    --vc: var(--accept);
  }

  .vrow button.v.checked {
    --vc: var(--now);
  }

  .vrow button.v.investigate {
    --vc: var(--alarm);
  }

  /* Resolved shares expected's settled ink: both are a flag ending
     well, one by teaching mikroview what is normal and one by the
     firewall change that stopped the traffic. */
  .vrow button.v.resolved {
    --vc: var(--accept);
  }

  .vrow button.v:hover {
    color: var(--vc);
    border-color: var(--vc);
    background: color-mix(in srgb, var(--vc) 12%, transparent);
    transform: translateY(-1px);
  }

  /* The stamp: a verdict pressed onto the row in its own ink. */
  .stamp {
    --vc: var(--fg-dim);
    display: inline-block;
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 800;
    letter-spacing: 0.2em;
    text-transform: uppercase;
    color: var(--vc);
    border: 1.5px solid var(--vc);
    border-radius: var(--radius-3);
    padding: var(--space-1) var(--space-7) var(--space-1) var(--space-8);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--vc) 35%, transparent);
    animation: stamp-in 0.28s cubic-bezier(0.2, 1.6, 0.4, 1) both;
    vertical-align: middle;
  }

  .stamp.expected {
    --vc: var(--accept);
  }

  .stamp.checked {
    --vc: var(--now);
  }

  .stamp.investigate {
    --vc: var(--alarm);
  }

  .stamp.resolved {
    --vc: var(--accept);
  }

  @keyframes stamp-in {
    from {
      transform: scale(1.9);
      opacity: 0;
    }
    60% {
      opacity: 1;
    }
    to {
      transform: scale(1);
    }
  }

  /* The row takes the ink for a moment as the stamp lands. */
  .frow.struck td {
    animation: struck 0.7s var(--ease-out) both;
  }

  @keyframes struck {
    from {
      background: color-mix(in srgb, var(--sc, var(--fg-dim)) 16%, transparent);
    }
  }

  .frow.struck.expected {
    --sc: var(--accept);
  }

  .frow.struck.checked {
    --sc: var(--now);
  }

  .frow.struck.investigate {
    --sc: var(--alarm);
  }

  .frow.struck.resolved {
    --sc: var(--accept);
  }

  /* Takes the trio's place in the same cell, so the column never
     moves. */
  .vdone {
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: var(--space-8);
    vertical-align: middle;
  }

  .vdone + .openc {
    margin-left: var(--space-16);
  }

  /* Under investigation: leads the story (see the drawer's .story
     above). */
  .story .called {
    display: block;
    color: var(--fg-dim);
    font-size: var(--text-110);
    margin-bottom: var(--space-6);
  }

  /* Under investigation: the row's own bar swells -- a lens over the
     3px family stripe, its ends arcing back into it rather than
     stepping against the rows around it. Always alarm ink, regardless
     of the flag's own family colour: something being looked at is the
     one state every family shares the same urgency for. */
  .frow td:first-child {
    position: relative;
  }

  .frow td:first-child::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: var(--alarm);
    opacity: 0;
    border-radius: 0 var(--radius-4) var(--radius-4) 0 / 0 var(--radius-10) var(--radius-10) 0;
    transition:
      width var(--motion-350) var(--ease-default),
      opacity var(--motion-350) var(--ease-default);
  }

  .frow.investigating td:first-child::before {
    width: 7px;
    opacity: 1;
  }

  /* A flag whose verdict cleared it: dims in place, keeps its row,
     until the tab is left (#780 item 2 -- the recently-cleared list, in
     place). Its CALL IT cell stays at full opacity so the stamp and
     undo stay legible. */
  .frow.fdone td {
    opacity: 0.45;
  }

  .frow.fdone td:first-child {
    box-shadow: none !important;
  }

  .frow.fdone td:last-child {
    opacity: 1;
  }

  /* What a returning flag says, under the evidence it is returning
     with (#640). Quieter than the evidence itself and on its own line:
     it is the history, not the finding. */
  .returned {
    display: block;
    margin-top: var(--space-3);
    font-size: var(--text-110);
    color: var(--now);
  }

  .empty {
    color: var(--fg-dim);
    font-size: var(--text-120);
  }

  /* The drawer's grid, straight from the record's `.dwr-in`: story over
     matched lines down the left, the episode spanning both rows on the
     right, the actions across the foot. */
  tr.drawer > td {
    padding: 0 var(--space-12) var(--space-14);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .dwr-in {
    display: grid;
    grid-template-columns: 1.3fr 1fr;
    gap: var(--space-10) 32px;
    padding: var(--space-6) var(--space-8) var(--space-4);
  }

  .dwr-in .story {
    grid-column: 1;
    margin: 0;
    font-family: var(--font-sans);
    font-size: var(--text-125);
    color: var(--fg-muted);
    line-height: 1.55;
  }

  .dwr-in .story .headline {
    color: var(--fg);
    font-weight: 600;
  }

  .dwr-in .lines {
    grid-column: 1;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /* The per-host pairs (#654 via #791): the left column's structured
     middle, in the same mono idiom as .lines. The label is the
     record's .lab, as the episode wears across the aisle. */
  .dwr-in .evpairs {
    grid-column: 1;
  }

  .dwr-in .evpairs .lab {
    display: block;
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
    margin-bottom: var(--space-4);
  }

  /* The host carries the row; its ports read on from it, dimmer, so
     a glance answers "who" before "which doors". */
  .dwr-in .ev-pair-row {
    display: flex;
    gap: var(--space-12);
    font-family: var(--font-mono);
    font-size: var(--text-105);
    line-height: 1.6;
  }

  .dwr-in .ev-pair-row .ev-host {
    color: var(--fg-muted);
  }

  .dwr-in .ev-pair-row .ev-ports {
    color: var(--fg-dim);
  }

  .dwr-in .ev-foot {
    margin: var(--space-4) 0 0;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
  }

  .dwr-in .side {
    grid-column: 2;
    grid-row: 1 / span 2;
    min-width: 0;
  }

  .dwr-in .side .lab {
    display: block;
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .dwr-in .side svg {
    display: block;
    width: 100%;
    height: 34px;
    margin: var(--space-6) 0 var(--space-2);
  }

  .dwr-in .side .span {
    display: block;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
  }

  .dwr-in .ep-note {
    margin: var(--space-4) 0 0;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
  }

  /* ============================================================
     The confidence rating (#1231), ported from docs/design/concepts/
     round-58/build.py's `.dwr-in .side .conf` onto this app's tokens
     (--ink-3 -> --fg-dim, --hair -> --border, --mono -> --font-mono).
     A label, the number with its band word beside it, a meter, and one
     line saying what the number is made of.
     ============================================================ */
  .dwr-in .side .conf {
    --ci: var(--fg-muted);
    display: grid;
    grid-template-columns: 1fr auto;
    gap: var(--space-4) var(--space-10);
    align-items: baseline;
    margin-top: var(--space-14);
    padding-top: var(--space-10);
    border-top: var(--stroke-1) solid var(--border);
  }

  .dwr-in .side .conf .clab {
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .dwr-in .side .conf .cval {
    justify-self: end;
    font-family: var(--font-mono);
    font-size: var(--text-130);
    font-weight: 700;
    color: var(--ci);
    font-variant-numeric: tabular-nums;
  }

  .dwr-in .side .conf .cval em {
    font-size: var(--text-100);
    font-weight: 600;
    font-style: normal;
    letter-spacing: var(--tracking-10);
    text-transform: uppercase;
    margin-left: var(--space-8);
  }

  .dwr-in .side .conf .cbar {
    grid-column: 1 / -1;
    display: block;
    height: 4px;
    border-radius: var(--radius-2);
    background: color-mix(in srgb, var(--ci) 16%, transparent);
  }

  .dwr-in .side .conf .cbar span {
    display: block;
    height: 100%;
    border-radius: var(--radius-2);
    background: var(--ci);
  }

  .dwr-in .side .conf .cwhy {
    grid-column: 1 / -1;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
    line-height: 1.5;
    white-space: normal;
  }

  /* The three band inks, ratified as a set on round 58 (owner: "I like
     the three bands") and validated there against the void ground --
     CVD worst adjacent dE 12.8, contrast >= 3:1. Fixed hexes rather
     than theme tokens, the same call flagPalette.ts makes for the six
     family inks: --accent retunes chrome, not the data colours. They
     deliberately do not reuse --drop and --alarm, which name a firewall
     verdict and the chrome's alarm; see app.css on why those two are
     not shared. */
  .dwr-in .side .conf.c-low {
    --ci: var(--confidence-low);
  }

  .dwr-in .side .conf.c-moderate {
    --ci: var(--confidence-moderate);
  }

  .dwr-in .side .conf.c-high {
    --ci: var(--confidence-high);
  }

  /* ============================================================
     The note band (#1232), ported from docs/design/concepts/round-59/
     build.py's `.dwr-in .note` / `.dwr-in .prior` onto this app's
     tokens (--ink-3 -> --fg-dim, --ink-2 -> --fg-muted, --ink -> --fg,
     --hair -> --border, --sans -> --font-sans, --mono -> --font-mono;
     --hair-2 and --accent are this app's own names already).
     Full width across the bottom of the drawer, below both columns and
     above the buttons -- the owner's composition call, so growing the
     box pushes the buttons down and nothing in the right column moves.
     ============================================================ */
  .dwr-in .note,
  .dwr-in .prior {
    grid-column: 1 / -1;
    display: grid;
    gap: var(--space-6);
    margin-top: var(--space-6);
    padding-top: var(--space-12);
    border-top: var(--stroke-1) solid var(--border);
  }

  /* The read-back and the box are one band, not two: the prior note
     introduces the box rather than sitting in its own compartment. */
  .dwr-in .prior + .note {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
  }

  .dwr-in .note .nlab,
  .dwr-in .prior .plab {
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  /* No inner scroll and no resize handle: the box's height is set from
     its content (see autogrow), so it is the drawer that grows. */
  .dwr-in .note textarea {
    display: block;
    width: 100%;
    box-sizing: border-box;
    min-height: 64px;
    resize: none;
    overflow: hidden;
    padding: var(--space-9) var(--space-12);
    font: var(--text-125)/1.55 var(--font-sans);
    color: var(--fg);
    background: color-mix(in srgb, var(--fg) 4%, transparent);
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-6);
    outline: none;
  }

  .dwr-in .note textarea::placeholder {
    color: var(--fg-dim);
  }

  .dwr-in .note textarea:focus {
    border-color: var(--accent);
  }

  .dwr-in .note .nhint {
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
  }

  /* What was written last time, as prose rather than in a box: it is
     read, not edited. 72ch because a line much longer than that is
     hard to track back to its start. */
  .dwr-in .prior p {
    margin: 0;
    padding-left: var(--space-12);
    border-left: var(--stroke-2) solid var(--hair-2);
    font: var(--text-125)/1.55 var(--font-sans);
    color: var(--fg-muted);
    max-width: 72ch;
  }

  .dwr-acts {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-10);
    margin-top: var(--space-2);
  }

  .act {
    font-family: var(--font-sans);
    font-size: var(--text-110);
    font-weight: 600;
    color: var(--accent);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    padding: var(--space-4) var(--space-16);
    cursor: pointer;
  }

  .act:hover {
    border-color: var(--accent);
  }

  /* The honest cleared state (round 26, `.caempty` in round 29). */
  .caempty {
    display: flex;
    align-items: baseline;
    gap: var(--space-10);
    font-size: var(--text-130);
    color: var(--fg-muted);
  }

  .caempty b {
    color: var(--fg);
  }

  .cae-mark {
    color: var(--accept);
    font-weight: 700;
  }

  .olink {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .olink:hover {
    text-decoration-color: currentColor;
  }

  /* ============================================================
     Flags by type (#988, round 47): .bytype/.btcells/.btc/.btbar from
     round 47's build.py, --ti being the cell's family ink.
     ============================================================ */
  .bytype {
    padding: 0 var(--space-12);
    margin-bottom: var(--space-14);
  }

  /* #1727 item 4: the total figure is another theme's (the strip's own
     line already carries the total here) */
  .bytype .by {
    display: none;
  }

  .bytype .btl {
    display: block;
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
    margin-bottom: var(--space-8);
  }

  .bytype .btl b {
    color: var(--fg-muted);
    font-weight: 600;
  }

  /* #1150: at 1100 these cells shared the row out so thinly that the
     labels were cut mid-word -- and the label is the only thing telling
     the six family inks apart (see the round's own note above), so a cut
     one is undecodable, not merely untidy. They wrap to a second line
     instead: a floor wide enough for the longest type word, and no
     shrinking past it. On a wide docket they still share one row, which
     is the drawing. */
  .btcells {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-14);
  }

  .btc {
    --ti: var(--fg-muted);
    flex: 1 0 140px;
    min-width: 0;
    background: transparent;
    border: 0;
    padding: 0;
    text-align: left;
    cursor: pointer;
    font: inherit;
    color: inherit;
    transition: opacity var(--motion-180);
  }

  .btc .btn {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--space-8);
    font-family: var(--font-mono);
    font-size: var(--text-105);
    font-weight: 700;
    letter-spacing: var(--tracking-04);
    text-transform: uppercase;
    color: var(--ti);
    white-space: nowrap;
    overflow: hidden;
  }

  .btc .btn i {
    font-style: normal;
    margin-right: var(--space-5);
  }

  .btc .btn b {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    font-weight: 600;
    color: var(--fg);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
  }

  /* A single-hue bar of the count against the largest -- magnitude,
     never identity. */
  .btc .btbar {
    display: block;
    height: 3px;
    margin-top: var(--space-6);
    border-radius: var(--radius-2);
    background: color-mix(in srgb, var(--ti) 16%, transparent);
  }

  .btc .btbar span {
    display: block;
    height: 100%;
    border-radius: var(--radius-2);
    background: var(--ti);
    transition: width var(--motion-300) var(--ease-default);
  }

  .btc:hover .btn,
  .btc.on .btn {
    color: var(--fg);
  }

  .btc:hover .btn i,
  .btc.on .btn i {
    color: var(--ti);
  }

  .btc.on .btbar {
    background: color-mix(in srgb, var(--ti) 30%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ti) 40%, transparent);
  }

  .btcells.picked .btc:not(.on) {
    opacity: 0.38;
  }

  .btc:focus-visible {
    outline: var(--stroke-1) solid var(--accent);
    outline-offset: 4px;
    border-radius: var(--radius-2);
  }

  /* The learning shelf (#642). Its heading is the section's own label
     -- the docket switcher carries no counts (round 30), so the shelf's
     number lives here -- wearing a small hatch swatch so the section
     and its rows share one grammar. */
  .shelf-head {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    margin: var(--space-4) 0 0;
    font-family: var(--font-mono);
    font-size: var(--text-100);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .shelf-head::before {
    content: '';
    display: inline-block;
    width: 18px;
    height: 9px;
    border: var(--stroke-1) solid var(--border);
    background-image: var(--shelf-hatch);
  }

  .shelf-count {
    color: var(--fg);
  }

  .shelf .ftable {
    margin-top: var(--space-8);
  }

  /* The shelf's column heads: the settled table's head typography
     without its sort/filter machinery -- a shelf is a holding area,
     not a second ledger. */
  .shelf-heads th {
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-12);
    text-transform: uppercase;
    color: var(--fg-dim);
    white-space: nowrap;
  }

  /* The learning notice (#1598): a two-line block on the shelf's
     hatch, a neutral rule round it, the first line in full ink; the
     jump is a pill at its right. Not a flag, so no flag ink. */
  .lnote {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-10) var(--space-24);
    margin: 0 0 var(--space-20);
    padding: var(--space-13) var(--space-18) var(--space-14);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-4);
    background-image: var(--shelf-hatch);
  }
  .lnote .lmain {
    flex: 1 1 320px;
    min-width: 0;
  }
  .lnote .lmain b {
    display: block;
    font-family: var(--font-sans);
    font-size: 14.5px;
    font-weight: 650;
    line-height: 1.4;
    color: var(--fg);
  }
  .lnote .lmain span {
    display: block;
    margin-top: var(--space-2);
    font-family: var(--font-sans);
    font-size: var(--text-125);
    line-height: 1.55;
    color: var(--fg-muted);
  }
  .lnote .ljump {
    padding: var(--space-4) var(--space-14);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg);
    font-family: var(--font-mono);
    font-size: var(--text-110);
    font-weight: 600;
    letter-spacing: var(--tracking-04);
    color: var(--fg-muted);
    text-decoration: none;
    white-space: nowrap;
  }
  .lnote .ljump b {
    color: var(--fg);
    font-weight: 600;
  }
  .lnote .ljump i {
    margin-left: var(--space-3);
    font-style: normal;
  }
  .lnote .ljump:hover {
    color: var(--fg);
  }

  /* The early-noise honesty line (#640), shown while the ledger is
     still thin. */
  .shelf-honest {
    margin: var(--space-8) 0 0;
    max-width: 62ch;
    font-family: var(--font-sans);
    font-size: var(--text-125);
    line-height: 1.55;
    color: var(--fg-muted);
  }

  /* The worded half of the provisional marking (#616). Inside .fmark it
     must not inherit the family ink -- it is a trust status, not a
     family. */
  .ptag {
    margin-left: var(--space-8);
    padding: var(--space-1) var(--space-5);
    border: var(--stroke-1) dashed var(--fg-dim);
    border-radius: var(--radius-3);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-10);
    color: var(--fg-muted);
  }

  .pwhy {
    grid-column: 1 / -1;
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
  }

  @media (prefers-reduced-motion: reduce) {
    .openc {
      transition: none;
    }

    /* #780: the stamp's thump, the row's flash and the chip's hover
       lift all turn off -- the lens bar's width/opacity transition
       already shares .frow td:first-child::before's own declaration,
       so it is covered by the blanket rule below rather than repeated. */
    .stamp,
    .frow.struck td,
    .frow td:first-child::before {
      animation: none;
      transition: none;
    }

    .vrow button.v:hover {
      transform: none;
    }

    /* #988: the strip's cell fade and bar growth. */
    .btc,
    .btc .btbar span {
      transition: none;
    }
  }
</style>
