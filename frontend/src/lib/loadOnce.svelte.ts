// SPDX-License-Identifier: AGPL-3.0-only

// One load-once helper for the one-shot stores (#1520): version,
// persistence, geoip, seenValues, configProblems, upgrade.
//
// Standard pattern: a memoised single-flight loader. Concurrent callers
// share the one in-flight promise; success is cached; a failure
// rejects to the caller that was waiting and, by default, is NOT
// cached, so the next ensureLoaded() tries again (the behaviour
// preferences.svelte.ts already has). `cacheFailure` makes a failure
// final until reset(), for the stores whose contract is "fail silently
// and do not ask again" -- their `load` swallows what it likes itself.
export interface LoadOnceOptions {
  cacheFailure?: boolean
}

export interface LoadOnce {
  ensureLoaded(): Promise<void>
  /** Forget what was loaded (or failed), so the next ensureLoaded() loads again. */
  reset(): void
  /** True once a load has begun and has neither failed (without cacheFailure) nor been reset. */
  readonly started: boolean
}

export function loadOnce(load: () => Promise<void>, opts: LoadOnceOptions = {}): LoadOnce {
  let inflight: Promise<void> | null = null
  let done = false
  // Bumped by reset() so a load that was in flight when it ran cannot
  // mark the fresh state as loaded. What that load writes into its store
  // still lands, as it did before loadOnce existed.
  let generation = 0

  return {
    ensureLoaded() {
      if (done) return Promise.resolve()
      if (inflight) return inflight
      const gen = generation
      const p: Promise<void> = (async () => {
        try {
          await load()
          if (gen === generation) done = true
        } catch (err) {
          if (gen === generation && opts.cacheFailure) done = true
          throw err
        } finally {
          // Runs after the synchronous part, so `p` is assigned by now.
          queueMicrotask(() => {
            if (inflight === p) inflight = null
          })
        }
      })()
      inflight = p
      return p
    },
    reset() {
      generation++
      inflight = null
      done = false
    },
    get started() {
      return done || inflight !== null
    },
  }
}
