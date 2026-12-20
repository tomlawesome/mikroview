// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1764 chunk 4: how many times each Topography layer probe mounted.
export const topoMounts: Record<string, number> = {}
export function resetTopoMounts(): void {
  for (const k of Object.keys(topoMounts)) delete topoMounts[k]
}
