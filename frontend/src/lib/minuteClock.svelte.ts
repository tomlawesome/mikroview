// SPDX-License-Identifier: AGPL-3.0-only

// A component-scoped wall clock that re-reads Date.now() on a slow beat
// (#1520). appState.now ticks every second and freezes on pause; this is
// the other kind -- for things that only change on the scale of minutes
// or hours (a host's quiet window, a ghost's tally of quiet hours) and
// must keep moving whatever the stream is doing. Call it during
// component initialisation: the timer lives and dies with the component.
export function useMinuteClock(everyMs = 60_000): { readonly now: number } {
  let now = $state(Date.now())
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), everyMs)
    return () => clearInterval(t)
  })
  return {
    get now() {
      return now
    },
  }
}
