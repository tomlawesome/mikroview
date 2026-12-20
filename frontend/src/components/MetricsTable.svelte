<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The table: metrics' third view (#488,
  // docs/design/screens/metrics/DESIGN.md).
  //
  // "A peer, not a fallback: the same hour and the same totals, sortable
  // and copyable, refused columns in refused ink, the cursor's minute
  // highlighted amber and selected across view switches."
  //
  // It is also the record's identity-without-colour proof: every column
  // is named in words, so the page still answers every question with the
  // ink switched off entirely.
  import { beforeCounting, type MetricsHour } from '../lib/metricsSeries'
  import { formatHM } from '../lib/format'
  import MetricsTotals from './MetricsTotals.svelte'
  import CustomTopTalkers from './CustomTopTalkers.svelte'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import { nextSort, ariaSort as sortAriaSort } from '../lib/tableSort'

  // liveSince is when this process started counting (GET /api/stats);
  // absent on an older server or in a fixture, in which case no minute
  // is claimed to predate anything. See countCell below.
  let {
    hour,
    cursor,
    onselect,
    liveSince = null,
  }: {
    hour: MetricsHour
    cursor: number
    onselect: (index: number) => void
    liveSince?: string | null
  } = $props()

  // 'minute' plus one key per series, so a column header sorts the thing
  // it names rather than an index into a parallel array.
  type SortKey = string
  let sortKey = $state<SortKey>('minute')
  // Newest first, matching the fall (#363) and both drawn views' brink.
  let sortDir = $state<'asc' | 'desc'>('desc')

  // natted gets its own ink (#634 round 21: "natted (teal)") rather than
  // riding the traffic/refused pair -- it's neither an accept nor a
  // drop, and the app already has a token for exactly this fact
  // (app.css's --natted, the same one the row backgrounds use).
  const columns = $derived(
    hour.traffic.map((s) => ({ key: s.key as string, label: s.label, ink: s.ink, natted: s.key === 'natted' })),
  )

  function valueAt(index: number, key: SortKey): number {
    if (key === 'flags') return hour.episodesPerMinute[index] ?? 0
    const series = hour.traffic.find((s) => s.key === key)
    return series ? series.values[index] : 0
  }

  // Top port/top talker (#644 round 21) aren't sortable columns: they're
  // a label per minute, not a count, so there is nothing for a numeric
  // sort to compare -- same reason 'minute' itself sorts on index rather
  // than through valueAt. An em dash means "unknown," not "zero": either
  // GET /api/stats/tops hasn't answered for this minute yet, or the ring
  // buffer no longer holds every event from it (MinuteTop.complete is
  // false) -- see lib/metricsSeries.ts's own doc comment on MinuteTop.
  // #1169: a minute that ended before this process started counting has
  // every count at zero because nobody was watching it, not because
  // nothing happened -- and the table said "0" under Accept, Log, Drop
  // and the rest while Top port and Top talker on the same row honestly
  // said "—". Same em dash here, for the same reason.
  function countCell(index: number, value: number): string {
    return beforeCounting(hour.axis[index], liveSince) ? '—' : String(value)
  }

  function topCell(index: number, field: 'talker' | 'port'): string {
    const top = hour.tops[index]
    if (!top || !top.complete) return '—'
    const v = top[field]
    return v && v.length > 0 ? v : '—'
  }

  const order = $derived(
    Array.from({ length: hour.axis.length }, (_, i) => i).sort((a, b) => {
      const d = sortKey === 'minute' ? a - b : valueAt(a, sortKey) - valueAt(b, sortKey)
      // A stable tie-break on the minute, so equal counts stay in time
      // order instead of shuffling when the data refreshes.
      return (sortDir === 'asc' ? d : -d) || a - b
    }),
  )

  function sortBy(key: SortKey) {
    const next = nextSort({ key: sortKey, dir: sortDir }, key, 'desc')
    sortKey = next.key
    sortDir = next.dir
  }

  function ariaSort(key: SortKey): 'ascending' | 'descending' | 'none' {
    return sortAriaSort({ key: sortKey, dir: sortDir }, key)
  }

  const episodesTotal = $derived(hour.episodesPerMinute.reduce((a, b) => a + b, 0))

  // Copyable, per the record: the whole hour as tab-separated figures,
  // in the order currently on screen -- what someone sorted to find is
  // what they get, not a differently-ordered second answer.
  const copyText = $derived(
    [
      ['minute', ...columns.map((c) => c.label), 'flag episodes', 'top port', 'top talker'].join('\t'),
      ...order.map((i) =>
        [
          formatHM(hour.axis[i]),
          ...hour.traffic.map((s) => countCell(i, s.values[i])),
          countCell(i, hour.episodesPerMinute[i] ?? 0),
          topCell(i, 'port'),
          topCell(i, 'talker'),
        ].join('\t'),
      ),
      // The hour-total row's own top port/talker would need the whole
      // hour's raw counts, not just each minute's already-decided
      // winner (the two are not the same statistic -- see
      // internal/store/ring.go's HourTops doc comment) -- left blank
      // rather than answering a different question than the column
      // header claims.
      ['hour total', ...hour.traffic.map((s) => s.total), episodesTotal, '—', '—'].join('\t'),
    ].join('\n'),
  )

  const flash = new CopyFlash()

  async function copyFigures() {
    await flash.run('hour', () => copyToClipboard(copyText))
  }
