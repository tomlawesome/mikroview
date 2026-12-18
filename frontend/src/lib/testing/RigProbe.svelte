<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1697 step 12b: a fall.rig that draws a marker and
  // hands the props it was given to the test, so a test can see what the
  // scene passes a theme's rig and call the actions it was given.
  import { rigProbe } from './rigProbe'
  const props: Record<string, unknown> = $props()
  $effect(() => {
    rigProbe.props = props
  })
</script>

<div data-testid="probe-rig"></div>
