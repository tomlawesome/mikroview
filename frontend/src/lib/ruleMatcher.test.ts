// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest'
import {
  matchingIds,
  mergeOutcome,
  RULE_WORKER_START_TIMEOUT_MS,
  RuleMatcher,
  type MatchCandidate,
  type MatchOutcome,
} from './ruleMatcher'

const candidates: MatchCandidate[] = [
  { id: 1, ruleLabel: 'drop-wan-in', raw: 'in:ether1 out:(none) proto TCP' },
  { id: 2, ruleLabel: 'accept-lan', raw: 'in:bridge out:ether1 proto UDP' },
]

describe('matchingIds', () => {
  it('matches the rule label', () => {
    expect(matchingIds('^drop', candidates)).toEqual([1])
  })

  // The raw line is matched too. Losing this was the reason the simple
  // "match a bounded set of labels" design was rejected.
  it('matches the raw log line, not just the label', () => {
    expect(matchingIds('proto UDP', candidates)).toEqual([2])
  })

  it('is case-insensitive, as the synchronous version was', () => {
    expect(matchingIds('DROP-WAN', candidates)).toEqual([1])
  })

  it('throws on an invalid pattern rather than matching nothing', () => {
    expect(() => matchingIds('(unclosed', candidates)).toThrow()
  })
})

/** A Worker stand-in; jsdom has none. */
function fakeWorker(behaviour: (msg: any, reply: (data: any) => void) => void) {
  const w = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onerror: null as ((e: unknown) => void) | null,
    terminated: false,
    // A message from the worker that is not a reply (the ready signal).
    emit(data: any) {
      this.onmessage?.({ data })
    },
    postMessage(msg: any) {
      behaviour(msg, (data) => this.onmessage?.({ data }))
    },
    terminate() {
      this.terminated = true
    },
  }
  return w
}

describe('RuleMatcher', () => {
  it('returns the ids the worker reports', async () => {
    const w = fakeWorker((msg, reply) => reply({ id: msg.id, ids: [1, 2] }))
    const m = new RuleMatcher(() => w)
    await expect(m.run('x', candidates)).resolves.toEqual({ status: 'ok', ids: [1, 2] })
  })

  it('reports an invalid pattern', async () => {
    const w = fakeWorker((msg, reply) => reply({ id: msg.id, invalid: true }))
    const m = new RuleMatcher(() => w)
    await expect(m.run('(', candidates)).resolves.toEqual({ status: 'invalid' })
  })

  // The guarantee. A pattern that never returns must not leave anything
  // running, and must not leave the caller waiting forever.
  it('kills a worker that overruns and reports too-slow', async () => {
    vi.useFakeTimers()
    const w = fakeWorker(() => {
      /* never replies -- a catastrophic pattern */
    })
    const m = new RuleMatcher(() => w)
    const p = m.run('(a+)+$', candidates, 50)
    w.emit({ ready: true })
    await vi.advanceTimersByTimeAsync(60)
    await expect(p).resolves.toEqual({ status: 'too-slow' })
    expect(w.terminated).toBe(true)
    vi.useRealTimers()
  })

  // The user types, so patterns supersede each other constantly. A reply
  // for an abandoned pattern must not resolve the current request, or the
  // view shows results for something the user already changed.
  it('ignores a reply belonging to a superseded request', async () => {
    let replyToFirst: ((data: any) => void) | undefined
    const w = fakeWorker((msg, reply) => {
      if (msg.id === 1) replyToFirst = reply
      else reply({ id: msg.id, ids: [2] })
    })
    const m = new RuleMatcher(() => w)
    const first = m.run('a', candidates)
    const second = m.run('b', candidates)
    // The stale reply arrives late, addressed to request 1.
    replyToFirst!({ id: 1, ids: [999] })
    await expect(second).resolves.toEqual({ status: 'ok', ids: [2] })
    void first
  })

  // The regression this exists for: run() used to assign
  // worker.onmessage per call on the shared worker, so a second
  // overlapping call replaced the first one's handler and the first
  // could only ever settle via its own timeout -- reporting 'too-slow',
  // which applyFilters treats as "drop the regex filter and show
  // everything". state.svelte.ts's flushIncoming fires every 175ms
  // without awaiting, so any round trip longer than that overlapped.
  it('resolves both of two overlapping runs, in whatever order they reply', async () => {
    const replies = new Map<number, (data: any) => void>()
    const w = fakeWorker((msg, reply) => replies.set(msg.id, reply))
    const m = new RuleMatcher(() => w)

    const first = m.run('a', candidates)
    const second = m.run('b', candidates)

    // Second answers first, which is the interleaving that broke it.
    replies.get(2)!({ id: 2, ids: [2] })
    replies.get(1)!({ id: 1, ids: [1] })

    await expect(first).resolves.toEqual({ status: 'ok', ids: [1] })
    await expect(second).resolves.toEqual({ status: 'ok', ids: [2] })
  })

  // Killing the worker used to leave everything else waiting on it
  // pending until each caller's own timeout fired, one after another.
  it('settles every in-flight run when the worker is killed', async () => {
    vi.useFakeTimers()
    const w = fakeWorker(() => {})
    const m = new RuleMatcher(() => w)

    const first = m.run('a', candidates, 50)
    const second = m.run('b', candidates, 10_000)
    w.emit({ ready: true })

    // Only the first one's timeout fires; it kills the worker, which
    // must settle the second rather than leave it hanging for 10s.
    await vi.advanceTimersByTimeAsync(60)

    await expect(first).resolves.toEqual({ status: 'too-slow' })
    await expect(second).resolves.toEqual({ status: 'too-slow' })
    expect(w.terminated).toBe(true)
    vi.useRealTimers()
  })

  it('builds a fresh worker after one was killed', async () => {
    vi.useFakeTimers()
    let built = 0
    const first = fakeWorker(() => {})
    const m = new RuleMatcher(() => {
      built++
      return built === 1 ? first : fakeWorker((msg, reply) => reply({ id: msg.id, ids: [7] }))
    })
    const dead = m.run('bad', candidates, 10)
    first.emit({ ready: true })
    await vi.advanceTimersByTimeAsync(20)
    await expect(dead).resolves.toEqual({ status: 'too-slow' })
    vi.useRealTimers()

    await expect(m.run('good', candidates)).resolves.toEqual({ status: 'ok', ids: [7] })
    expect(built).toBe(2)
  })
})

