// SPDX-License-Identifier: AGPL-3.0-only
//
// How far back the events the stream holds go (round 36's "ring holds 41 m",
// #1005). Shared by the whisper's "ring holds" clause and the empty Stream's
// sentence (#1697 step 13b), so the two never disagree.
//
// `events` arrives oldest-first (state.svelte's append order), so the span is
// just its two ends. Two units, space before the letter. Null under two
// events or under a minute: a single line has no reach to name, and "0 m"
// would read as a hold that just ended rather than one that never started.
// `minUnit` is the word for minutes: the whisper says "m", the empty Stream
// says "min".

export function ringHolds(events: ReadonlyArray<{ receivedAt: number }>, minUnit = 'm'): string | null {
  if (events.length < 2) return null
  const spanMs = events[events.length - 1].receivedAt - events[0].receivedAt
  const totalMinutes = Math.round(spanMs / 60_000)
  if (totalMinutes < 1) return null
  if (totalMinutes < 60) return `${totalMinutes} ${minUnit}`
  return `${Math.floor(totalMinutes / 60)} h ${totalMinutes % 60} ${minUnit}`
}
