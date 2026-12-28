<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Test support for #1802: the test-only theme's dock part (ThemeParts.dock). It records the props it is given and
  // draws both forms, wide and narrow, as buttons: the name each reads out is `spoken`, or the label and the count.
  import { onDestroy } from 'svelte'
  import type { DockPartProps } from '../pack'
  import { probe } from './dockProbe'

  const props: DockPartProps = $props()
  probe.props = props
  probe.mounts += 1
  onDestroy(() => {
    probe.unmounts += 1
  })

  const Icon = $derived(props.icon)
  const Status = $derived(props.status)
</script>

<nav data-test-dock aria-label={props.label}>
  {#each [false, true] as narrow (narrow)}
    <ul data-form={narrow ? 'narrow' : 'wide'}>
      {#each props.items(narrow) as item (item.id)}
        <li>
          <button
            type="button"
            data-id={item.id}
            data-count={item.count}
            aria-label={item.spoken ?? (item.count ? `${item.label}, ${item.count}` : item.label)}
            aria-current={item.current ? 'page' : undefined}
            aria-expanded={item.expanded}
            onclick={() => props.go(item.id)}
          >
            <Icon id={item.id} />
            <span class="name">{item.label}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/each}
  <div data-test-dock-status>{#if Status}<Status />{/if}</div>
</nav>
