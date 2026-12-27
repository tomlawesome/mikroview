<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import type { FirewallEvent, Flag } from '../lib/types'
  import { countryFlag, formatAddr, formatTimeMs, isPublicIp, rawTooltip } from '../lib/format'
  import { geoLookup } from '../lib/api'
  import { countryName, ownerLabel } from '../lib/geo'
  import { appState, natSide } from '../lib/state.svelte'
  import { laneNameFor } from '../lib/fall.svelte'
  // #1200: both dropped from the row by #644's rewrite, restored here.
  // IpInvestigateButton is the same component EventDetailSheet.svelte
  // already mounts for its Source/Destination rows -- reused, not
  // reimplemented, so the popover it opens (lib/ipLookup.svelte) stays
  // the one instance both surfaces share.
  import IpInvestigateButton from './IpInvestigateButton.svelte'
  // #1201: the ⚑ mark's own click target -- which flag(s) it should
  // open. #1269: this used to be read here by filtering the whole
  // flagsState.list against event.srcIp, independently, on every
  // flagged row -- undoing the one-pass join LiveTable already built
  // (lib/grouping.ts's flagsBySource) to decide *whether* to draw the
  // mark in the first place. sourceFlags below is that join's own
  // answer for this row, handed down as a prop instead of re-scanned.
  // topologyNavState is #724's own dial-to-docket handoff, reused
  // unchanged for the one-flag case.
  import { topologyNavState } from '../lib/topologyNav.svelte'
  // #729: LiveTable and this component share one column template (since
  // #1722 `.row` is its own grid on that template, spanning LiveTable's
  // grid, so it can skip rendering off screen) -- the header renders
  // columnState.visibleColumns, so every optional cell below is gated on
  // the same columnState.isColumnVisible(key) call. A column left out
  // here but still counted in the header (or vice versa) would put every
  // later cell of the row under the wrong heading.
  import { columnState } from '../lib/columns.svelte'
  import ActionBadge from './ActionBadge.svelte'
  import RouterRuleButton from './RouterRuleButton.svelte'
  import TraceOnMapButton from './TraceOnMapButton.svelte'
  import CopyButton from './CopyButton.svelte'
  import EditNameButton from './EditNameButton.svelte'
  // Asked once per row (editAvailable below) rather than left to
  // EditNameButton's own guard: a viewer's row would otherwise still
  // build components that render nothing, and the live view renders up
  // to MAX_RENDERED_ROWS of these rows. Also passed down as the
  // `available` prop on each EditNameButton, so an admin's row doesn't
  // have all four pencils independently re-read the same getter (#1070).
  import { nameEditorState } from '../lib/nameEditor.svelte'

  let {
    event,
    // The resolved friendly name for event.deviceId (falls back to the
    // id itself, same convention as EventCardMobile/EventDetailSheet's
    // own deviceName prop) -- #717 restores Device as a column, so every
    // row needs it, not just the mobile card and the sheet.
    deviceName = '',
    // Grouping (#341). count > 1 means this row stands for several
    // identical connections and the time cell shows the count instead --
    // the time is the same second on every row at any real rate, so it
    // is the least useful thing in the most prominent column.
    count = 1,
    // sourceFlags is this row's slice of LiveTable's one-pass join
    // (lib/grouping.ts's flagsBySource): the open flags, if any, against
    // this row's source -- not "this event caused that flag", a flag
    // records what it was raised about, not which events evidenced it
    // (#341). A non-empty list drives the full-row wash (the-whole.html's
    // tr.hl) *and* a ⚑ after the time (its .rmk): round 30 draws both,
    // and the mark annotates the wash rather than replacing it. Round 29
    // drew no mark, which is why #685 took one out; that ruling is
    // superseded (#691's round-30 audit). The mark rides after the time,
    // never before it -- ahead of the figures it pushes the first digit
    // right and breaks the left edge the tabular numerals line up on.
    // #1117: DOM order alone does not keep it there -- see .time/.rmk
    // below for why the mark draws in its own reserved gutter instead of
    // sharing the timestamp's box.
    sourceFlags = [],
    expandable = false,
    expanded = false,
    onToggle,
    // member rows are the individual events shown under an opened group.
    member = false,
    // dimmed (#644's whisper fence): true when this row's receipt time
    // falls outside a drawn fence range. Visual only, same as the-whole.
    // html's own .outside{opacity} treatment -- the row is still here,
    // still filterable, just quiet.
    dimmed = false,
    // #644's squared columns retired the per-action row washes; alternate
    // rows carry a faint band instead, decided by the caller from display
    // order (a CSS nth-child can't see it: rows share their grid with
    // header cells and drawer notes, and grouping shifts the parity).
    banded = false,
    selected = false,
    // Opens the row's detail surface (EventDetailSheet) -- the raw line,
    // NAT lookup and MAC lookup live there, and every row must be able
    // to reach it, not just the mobile cards that always could. Device,
    // chain, interfaces, src port, NAT and MAC are no longer exclusive
    // to the sheet (#717 restores them as columns too, see
    // columns.svelte.ts), but the sheet stays the one place for the
    // rest of a row's detail.
    onOpen,
    // #1697 13c: the id of the open Line detail side panel when this row is the chosen one; the time cell is then its
    // disclosure (aria-expanded, aria-controls). Absent on every other row, and always under the sheet.
    detailId,
  }: {
    event: FirewallEvent
    deviceName?: string
    count?: number
    sourceFlags?: Flag[]
    expandable?: boolean
    expanded?: boolean
    onToggle?: () => void
    member?: boolean
    dimmed?: boolean
    banded?: boolean
    selected?: boolean
    onOpen?: () => void
    detailId?: string
  } = $props()

  // #1697: the lane of the observed boundary this line crossed, '' when none (the dot is then left out)
  const lane = $derived(laneNameFor(event))

  // Read once per row rather than at each of the row's own pencils
  // (device, source, destination, rule): nameEditorState.available is a
  // getter over two authState fields, and reading it independently at
  // up to four call sites gave each row four reactive subscriptions to
  // the same two booleans instead of one (#1070). Same value either
  // way -- authState.canEdit does not change mid-row -- so this only
  // removes redundant bookkeeping, not behaviour.
  const editAvailable = $derived(nameEditorState.available)

  // #1200: the flag emoji beside Source/Destination's address, restored
  // after #644 left only a bare two-letter code and only when the
  // hostname was missing. countryFlag() already returns '' for an
  // unresolved/missing code (#1198 explains why elsewhere -- a country
  // filter select and a settings line, not a per-row guess), so `{#if
  // srcFlag}` below is enough; there is no separate "unknown" case to
  // render here.
  const srcFlag = $derived(countryFlag(event.srcCountry))
  const dstFlag = $derived(countryFlag(event.dstCountry))

  // #1352: the flag's tooltip names the country, and -- once asked --
  // the network owner too: "United Kingdom · AS13335 Cloudflare, Inc.".
  // No new column; the owner is looked up on the first hover of this
  // flag (geoLookup keeps the answer, so the next row with the same
  // address asks nothing), never carried on the event. Unknown leaves
  // the plain country name.
  let srcOwner = $state<string | null>(null)
  let dstOwner = $state<string | null>(null)
  let srcAsked = false
  let dstAsked = false
  const srcGeoTitle = $derived(geoTitle(event.srcCountry, srcOwner))
  const dstGeoTitle = $derived(geoTitle(event.dstCountry, dstOwner))

  function geoTitle(code: string | undefined, owner: string | null): string {
    const name = countryName(code)
    return owner ? `${name} · ${owner}` : name
  }

  // A listener rather than an attribute handler: the flag is not a
  // control (hovering it only fills in its own tooltip), and it goes
  // after its first use.
  function onFirstHover(node: HTMLElement, ask: () => void) {
    node.addEventListener('mouseenter', ask, { once: true })
    return {
      destroy() {
        node.removeEventListener('mouseenter', ask)
      },
    }
  }

  function askSrcOwner() {
    if (srcAsked || !event.srcIp) return
    srcAsked = true
    const ip = event.srcIp
    geoLookup(ip).then((g) => {
      if (event.srcIp === ip) srcOwner = ownerLabel(g)
    })
  }

  function askDstOwner() {
    if (dstAsked || !event.dstIp) return
    dstAsked = true
    const ip = event.dstIp
    geoLookup(ip).then((g) => {
      if (event.dstIp === ip) dstOwner = ownerLabel(g)
    })
  }

  // flagged (#1201, #1269): whether this row's source carries any open
  // flag at all -- derived from the sourceFlags prop LiveTable already
  // built for this row (lib/grouping.ts's flagsBySource), not a fresh
  // scan of the flag list. Drives the row wash and whether the mark
  // draws at all.
  const flagged = $derived(sourceFlags.length > 0)

  // "open this source's flag ▸" for the one honest choice, or a count
  // when there is more than one to choose among (#1201's ruling, items
  // 1 and 3).
  const flagMarkTitle = $derived(
    sourceFlags.length > 1 ? `${sourceFlags.length} open flags for this source ▸` : "open this source's flag ▸",
  )

  // Exactly one open flag: reuse #724's own dial-to-docket handoff
  // unchanged (topologyNavState.pendingFlagId), so Flags.svelte opens
  // straight to its drawer. Several: no single flag is the honest
  // choice, so the docket gets the source address to filter on instead
  // (topologyNavState.pendingFlagsFilter).
  function openSourceFlag() {
    if (sourceFlags.length === 0 || !event.srcIp) return
    if (sourceFlags.length === 1) {
      topologyNavState.requestFlag(sourceFlags[0].id)
    } else {
      topologyNavState.requestFlagsFilter(event.srcIp)
    }
    appState.view = 'flags'
  }

  // Which Filters field (if either) a NAT token's translated address
  // belongs to (#438's NAT-parity section). Only the two dedicated NAT
  // chains say which side was rewritten -- see
  // internal/routeros/parser.go's isNATChain, mirrored exactly here and
  // in lib/state.svelte.ts's srcCandidates/dstCandidates. The NAT column
  // itself is gone (#644), but the rule cell's lookup trigger still has
  // to resolve against the same table the translation came from -- a NAT
  // event's log-prefix names a rule in the NAT table, not the filter
  // table (#445).
  // What the trace trigger's title names the line as -- the two ends and
  // the port, in the row's own vocabulary, so the button says which line
  // it is about rather than "this one".
  const traceLabel = $derived(
    [event.srcHostName || event.srcIp, '→', event.dstHostName || event.dstIp]
      .filter(Boolean)
      .join(' ')
      .concat(event.dstPort ? ` · ${event.dstPort}/${event.protocol ?? '?'}` : '') || 'this line',
  )

  const natFilterKey = $derived.by(() => {
    const side = natSide(event)
    return side === 'src' ? 'srcQuery' : side === 'dst' ? 'dstQuery' : null
  })

  // #439: row tokens (action, addresses, port, protocol, rule) used to be
  // <button> elements. That's *why* row text couldn't be selected/copied
  // before this -- every browser's UA stylesheet makes button content
  // unselectable, independent of anything app.css did or didn't set
  // (there was no explicit `user-select: none` anywhere to remove).
  // They're plain elements with role="button" now, so their text is
  // ordinary selectable content, and click-to-filter is wired up by hand
  // below instead of coming for free from <button onclick>.
  let rowEl: HTMLDivElement | undefined = $state()

  // Tracks which element a mouse press started on, so a release is only
  // treated as "activating this token" if it started there too --
  // mirrors a native <button>'s own click semantics (mousedown+mouseup
  // on the same element), which stopped being automatic once these
  // cells stopped being <button>s. A plain closure variable rather than
  // $state: nothing reads it reactively, only the next mouseup for the
  // same press, so there's nothing for Svelte to track.
  let pressedTarget: EventTarget | null = null

  // True if the current selection has any content inside this row. Used
  // to tell "clicked" from "just finished dragging to select text"
  // apart at mouseup -- the one moment both look identical (a mousedown
  // and mouseup on the same token) but mean opposite things. Deliberately
  // checked at mouseup, not mousedown: Chrome does not collapse a
  // pre-existing selection until mouseup when the press started inside
  // it (so the selection can still be dragged), so mousedown is too
  // early to see it.
  function selectionWithinRow(): boolean {
    if (!rowEl) return false
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false
    return rowEl.contains(sel.getRangeAt(0).commonAncestorContainer)
  }

  // Wires one token's three activation paths -- mouse press+release on
  // the same element with no selection left behind, or Enter/Space -- to
  // `run`. Every click-to-filter cell below uses this instead of each
  // separately re-deriving the same three handlers.
  //
  // A Svelte action (use:activate) rather than a spread of handler
  // props, and that is a licensing decision as much as a style one: an
  // element spread compiles through svelte's set_attributes runtime,
  // which imports clsx -- pulling a package into the shipped bundle
  // that nothing here uses, and one whose exports map hides its
  // package.json from tools/licenses/generate-notices.mjs, failing the
  // attribution gate. An action attaches the same listeners directly to
  // the node and compiles to none of that.
  function activate(node: HTMLElement, run: () => void) {
    const onmousedown = (e: MouseEvent) => {
      pressedTarget = e.currentTarget
    }
    const onmouseup = (e: MouseEvent) => {
      const startedHere = pressedTarget === e.currentTarget
      pressedTarget = null
      if (!startedHere) return
      if (selectionWithinRow()) return
      run()
    }
    const onkeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      run()
    }
    node.addEventListener('mousedown', onmousedown)
    node.addEventListener('mouseup', onmouseup)
    node.addEventListener('keydown', onkeydown)
    return {
      destroy() {
        node.removeEventListener('mousedown', onmousedown)
        node.removeEventListener('mouseup', onmouseup)
        node.removeEventListener('keydown', onkeydown)
      },
    }
  }
