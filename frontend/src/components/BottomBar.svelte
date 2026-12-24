<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The small-screen counterpart to NavRail/NavHandle (#550, under #486).
  // Built from docs/design/screens/navigation/DESIGN.md's "Small screens"
  // section, which is authoritative: "Bottom bar of the five groups
  // (badge intact); tapping a group with more than one page raises a
  // half-sheet (house modal: focus trap, Esc/back closes); single-page
  // groups go straight to the page. Dock and density are pointer-width
  // affordances -- they do not exist on the bottom bar."
  //
  // The five groups, their order, each page's home and the reserved-slot
  // rule all come from lib/navGroups.ts, carried forward rather than
  // redefined here, so no two surfaces can disagree about the geography.
  //
  // That table used to have a desktop counterpart in NavRail.svelte, and
  // this comment named it until #657. #633 deleted the retired navigation
  // chrome wholesale (0bd2598), so the group *names* now render nowhere
  // but here: on a viewport of 700px or less. The account menu reads the
  // same table but renders a flat list with no group headings.
  //
  // Worth knowing before changing a group name: it is a bottom-bar button
  // label and nothing else, so it is read by nobody on a wider screen.
  //
  // #583 added the broken ring here, per its ratified design: the ring
  // goes on the *group* in the bar and again on the *page row* inside the
  // half-sheet. The group's claim is the weaker one -- "an answer behind
  // this group cannot be trusted" -- and that is honest only because the
  // next tap resolves it, which gives the general rule the record now
  // carries: a group may wear the ring only where opening it shows which
  // page carries it. Both rings read the same source (an item's `ring`
  // marker against watchlistState.brokenCount), so the group can never
  // ring over a sheet that fails to say which page is broken.
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { watchlistState } from '../lib/watchlist.svelte'
  import { ringReason, spokenLabel } from '../lib/rail.svelte'
  import { visibleGroups, type NavGroup, type NavItem } from '../lib/navGroups'
  import { wizardState } from '../lib/wizard.svelte'
  import { trapFocus } from '../lib/focusTrap'
  import RailIcon from './RailIcon.svelte'
  import { untrack } from 'svelte'
  import { themeLoader } from '../themes/loader.svelte'

  const isAdmin = $derived(authState.state === 'authenticated' && authState.role === 'admin')
  // #653: the user tier reaches Watchlist and Entities; the owner-level
  // rows still need isAdmin. Both flags go to visibleGroups so the tier
  // ordering stays in authState.
  const canEdit = $derived(authState.state === 'authenticated' && authState.canEdit)
  const groups = $derived(visibleGroups(isAdmin, canEdit))

  // Same store, same wording as NavRail's Flags row -- see that
  // component's comment for why activeCount is already "open
  // *unexcluded*" with no exclusion filter needed on top.
  const flagCount = $derived(flagsState.activeCount)

  function showCount(item: NavItem): boolean {
    return item.badge === true && flagCount > 0
  }

  // A group carries the badge if any of its pages does -- today that is
  // only Flags, inside Detect, but this does not assume it stays that
  // way.
  function groupCount(group: NavGroup): number {
    return group.items.some((i) => i.badge) && flagCount > 0 ? flagCount : 0
  }

  // #546's ring, read exactly as NavRail reads it: only for a page marked
  // `ring`, and only while the store says something is actually broken. A
  // live reading with no acknowledge/dismiss step, so it clears itself the
  // instant the next coverage poll does. 'unknown' and 'out-of-scope'
  // never reach brokenCount, so they cannot ring here either.
  function showRing(item: NavItem): boolean {
    return item.ring === true && watchlistState.brokenCount > 0
  }

  // A group rings if any of its *visible* pages does -- today only
  // Watchlist, inside Expect. Filtering happens upstream in
  // visibleGroups(), so a viewer who cannot see Watchlist never sees a
  // ring pointing at a page that is not there.
  function groupHasRing(group: NavGroup): boolean {
    return group.items.some(showRing)
  }

  function isCurrent(item: NavItem): boolean {
    return appState.view === item.view
  }

  function groupHasCurrent(group: NavGroup): boolean {
    return group.items.some(isCurrent)
  }

  // One sentence, narrowing subject, per #583's ratified wording: the
  // group speaks "Expect — 1 watch can't be checked: …" and the sheet's
  // page row speaks the same sentence about Watchlist. A count and a ring
  // are independent -- Flags' alarm-red badge and Expect's alarm-red ring
  // are allowed on the bar at once, on different groups -- so both are
  // gathered and composed rather than one overwriting the other.
  function spokenGroup(group: NavGroup): string {
    const bits: string[] = []
    const n = groupCount(group)
    if (n > 0) bits.push(`${n} open`)
    if (groupHasRing(group)) bits.push(ringReason(watchlistState.brokenCount))
    return spokenLabel(group.name, bits)
  }

  function spokenItem(item: NavItem): string {
    const bits: string[] = []
    if (showCount(item)) bits.push(`${flagCount} open`)
    if (showRing(item)) bits.push(ringReason(watchlistState.brokenCount))
    return spokenLabel(item.label, bits)
  }

  // The half-sheet's open group, or null when none is raised. Only a
  // group with more than one page ever sets this -- a single-page group
  // navigates straight to its page instead (see activateGroup below).
  let openGroupName = $state<string | null>(null)
  const openGroup = $derived(groups.find((g) => g.name === openGroupName) ?? null)

  // Browser back closes the sheet, per the record. One pushed history
  // entry per open sheet: opening a second group while one is already
  // open replaces that entry rather than stacking another, so one Back
  // press is always enough to leave the sheet, however many groups were
  // tapped along the way.
  function raiseSheet(name: string) {
    openGroupName = name
    if (history.state?.mvSheet) {
      history.replaceState({ mvSheet: name }, '')
    } else {
      history.pushState({ mvSheet: name }, '')
    }
  }

  // Called for every way the sheet closes except the browser's own Back
  // (onPopState below): Esc, the backdrop, the close button, or picking
  // an item. Consumes the history entry raiseSheet pushed so Back does
  // not need pressing twice, once to leave the sheet and once more to
  // leave the page it was raised from.
  function closeSheet() {
    if (openGroupName === null) return
    openGroupName = null
    if (history.state?.mvSheet) history.back()
  }

  // Fires either because closeSheet() above called history.back() itself,
  // or because the operator pressed the browser/hardware Back button
  // directly. Either way the sheet is already meant to be gone here, so
  // this only clears the state -- calling history.back() again would
  // consume a second, unrelated entry.
  function onPopState() {
    openGroupName = null
  }

  function activateGroup(group: NavGroup) {
    if (group.items.length === 1) {
      runItem(group.items[0])
      return
    }
    raiseSheet(group.name)
  }

  function selectItem(item: NavItem) {
    runItem(item)
    closeSheet()
  }

  // A row is either a page or an action (#487's "Run setup…"): the
  // action opens the setup modal over whatever is already on screen
  // rather than navigating anywhere.
  function runItem(item: NavItem) {
    if (item.action === 'run-setup') {
      wizardState.launch()
      return
    }
    if (item.view) appState.view = item.view
  }

  // #1700 (round 83 B), #1694: under a theme that asks for it, the bar is the dock at 700 px and under: it
  // shrinks to a blob when not in use, ends with the theme's own place, and carries the sliding lozenge.
  // #1764: the theme's dock controller (ThemeParts.dock) does the hiding; the bar keeps the structure it needs. Each place is
  // named in aria-label, so the names can go under 480 px (icons only) and still be read out.
  const dockParts = $derived(themeLoader.parts?.dock)
  const currentGroup = $derived(groups.findIndex(groupHasCurrent))
  let navEl = $state<HTMLElement>()
  let blobEl = $state<HTMLElement>()
  $effect(() => {
    const nav = navEl
    const blob = blobEl
    const ctl = dockParts
    if (!nav || !blob || !ctl) return
    return untrack(() => ctl.attach(nav, blob))
  })
  $effect(() => {
    void currentGroup
    void groups
    const ctl = dockParts
    if (ctl) untrack(() => ctl.fit())
  })

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') closeSheet()
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) closeSheet()
  }
