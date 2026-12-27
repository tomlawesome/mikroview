<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #1486: what the list of home networks is for, and what is on it --
  // each networks.home entry beside the router interfaces that carry it.
  // Ported from docs/design/screens/settings/round-11/
  // bd-inside-and-outside.html. Display only: the list is set in
  // config.yaml, and nothing here changes how an address is sorted.
  //
  // Two columns in EngineRoom's .stsection.wide grid, as ConfigCard.
  import { SvelteMap } from 'svelte/reactivity'
  import { fetchNetworks, fetchRouterAddresses } from '../lib/api'
  import { addressInCidr, parseCidr, type ParsedCidr } from '../lib/addressMatch'
  import { appState } from '../lib/state.svelte'
  import type { RouterIPAddress } from '../lib/types'

  let { isAdmin }: { isAdmin: boolean } = $props()

  const NO_ANSWER = 'unknown — the server did not answer'

  // null until it answers.
  let listed = $state<string[] | 'failed' | null>(null)
  function load() {
    fetchNetworks().then(
      (home) => (listed = home),
      () => (listed = 'failed'),
    )
  }
  load()
  function retry() {
    listed = null
    load()
  }

  // One answer per router; an id with no entry has not answered yet.
  const answers = new SvelteMap<string, RouterIPAddress[] | 'failed'>()

  // appState.devices is replaced by every stats poll, in no fixed order.
  // The sorted ids as one string change only when a router comes or goes,
  // so the poll neither re-reads the tables nor reshuffles a row.
  const idKey = $derived(JSON.stringify(appState.devices.map((d) => d.id).sort()))
  const ids = $derived(JSON.parse(idKey) as string[])

  $effect(() => {
    let stale = false
    for (const id of ids) {
      const answer = (a: RouterIPAddress[] | 'failed') => {
        if (!stale) answers.set(id, a)
      }
      fetchRouterAddresses(id).then(
        (table) => answer(table.rules ?? []),
        () => answer('failed'),
      )
    }
    return () => {
      stale = true
    }
  })

  // An empty device list means "no routers" only once it has loaded;
  // the stats arrive with it (appState.loadInitial).
  const devicesLoaded = $derived(ids.length > 0 || appState.stats !== null)

  // A pushed row's network is bare ("198.51.100.0"); its prefix length is
  // on the address ("198.51.100.1/27"). Contained means both that the
  // network is in the listed prefix and that it is no larger than it.
  function rowInside(row: RouterIPAddress, prefix: ParsedCidr): boolean {
    const own = parseCidr(row.address)
    return own !== null && own.prefix >= prefix.prefix && addressInCidr(row.network, prefix)
  }

  interface Seen {
    device: string
    iface: string
  }

  function seenOn(network: string): Seen[] {
    const prefix = parseCidr(network)
    if (!prefix) return []
    return ids.flatMap((id) => {
      const rows = answers.get(id)
      if (!rows || rows === 'failed') return []
      const device = appState.devices.find((d) => d.id === id)?.name || id
      // An interface with two addresses in the prefix is named once.
      const ifaces = new Set(rows.filter((r) => rowInside(r, prefix)).map((r) => r.interface))
      return [...ifaces].map((iface) => ({ device, iface }))
    })
  }

  // What an unmatched network may say. Only once every router has
  // answered is "no router reports it" true.
  const unmatched = $derived.by((): 'pending' | 'failed' | 'none' => {
    if (!devicesLoaded) return 'pending'
    if (ids.some((id) => answers.get(id) === 'failed')) return 'failed'
    return ids.every((id) => answers.has(id)) ? 'none' : 'pending'
  })

  const rows = $derived(Array.isArray(listed) ? listed.map((network) => ({ network, seen: seenOn(network) })) : [])
  const someUnseen = $derived(unmatched === 'none' && rows.some((r) => r.seen.length === 0))
</script>

<div class="wleft">
  <p class="intro">
    MikroView treats private addresses (192.168.x, 10.x and the like) as your network and everything else as the
    internet.
  </p>
  <p class="intro">
    If some of your own devices use public addresses, list those networks in config.yaml. Otherwise MikroView shows
    them as external and looks them up for country and reputation.
  </p>
