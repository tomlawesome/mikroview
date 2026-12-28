<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1828: a theme dock that throws while it is being drawn.
  import type { DockPartProps } from '../pack'
  import { probe } from './dockProbe'

  const props: DockPartProps = $props()
  probe.props = props
  probe.mounts += 1
  throw new Error('test dock: failed on mount')
</script>

<nav data-test-dock></nav>
