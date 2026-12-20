<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #1663: where the applied theme's backdrop mounts (once, behind the app,
  // outside every scene) and where a chunk that failed to load says so.
  import { onDestroy } from 'svelte'
  import { themeLoader } from './loader.svelte'

  // Whatever was loaded goes with the host that showed it.
  onDestroy(() => themeLoader.reset())

  const Backdrop = $derived(themeLoader.parts?.backdrop)
  const Overlay = $derived(themeLoader.parts?.overlay)
</script>

{#if Backdrop}
  <Backdrop />
{/if}
{#if Overlay}
  <Overlay />
{/if}
{#if themeLoader.failedName}
  <p class="theme-notice" role="status">{themeLoader.failedName} could not be loaded. Showing Atlas II.</p>
{/if}

<style>
  .theme-notice {
    margin: 0;
    padding: 6px 12px;
    font-size: 12px;
    color: var(--fg-muted);
    background: var(--bg-elevated);
  }
</style>
