<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- #1704 tests: stands in for Settings with the real Theme group plus the two
     kinds of state a rebuild would lose, a half-typed field and an open panel. -->
<script lang="ts">
  import ThemeSettings from '../../components/ThemeSettings.svelte'
  let open = $state(false)
</script>

<div data-testid="settings-scene">
  <label>Station name <input type="text" /></label>
  <button type="button" aria-expanded={open} onclick={() => (open = !open)}>Advanced</button>
  {#if open}<div data-testid="advanced-panel">advanced options</div>{/if}
  <ThemeSettings />
</div>