</script>

<div
  bind:this={rowEl}
  class="row"
  class:member
  class:expandable
  class:dimmed
  class:banded
  class:flagged
  class:selected
  data-chain={event.chain}
  title={rawTooltip(event.raw, event.rawTruncated)}
>
  {#if expandable}
    <button
      class="cell time cell-btn count-cell"
      onclick={() => onToggle?.()}
      aria-expanded={expanded}
      title={expanded ? 'Hide these events' : `Show the ${count} events in this group`}
    >
      <span class="count">{count}</span>
      <span class="chev" class:open={expanded}>›</span>
    </button>
  {:else}
    <span class="cell time">
      <span
        class="cell-btn time-btn"
        role="button"
        tabindex="0"
        title="Show this event's details"
        aria-expanded={detailId ? 'true' : undefined}
        aria-controls={detailId || undefined}
        use:activate={() => onOpen?.()}
      >{formatTimeMs(event.time)}</span>{#if flagged}<button
          type="button"
          class="rmk"
          title={flagMarkTitle}
          onclick={openSourceFlag}>&#9873;</button
        >{/if}
    </span>
  {/if}

  <!-- #729: each optional column's markup is a snippet, defined once,
       rather than thirteen separate {#if columnState.isColumnVisible(...)}
       blocks inline -- when nothing is hidden (columnState.allVisible,
       the shipped default), the block below takes the plain-render branch
       and just invokes every snippet unconditionally, so the ordinary row
       costs what it always did: no per-cell reactive gate to evaluate.
       Only once a reader has actually turned something off does it fall
       to the second branch, which checks columnState.isColumnVisible(key)
       per optional cell -- and by then the row has genuinely fewer cells
       to make up for the extra checks. #728 already put this render path
       (810 rows on MAX_RENDERED_ROWS) within reach of vitest's timeout at
       nine cells fewer than this component draws today; duplicating the
       thirteen {#if} checks onto the common case would have made that
       worse for every reader, not just the ones who use the chooser. -->
  {#snippet deviceCell()}
    <!-- #717: restored, in its pre-#644 spot right after Time -- see
         columns.svelte.ts's own comment. The pencil beside the copy
         glyph is #600: Device is the fourth token #413 listed and left
         unbuilt until a device name had somewhere everyone could read
         it. The editor refuses the edit on a device config.yaml names,
         which is most of them -- it asks before it offers a field. -->
    <span class="cell device">
      {#if lane}<span class="lane-dot" data-lane={lane} aria-hidden="true"></span>{/if}
      <span
        class="cell-btn device-btn"
        role="button"
        tabindex="0"
        title="Filter to device: {deviceName || event.deviceId}"
        use:activate={() => appState.setFilter('device', event.deviceId)}
      >{deviceName || event.deviceId}</span>
      <CopyButton value={event.deviceId} label="device id" />
      {#if editAvailable}
        <EditNameButton type="device" value={event.deviceId} label={deviceName || event.deviceId} available={editAvailable} />
      {/if}
    </span>
  {/snippet}

  {#snippet actionCell()}
    <span
      class="cell action cell-btn"
      role="button"
      tabindex="0"
      title="Filter to action: {event.action}"
      use:activate={() => appState.setFilter('action', event.action)}
    >
      <ActionBadge action={event.action} />
    </span>
  {/snippet}

  {#snippet chainCell()}
    <!-- #717: restored, in its pre-#644 spot right after Action -- see
         columns.svelte.ts's own comment. Plain click-to-filter text, no
         buttons, same treatment Proto gets. -->
    {#if event.chain}
      <span
        class="cell chain cell-btn"
        role="button"
        tabindex="0"
        title="Filter to chain: {event.chain}"
        use:activate={() => appState.setFilter('chain', event.chain)}
      >{event.chain}</span>
    {:else}
      <span class="cell chain">—</span>
    {/if}
  {/snippet}

  <!-- Source and Destination each split into a name column and a dim
       address column (#644): the name column shows the resolved host
       name when one exists, otherwise the bare address itself (dim) --
       and the address column then repeats nothing, showing the raw IP
       only where the name column is showing a name, an em dash
       otherwise. The country flag (#1200, restoring what #644's rewrite
       dropped) sits beside that name-column token either way -- with a
       resolved hostname too, not only on a bare address -- and the
       manual IP lookup trigger (also #1200) follows the copy/edit
       affordances, shown whenever the address is public. -->
  {#snippet sourceAddrCell()}
    {#if event.srcIp}
      <span class="cell addr">
        <span
          class="cell-btn addr-btn"
          class:bare={!event.srcHostName}
          role="button"
          tabindex="0"
          title={event.srcHostName ? `${event.srcHostName} — filter to source: ${event.srcIp}` : `Filter to source: ${event.srcIp}`}
          use:activate={() => appState.setFilter('srcQuery', event.srcIp ?? '')}
        >
          {event.srcHostName || event.srcIp}
        </span>
        {#if srcFlag}<span class="geo" title={srcGeoTitle} use:onFirstHover={askSrcOwner}>{srcFlag}</span>{:else}<span class="geo"></span>{/if}
        <CopyButton value={event.srcIp} label="source IP" />
        {#if editAvailable}
          <EditNameButton type="host" value={event.srcIp} device={event.deviceId} label={event.srcIp} available={editAvailable} />
        {/if}
        {#if isPublicIp(event.srcIp)}<IpInvestigateButton ip={event.srcIp} />{/if}
      </span>
    {:else}
      <span class="cell addr">—</span>
    {/if}
  {/snippet}
  <!-- #1149: title on the dim address and MAC cells -- both are fixed-width
       columns holding content that can overrun them (a 15-character IPv4,
       a 17-character MAC), and unlike the name column beside them they had
       nothing to hover when the text was cut. Only where there is a value:
       a tooltip reading "—" says nothing. -->
  {#snippet sourceIpCell()}
    <span class="cell ip" title={event.srcIp && event.srcHostName ? event.srcIp : undefined}>{event.srcIp && event.srcHostName ? event.srcIp : '—'}</span>
  {/snippet}

  <!-- #717: restored, riding beside Source's own facts (its
       pre-#644 neighbour was Destination -- see columns.svelte.ts).
       Same minimal treatment as the existing dst Port column: the bare
       number, no copy/edit/investigate chrome, friendly name (if any)
       in the tooltip only. -->
  {#snippet srcPortCell()}
    {#if event.srcPort}
      <span class="cell port srcport">
        <span
          class="cell-btn port-btn"
          role="button"
          tabindex="0"
          title={event.srcPortName
            ? `${event.srcPortName} — filter to port: ${event.srcPort}`
            : `Filter to port: ${event.srcPort}`}
          use:activate={() => appState.setFilter('port', String(event.srcPort))}
        >{event.srcPort}</span>
      </span>
    {:else}
      <span class="cell port srcport">—</span>
    {/if}
  {/snippet}

  <!-- #717: restored. Plain text, not click-to-filter -- no Filters
       field takes a MAC (see EventDetailSheet.svelte's own comment on
       its Src MAC row), so a link that filtered to nothing would be a
       promise the bar can't keep. Sourced straight off the event, the
       same field the sheet's Src MAC row already reads -- RouterOS
       includes src-mac on some chains/firmwares and not others (see
       internal/routeros/parser.go), never a separate per-row lookup. -->
  {#snippet macCell()}
    <span class="cell mac" title={event.srcMac || undefined}>{event.srcMac || '—'}</span>
  {/snippet}

  {#snippet destAddrCell()}
    {#if event.dstIp}
      <span class="cell addr">
        <span
          class="cell-btn addr-btn"
          class:bare={!event.dstHostName}
          role="button"
          tabindex="0"
          title={event.dstHostName ? `${event.dstHostName} — filter to destination: ${event.dstIp}` : `Filter to destination: ${event.dstIp}`}
          use:activate={() => appState.setFilter('dstQuery', event.dstIp ?? '')}
        >
          {event.dstHostName || event.dstIp}
        </span>
        {#if dstFlag}<span class="geo" title={dstGeoTitle} use:onFirstHover={askDstOwner}>{dstFlag}</span>{:else}<span class="geo"></span>{/if}
        <CopyButton value={event.dstIp} label="destination IP" />
        {#if editAvailable}
          <EditNameButton type="host" value={event.dstIp} device={event.deviceId} label={event.dstIp} available={editAvailable} />
        {/if}
        {#if isPublicIp(event.dstIp)}<IpInvestigateButton ip={event.dstIp} />{/if}
      </span>
    {:else}
      <span class="cell addr">—</span>
    {/if}
  {/snippet}
  {#snippet destIpCell()}
    <span class="cell ip" title={event.dstIp && event.dstHostName ? event.dstIp : undefined}>{event.dstIp && event.dstHostName ? event.dstIp : '—'}</span>
  {/snippet}

  {#snippet protoCell()}
    {#if event.protocol}
      <span
        class="cell proto cell-btn"
        role="button"
        tabindex="0"
        title="Filter to protocol: {event.protocol}"
        use:activate={() => appState.setFilter('protocol', event.protocol ?? '')}
      >
        {event.protocol}
      </span>
    {:else}
      <span class="cell proto">—</span>
    {/if}
  {/snippet}

  <!-- #717: restored, in its pre-#644 spot right after Proto -- see
       columns.svelte.ts's own comment. Split into its two tokens (in/
       out) so either can be clicked independently; both write the same
       shared `interface` filter (matches either side). -->
  {#snippet ifaceCell()}
    <span class="cell iface">
      {#if event.inInterface}
        <span
          class="cell-btn iface-btn"
          role="button"
          tabindex="0"
          title="Filter to interface: {event.inInterface}"
          use:activate={() => appState.setFilter('interface', event.inInterface ?? '')}
        >{event.inInterface}</span>
      {/if}
      {#if event.inInterface && event.outInterface}
        <span class="iface-sep">→</span>
      {/if}
      {#if event.outInterface}
        <span
          class="cell-btn iface-btn"
          role="button"
          tabindex="0"
          title="Filter to interface: {event.outInterface}"
          use:activate={() => appState.setFilter('interface', event.outInterface ?? '')}
        >{event.outInterface}</span>
      {/if}
      {#if !event.inInterface && !event.outInterface}—{/if}
      <!-- #1018: the line's own hop, drawn on the map. Beside the
           interfaces because the hop *is* the two interfaces -- the
           same "the trigger sits with the cell it is about" placement
           the IP and port lookups already follow. -->
      {#if event.inInterface || event.outInterface}
        <TraceOnMapButton id={event.id} label={traceLabel} />
      {/if}
    </span>
  {/snippet}

  {#snippet dstPortCell()}
    {#if event.dstPort}
      <span class="cell port">
        <span
          class="cell-btn port-btn"
          role="button"
          tabindex="0"
          title={event.dstPortName
            ? `${event.dstPortName} — filter to port: ${event.dstPort}`
            : `Filter to port: ${event.dstPort}`}
          use:activate={() => appState.setFilter('port', String(event.dstPort))}
        >
          {event.dstPort}
        </span>
      </span>
    {:else}
      <span class="cell port">—</span>
    {/if}
  {/snippet}

  <!-- #717: restored, beside Port, its pre-#644 neighbour -- see
       columns.svelte.ts's own comment on why it lands after Proto/
       Interfaces rather than before them. The translated address only
       (no lookup trigger here): the pushed-table "which NAT rule did
       this" trigger stays exactly where it already lived, in the Rule
       cell's RouterRuleButton above, since #644's own commit message
       records fixing a duplicate of that same button once already. -->
  {#snippet natCell()}
    <span class="cell nat" class:has-value={!!event.natIp} title={event.natRaw}>
      {#if event.natIp}
        {#if natFilterKey}
          <span
            class="cell-btn nat-value"
            role="button"
            tabindex="0"
            title="Filter to {natFilterKey === 'srcQuery' ? 'source' : 'destination'}: {event.natIp}"
            use:activate={() => {
              if (natFilterKey) appState.setFilter(natFilterKey, event.natIp ?? '')
            }}
          >→ {formatAddr(event.natIp, event.natPort)}</span>
        {:else}
          <span class="nat-value">→ {formatAddr(event.natIp, event.natPort)}</span>
        {/if}
      {:else}
        —
      {/if}
    </span>
  {/snippet}

  {#if columnState.allVisible}
    <!-- This block and the {#snippet} copies above must be edited
         together -- LiveTable.svelte.test.ts's "keeps every optional
         column's markup identical whether or not another column happens
         to be hidden" (describe: "the two render paths stay identical
         (#729)") fails the moment the two drift apart.

         The default (all fifteen columns) renders the same raw markup
         #729 found here, unconditionally -- not the snippets above, and
         not gated on columnState.isColumnVisible per cell. Deliberate
         duplication, not drift: a Svelte snippet costs measurably more
         per invocation than an inlined block does at this row count
         (810 rows on MAX_RENDERED_ROWS), enough on its own to push #728's
         already-borderline render-cost test over vitest's timeout even
         with every column showing -- benchmarked directly against this
         file's own case. The snippets stay the single source of truth for
         the *gated* path below, which only ever runs once a reader has
         actually turned a column off; keep the two copies of each cell in
         step by hand if either changes. -->
    <span class="cell device">
      {#if lane}<span class="lane-dot" data-lane={lane} aria-hidden="true"></span>{/if}
      <span
        class="cell-btn device-btn"
        role="button"
        tabindex="0"
        title="Filter to device: {deviceName || event.deviceId}"
        use:activate={() => appState.setFilter('device', event.deviceId)}
      >{deviceName || event.deviceId}</span>
      <CopyButton value={event.deviceId} label="device id" />
      {#if editAvailable}
        <EditNameButton type="device" value={event.deviceId} label={deviceName || event.deviceId} available={editAvailable} />
      {/if}
    </span>

    <span
      class="cell action cell-btn"
      role="button"
      tabindex="0"
      title="Filter to action: {event.action}"
      use:activate={() => appState.setFilter('action', event.action)}
    >
      <ActionBadge action={event.action} />
    </span>

    {#if event.chain}
      <span
        class="cell chain cell-btn"
        role="button"
        tabindex="0"
        title="Filter to chain: {event.chain}"
        use:activate={() => appState.setFilter('chain', event.chain)}
      >{event.chain}</span>
    {:else}
      <span class="cell chain">—</span>
    {/if}

    {#if event.srcIp}
      <span class="cell addr">
        <span
          class="cell-btn addr-btn"
          class:bare={!event.srcHostName}
          role="button"
          tabindex="0"
          title={event.srcHostName ? `${event.srcHostName} — filter to source: ${event.srcIp}` : `Filter to source: ${event.srcIp}`}
          use:activate={() => appState.setFilter('srcQuery', event.srcIp ?? '')}
        >
          {event.srcHostName || event.srcIp}
        </span>
        {#if srcFlag}<span class="geo" title={srcGeoTitle} use:onFirstHover={askSrcOwner}>{srcFlag}</span>{:else}<span class="geo"></span>{/if}
        <CopyButton value={event.srcIp} label="source IP" />
        {#if editAvailable}
          <EditNameButton type="host" value={event.srcIp} device={event.deviceId} label={event.srcIp} available={editAvailable} />
        {/if}
        {#if isPublicIp(event.srcIp)}<IpInvestigateButton ip={event.srcIp} />{/if}
      </span>
    {:else}
      <span class="cell addr">—</span>
    {/if}
    <span class="cell ip" title={event.srcIp && event.srcHostName ? event.srcIp : undefined}>{event.srcIp && event.srcHostName ? event.srcIp : '—'}</span>

    {#if event.srcPort}
      <span class="cell port srcport">
        <span
          class="cell-btn port-btn"
          role="button"
          tabindex="0"
          title={event.srcPortName
            ? `${event.srcPortName} — filter to port: ${event.srcPort}`
            : `Filter to port: ${event.srcPort}`}
          use:activate={() => appState.setFilter('port', String(event.srcPort))}
        >{event.srcPort}</span>
      </span>
    {:else}
      <span class="cell port srcport">—</span>
    {/if}

    <span class="cell mac" title={event.srcMac || undefined}>{event.srcMac || '—'}</span>

    {#if event.dstIp}
      <span class="cell addr">
        <span
          class="cell-btn addr-btn"
          class:bare={!event.dstHostName}
          role="button"
          tabindex="0"
          title={event.dstHostName ? `${event.dstHostName} — filter to destination: ${event.dstIp}` : `Filter to destination: ${event.dstIp}`}
          use:activate={() => appState.setFilter('dstQuery', event.dstIp ?? '')}
        >
          {event.dstHostName || event.dstIp}
        </span>
        {#if dstFlag}<span class="geo" title={dstGeoTitle} use:onFirstHover={askDstOwner}>{dstFlag}</span>{:else}<span class="geo"></span>{/if}
        <CopyButton value={event.dstIp} label="destination IP" />
        {#if editAvailable}
          <EditNameButton type="host" value={event.dstIp} device={event.deviceId} label={event.dstIp} available={editAvailable} />
        {/if}
        {#if isPublicIp(event.dstIp)}<IpInvestigateButton ip={event.dstIp} />{/if}
      </span>
    {:else}
      <span class="cell addr">—</span>
    {/if}
    <span class="cell ip" title={event.dstIp && event.dstHostName ? event.dstIp : undefined}>{event.dstIp && event.dstHostName ? event.dstIp : '—'}</span>

    {#if event.protocol}
      <span
        class="cell proto cell-btn"
        role="button"
        tabindex="0"
        title="Filter to protocol: {event.protocol}"
        use:activate={() => appState.setFilter('protocol', event.protocol ?? '')}
      >
        {event.protocol}
      </span>
    {:else}
      <span class="cell proto">—</span>
    {/if}

    <span class="cell iface">
      {#if event.inInterface}
        <span
          class="cell-btn iface-btn"
          role="button"
          tabindex="0"
          title="Filter to interface: {event.inInterface}"
          use:activate={() => appState.setFilter('interface', event.inInterface ?? '')}
        >{event.inInterface}</span>
      {/if}
      {#if event.inInterface && event.outInterface}
        <span class="iface-sep">→</span>
      {/if}
      {#if event.outInterface}
        <span
          class="cell-btn iface-btn"
          role="button"
          tabindex="0"
          title="Filter to interface: {event.outInterface}"
          use:activate={() => appState.setFilter('interface', event.outInterface ?? '')}
        >{event.outInterface}</span>
      {/if}
      {#if !event.inInterface && !event.outInterface}—{/if}
      <!-- #1018: the line's own hop, drawn on the map. Beside the
           interfaces because the hop *is* the two interfaces -- the
           same "the trigger sits with the cell it is about" placement
           the IP and port lookups already follow. -->
      {#if event.inInterface || event.outInterface}
        <TraceOnMapButton id={event.id} label={traceLabel} />
      {/if}
    </span>

    {#if event.dstPort}
      <span class="cell port">
        <span
          class="cell-btn port-btn"
          role="button"
          tabindex="0"
          title={event.dstPortName
            ? `${event.dstPortName} — filter to port: ${event.dstPort}`
            : `Filter to port: ${event.dstPort}`}
          use:activate={() => appState.setFilter('port', String(event.dstPort))}
        >
          {event.dstPort}
        </span>
      </span>
    {:else}
      <span class="cell port">—</span>
    {/if}

    <span class="cell nat" class:has-value={!!event.natIp} title={event.natRaw}>
      {#if event.natIp}
        {#if natFilterKey}
          <span
            class="cell-btn nat-value"
            role="button"
            tabindex="0"
            title="Filter to {natFilterKey === 'srcQuery' ? 'source' : 'destination'}: {event.natIp}"
            use:activate={() => {
              if (natFilterKey) appState.setFilter(natFilterKey, event.natIp ?? '')
            }}
          >→ {formatAddr(event.natIp, event.natPort)}</span>
        {:else}
          <span class="nat-value">→ {formatAddr(event.natIp, event.natPort)}</span>
        {/if}
      {:else}
        —
      {/if}
    </span>
  {:else}
    {#if columnState.isColumnVisible('device')}{@render deviceCell()}{/if}
    {#if columnState.isColumnVisible('action')}{@render actionCell()}{/if}
    {#if columnState.isColumnVisible('chain')}{@render chainCell()}{/if}
    {#if columnState.isColumnVisible('source')}{@render sourceAddrCell()}{/if}
    {#if columnState.isColumnVisible('srcAddr')}{@render sourceIpCell()}{/if}
    {#if columnState.isColumnVisible('srcPort')}{@render srcPortCell()}{/if}
    {#if columnState.isColumnVisible('mac')}{@render macCell()}{/if}
    {#if columnState.isColumnVisible('destination')}{@render destAddrCell()}{/if}
    {#if columnState.isColumnVisible('dstAddr')}{@render destIpCell()}{/if}
    {#if columnState.isColumnVisible('proto')}{@render protoCell()}{/if}
    {#if columnState.isColumnVisible('iface')}{@render ifaceCell()}{/if}
    {#if columnState.isColumnVisible('port')}{@render dstPortCell()}{/if}
    {#if columnState.isColumnVisible('nat')}{@render natCell()}{/if}
  {/if}

  {#if event.ruleLabel}
    <span class="cell rule">
      <span
        class="cell-btn rule-btn"
        role="button"
        tabindex="0"
        title={event.ruleName ? `${event.ruleName} — filter to rule: ${event.ruleLabel}` : `Filter to rule: ${event.ruleLabel}`}
        use:activate={() => (appState.filters = { ...appState.filters, rule: event.ruleLabel, ruleRegex: false })}
      >
        {event.ruleName || event.ruleLabel}
      </span>
      <CopyButton value={event.ruleLabel} label="rule label" />
      {#if editAvailable}
        <EditNameButton type="rule" value={event.ruleLabel} label={event.ruleLabel} available={editAvailable} />
      {/if}
      <!-- A NAT event's log-prefix names a rule in the NAT table, not in
           the filter table, so the rule cell resolves against the same
           table the NAT cell used to (#445). Pointing it at the filter
           table would report every logged translation as unresolvable. -->
      <RouterRuleButton
        mode={natFilterKey ? 'nat' : 'rule'}
        device={event.deviceId}
        ruleLabel={event.ruleLabel}
        {event}
        evidence={count > 1 ? 'group-head' : 'row'}
      />
    </span>
  {:else}
    <span class="cell rule">—</span>
  {/if}
</div>

<style>
  /* #1722: a real box, so the browser can skip rendering a row that is
     off screen (content-visibility: auto) -- with `display: contents`
     (#729) the row generated no box and skipping had nothing to act on,
     so every paint walked every cell and every sticky Time/Rule cell was
     a layer of its own. Not a subgrid: content-visibility's layout
     containment turns a subgrid back into an ordinary grid. Instead the
     row spans every column of LiveTable's grid and lays its cells out
     on the same template (--row-cols, set beside grid-template-columns
     there); the tracks are fixed widths plus at most one flexible one,
     and the row is exactly the grid's width, so its columns land where
     the header's do. Every row stays in the DOM (no windowing: Ctrl+F
     and the scrollbar are unchanged).
     contain-intrinsic-size is the row's drawn height (9px + 9px padding,
     14px * 1.4 line, 1px rule = 38.6px); the `auto` form keeps a row's
     measured height once it has been seen, so the scrollbar does not
     jump. A theme with another row height states its own. */
  .row {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: var(--row-cols);
    content-visibility: auto;
    contain-intrinsic-size: auto none auto 38.6px;
  }
  /* A grouped collapsed row: the count takes the time column, big
     enough to scan down the left edge. A singleton keeps its timestamp
     instead -- a large "1" on every unrepeated row would be noise in a
     bigger font. */
  .count-cell {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    text-align: left;
  }

  .count {
    font-size: var(--text-150);
    font-weight: 700;
    color: var(--fg);
    font-variant-numeric: tabular-nums;
  }

  .chev {
    color: var(--fg-muted);
    transition: transform var(--motion-120) var(--ease-default);
    display: inline-block;
  }

  .chev.open {
    transform: rotate(90deg);
  }

  /* An individual event inside an opened group. Indented and dimmed so
     the group's own row still reads as the thing on the page. */
  .row.member > :global(.cell:first-child) {
    padding-left: var(--space-22);
    border-left: var(--stroke-2) solid var(--accent);
  }

  .row.member :global(.cell) {
    opacity: 0.75;
  }

  /* #644's whisper fence: matches the-whole.html's own .outside{opacity}
     rule exactly -- everything outside a drawn fence range dims, it
     doesn't disappear (fencing is a display lens, not a filter). */
  .row.dimmed :global(.cell) {
    opacity: 0.25;
  }

  .cell {
    padding: var(--space-9) var(--space-10);
    border-bottom: var(--stroke-1) solid var(--border);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-140);
    line-height: 1.4;
  }

  /* #644's squared columns: the per-action row washes are gone -- what a
     row did is the badge's job -- and alternate rows carry a faint band
     instead, mixed down from the hover token rather than introducing a
     color of its own. Hover keeps the full-strength token; same
     specificity, so source order lets it win over the band. */
  .row.banded .cell {
    background: color-mix(in srgb, var(--bg-hover) 55%, transparent);
  }

  /* #685: built as drawn, not as a per-row glyph -- the-whole.html marks
     a row on a flagged pathway with a full-row wash (`table.stream
     tr.hl td { background: rgba(255, 84, 112, 0.05); }`, its rgb triplet
     is var(--alarm)) rather than an icon in any cell. Declared after
     .banded so it wins when a flagged row also happens to fall on a
     banded stripe -- the design shows one wash per row, not two layered
     -- and before :hover so hovering still shows the full-strength token. */
  .row.flagged .cell {
    background: color-mix(in srgb, var(--alarm) 5%, transparent);
  }

  /* The mark that annotates that wash (the-whole.html's .rmk). Sized and
     coloured from the scene: alarm ink, a step down from the row's text,
     and set clear of the time so the figures keep their own edge.
     #1201 turned it into a button (it opens the flag it points at) --
     reset to plain button chrome rather than the .cell-btn most of this
     file's click targets use, since that class is `display: block;
     width: 100%` for a text cell filling its grid track, and would pull
     the mark off the end of the time it rides beside (#691's round-30
     audit: its position there does not move). */
  /* #1117 (reopened twice: !1029, !1051): the mark used to be a plain
     flex sibling of .time-btn, sharing one flex line with `gap: 6px`.
     On a flagged row that line's total content -- timestamp plus gap
     plus mark -- ran wider than the time column, and because the line
     was right-anchored (`.time`'s `justify-content: flex-end`) the
     overflow spilled off the *left*: the leading, most significant
     digit, not the mark. Nothing ellipted to say so -- text-overflow
     only ever truncates the inline end (the right side), never the
     start -- so the digit was simply gone, and widening the column
     twice (both prior MRs) never fixed it because the mark was still
     competing for the same shrinking line. It now draws absolutely
     positioned inside `.time`'s own padding-right gutter (below),
     entirely out of that flex line, so it can never again cost the
     timestamp any width. */
  .rmk {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    font: inherit;
    font-style: normal;
    font-size: var(--text-110);
    color: var(--alarm);
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }

  .rmk:hover {
    text-decoration: underline;
  }

  .rmk:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 1px;
    border-radius: var(--radius-2);
  }

  .row:hover .cell {
    background: var(--bg-hover);
  }

  .time,
  .addr,
  .ip,
  .port,
  .proto,
  .device,
  .chain,
  .mac,
  .iface,
  .nat {
    font-family: var(--font-mono);
    color: var(--fg-muted);
  }

  /* Keeps the timestamp in view while horizontally scrolling the table on
     narrow viewports, where the full column set no longer fits -- without
     it there's no fixed reference point tying a scrolled-out row back to
     when it happened. Later columns scroll underneath it, so its
     background must be opaque: the translucent band/hover washes are
     wrapped as a same-color-to-itself gradient (a valid image layer) over
     an opaque --bg-elevated color layer -- a background shorthand only
     allows a plain color in its *last* layer -- flattening the cell to
     one opaque paint before it is composited over the page. */
  .time {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--bg-elevated);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    font-variant-numeric: tabular-nums;
    /* #1117: a fixed gutter for .rmk (position: absolute, below),
       reserved whether or not this row is flagged -- not extra flex
       width a flagged row's mark used to share with the timestamp (see
       .rmk's own comment). Sticky already makes this a valid
       containing block for the mark's absolute position, so no
       wrapper element is needed. Constant on every row means the
       timestamp's own box is identical whether the row is flagged or
       not, rather than reflowing based on flag state. */
    padding-right: 26px;
  }

  .row.banded .time {
    background:
      linear-gradient(
        color-mix(in srgb, var(--bg-hover) 55%, transparent),
        color-mix(in srgb, var(--bg-hover) 55%, transparent)
      ),
      var(--bg-elevated);
  }

  /* Same wash, same opaque-flattening trick as .banded's -- the sticky
     time cell needs its own paint so later columns scrolling underneath
     it don't show through. */
  .row.flagged .time {
    background:
      linear-gradient(
        color-mix(in srgb, var(--alarm) 5%, transparent),
        color-mix(in srgb, var(--alarm) 5%, transparent)
      ),
      var(--bg-elevated);
  }

  .row:hover .time {
    background: linear-gradient(var(--bg-hover), var(--bg-hover)), var(--bg-elevated);
  }

  .time-btn {
    flex: none;
    width: auto;
  }

  /* The name columns: a resolved host name reads bright; a bare address
     standing in for one reads dim (the-whole.html's .host / .geo split).
     The country flag (#1200) rides beside either, dimmer and smaller. */
  .cell.addr {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg);
  }

  .addr-btn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .addr-btn.bare {
    color: var(--fg-dim);
  }

  /* #1599: a fixed slot at the right edge of the address column, outside
     the truncating .addr-btn, so flags line up whatever the address
     length; an empty one keeps the same width when there is no country. */
  .geo {
    flex: none;
    width: 16px;
    text-align: center;
    color: var(--fg-dim);
    font-size: var(--text-110);
  }

  /* The dim address columns beside Source/Destination: the raw IP where
     the name column shows a name, an em dash where the address is
     already the name column's content. Right-aligned, never
     interactive -- the name token beside it is the filter target. */
  .ip {
    text-align: right;
    color: var(--fg-dim);
    font-variant-numeric: tabular-nums;
  }

  .proto {
    text-transform: lowercase;
  }

  /* #717: Device restored -- same click-to-filter-button-plus-copy-button
     shape as .cell.addr above, but its own rule rather than sharing that
     class: reusing "addr" here would put Device into the same
     querySelectorAll('.cell.addr') list Source/Destination's name
     columns are indexed by. Stays muted (the shared rule above), not
     bright like a name column -- it is context for the row, not the row's
     subject. */
  .cell.device {
    display: flex;
    align-items: center;
    gap: var(--space-4);
  }

  /* #1697: a theme may show it; here it takes no room */
  .lane-dot {
    display: none;
  }

  .device-btn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rule {
    font-family: var(--font-mono);
    color: var(--fg-muted);
  }

  /* #1150 (breakpoint revised to ~1600px by #1117): below it the middle columns scroll out of reach and the
     pinned Rule column went with them, so a row could be read but not
     attributed to the rule that made it. Rule sticks to the right edge
     the way the time cell sticks to the left, leaving the row's two
     pinned facts -- when it happened and which rule matched -- both in
     view while the middle scrolls between them. Same opaque-paint
     requirement as .time above, and the same
     gradient-layer-over-a-color trick for the translucent band, hover
     and flag washes: a background shorthand only allows a plain color
     in its last layer, so each wash is wrapped as a same-color-to-
     itself gradient over an opaque --bg-elevated. Each state needs its
     own rule at .row.banded .cell's specificity, or that rule wins and
     the cell goes translucent again. */
  .row.banded .rule {
    background:
      linear-gradient(
        color-mix(in srgb, var(--bg-hover) 55%, transparent),
        color-mix(in srgb, var(--bg-hover) 55%, transparent)
      ),
      var(--bg-elevated);
  }

  .row.flagged .rule {
    background:
      linear-gradient(
        color-mix(in srgb, var(--alarm) 5%, transparent),
        color-mix(in srgb, var(--alarm) 5%, transparent)
      ),
      var(--bg-elevated);
  }

  .row:hover .rule {
    background: linear-gradient(var(--bg-hover), var(--bg-hover)), var(--bg-elevated);
  }

  /* The rule cell holds the click-to-filter button, its copy button, the
     pencil, and the pushed-table lookup trigger side by side -- same
     layout the name cells use. Pinned to the right edge per #1150 above. */
  .cell.rule {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    position: sticky;
    right: 0;
    z-index: 1;
    background: var(--bg-elevated);
  }

  .rule-btn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Port stands alone, right-aligned since port numbers are numeric. */
  .cell.port {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-4);
  }

  .port-btn {
    flex: none;
    width: auto;
    text-align: right;
  }

  /* #717: Interfaces restored, split into its in/out tokens same as it
     was pre-#644. */
  .cell.iface {
    display: flex;
    align-items: center;
    gap: var(--space-4);
  }

  /* #1148: qualified with .cell-btn so it outranks that rule's
     `width: 100%` below -- at equal specificity the later rule won, and
     every in-interface token stretched to the whole cell, pushing the
     arrow and the out-interface out past the cell's clip. Shrinkable
     (`0 1 auto`) with its own ellipsis so two long interface names
     degrade the way the rest of the row's tokens do rather than being
     cut mid-character. */
  .cell-btn.iface-btn {
    flex: 0 1 auto;
    width: auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .iface-sep {
    color: var(--fg-dim);
  }

  /* #717: NAT restored. Dim until there is a translated address to show,
     then reads in the accent color -- the same "this is worth noticing"
     treatment EventDetailSheet.svelte's own NAT row (.v.accent) already
     gives it. No copy button: unlike the address/port/rule tokens, its
     value is never a resolved label standing in for a different raw
     value, so there's no gap for a copy button to bridge (#439). */
  .cell.nat {
    display: flex;
    align-items: center;
  }

  .cell.nat.has-value {
    color: var(--accent);
    font-weight: 600;
  }

  .nat-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Reset button chrome on click-to-filter cells so they read exactly
     like the plain-text cells they replace -- only a hover underline
     hints they're interactive. These are role="button" elements, not
     <button>s (see #439 in the script block above: <button> content is
     never selectable, in any browser, regardless of this stylesheet) --
     `display: block` replaces the block-level box a <button> used to
     provide by default. */
  .cell-btn {
    display: block;
    background: none;
    border: none;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    width: 100%;
  }

  .cell-btn:hover {
    text-decoration: underline;
  }

  /* outline-offset is negative (inset), not positive like most of the
     app's other :focus-visible rings (e.g. Toolbar.svelte's
     .logo-button) -- .cell clips overflow, so an outline drawn outside
     the box would be cut off here. */
  .cell-btn:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--radius-2);
  }

  /* #439: hover-revealed per-token copy glyph (CopyButton.svelte).
     Hidden by transparent paint (never display/visibility) so it stays
     in the tab order and reachable by keyboard -- :focus-within covers
     tabbing to it directly, without first hovering the row. Scoped to
     `.row` (not each `.cell`) to match hovering *anywhere* in the row
     revealing every token's glyph at once, not just the one directly
     under the pointer -- and scoped to *this component's* rows at all,
     not bare :global, because EventDetailSheet renders the same
     components always-visible on a surface with no hover concept. */
  /* #413's pencil rides in the same reveal, immediately after the copy
     glyph -- the slot #439 reserved for it. #644 adds the rule cell's
     pushed-table lookup trigger: the quiet rows the restyle asks for
     have no permanently-visible widgets, so it reveals on the same
     terms rather than sitting on every row. All listed together rather
     than given rules of their own so the three can never drift into
     revealing at different moments. */
  /* Transparent paint, not `opacity: 0` (#1102): opacity below 1 gives
     every hidden button its own paint layer -- three per row, 1500 at
     500 rows -- and Blink hit-tests layers one by one, so every
     `elementFromPoint` (which Chrome also runs itself after each
     re-layout) walked all of them, ~9 ms of a 12.5 ms hit test.
     Zeroing color/background/border-color hides the same paint without
     creating any layer. Written as :not(hover, focus-within) so the
     *hidden* state is the override and the revealed state is simply
     each button's own stylesheet -- their colors differ (fg-dim
     glyphs, accent-bordered investigate rings) and are not repeated
     here, and their :focus-visible rings apply unmodified, since a
     focused button gives the row :focus-within and lifts the hide
     entirely. One knowing trade: forced-colors mode overrides
     transparent ink with system colors, so there the buttons are
     always visible -- acceptable, arguably clearer. */
  .row:not(:hover, :focus-within) :global(.copy-btn),
  .row:not(:hover, :focus-within) :global(.edit-btn),
  .row:not(:hover, :focus-within) :global(.investigate) {
    color: transparent;
    background: none;
    border-color: transparent;
  }

  @media (prefers-reduced-motion: no-preference) {
    .row :global(.copy-btn),
    .row :global(.edit-btn),
    .row :global(.investigate) {
      transition:
        color var(--motion-120) var(--ease-default),
        background-color var(--motion-120) var(--ease-default),
        border-color var(--motion-120) var(--ease-default);
    }
  }
</style>
