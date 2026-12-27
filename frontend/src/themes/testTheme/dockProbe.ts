// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1802: what the test dock (TestDock.svelte) was handed. `props` is the live props object, so reading
// `probe.props.label` later gives the current value, as the dock itself would see it.
import type { DockPartProps } from '../pack'

export const probe: { props: DockPartProps | undefined; mounts: number; unmounts: number } = {
  props: undefined,
  mounts: 0,
  unmounts: 0,
}

export function resetProbe(): void {
  probe.props = undefined
  probe.mounts = 0
  probe.unmounts = 0
}
