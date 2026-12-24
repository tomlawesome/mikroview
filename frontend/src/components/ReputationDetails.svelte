<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // The reputation-info rows shared by IpLookupPopover (a live, on-demand
  // lookup) and Flags.svelte's expanded detail (a snapshot captured at
  // raise time) -- same ReputationResult shape either way, so the
  // rendering only needs to live in one place.
  import type { ReputationResult } from '../lib/types'

  let {
    result,
    owner = null,
  }: {
    result: ReputationResult
    /**
     * The network owner from the local country source (#1352) --
     * "AS13335 Cloudflare, Inc." -- drawn as one line under the country.
     * Null (or left out, as the flag snapshot does) draws nothing.
     */
    owner?: string | null
  } = $props()

  const hasIntel = $derived(
    result.abuseScore != null ||
      result.totalReports != null ||
      !!result.isp ||
      !!result.countryCode ||
      !!owner ||
      !!result.usageType ||
      !!result.isTor ||
      !!result.netClass ||
      !!result.ports?.length ||
      !!result.hostnames?.length ||
      !!result.vulns?.length,
  )

  // A human category label for the network-class row. The category comes
  // from a fixed enum server-side, so this map is exhaustive; an
  // unrecognised value falls back to the raw string rather than blanking.
  const categoryLabels: Record<string, string> = {
    tor: 'Tor exit',
    vpn: 'VPN',
    datacenter: 'Datacenter',
    'privacy-relay': 'Privacy relay',
  }
</script>

{#if !hasIntel}
  <div class="status">No intel found for this IP</div>
{:else}
  <div class="rows">
    {#if result.abuseScore != null}
      <div class="row">
        <span class="label">Abuse score</span>
        <span class="value" class:high={result.abuseScore >= 50}>{result.abuseScore}/100</span>
      </div>
    {/if}
    {#if result.totalReports != null}
      <div class="row">
        <span class="label">Reports</span>
        <span class="value">{result.totalReports}</span>
      </div>
    {/if}
    {#if result.isp}
      <div class="row">
        <span class="label">ISP</span>
        <span class="value">{result.isp}</span>
      </div>
    {/if}
    {#if result.countryCode}
      <div class="row">
        <span class="label">Country</span>
        <span class="value">{result.countryCode}</span>
      </div>
    {/if}
    {#if owner}
      <div class="owner" data-testid="ip-lookup-owner">Network · {owner}</div>
    {/if}
    {#if result.usageType}
      <div class="row">
        <span class="label">Usage type</span>
        <span class="value">{result.usageType}</span>
      </div>
    {/if}
    {#if result.netClass}
      <div class="row">
        <span class="label">Network</span>
        <span class="value netclass" class:anon={result.netClass.category === 'tor' || result.netClass.category === 'vpn'}>
          {categoryLabels[result.netClass.category] ?? result.netClass.category}
          {#if result.netClass.detail}
            <span class="netclass-detail">· {result.netClass.label} {result.netClass.detail}</span>
          {:else}
            <span class="netclass-detail">· {result.netClass.label}</span>
          {/if}
        </span>
      </div>
    {/if}
    {#if result.isTor}
      <div class="row">
        <span class="label">Tor</span>
        <span class="value high">Exit node</span>
      </div>
    {/if}
    {#if result.ports?.length}
      <div class="row">
        <span class="label">Open ports</span>
        <span class="value">{result.ports.join(', ')}</span>
      </div>
    {/if}
    {#if result.hostnames?.length}
      <div class="row">
        <span class="label">Hostnames</span>
        <span class="value">{result.hostnames.join(', ')}</span>
      </div>
    {/if}
    {#if result.vulns?.length}
      <div class="row">
        <span class="label">Vulns</span>
        <span class="value">{result.vulns.join(', ')}</span>
      </div>
    {/if}
  </div>
{/if}

<style>
  .status {
    color: var(--fg-dim);
    padding: var(--space-4) 0;
    font-size: var(--text-130);
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    font-size: var(--text-130);
  }

  .row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-10);
  }

  .label {
    color: var(--fg-muted);
    flex: none;
  }

  .value {
    color: var(--fg);
    text-align: right;
    overflow-wrap: anywhere;
  }

  /* One plain line, not a label/value pair: the network owner reads as
     a sentence under the country ("Network · AS13335 Cloudflare, Inc."). */
  .owner {
    color: var(--fg-muted);
    overflow-wrap: anywhere;
  }

  .value.high {
    color: var(--reject);
    font-weight: 600;
  }

  /* Anonymity categories (Tor, VPN) get a subtle emphasis -- they are
     the ones an operator actually wants to notice -- while datacenter
     and privacy-relay stay neutral, since they are ordinary context. */
  .value.netclass.anon {
    color: var(--accent);
    font-weight: 600;
  }

  .netclass-detail {
    color: var(--fg-muted);
    font-weight: 400;
  }
</style>