</script>

<svelte:window onkeydown={onKeydown} onpopstate={onPopState} />

<nav class="bottom-bar" aria-label="Main" bind:this={navEl}>
  {#each groups as group (group.name)}
    <button
      class="group-btn"
      class:current={groupHasCurrent(group)}
      aria-current={group.items.length === 1 && isCurrent(group.items[0]) ? 'page' : undefined}
      aria-haspopup={group.items.length > 1 ? 'dialog' : undefined}
      aria-expanded={group.items.length > 1 ? openGroupName === group.name : undefined}
      aria-label={groupCount(group) > 0 || groupHasRing(group) ? spokenGroup(group) : dockParts ? group.name : undefined}
      onclick={() => activateGroup(group)}
    >
      <!-- The ring goes around the icon alone here, not icon + label:
           five items across a phone-width bar leave a 2px outline at 3px
           offset nowhere to go around a stacked icon-and-word without
           crowding its neighbours. Same visual idea as the rail's
           icons-only state, tightened where the space is. -->
      <span class="icon-slot" class:broken={groupHasRing(group)}>
        <RailIcon name={group.items[0].icon} />
      </span>
      <span class="label">{group.name}</span>
      {#if groupCount(group) > 0}
        <!-- aria-hidden: the button's own aria-label already speaks the
             count in words, same convention as NavRail's badge. -->
        <span class="count" data-dock-badge={dockParts ? '' : undefined} aria-hidden="true">{groupCount(group)}</span>
      {/if}
    </button>
  {/each}
  {#if dockParts}
    <button
      class="group-btn dock-place"
      type="button"
      aria-label={dockParts.place.name}
      aria-controls={dockParts.place.pane}
      aria-expanded={dockParts.paneOpen}
      onclick={() => dockParts?.togglePane()}
    >
      <span class="icon-slot"><RailIcon name={dockParts.place.icon} /></span>
      <span class="label">{dockParts.place.name}</span>
    </button>
    <span class="dock-loz" data-dock-loz data-at={currentGroup} aria-hidden="true"></span>
  {/if}
</nav>
{#if dockParts}
  <!-- what is left of the dock while it is away: for the pointer and touch only, so hidden from assistive tech -->
  <div class="dock-blob" data-dock-blob aria-hidden="true" bind:this={blobEl}>
    {#if groups[currentGroup]}<RailIcon name={groups[currentGroup].items[0].icon} />{/if}
    {#if flagsState.activeCount > 0}<b data-dock-count>{flagsState.activeCount}</b>{/if}
  </div>
{/if}

{#if openGroup}
  <div class="scrim" onclick={onBackdropClick} role="presentation"></div>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-labelledby="sheet-heading"
    tabindex="-1"
    use:trapFocus
  >
    <div class="handle" aria-hidden="true"></div>
    <div class="sheet-header">
      <span id="sheet-heading" class="sheet-title">{openGroup.name}</span>
      <button type="button" class="close" onclick={closeSheet} aria-label="Close">✕</button>
    </div>
    <ul class="sheet-items">
      {#each openGroup.items as item (item.label)}
        <li>
          <button
            class="sheet-item"
            class:current={isCurrent(item)}
            class:broken={showRing(item)}
            aria-current={isCurrent(item) ? 'page' : undefined}
            aria-label={showCount(item) || showRing(item) ? spokenItem(item) : undefined}
            onclick={() => selectItem(item)}
          >
            <RailIcon name={item.icon} />
            <span class="label">{item.label}</span>
            {#if showCount(item)}
              <span class="count" aria-hidden="true">{flagCount}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  /* Pointer-width chrome (dock, density) is a rail-only affordance --
     the rail is gone, and nothing here renders an equivalent job. */
  .bottom-bar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    display: flex;
    background: var(--bg-elevated);
    border-top: var(--stroke-1) solid var(--border);
    padding-bottom: env(safe-area-inset-bottom);
  }

  .group-btn {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    /* 44px minimum touch target (issue #85's convention, carried
       forward). */
    min-height: 52px;
    padding: var(--space-6) var(--space-2);
    border: 0;
    background: none;
    color: var(--fg-muted);
    font: inherit;
    font-size: 0.68rem;
    cursor: pointer;
  }

  .group-btn:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: -2px;
    color: var(--fg);
  }

  .group-btn.current {
    color: var(--fg);
    font-weight: 600;
  }

  /* Exists only to give the ring something icon-shaped to wrap. Inline
     flex so it hugs the 16px glyph rather than stretching to the button's
     full width, which would put the outline back around the label. */
  .icon-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* #546's ring, same 2px alarm-red outline at 3px offset the rail uses.
     The bar does not scroll, so unlike the rail there is no overflow
     container to clip the 5px the outline extends past the glyph. */
  .icon-slot.broken {
    outline: var(--stroke-2) solid var(--alarm);
    outline-offset: 3px;
    border-radius: var(--radius-2);
  }

  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }

  .count {
    position: absolute;
    top: 2px;
    right: calc(50% - 20px);
    border-radius: var(--radius-8);
    padding: var(--space-1) var(--space-5);
    background: var(--alarm);
    color: var(--bg);
    font-size: 0.62rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  /* Same scrim/sheet visual language as the rest of the app's mobile
     sheets (e.g. EventDetailSheet): translucent scrim, a rounded
     panel rising from the bottom edge with a drag handle. */
  .scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim-dialog);
    z-index: 50;
  }

  .sheet {
    position: fixed;
    left: 0;
    right: 0;
    /* A half-sheet, per the record -- roughly half the viewport rather
       than the near-full-height EventDetailSheet uses for a single
       event's whole detail. */
    max-height: 50vh;
    bottom: 0;
    overflow-y: auto;
    background: var(--bg-elevated);
    border-top: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-16) var(--radius-16) 0 0;
    padding: var(--space-10) var(--space-14) calc(14px + env(safe-area-inset-bottom));
    box-shadow: 0 -20px 50px var(--shadow-popover);
    z-index: 51;
  }

  .handle {
    width: 36px;
    height: 4px;
    border-radius: var(--radius-2);
    background: var(--border);
    margin: 0 auto var(--space-10);
  }

  .sheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: var(--space-8);
    margin-bottom: var(--space-4);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .sheet-title {
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: var(--tracking-08);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .close {
    background: none;
    border: none;
    color: var(--fg-muted);
    cursor: pointer;
    font-size: 1rem;
    padding: var(--space-8);
  }

  .close:hover {
    color: var(--fg);
  }

  .sheet-items {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .sheet-item {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-10);
    width: 100%;
    min-height: 44px;
    padding: var(--space-8) var(--space-6);
    border: 0;
    border-radius: var(--radius-6);
    background: none;
    color: var(--fg-muted);
    font: inherit;
    font-size: 0.92rem;
    text-align: left;
    cursor: pointer;
  }

  /* Inside the sheet the rows are full-width list items, so the ring
     follows the rail's icons+text form: around icon + word, on the button
     itself. Declared before :focus-visible so tabbing to a broken row
     still shows the ordinary focus ring rather than two rules fighting
     over the same property. */
  .sheet-item.broken {
    outline: var(--stroke-2) solid var(--alarm);
    outline-offset: 3px;
  }

  .sheet-item:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .sheet-item:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: -2px;
    color: var(--fg);
  }

  .sheet-item.current {
    background: var(--accent-bg);
    color: var(--fg);
    font-weight: 600;
  }

  .sheet-item .count {
    position: static;
    margin-left: auto;
  }
</style>
