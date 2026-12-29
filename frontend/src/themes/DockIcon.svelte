<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // ai/mikroview#1802: a dock place's icon by its id, a deck card's key or a group's name; round a group's icon goes
  // #546's ring while a watch on its page is broken.
  import RailIcon from '../components/RailIcon.svelte'
  import { deckCards } from '../lib/deckCards'
  import { navGroups } from '../lib/navGroups'
  import { watchlistState } from '../lib/watchlist.svelte'

  let { id }: { id: string } = $props()
  const card = $derived([...deckCards(true, true), ...deckCards(false, false)].find((c) => c.key === id))
  const group = $derived(navGroups.find((g) => g.name === id))
  const name = $derived(card?.icon ?? group?.items[0].icon)
  const broken = $derived(!!group?.items.some((i) => i.ring) && watchlistState.brokenCount > 0)
</script>

{#if name}<span class="icon-slot" class:broken><RailIcon {name} /></span>{/if}

<style>
  .icon-slot {
    display: inline-flex;
  }
  .broken {
    outline: var(--stroke-2) solid var(--alarm);
    outline-offset: 3px;
    border-radius: var(--radius-2);
  }
</style>
