<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1828: a theme dock that draws, then throws when the page it is on changes (the current place is
  // no longer the one it first drew).
  import type { DockPartProps } from '../pack'
  import { probe } from './dockProbe'

  const props: DockPartProps = $props()
  probe.props = props
  probe.mounts += 1

  let first: string | undefined
  const here = $derived.by(() => {
    const id = props.items(false).find((i) => i.current)?.id
    first ??= id
    if (id !== first) throw new Error('test dock: failed on update')
    return id
  })
  const Status = $derived(props.status)
</script>

<nav data-test-dock data-here={here}>
  <div data-test-dock-status>{#if Status}<Status />{/if}</div>
</nav>