/** Records how a run settled, so a test can ask "not yet" as well as "how". */
function track(p: Promise<MatchOutcome>) {
  const t = { outcome: null as MatchOutcome | null }
  void p.then((o) => {
    t.outcome = o
  })
  return t
}

// #1831: the worker's start-up must not be charged to the pattern. The
// 500ms starts at the worker's ready message (or at send, if it has said
// so already); starting has its own, much longer limit.
describe('RuleMatcher start-up (#1831)', () => {
  const answerAll = (msgs: any[]) => (msg: any) => msgs.push(msg)
  const reply = (w: ReturnType<typeof fakeWorker>, id: number, ids: number[]) =>
    w.emit({ id, ids })

  it('exports a 10 second start limit', () => {
    expect(RULE_WORKER_START_TIMEOUT_MS).toBe(10_000)
  })

  it.each([800, 5_000])('gives a harmless pattern its matches when ready comes after %i ms', async (delay) => {
    vi.useFakeTimers()
    try {
      const seen: any[] = []
      const w = fakeWorker(answerAll(seen))
      const m = new RuleMatcher(() => w)
      const p = m.run('x', candidates)
      const t = track(p)
      await vi.advanceTimersByTimeAsync(delay)
      expect(t.outcome).toBeNull()
      expect(w.terminated).toBe(false)
      // The request went out at once, as before.
      expect(seen).toHaveLength(1)
      w.emit({ ready: true })
      reply(w, seen[0].id, [1])
      await expect(p).resolves.toEqual({ status: 'ok', ids: [1] })
      expect(w.terminated).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the first pattern after a refused one its matches too', async () => {
    vi.useFakeTimers()
    try {
      const w1 = fakeWorker(() => {})
      const seen2: any[] = []
      const w2 = fakeWorker(answerAll(seen2))
      const workers = [w1, w2]
      const m = new RuleMatcher(() => workers.shift()!)

      const bad = m.run('(a+)+$', candidates)
      w1.emit({ ready: true })
      await vi.advanceTimersByTimeAsync(600)
      await expect(bad).resolves.toEqual({ status: 'too-slow' })
      expect(w1.terminated).toBe(true)

      const good = m.run('x', candidates)
      const t = track(good)
      await vi.advanceTimersByTimeAsync(800)
      expect(t.outcome).toBeNull()
      w2.emit({ ready: true })
      reply(w2, seen2[0].id, [2])
      await expect(good).resolves.toEqual({ status: 'ok', ids: [2] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the 500 ms from ready, not from the send', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker(() => {})
      const m = new RuleMatcher(() => w)
      const t = track(m.run('(a+)+$', candidates))
      await vi.advanceTimersByTimeAsync(300)
      w.emit({ ready: true })
      await vi.advanceTimersByTimeAsync(499)
      expect(t.outcome).toBeNull()
      expect(w.terminated).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(t.outcome).toEqual({ status: 'too-slow' })
      expect(w.terminated).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the 500 ms from the send when the worker is already ready', async () => {
    vi.useFakeTimers()
    try {
      const seen: any[] = []
      const w = fakeWorker(answerAll(seen))
      const m = new RuleMatcher(() => w)
      const first = m.run('x', candidates)
      w.emit({ ready: true })
      reply(w, seen[0].id, [1])
      await first

      await vi.advanceTimersByTimeAsync(2_000)
      const t = track(m.run('(a+)+$', candidates))
      await vi.advanceTimersByTimeAsync(499)
      expect(t.outcome).toBeNull()
      await vi.advanceTimersByTimeAsync(2)
      expect(t.outcome).toEqual({ status: 'too-slow' })
      expect(w.terminated).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops a pattern that never answers 500 ms after ready and settles the others', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker(() => {})
      const m = new RuleMatcher(() => w)
      const bad = track(m.run('(a+)+$', candidates))
      const other = track(m.run('b', candidates, 60_000))
      await vi.advanceTimersByTimeAsync(100)
      w.emit({ ready: true })
      await vi.advanceTimersByTimeAsync(499)
      expect(bad.outcome).toBeNull()
      await vi.advanceTimersByTimeAsync(2)
      expect(bad.outcome).toEqual({ status: 'too-slow' })
      expect(other.outcome).toEqual({ status: 'too-slow' })
      expect(w.terminated).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('terminates a worker that is not ready after the start limit and settles every request', async () => {
    vi.useFakeTimers()
    try {
      const w1 = fakeWorker(() => {})
      const seen2: any[] = []
      const w2 = fakeWorker(answerAll(seen2))
      const workers = [w1, w2]
      let built = 0
      const m = new RuleMatcher(() => {
        built++
        return workers.shift()!
      })
      const a = track(m.run('a', candidates))
      const b = track(m.run('b', candidates))
      await vi.advanceTimersByTimeAsync(10_000 - 1)
      expect(a.outcome).toBeNull()
      expect(w1.terminated).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(a.outcome).toEqual({ status: 'too-slow' })
      expect(b.outcome).toEqual({ status: 'too-slow' })
      expect(w1.terminated).toBe(true)
      expect(vi.getTimerCount()).toBe(0)

      // The next run makes a new worker.
      const c = m.run('c', candidates)
      expect(built).toBe(2)
      w2.emit({ ready: true })
      reply(w2, seen2[0].id, [1])
      await expect(c).resolves.toEqual({ status: 'ok', ids: [1] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not apply the start limit once the worker has said ready', async () => {
    vi.useFakeTimers()
    try {
      const seen: any[] = []
      const w = fakeWorker(answerAll(seen))
      const m = new RuleMatcher(() => w)
      const first = m.run('x', candidates)
      w.emit({ ready: true })
      reply(w, seen[0].id, [1])
      await first
      await vi.advanceTimersByTimeAsync(11_000)
      expect(w.terminated).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers overlapping requests sent before ready, and ready settles none of them', async () => {
    vi.useFakeTimers()
    try {
      const seen: any[] = []
      const w = fakeWorker(answerAll(seen))
      const m = new RuleMatcher(() => w)
      const a = track(m.run('a', candidates))
      const b = track(m.run('b', candidates))
      await vi.advanceTimersByTimeAsync(800)
      w.emit({ ready: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(a.outcome).toBeNull()
      expect(b.outcome).toBeNull()
      // Answered in the opposite order.
      reply(w, seen[1].id, [2])
      reply(w, seen[0].id, [1])
      await vi.advanceTimersByTimeAsync(0)
      expect(a.outcome).toEqual({ status: 'ok', ids: [1] })
      expect(b.outcome).toEqual({ status: 'ok', ids: [2] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts a reply even though ready was never seen', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker((msg, r) => r({ id: msg.id, ids: [1] }))
      const m = new RuleMatcher(() => w)
      await expect(m.run('x', candidates)).resolves.toEqual({ status: 'ok', ids: [1] })
      // The reply proves it runs: no start timer is left to kill it.
      await vi.advanceTimersByTimeAsync(11_000)
      expect(w.terminated).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose settles everything waiting and leaves no timer behind', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker(() => {})
      const m = new RuleMatcher(() => w)
      const a = m.run('a', candidates)
      const b = m.run('b', candidates)
      m.dispose()
      await expect(a).resolves.toEqual({ status: 'too-slow' })
      await expect(b).resolves.toEqual({ status: 'too-slow' })
      expect(w.terminated).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose after ready leaves no timer behind either', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker(() => {})
      const m = new RuleMatcher(() => w)
      const a = m.run('a', candidates)
      w.emit({ ready: true })
      m.dispose()
      await expect(a).resolves.toEqual({ status: 'too-slow' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a ready message from a worker that was already replaced', async () => {
    vi.useFakeTimers()
    try {
      const w1 = fakeWorker(() => {})
      const seen2: any[] = []
      const w2 = fakeWorker(answerAll(seen2))
      const workers = [w1, w2]
      const m = new RuleMatcher(() => workers.shift()!)
      const dead = track(m.run('a', candidates))
      await vi.advanceTimersByTimeAsync(10_001)
      expect(dead.outcome).toEqual({ status: 'too-slow' })

      const t = track(m.run('b', candidates))
      // The old worker's ready arrives late: it must not start w2's clock.
      w1.emit({ ready: true })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(t.outcome).toBeNull()
      expect(w2.terminated).toBe(false)
      w2.emit({ ready: true })
      reply(w2, seen2[0].id, [1])
      await vi.advanceTimersByTimeAsync(0)
      expect(t.outcome).toEqual({ status: 'ok', ids: [1] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a ready message arriving after dispose', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWorker(() => {})
      const m = new RuleMatcher(() => w)
      const a = m.run('a', candidates)
      m.dispose()
      await a
      w.emit({ ready: true })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

// The worker entry point, loaded with a stand-in for the worker global.
describe('ruleMatcher.worker', () => {
  it('posts { ready: true } once, on load, before answering anything', async () => {
    vi.resetModules()
    const posted: any[] = []
    const fakeSelf: any = { postMessage: (m: unknown) => posted.push(m), onmessage: null }
    vi.stubGlobal('self', fakeSelf)
    try {
      await import('./ruleMatcher.worker')
      expect(posted).toEqual([{ ready: true }])
      fakeSelf.onmessage({ data: { id: 1, pattern: 'drop', candidates } })
      expect(posted).toEqual([{ ready: true }, { id: 1, ids: [1] }])
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})

describe('mergeOutcome', () => {
  it('replaces the set on a full reclassification', () => {
    const r = mergeOutcome({ status: 'ok', ids: [1, 2] }, new Set([9]), false)
    expect([...(r.matches ?? [])]).toEqual([1, 2])
    expect(r.status).toBe('idle')
  })

  it('unions into the set on an incremental one', () => {
    const r = mergeOutcome({ status: 'ok', ids: [3] }, new Set([1, 2]), true)
    expect([...(r.matches ?? [])].sort()).toEqual([1, 2, 3])
  })

  // The regression. An earlier version returned early here, leaving the
  // previous set in place: newly-arrived events were then treated as
  // non-matching and quietly hidden, with nothing saying the filter had
  // stopped being accurate. A real browser caught it; this pins it.
  it.each(['too-slow', 'invalid'] as const)(
    'drops the filter and surfaces %s, even mid-stream',
    (status) => {
      const r = mergeOutcome({ status }, new Set([1, 2, 3]), true)
      expect(r.matches).toBeNull()
      expect(r.status).toBe(status)
    },
  )
})
