// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1663: counters the test-only theme's components bump,
// so a test can say "mounted once, unmounted on change".
export const counts = { backdropMounted: 0, backdropDestroyed: 0, groundMounted: 0 }
export function resetCounts(): void {
  counts.backdropMounted = 0
  counts.backdropDestroyed = 0
  counts.groundMounted = 0
}
