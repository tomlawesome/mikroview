<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Admin-only audit log (issue #112): a read-only, most-recent-first
  // table of every admin-privileged mutation mikroview has recorded --
  // who created a user, changed a detector setting, upserted/deleted an
  // entity, minted/revoked a key, or removed a permanent flag
  // exclusion. See internal/audit.Entry -- nothing here is editable from
  // the UI, mirroring Fleet.svelte's plain read-only table shape rather
  // than Entities.svelte's form-backed CRUD one, since there's nothing
  // to create/edit/delete about a historical log entry.
  //
  // Round 30 (docs/design/concepts/round-30/the-whole.html #s7) draws
  // three columns -- when | who | what -- where "what" is one
  // human-readable sentence, not the raw action/target/detail fields
  // side by side. describeEntry below composes that sentence from
  // exactly those fields (internal/audit.Entry's Action is deliberately
  // an open, extensible vocabulary -- see that type's doc comment -- so
  // unrecognized actions still get a plain, readable fallback rather
  // than a dumped field).
  import { onMount } from 'svelte'
  import FailureLine from './FailureLine.svelte'
  import GhostRows from './GhostRows.svelte'
  import { auditState } from '../lib/audit.svelte'
  import { appState } from '../lib/state.svelte'
  import { watchlistState } from '../lib/watchlist.svelte'
  import { detectorSettingsState } from '../lib/detectorSettings.svelte'
  import { calendarDaysApart, formatHM } from '../lib/format'
  import { compareText, matchesFilter } from '../lib/sortFilter'
  import type { SortDir } from '../lib/sortFilter'
  import { nextSort, ariaSort as sortAriaSort, sortGlyph } from '../lib/tableSort'
  import { labelFor } from '../lib/metricsSeries'
  import type { AuditEntry, FlagType } from '../lib/types'

  onMount(() => {
    auditState.refresh()
    // definitionNoun below reads detectorSettingsState.list to tell a
    // detector from a watch. EngineRoom.svelte already refreshes it for
    // its own bench, but an operator can reach the audit log without
    // ever visiting the engine room. watchlistState needs no second call
    // here -- App.svelte already refreshes it unconditionally on every
    // session (#756).
    detectorSettingsState.refresh().catch(() => {})
  })

  // Every column sorts and filters (#649): click a head to sort by it,
  // again to reverse; a quiet dashed row beneath the heads narrows the
  // list, per round-18/19's ratified idiom, matching Flags.svelte and
  // Watchlist.svelte's own tabs on this same card. Time defaults to
  // newest first, matching the fixed order this replaces. Only three
  // keys now, matching round 30's three columns.
  type SortKey = 'time' | 'actor' | 'what'
  let sortKey = $state<SortKey>('time')
  let sortDir = $state<SortDir>('desc')
  let filters = $state({ time: '', actor: '', what: '' })

  function toggleSort(key: SortKey) {
    const next = nextSort({ key: sortKey, dir: sortDir }, key, key === 'time' ? 'desc' : 'asc')
    sortKey = next.key
    sortDir = next.dir
  }

  function dirGlyph(key: SortKey): string {
    return sortGlyph({ key: sortKey, dir: sortDir }, key)
  }

  function ariaSort(key: SortKey): 'ascending' | 'descending' | 'none' {
    return sortAriaSort({ key: sortKey, dir: sortDir }, key)
  }

  // formatWhen renders round 30's absolute-with-relative-fallback time
  // (the mockup shows "13:47", "12:58" for today's entries and
  // "yesterday" for an older one) -- distinct from formatRelative's
  // uniform "6m ago", which round 30 does not use here. Calendar days,
  // not 24h windows: an entry from 23:59 read at 00:01 the next day is
  // "yesterday", not "0d ago". Older than yesterday falls back to a
  // short day count, then a bare date -- the mockup's fixture never
  // reaches either, but the log itself is not bounded to two days.
  function formatWhen(iso: string, nowMs: number): string {
    const t = new Date(iso).getTime()
    if (Number.isNaN(t)) return iso
    const dayDiff = calendarDaysApart(t, nowMs)
    if (dayDiff <= 0) return formatHM(iso)
    if (dayDiff === 1) return 'yesterday'
    if (dayDiff < 7) return `${dayDiff}d ago`
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  // flagKey turns a flag/exclusion id -- always Type:Target, per
  // internal/flags.flagID -- into the mockup's "TYPE · target" reading,
  // e.g. "port_scan:198.51.100.77" -> "PORT SCAN · 198.51.100.77". The
  // docket's own flag-type label (lib/metricsSeries.ts's
  // labelFor -- the same lookup Flags.svelte's badges read, which CSS
  // then uppercases) is used rather than reinventing the label from the
  // id's words: a second, independent underscore-to-words mapping is
  // exactly how this used to read "DISTRIBUTED BRUTE FORCE" where the
  // docket says "DISTRIBUTED BRUTE-FORCE" (#1161; #1127 names the same
  // mistake shape elsewhere). A type the record doesn't know reads as
  // its own text, as it does in Flags.svelte (#1519).
  function flagKey(id: string): string {
    const i = id.indexOf(':')
    if (i < 0) return id
    const type = id.slice(0, i)
    const label = labelFor(type as FlagType)
    return `${label.toUpperCase()} · ${id.slice(i + 1)}`
  }

  // A definition id alone doesn't say whether it names a detector or a
  // watch: a custom detector and a watch both get the same random
  // 32-hex id (internal/api.newDefinitionEntryID and
  // engine.newDefinitionID are deliberate mirrors of each other, per
  // their own doc comments), and the audit action itself is shared --
  // handleDefinitionsCreate/Update/Delete/Clone all record a plain
  // "definition.*" action whichever kind they touch. Calling both a
  // "definition" is #1161's fourth mismatch: a watch is a watch.
  // watchlistState.entries and detectorSettingsState.list are the two
  // lists the rest of the app already keeps, by id, for exactly this
  // distinction (Watchlist.svelte, EngineRoomWatchers.svelte) -- read
  // from here rather than re-derived. An id neither recognises (most
  // often one since deleted, or before either list has loaded) falls
  // back to the generic noun this file always used.
  function definitionNoun(id: string): string {
    if (watchlistState.entries.some((w) => w.id === id)) return 'watch'
    if (detectorSettingsState.list.some((d) => d.name === id)) return 'detector'
    return 'definition'
  }

  // describeEntry composes the "what" sentence from action/target/detail
  // -- the fields the app already has, nothing invented. lead + key +
  // tail concatenate to the full sentence; key is the phrase rendered
  // with emphasis (<span class="k">), matching the mockup's rows, and
  // is '' where no single field reads naturally as the highlighted
  // subject. Known actions get phrasing matching the mockup's verb +
  // subject + "·" idiom; anything else (a future action string -- the
  // vocabulary is deliberately open, see internal/audit.Entry.Action)
  // falls back to a humanized version of the action string itself
  // rather than showing it raw or dropping the record.
  type What = { lead: string; key: string; tail: string }

  function tailOf(detail: string | undefined): string {
    return detail ? ` · ${detail}` : ''
  }

  // A shipped detector's id is readable ("port_scan"); anything the
  // operator makes -- a watch, a detector of their own -- carries a
  // generated 32-hex one. Leading a row with that pushed the name, the
  // one part a person recognises, past the middot: "created definition
  // 3805d355… · nas-shares-watch" (#1161).
  const OPAQUE_ID = /^[0-9a-f]{32}$/

  // The name goes first and the id follows, for the two actions whose
  // detail *is* the name (internal/api/definitions.go records e.Name).
  // The same action is also recorded when a verdict promotes a flag
  // into an observing entry, and there the detail is a sentence rather
  // than a name (flags_watchlist.go) -- a single unspaced word is what
  // tells the two apart, so that row is left exactly as it read.
  function named(lead: string, e: AuditEntry): What {
    if (e.detail && !/\s/.test(e.detail) && OPAQUE_ID.test(e.target)) {
      return { lead, key: e.detail, tail: ` · ${e.target}` }
    }
    return { lead, key: e.target, tail: tailOf(e.detail) }
  }

  const KNOWN_ACTIONS: Record<string, (e: AuditEntry) => What> = {
    'flag.clear': (e) => ({
      lead: 'cleared flag ',
      key: flagKey(e.target),
      tail: e.detail ? ` — "${e.detail}"` : '',
    }),
    'flag.clear_all': (e) => ({ lead: 'cleared all flags', key: '', tail: tailOf(e.detail) }),
    // #1161: both fell through to the humanizing fallback, which prints
    // the flag id raw -- "flag verdict distributed_brute_force:port 22"
    // where the docket calls the same flag "DISTRIBUTED BRUTE-FORCE ·
    // port 22". flagKey is that reading, and the other flag rows here
    // already use it.
    'flag.verdict': (e) => ({ lead: 'flag verdict ', key: flagKey(e.target), tail: tailOf(e.detail) }),
    'flag.verdict_undo': (e) => ({ lead: 'undid the verdict on flag ', key: flagKey(e.target), tail: '' }),
    // #1232: the event, never the words -- the note lives on the flag
    // alone, so this row says that one was rewritten and nothing more.
    // Listed here rather than left to the fallback for the #1161 reason
    // above: the fallback prints the flag id raw.
    'flag.note_edit': (e) => ({ lead: 'edited the note on flag ', key: flagKey(e.target), tail: '' }),
    'flag.clear_permanent': (e) => ({ lead: 'permanently cleared flag ', key: flagKey(e.target), tail: '' }),
    'flag.exclusion_remove': (e) => ({ lead: 'removed exclusion for ', key: flagKey(e.target), tail: '' }),
    'user.create': (e) => ({ lead: 'created user ', key: e.target, tail: tailOf(e.detail) }),
    'user.delete': (e) => ({ lead: 'deleted user ', key: e.target, tail: tailOf(e.detail) }),
    'account.password_changed': (e) => ({ lead: 'changed password for ', key: e.target, tail: tailOf(e.detail) }),
    'account.sessions_ended': (e) => ({ lead: 'ended all sessions for ', key: e.target, tail: '' }),
    'account.link_sso': (e) => ({ lead: 'linked SSO for ', key: e.target, tail: tailOf(e.detail) }),
    // "key", the word Settings uses for the same thing on the screen
    // that makes them -- "an ingest key lets one router push its
    // state", "+ mint a key" -- not "API token", which named it a
    // second way in the one place an operator checks what happened
    // (#1161).
    'token.create': (e) => ({ lead: 'minted key ', key: e.target, tail: tailOf(e.detail) }),
    'token.revoke': (e) => ({ lead: 'revoked key ', key: e.target, tail: '' }),
    // #1547: the second line of a router removal whose key could not be
    // revoked; the device.removed row before it says the removal began.
    'device.remove_incomplete': (e) => ({ lead: 'removed router ', key: e.target, tail: ', key not revoked' }),
    'entity.upsert': (e) => ({ lead: 'updated entity ', key: e.target, tail: tailOf(e.detail) }),
    'entity.delete': (e) => ({ lead: 'deleted entity ', key: e.target, tail: '' }),
    'coverage.declare': (e) => ({ lead: 'declared coverage for ', key: e.target, tail: tailOf(e.detail) }),
    'coverage.undeclare': (e) => ({ lead: 'undeclared coverage for ', key: e.target, tail: '' }),
    // create/clone/update/delete apply to either kind -- definitionNoun
    // (above) is what tells them apart (#1161). reset and promote don't
    // need it: handleDefinitionsReset only ever resets a shipped
    // detector's params, and handleDefinitionsPromote only ever moves
    // destinations onto an inverted watch's permitted list (both
    // internal/api/definitions.go) -- always the one kind, so it's named
    // outright rather than looked up.
    'definition.create': (e) => named(`created ${definitionNoun(e.target)} `, e),
    'definition.clone': (e) => named(`cloned ${definitionNoun(e.target)} `, e),
    'definition.update': (e) => ({
      lead: `updated ${definitionNoun(e.target)} `,
      key: e.target,
      tail: tailOf(e.detail),
    }),
    'definition.delete': (e) => ({
      lead: `deleted ${definitionNoun(e.target)} `,
      key: e.target,
      tail: tailOf(e.detail),
    }),
    'definition.reset': (e) => ({ lead: 'reset detector ', key: e.target, tail: '' }),
    'definition.promote': (e) => ({ lead: 'promoted watch ', key: e.target, tail: tailOf(e.detail) }),
    'definition.observing.start': (e) => ({ lead: 'started observing ', key: e.target, tail: '' }),
    'definition.observing.stop': (e) => ({ lead: 'stopped observing ', key: e.target, tail: '' }),
    'definition.suggestion.accept': (e) => ({ lead: 'accepted suggestion ', key: e.target, tail: tailOf(e.detail) }),
    'definition.suggestion.hide': (e) => ({ lead: 'hid suggestion ', key: e.target, tail: tailOf(e.detail) }),
    'definition.suggestion.unhide': (e) => ({ lead: 'unhid suggestion ', key: e.target, tail: tailOf(e.detail) }),
    'definition.suggestion.reset': (e) => ({ lead: 'reset suggestions', key: '', tail: tailOf(e.detail) }),
    'setup.step_skipped': (e) => ({ lead: 'skipped setup ', key: e.target, tail: tailOf(e.detail) }),
    'setup.step_forced': (e) => ({ lead: 'forced setup ', key: e.target, tail: tailOf(e.detail) }),
    'ingest.routeros': (e) => ({ lead: 'ingested from ', key: e.target, tail: tailOf(e.detail) }),
    'ingest.routeros.refused': (e) => ({ lead: 'refused ingest from ', key: e.target, tail: tailOf(e.detail) }),
  }

  function describeEntry(e: AuditEntry): What {
    const known = KNOWN_ACTIONS[e.action]
    if (known) return known(e)
    // Fallback for an action string this table doesn't recognize yet:
    // humanize the dotted/underscored action itself rather than
    // printing it raw, and keep target/detail attached so no field is
    // silently dropped.
    const words = e.action.replace(/[._]/g, ' ').trim()
    return { lead: `${words} `, key: e.target, tail: tailOf(e.detail) }
  }

  function whatText(e: AuditEntry): string {
    const w = describeEntry(e)
    return `${w.lead}${w.key}${w.tail}`
  }

  // #736 (corrected 2026-08-31): the backend's action set is almost
  // entirely mutations -- definition.*, detector.update, entity.*,
  // coverage.*, flag.clear, store.retention, token.*, user.*, plus
  // exactly ingest.routeros(.refused) -- so a mutation/refusal/routine
  // split left one bucket holding ~95% of rows and the log one colour
  // again. Classify by subject family instead, since that is what
  // actually varies down the page. Refusal outranks its family: a
  // refused push is a refusal first, checked before any family prefix.
  // ingest.routeros and anything this classifier has never seen both
  // fall through to 'routine' -- unstyled, quiet body ink -- rather
  // than guessing an unrecognised action into another family's meaning.
  // Colour is never the only channel: describeEntry's own lead verb
  // ("revoked", "refused ingest from", "ingested from") already states
  // the distinction in words, so a colourblind reader or a monochrome
  // screenshot loses nothing.
  type EventKind = 'refusal' | 'identity' | 'engine' | 'naming' | 'flag' | 'retention' | 'routine'

  function entryKind(action: string): EventKind {
    if (action.endsWith('.refused')) return 'refusal'
    if (action.startsWith('token.') || action.startsWith('user.')) return 'identity'
    if (action.startsWith('definition.') || action.startsWith('detector.')) return 'engine'
    if (action.startsWith('entity.') || action.startsWith('coverage.')) return 'naming'
    if (action === 'flag.clear') return 'flag'
    if (action === 'store.retention') return 'retention'
    return 'routine'
  }

  const filtered = $derived(
    auditState.list.filter(
      (e) =>
        matchesFilter(formatWhen(e.timestamp, appState.now), filters.time) &&
        matchesFilter(e.actor, filters.actor) &&
        matchesFilter(whatText(e), filters.what),
    ),
  )

  const rows = $derived.by((): AuditEntry[] => {
    const list = [...filtered]
    list.sort((a, b) => {
      switch (sortKey) {
        case 'time':
          return compareText(a.timestamp, b.timestamp, sortDir)
        case 'actor':
          return compareText(a.actor, b.actor, sortDir)
        case 'what':
          return compareText(whatText(a), whatText(b), sortDir)
      }
    })
    return list
  })

  // Off for round-30 fidelity: round 30's audit panel draws no
  // explanatory paragraph above the table -- see
  // docs/design/concepts/round-30/README.md, "No apparatus, anywhere"
  // ("a learned display explains itself once, in the docs"). Unmounted
  // rather than deleted, per the project's build-to-the-mockup-first
  // policy (#700, #691) -- same pattern as LiveTable.svelte's
  // RESIZE_HANDLES_ENABLED, MetricsRegister.svelte's LEDGER_ENABLED, and
  // Topography.svelte's DEGRADED_NOTE_ENABLED. Typed explicitly: a bare
  // `false` narrows to `never` and reports the guarded block below as
  // unreachable.
  const INTRO_ENABLED: boolean = false
</script>

<div class="page scrollbar">
  {#if INTRO_ENABLED}
    <p class="intro">
      Every admin-privileged mutation MikroView has recorded -- who created a user, changed a detector setting,
      upserted/deleted an entity, minted or revoked a key, or removed a permanent flag exclusion. Read-only
      actions (viewing pages, listing users) are never logged here, only mutations.
      {#if auditState.hasMore}
        <span class="truncated">Showing the most recent entries only.</span>
      {/if}
    </p>
  {/if}

  {#if auditState.error}
    <FailureLine text={auditState.error} />
  {:else if !auditState.loaded}
    <GhostRows label="Reading the audit log…" rows={5} />
  {:else if auditState.loaded && auditState.list.length === 0}
    <p class="empty">No admin actions recorded yet.</p>
  {:else if auditState.list.length > 0}
    <table>
      <thead>
        <tr>
          <th onclick={() => toggleSort('time')} aria-sort={ariaSort('time')}>
            When <span class="dir">{dirGlyph('time')}</span>
          </th>
          <th onclick={() => toggleSort('actor')} aria-sort={ariaSort('actor')}>
            Who <span class="dir">{dirGlyph('actor')}</span>
          </th>
          <th onclick={() => toggleSort('what')} aria-sort={ariaSort('what')}>
            What <span class="dir">{dirGlyph('what')}</span>
          </th>
        </tr>
        <tr class="filters">
          <td><input bind:value={filters.time} placeholder="filter" aria-label="Filter by time" /></td>
          <td><input bind:value={filters.actor} placeholder="filter" aria-label="Filter by actor" /></td>
          <td><input bind:value={filters.what} placeholder="filter" aria-label="Filter by what" /></td>
        </tr>
      </thead>
      <tbody>
        {#if rows.length === 0}
          <tr><td colspan="3" class="empty-filtered">No entries match these filters.</td></tr>
        {:else}
          {#each rows as e (e.id)}
            {@const w = describeEntry(e)}
            <tr class="row-{entryKind(e.action)}">
              <td class="mono when" title={formatHM(e.timestamp)}>{formatWhen(e.timestamp, appState.now)}</td>
              <td class="actor">{e.actor}</td>
              <td class="what"><span class="action">{w.lead}{#if w.key}<span class="k">{w.key}</span>{/if}</span>{#if w.tail}<span class="detail">{w.tail}</span>{/if}</td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
  {/if}
</div>

<style>
  .page {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-14) var(--space-16);
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
  }

  .intro {
    margin: 0;
    max-width: 80ch;
    font-size: var(--text-130);
    color: var(--fg-muted);
    line-height: 1.5;
  }

  .truncated {
    display: block;
    margin-top: var(--space-4);
    color: var(--fg-dim, var(--fg-muted));
    font-style: italic;
  }

  .empty {
    margin: 0;
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-10) 0;
  }

  /* #1089: a failed fetch reads as a distinct, coloured state -- never
     the same quiet "nothing here" ink an empty-but-successful log gets. */
  .empty.error {
    color: var(--reject);
  }

  /* Flags.svelte's `.ftable` and Watchlist.svelte's `.watch-table`
     treatment (both round 29/30, `#s7`): a bare table, no elevated
     outer card -- the "heavy card, rounded corners" look the owner
     called out (#719) came from wrapping this same table in one. Mono
     throughout, matching the density both siblings draw. */
  table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--font-mono);
    font-size: var(--text-120);
  }

  th,
  td {
    padding: var(--space-8) var(--space-12);
    text-align: left;
    white-space: nowrap;
  }

  th {
    font-size: var(--text-95);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: var(--tracking-10);
    color: var(--fg-dim);
    border-bottom: var(--stroke-1) solid var(--border);
    cursor: pointer;
    user-select: none;
  }

  th:hover {
    color: var(--fg-muted);
  }

  th .dir {
    display: inline-block;
    min-width: 8px;
    color: var(--accent);
    font-size: var(--text-90);
  }

  /* The quiet dashed filter row (#649), beneath the heads -- matches
     round-18's idiom (docs/design/concepts/round-18/the-docket-opened.html):
     no border of its own, a dashed underline per input, dim until focused. */
  tr.filters td {
    padding: var(--space-2) var(--space-12) var(--space-8);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  tr.filters input {
    width: 100%;
    /* #1147: When and Who hug their content (see the width:1% rule
       below), which squeezed the When filter to 41px -- narrow enough to
       clip its own "filter…" placeholder. The floor is the placeholder
       plus room to type in; the What column is wide and unaffected. */
    min-width: 7.5em;
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-110);
    color: var(--fg-muted);
    padding: var(--space-2) 0;
    outline: none;
  }

  tr.filters input::placeholder {
    color: var(--fg-dim);
    opacity: 0.7;
  }

  tr.filters input:focus {
    border-bottom-color: var(--accent);
  }

  /* Matches Watchlist's `.empty-row`: a colspan message reads as plain
     prose, not a dense-mono log line, and carries no border of its own. */
  .empty-filtered {
    color: var(--fg-dim);
    font-family: var(--font-sans);
    font-size: var(--text-130);
    padding: var(--space-14);
    white-space: normal;
    border-bottom: none;
  }

  tbody tr {
    border-bottom: var(--stroke-1) solid var(--border);
  }

  /* Same hover as `.frow`/`.wt-row`: a plain highlight, not zebra
     striping -- neither sibling stripes its rows. */
  tbody tr:hover td {
    background: var(--bg-hover);
  }

  .mono {
    font-family: var(--font-mono);
    color: var(--fg);
  }

  .actor {
    color: var(--fg);
    font-weight: 600;
  }

  /* When and Who hug their content so What -- the only column with a
     sentence in it -- takes the slack. Without this the auto layout
     spreads three columns evenly and the log reads as mostly gutter,
     which is half of why the owner called it "dropped in from another
     project" (#719). */
  th:nth-child(1),
  th:nth-child(2),
  .when,
  .actor {
    width: 1%;
  }

  .when {
    white-space: nowrap;
  }

  /* "what" is round 30's single composed sentence (#s7's when|who|what
     table) -- muted body text with the sentence's subject (a flag,
     entity, user, definition…) picked out via .k, matching the
     mockup's rows. */
  .what {
    color: var(--fg-muted);
    white-space: normal;
    max-width: 480px;
  }

  .what .k {
    color: var(--fg);
    font-weight: 600;
  }

  /* #736 (corrected 2026-08-31): the detail/quote a describeEntry tail
     carries (e.g. "· expected, speed test") stays body ink regardless of
     the row's family -- only the action (lead verb + subject) takes the
     ink below, so the log doesn't trade one uniform page for a
     rainbow-coloured one. A plain rule directly on .detail always wins
     over the inherited family colour from .what, no matter the family
     selector's own specificity. */
  .what .detail {
    color: var(--fg-muted);
  }

  /* Colour the action by its subject family, not by mutation/refusal/
     routine -- the backend's action set is almost entirely mutations
     (definition.*, detector.update, entity.*, coverage.*, flag.clear,
     store.retention, token.*, user.*), so that split left one bucket
     holding ~95% of rows and the log one colour again (see entryKind's
     comment). Reuses the app's existing action-badge inks, no audit-only
     palette. Refusal outranks its family and is checked first in
     entryKind. ingest.routeros and any action this classifier has never
     seen fall through to unstyled routine -- quiet body ink, per the
     .what/.what .k rules above -- rather than borrowing another
     family's meaning. */
  tr.row-refusal .what .action,
  tr.row-refusal .what .action .k {
    color: var(--reject);
  }

  tr.row-identity .what .action,
  tr.row-identity .what .action .k {
    color: var(--marked);
  }

  tr.row-engine .what .action,
  tr.row-engine .what .action .k {
    color: var(--log);
  }

  tr.row-naming .what .action,
  tr.row-naming .what .action .k {
    color: var(--natted);
  }

  tr.row-flag .what .action,
  tr.row-flag .what .action .k {
    color: var(--now);
  }

  tr.row-retention .what .action,
  tr.row-retention .what .action .k {
    color: var(--accent);
  }

  @media (max-width: 700px) {
    th,
    td {
      padding: var(--space-8) var(--space-10);
    }
  }
</style>
