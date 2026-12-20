<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1764 chunk 3: the test-only theme's `device.rate` layer. Shows the rate it was handed in a data
  // attribute ('null' when not live) and draws no words.
  let { rate }: { rate: number | null } = $props()
</script>

<span data-test-layer="device.rate" data-rate={rate === null ? 'null' : String(rate)}></span>
