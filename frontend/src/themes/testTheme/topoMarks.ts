// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1764 chunk 4: a layer component for any Topography layer id, built from one probe.
import type { Component } from 'svelte'
import TopoMark from './TopoMark.svelte'

export const TOPO_LAYER_IDS = [
  'topography.defs',
  'topography.rib',
  'topography.boundary',
  'topography.lane',
  'topography.door',
  'topography.card',
  'topography.router',
  'topography.host',
] as const

export function markFor(id: string): Component<any> {
  return ((anchor: unknown, props: unknown) => (TopoMark as any)(anchor, { id, get props() { return props } })) as unknown as Component<any>
}

/** Every Topography layer, each a probe. */
export function allTopoMarks(): Record<string, Component<any>> {
  return Object.fromEntries(TOPO_LAYER_IDS.map((id) => [id, markFor(id)]))
}
