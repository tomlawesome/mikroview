<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1663: the test-only theme's backdrop.
  import { onDestroy, onMount } from 'svelte'
  import { counts } from './counts'
  onMount(() => {
    counts.backdropMounted++
  })
  onDestroy(() => {
    counts.backdropDestroyed++
  })
</script>

<div data-testid="tt-backdrop"></div>
