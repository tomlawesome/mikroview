<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1663: the test-only theme's replacement for the fall's ground.
  import { onMount } from 'svelte'
  import { counts } from './counts'
  onMount(() => {
    counts.groundMounted++
  })
</script>

<div data-testid="tt-ground"></div>
