<svelte:options namespace="svg" />
<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1764 chunk 4: draws nothing but a <g data-test-layer={id}> carrying its props as JSON, and counts
  // its mounts. One probe stands in for each Topography layer (see topoMarks.ts).
  import { onMount } from 'svelte'
  import { topoMounts } from './topoCounts'

  const { id, props }: { id: string; props: unknown } = $props()

  onMount(() => {
    topoMounts[id] = (topoMounts[id] ?? 0) + 1
  })
  const json = $derived.by(() => {
    try {
      return JSON.stringify(props)
    } catch {
      return '"unserialisable"'
    }
  })
</script>

<g data-test-layer={id} data-props={json}></g>