</script>

<div class="table-view">
  <!-- No printed heading: round 37's band runs straight from the hourline
       into its six columns, each of which names its own question. The
       drawing supplies the name this section still owes a screen reader
       itself, as `.ledger`'s own aria-label, so dropping the visible h3
       does not leave the band anonymous. -->
  <section class="totals" aria-label="The ledger: the same hour in totals — magnitude, not time">
    <MetricsTotals {hour} />
  </section>

  <section class="figures">
    <div class="figures-head">
      <h3>Every minute <span>· click a minute to put the cursor on it</span></h3>
      <button class="copy" onclick={copyFigures}>{flash.label('hour', 'Copy the hour')}</button>
    </div>

    {#if hour.axis.length === 0}
      <p class="empty">No minutes recorded yet.</p>
    {:else}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col" aria-sort={ariaSort('minute')}>
                <button onclick={() => sortBy('minute')}>Minute</button>
              </th>
              {#each columns as column (column.key)}
                <th scope="col" class:refused={column.ink === 'refused'} class:natted={column.natted} aria-sort={ariaSort(column.key)}>
                  <button onclick={() => sortBy(column.key)}>{column.label}</button>
                </th>
              {/each}
              <th scope="col" aria-sort={ariaSort('flags')}>
                <button onclick={() => sortBy('flags')}>Flag episodes</button>
              </th>
              <!-- Not sortable -- a label per minute, not a count. See
                   topCell's own comment. -->
              <th scope="col">Top port</th>
              <th scope="col">Top talker</th>
            </tr>
          </thead>
          <tbody>
            {#each order as i (hour.axis[i])}
              <tr class:selected={i === cursor} aria-selected={i === cursor}>
                <th scope="row">
                  <button class="minute" onclick={() => onselect(i)}>{formatHM(hour.axis[i])}</button>
                </th>
                {#each hour.traffic as series (series.key)}
                  <td class:refused={series.ink === 'refused'} class:natted={series.key === 'natted'}
                    >{countCell(i, series.values[i])}</td
                  >
                {/each}
                <td>{countCell(i, hour.episodesPerMinute[i] ?? 0)}</td>
                <td class="top">{topCell(i, 'port')}</td>
                <td class="top">{topCell(i, 'talker')}</td>
              </tr>
            {/each}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Hour total</th>
              {#each hour.traffic as series (series.key)}
                <td class:refused={series.ink === 'refused'} class:natted={series.key === 'natted'}>{series.total}</td>
              {/each}
              <td>{episodesTotal}</td>
              <!-- Deliberately blank: see copyText's own comment on why
                   the hour total isn't "whichever port/talker won the
                   most individual minutes". -->
              <td class="top">—</td>
              <td class="top">—</td>
            </tr>
          </tfoot>
        </table>
      </div>
    {/if}
  </section>

  <section class="saved">
    <h3>Your saved breakdowns <span>· each one its own filter, kept in this browser</span></h3>
    <div class="widgets">
      <CustomTopTalkers />
    </div>
  </section>
</div>

<style>
  /* Rounds 36-37 (#803) supersede #732's left-hand column. Round 36 drew
     the ledger under the minutes; the owner's verdict was "love the
     ledger but put them at the top not beneath", and round 37's #s4 draws
     it as a full-width band across the head of the view with a rule
     closing it off from the table below. So the view is a plain vertical
     stack -- ledger, then the minutes, then the saved breakdowns -- and
     the table gets the whole width instead of what a 320px sidebar left
     it. Nothing is sticky: it all scrolls with the page, which was #732's
     own reason for moving the totals out of a scroller. */
  .table-view {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 26px;
    min-width: 0;
  }

  /* Matching the drawn `.ledger`: 92% wide against the same max as the
     table below it, so the two share one measure, and the rule is the
     boundary between magnitude and time rather than a box around either. */
  .totals {
    width: 92%;
    max-width: 1480px;
    min-width: 0;
    padding-bottom: var(--space-18);
    border-bottom: var(--stroke-1) solid var(--hair-2);
  }

  .figures,
  .saved {
    width: 100%;
    min-width: 0;
  }

  h3 {
    margin: 0 0 var(--space-10);
    font-size: var(--text-110);
    font-weight: 650;
    color: var(--fg-muted);
  }

  h3 span {
    font-weight: 400;
    color: var(--fg-dim);
  }

  .figures-head {
    display: flex;
    align-items: center;
    gap: var(--space-10);
  }

  .figures-head h3 {
    margin-bottom: var(--space-10);
  }

  /* #716: was `margin-left: auto`, pushing this button to the far right
     of the row where it read as detached from anything. It belongs to
     the "Every minute" heading beside it, so it now just sits next in
     the flex row, spaced by .figures-head's own gap. */
  .copy {
    margin-bottom: var(--space-10);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    color: var(--fg-muted);
    font-size: var(--text-110);
    padding: var(--space-3) var(--space-9);
  }

  .copy:hover {
    color: var(--fg);
    border-color: var(--fg-dim);
  }

  .empty {
    margin: 0;
    font-size: var(--text-120);
    color: var(--fg-dim);
  }

  /* The hour's figures sit centred and whole, with no scroller of their
     own and no box around them: a table that scrolls inside a page that
     also scrolls gives the operator two scrollbars and a guess about
     which one moves what.

     No `overflow` here, deliberately. Any value other than `visible`
     makes this the scroll container for the sticky head below, and a
     container that never scrolls gives sticky no range to work in --
     the head would silently stop sticking to the page. The mockup's own
     .mtable clips, but the mockup draws 14 rows and no sticky head, so
     it never had to choose between the two. We keep every minute, so we
     keep the head. */
  .table-wrap {
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }

  /* Round 30's override block (the-whole.html, ~line 1978) supersedes
     the first draft's fixed 640px floor: the table spans its container
     instead of sitting as a narrow column in a wide scene (#716). */
  table {
    width: 92%;
    max-width: 1480px;
    min-width: 0;
    border-collapse: collapse;
    font-family: var(--font-mono);
    font-size: var(--text-120);
  }

  th,
  td {
    padding: var(--space-5) var(--space-18);
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  td {
    color: var(--fg);
    font-family: var(--font-mono);
  }

  /* Every header cell gets the same small-caps treatment whether or not
     it holds a sort button -- Top port/Top talker aren't sortable but
     must still read like the rest of the row instead of falling back to
     the browser's default th styling (#716). */
  /* Sticky again (#716): the table runs the full ~90-minute hour against
     the page's own scroll, so the column heads have to hold. This works
     only because .table-wrap sets no overflow -- see its comment.
     Opaque background so scrolled-under rows don't show through, the
     same token LiveTable.svelte's own sticky header cells use. */
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--bg-elevated);
    border-bottom: var(--stroke-1) solid var(--hair-2);
    text-align: right;
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-12);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  thead th button {
    all: unset;
    display: block;
    width: 100%;
    cursor: pointer;
    text-align: inherit;
  }

  thead th button:hover {
    color: var(--fg);
  }

  /* `all: unset` above drops the UA focus ring; these headers are
     keyboard-reachable sort controls, so put it back in the app's own
     focus ink rather than leaving them silently unfocusable. */
  thead th button:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: -2px;
  }

  thead th.refused {
    color: var(--chart-refused);
  }

  thead th.natted {
    color: var(--natted);
  }

  thead th:first-child {
    text-align: left;
  }

  tbody th {
    padding: 0;
    text-align: left;
    font-weight: 400;
    border-bottom: var(--stroke-1) solid var(--border);
  }

  tbody th button.minute {
    background: transparent;
    border: none;
    color: var(--fg-muted);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    padding: var(--space-4) var(--space-10);
    width: 100%;
    text-align: left;
  }

  /* Round 30 drops the zebra striping and the sticky elevated header
     band for a hairline under every row (#716). */
  tbody td {
    border-bottom: var(--stroke-1) solid var(--border);
  }

  /* Amber is time: the cursor's minute, the same colour it wears on the
     drum and the register, so the three views agree about which minute
     is selected. */
  tbody tr.selected {
    background: color-mix(in srgb, var(--now) 16%, transparent);
    box-shadow: inset 2px 0 0 var(--now);
  }

  tbody tr.selected th button.minute {
    color: var(--fg);
    font-weight: 600;
  }

  td.refused {
    color: var(--chart-refused);
  }

  /* natted's own ink (#634 round 21) -- neither accepted nor refused,
     so it gets the app's existing NAT token rather than riding either. */
  td.natted {
    color: var(--natted);
  }

  /* Top port/top talker: a label per minute, not a count, so it reads
     left-aligned under a right-aligned header, per the mockup's td.t
     override (#716). */
  td.top {
    text-align: left;
  }

  tfoot th,
  tfoot td {
    border-top: var(--stroke-1) solid var(--hair-2);
    font-weight: 600;
    color: var(--fg);
  }

  tfoot th {
    text-align: left;
    font-size: var(--text-95);
    letter-spacing: var(--tracking-12);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .widgets {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: var(--space-14);
    align-items: start;
  }
</style>
