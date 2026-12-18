<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Full-detail bottom sheet for one event. #1697 13c moved its body into LineDetail.svelte, which draws it in two
  // presentations; this is that component in `sheet`, today's markup and contract unchanged (a modal dialog with a
  // scrim, a focus trap and Escape). Kept so its own tests, and any caller that wants only the sheet, still have it.
  import LineDetail from './LineDetail.svelte'
  import type { FirewallEvent } from '../lib/types'

  let { event, deviceName, onClose }: { event: FirewallEvent; deviceName: string; onClose: () => void } = $props()
</script>

<LineDetail mode="sheet" {event} {deviceName} {onClose} />