</div>

<div class="wrows">
  {#if listed === 'failed'}
    <p class="intro">{NO_ANSWER}</p>
    <button type="button" class="retry" onclick={retry}>Try again</button>
  {:else if listed && listed.length === 0}
    <p class="intro">
      <b>Nothing listed.</b> That is right unless your own devices use public addresses, such as an IPv6 prefix from
      your provider.
    </p>
  {:else if listed}
    <div class="ncols">
      <span class="lab">Listed as yours <i>· config.yaml</i></span><span class="lab">seen on</span>
    </div>
    {#each rows as { network, seen }, n (n)}
      <div class="nrow">
        <span class="nm">{network}</span>
        {#if seen.length > 0}
          <span class="wh">
            {#each seen as s, i (i)}{i > 0 ? ', ' : ''}{s.device} · <code>{s.iface}</code>{/each}
          </span>
        {:else if unmatched === 'none'}
          <span class="wh none">no router reports it</span>
        {:else if unmatched === 'failed'}
          <span class="wh none">{NO_ANSWER}</span>
        {/if}
      </div>
    {/each}
    {#if someUnseen}
      <p class="nnote">
        A network no router reports still counts as yours. Routers tell MikroView their IPv4 addresses only, so an IPv6
        network never appears on one.
      </p>
    {/if}
  {/if}
  {#if isAdmin}
    <p class="nnote">Set under <code>networks.home</code> in config.yaml; restart MikroView after changing it.</p>
  {/if}
</div>

<style>
  .wleft {
    grid-column: 1;
    min-width: 0;
  }

  .wrows {
    grid-column: 2;
    min-width: 0;
  }

  /* ConfigUpgrade's .intro: sentences meant to be read, not a hint. */
  .intro {
    margin: 0;
    max-width: 92ch;
    font-size: var(--text-130);
    color: var(--fg-muted);
    line-height: 1.5;
  }

  .intro + .intro {
    margin-top: var(--space-8);
  }

  .intro b {
    color: var(--fg);
    font-weight: 600;
  }

  .nrow,
  .ncols {
    display: grid;
    column-gap: var(--space-18);
    align-items: baseline;
    grid-template-columns: minmax(0, 220px) minmax(0, 1fr);
    padding: var(--space-6) 0;
    font-size: var(--text-125);
  }

  .ncols {
    padding: var(--space-3) 0 var(--space-8);
    margin-bottom: var(--space-4);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .lab {
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .lab i {
    font-style: normal;
    color: var(--fg-muted);
  }

  .nm {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    font-weight: 700;
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .wh {
    color: var(--fg-muted);
  }

  .wh code {
    font-family: var(--font-mono);
    font-size: var(--text-115);
    color: var(--fg);
  }

  .retry {
    margin-top: var(--space-8);
    padding: var(--space-5) var(--space-10);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-5);
    color: var(--fg);
    cursor: pointer;
  }

  .nnote {
    margin: var(--space-10) 0 0;
    font-size: var(--text-115);
    color: var(--fg-dim);
    line-height: 1.5;
    max-width: 72ch;
  }

  .nnote code {
    font-family: var(--font-mono);
    font-size: var(--text-110);
    color: var(--fg-muted);
  }

  .nnote + .nnote {
    margin-top: var(--space-6);
  }

  /* EngineRoom stacks the two columns here. */
  @media (max-width: 1100px) {
    .wleft,
    .wrows {
      grid-column: 1;
    }

    .wrows {
      margin-top: var(--space-14);
    }
  }

  /* The page leaves the group about 270 px at 390 px, too narrow for two
     columns: each network takes a line, and "seen on" moves into the row. */
  @media (max-width: 700px) {
    .nrow,
    .ncols {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--space-2);
    }

    .nrow {
      padding: var(--space-7) 0;
    }

    .ncols .lab + .lab {
      display: none;
    }

    .wh:not(.none)::before {
      content: 'seen on ';
      color: var(--fg-dim);
    }
  }
</style>
