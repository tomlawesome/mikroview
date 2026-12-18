<script module lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1697 step 12b: the test-only theme's minimal fall.rig.
  // The same buttons as the app's rig, in the same order, with the model's
  // labels and the same actions -- drawn as plain text, two bands at a time.

  /** How many bands this rig shows at once: the scene pages by it. */
  export const TEST_RIG_CAPACITY = 2
</script>

<script lang="ts">
  import { bandHeadSummary, carrierSummary, portLabel, quieterSummary } from '../../lib/fallModel.svelte'
  import type { FallRigProps } from '../parts'

  const { bands, actions, onCapacity }: FallRigProps = $props()

  $effect(() => {
    onCapacity?.(TEST_RIG_CAPACITY)
  })

  function key(e: KeyboardEvent, fn: () => void) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fn()
    }
  }
</script>

<div data-testid="tt-rig">
  {#each bands as b (b.key)}
    <div>
      <span
        class="band-head"
        role="button"
        tabindex="0"
        aria-label={bandHeadSummary(b)}
        onclick={() => actions.openBand(b)}
        onkeydown={(e) => key(e, () => actions.openBand(b))}>{b.label}</span
      >
      {#each b.carriers as c (c.port)}
        <span
          class="carrier-hit"
          data-port={c.port}
          role="button"
          tabindex="0"
          aria-label={carrierSummary(c)}
          onclick={() => actions.openCarrier(b, c.port)}
          onkeydown={(e) => key(e, () => actions.openCarrier(b, c.port))}>{portLabel(c.port)}</span
        >
      {/each}
      {#if b.quieterCount > 0}
        <span
          class="quieter"
          role="button"
          tabindex="0"
          aria-label={quieterSummary(b)}
          onclick={() => actions.openQuieter(b)}
          onkeydown={(e) => key(e, () => actions.openQuieter(b))}>+{b.quieterCount} quieter</span
        >
      {/if}
    </div>
  {/each}
</div>
