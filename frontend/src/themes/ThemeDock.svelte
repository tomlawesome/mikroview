<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // ai/mikroview#1802: the theme's dock (ThemeParts.dock), drawn once, ahead of the main content, in place of the deck's
  // rail and the bottom bar. The app hands over its places; the theme draws them. No theme dock: nothing is drawn, and
  // the rail and the bar are the app's own. A dock that throws counts as none (#1828).
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { deckCards } from '../lib/deckCards'
  import { deckOrderState } from '../lib/deckOrder.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { navSheet } from '../lib/navSheet.svelte'
  import { visibleGroups } from '../lib/navGroups'
  import { ringReason, spokenLabel } from '../lib/rail.svelte'
  import { viewportState } from '../lib/viewport.svelte'
  import { watchlistState } from '../lib/watchlist.svelte'
  import { wizardState } from '../lib/wizard.svelte'
  import { onDestroy } from 'svelte'
  import { dockFailed, themeDockPart } from './dockPart.svelte'
  import DockIcon from './DockIcon.svelte'
  import DockStatus from './DockStatus.svelte'
  import { statusInHead } from './statusInHead.svelte'

  // the half-sheet it raised goes with the dock
  onDestroy(() => navSheet.close())
  const Dock = $derived(themeDockPart())
  const inHead = statusInHead()
  const cards = $derived(deckOrderState.apply(deckCards(authState.isAdmin, authState.canEdit)))
  // as BottomBar.svelte asks for them
  const signedIn = $derived(authState.state === 'authenticated')
  const groups = $derived(visibleGroups(signedIn && authState.role === 'admin', signedIn && authState.canEdit))

  /** Above 700 px the cards; at 700 px and under the groups, where one with several pages opens the half-sheet. */
  function items(narrow: boolean) {
    const flags = flagsState.activeCount
    if (!narrow)
      return cards.map((c) => {
        const count = c.key === 'docket' ? flags : 0
        return {
          id: c.key,
          label: c.name,
          spoken: count > 0 ? `${c.name}, ${count} open` : undefined,
          count,
          current: c.views.includes(appState.view),
        }
      })
    return groups.map((g) => {
      const count = g.items.some((i) => i.badge) ? flags : 0
      const broken = g.items.some((i) => i.ring) && watchlistState.brokenCount > 0
      // the count as the cards say it ("<name>, <n> open"); a broken watch adds the reason the bottom bar speaks
      const named = count > 0 ? `${g.name}, ${count} open` : g.name
      const spoken = broken ? spokenLabel(named, [ringReason(watchlistState.brokenCount)]) : count > 0 ? named : undefined
      return {
        id: g.name,
        label: g.name,
        spoken,
        count,
        current: g.items.some((i) => i.view === appState.view),
        expanded: g.items.length > 1 ? navSheet.open === g.name : undefined,
      }
    })
  }

  function go(id: string) {
    const card = cards.find((c) => c.key === id)
    if (card) {
      if (!card.views.includes(appState.view)) appState.view = card.views[0]
      return
    }
    const group = groups.find((g) => g.name === id)
    if (!group) return
    if (group.items.length > 1) return navSheet.raise(id)
    const only = group.items[0]
    if (only.action === 'run-setup') wizardState.launch()
    else if (only.view) appState.view = only.view
  }
</script>

{#if Dock}
  <!-- a dock that throws is dropped: themeDockPart() then answers none, so the app's own parts come back -->
  <svelte:boundary onerror={(e) => dockFailed(Dock, e)}>
    <Dock label={viewportState.isMobile ? 'Main' : 'The deck'} {items} icon={DockIcon} {go} status={inHead.value ? undefined : DockStatus} />
  </svelte:boundary>
{/if}
