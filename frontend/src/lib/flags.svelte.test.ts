// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Flag, FlagType, Verdict } from './types'

// flagsState only ever reaches the network through fetchFlags/setFlagVerdict
// (see api.ts) -- buildCampaigns and extractSourceIp are pure logic
// over whatever's already sitting in .list, so no network mocking is
// needed here, unlike auth.svelte.test.ts. The judge*/undoVerdict tests
// below (#638) are the exception: they exercise setFlagVerdict/
// deleteFlagVerdict directly, so those two functions are mocked rather
// than the whole module, keeping setFlagVerdict etc. as the real
// implementations for every other describe block in this file.
// fetchFlags is mocked too, for the refresh()-vs-mutation race tests
// (#1074) below -- everywhere else it's given a resolved value that
// matches whatever .list already holds, so it stays a no-op.
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    fetchFlags: vi.fn(),
    setFlagVerdict: vi.fn(),
    deleteFlagVerdict: vi.fn(),
    updateFlagNote: vi.fn(),
    clearAllFlags: vi.fn(),
  }
})

import type { FlagsResponse } from './api'
import { clearAllFlags, deleteFlagVerdict, fetchFlags, setFlagVerdict, updateFlagNote } from './api'
import { buildCampaigns, extractSourceIp, flagsState, targetParts } from './flags.svelte'
import { flag as flagFixture } from './testing/fixtures'

let nextId = 1

function flag(type: FlagType, target: string, overrides: Partial<Flag> = {}): Flag {
  return flagFixture({
    id: `f${nextId++}`,
    type,
    target,
    detail: '',
    count: 1,
    firstSeen: '2026-01-01T00:00:00Z',
    lastSeen: '2026-01-01T00:00:00Z',
    cleared: false,
    ...overrides,
  })
}

// flagsState is a module-level singleton (see flags.svelte.ts), so every
// test shares the same instance -- reset its list by hand between tests
// rather than re-importing the module, mirroring auth.svelte.test.ts's
// approach for authState.
beforeEach(() => {
  flagsState.list = []
  nextId = 1
  vi.mocked(setFlagVerdict).mockReset()
  vi.mocked(deleteFlagVerdict).mockReset()
  vi.mocked(fetchFlags).mockReset()
})

describe('extractSourceIp', () => {
  it('returns a bare source IP as-is', () => {
    // port_scan / activity_spike / critical_port / outbound_anomaly /
    // internal_recon / low_slow_scan all use a bare IP target.
    expect(extractSourceIp('203.0.113.9')).toBe('203.0.113.9')
  })

  it('strips the port suffix from a repeated_drops composite target', () => {
    // internal/detect/repeated_drops.go builds target as
    // fmt.Sprintf("%s -> port %d", e.SrcIP, e.DstPort).
    expect(extractSourceIp('203.0.113.9 -> port 22')).toBe('203.0.113.9')
  })

  it('excludes "global" -- global_spike has no single actor to group by', () => {
    expect(extractSourceIp('global')).toBeNull()
  })

  it('excludes a bare-port target (distributed_brute_force is keyed by port, not source)', () => {
    expect(extractSourceIp('port 22')).toBeNull()
  })

  it('excludes a rule-label target (rule_spike is keyed by rule, not source)', () => {
    expect(extractSourceIp('wan-block-scan')).toBeNull()
  })

  it('rejects an out-of-range IPv4-shaped string', () => {
    expect(extractSourceIp('999.999.999.999')).toBeNull()
  })

  it('accepts a bare IPv6 address', () => {
    expect(extractSourceIp('2001:db8::1')).toBe('2001:db8::1')
  })

  // #1518: isIpAddress is not exported, so it is pinned through
  // extractSourceIp. Hex-and-colons alone is not an IPv6 address.
  it('rejects a hex-and-colon string that is not a full IPv6 address', () => {
    for (const t of ['dead:beef', 'dead:beef -> port 22', 'cafe:', ':', '2001:db8::1::2', '12345::1', '1:2:3:4:5:6:7', '2001:db8:1:2:3:4:5:6:7']) {
      expect(extractSourceIp(t), t).toBeNull()
    }
  })

  it('rejects an IPv4 with a leading zero', () => {
    expect(extractSourceIp('192.0.2.010')).toBeNull()
    expect(extractSourceIp('192.0.2.010 -> port 22')).toBeNull()
  })

  it('accepts real IPv6 forms', () => {
    for (const t of ['::1', '2001:db8:0:0:0:0:0:1', 'fd00:13::', '::ffff:192.0.2.1']) {
      expect(extractSourceIp(t), t).toBe(t)
    }
    expect(extractSourceIp('2001:db8::1 -> port 443')).toBe('2001:db8::1')
  })
})

// #1519: one parser for a flag's `target` -- { source, port, kind } --
// where flags.svelte.ts, grouping.ts, Entities.svelte and Flags.svelte
// each stripped " -> port N" their own way and disagreed on non-IP
// targets. A non-IP target keeps its own text as `source` (the map users
// that key by rule label or "port 22" are right); extractSourceIp stays
// the "is this an address" question and is a wrapper over it. The kind
// values are the builder's to name, so only their sameness is pinned.
describe('targetParts (#1519)', () => {
  const rows: Array<{
    name: string
    f: Flag
    source: string
    port: string | null
    ip: boolean
  }> = [
    { name: 'plain IPv4', f: flag('port_scan', '203.0.113.9'), source: '203.0.113.9', port: null, ip: true },
    { name: 'IPv6', f: flag('port_scan', '2001:db8::1'), source: '2001:db8::1', port: null, ip: true },
    { name: 'IP -> port N', f: flag('repeated_drops', '203.0.113.9 -> port 22'), source: '203.0.113.9', port: '22', ip: true },
    { name: 'IPv6 -> port N', f: flag('repeated_drops', '2001:db8::1 -> port 443'), source: '2001:db8::1', port: '443', ip: true },
    { name: 'rule label', f: flag('rule_spike', 'wan-block-scan'), source: 'wan-block-scan', port: null, ip: false },
    { name: 'global', f: flag('global_spike', 'global'), source: 'global', port: null, ip: false },
    { name: 'bare port', f: flag('distributed_brute_force', 'port 22'), source: 'port 22', port: '22', ip: false },
    { name: 'out-of-range IPv4 shape', f: flag('port_scan', '999.999.999.999'), source: '999.999.999.999', port: null, ip: false },
    { name: 'empty target', f: flag('port_scan', ''), source: '', port: null, ip: false },
  ]

  for (const row of rows) {
    it(`reads ${row.name}`, () => {
      const parts = targetParts(row.f)
      expect(parts.source).toBe(row.source)
      if (row.port === null) expect(parts.port ?? null).toBeNull()
      else expect(String(parts.port)).toBe(row.port)
    })
  }

  it('gives every address-shaped target one kind, and every other target a different one', () => {
    const ipKinds = new Set(rows.filter((r) => r.ip).map((r) => targetParts(r.f).kind))
    expect(ipKinds.size).toBe(1)
    const [ipKind] = [...ipKinds]
    for (const r of rows.filter((r) => !r.ip)) {
      expect(targetParts(r.f).kind, r.name).not.toBe(ipKind)
    }
  })

  it('has extractSourceIp answer targetParts(flag).source for an address, and null for anything else', () => {
    for (const r of rows) {
      expect(extractSourceIp(r.f.target), r.name).toBe(r.ip ? targetParts(r.f).source : null)
    }
  })
})

// buildCampaigns (#988, round 47): same source IP *and* inside one
// 30-minute window. Pure over whatever list it is handed -- Flags.svelte
// hands it the settled table's rows -- so no state is involved here.
describe('buildCampaigns', () => {
  const at = (hhmm: string) => `2026-01-01T${hhmm}:00Z`

  it('folds two flags from one source inside the window into one campaign', () => {
    const a = flag('port_scan', '203.0.113.9', { firstSeen: at('13:28'), lastSeen: at('13:30'), count: 20 })
    const b = flag('critical_port', '203.0.113.9', { firstSeen: at('13:40'), lastSeen: at('13:41'), count: 6 })
    const { campaigns, singles } = buildCampaigns([b, a])

    expect(singles).toEqual([])
    expect(campaigns).toHaveLength(1)
    expect(campaigns[0].ip).toBe('203.0.113.9')
    expect(campaigns[0].flags.map((f) => f.type)).toEqual(['port_scan', 'critical_port'])
    expect(campaigns[0].firstSeen).toBe(at('13:28'))
    expect(campaigns[0].lastSeen).toBe(at('13:41'))
    expect(campaigns[0].count).toBe(26)
    expect(campaigns[0].id).toBe(`campaign:${a.id}`)
  })

  it('a flag from the same source outside the window keeps its own row', () => {
    // cam-porch's activity spike at 11:10 is two hours from the 13:28
    // campaign -- the round-47 drawing's own example.
    const spike = flag('activity_spike', '10.0.20.14', { firstSeen: at('11:10'), lastSeen: at('11:50') })
    const a = flag('outbound_anomaly', '10.0.20.14', { firstSeen: at('13:28'), lastSeen: at('13:50') })
    const b = flag('repeated_drops', '10.0.20.14 -> port 22', { firstSeen: at('13:45'), lastSeen: at('13:52') })
    const { campaigns, singles } = buildCampaigns([spike, a, b])

    expect(singles).toEqual([spike])
    expect(campaigns).toHaveLength(1)
    expect(campaigns[0].flags).toEqual([a, b])
  })

  it('measures the gap from the end of the campaign so far, not from the previous flag alone', () => {
    // A long first flag still active at 13:50 reaches a 14:10 flag even
    // though their starts are 42 minutes apart.
    const a = flag('port_scan', '203.0.113.9', { firstSeen: at('13:28'), lastSeen: at('13:50') })
    const b = flag('critical_port', '203.0.113.9', { firstSeen: at('14:10'), lastSeen: at('14:10') })
    expect(buildCampaigns([a, b]).campaigns).toHaveLength(1)

    const c = flag('critical_port', '203.0.113.9', { firstSeen: at('14:21'), lastSeen: at('14:21') })
    expect(buildCampaigns([a, c]).campaigns).toHaveLength(0)
  })

  it('groups a repeated_drops composite target under its bare IP', () => {
    const a = flag('port_scan', '203.0.113.9')
    const b = flag('repeated_drops', '203.0.113.9 -> port 22')
    expect(buildCampaigns([a, b]).campaigns[0]?.flags).toEqual([a, b])
  })

  it('a source with one flag is a single, never a campaign', () => {
    const a = flag('port_scan', '203.0.113.9')
    const { campaigns, singles } = buildCampaigns([a])
    expect(campaigns).toEqual([])
    expect(singles).toEqual([a])
  })

  it('never groups targets that are not a single source IP', () => {
    const list = [
      flag('global_spike', 'global'),
      flag('distributed_brute_force', 'port 22'),
      flag('distributed_brute_force', 'port 22'),
      flag('rule_spike', 'wan-block-scan'),
      flag('rule_spike', 'wan-block-scan'),
    ]
    const { campaigns, singles } = buildCampaigns(list)
    expect(campaigns).toEqual([])
    expect(singles).toHaveLength(5)
  })

  it('keeps unrelated source IPs in separate campaigns', () => {
    const list = [
      flag('port_scan', '203.0.113.9'),
      flag('critical_port', '203.0.113.9'),
      flag('port_scan', '198.51.100.4'),
      flag('activity_spike', '198.51.100.4'),
    ]
    const { campaigns } = buildCampaigns(list)
    expect(campaigns.map((c) => c.ip).sort()).toEqual(['198.51.100.4', '203.0.113.9'])
  })
})

// Issue #638's verdict loop. judgeAndClear posts at once and is
// awaited directly -- see its own doc comment in flags.svelte.ts for why
// an earlier, deferred version of this got replaced (a verdict judged
// just before a reload reached the server 0 times out of 6, because the
// PWA's service worker strips the keepalive guarantee that version
// depended on). #780 retired the old ~5s Undo window along with the
// toast it existed for: the row-level stamp now offers Undo for as
// long as the flag still carries the verdict, per isUndoable's own doc
// comment, so there is nothing timed left to test here.
describe('FlagsState verdicts (#638, #640)', () => {
  it('judgeAndClear posts the verdict immediately and clears the flag from the response', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, cleared: true, verdict: 'expected', verdictBy: 'alice', verdictAt: 't' }),
    )

    await flagsState.judgeAndClear(id, 'expected')

    expect(setFlagVerdict).toHaveBeenCalledWith(id, 'expected', '')
    expect(flagsState.list[0].cleared).toBe(true)
    expect(flagsState.list[0].verdict).toBe('expected')
    expect(flagsState.list[0].verdictBy).toBe('alice')
    expect(flagsState.isUndoable(id)).toBe(true)
  })

  it('judgeAndClear reverts the optimistic clear on failure and rethrows', async () => {
    vi.mocked(setFlagVerdict).mockRejectedValue(new Error('boom'))
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id

    await expect(flagsState.judgeAndClear(id, 'checked')).rejects.toThrow('boom')

    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
    expect(flagsState.isUndoable(id)).toBe(false)
  })

  it('keeps offering Undo well past the old ~5s window, since #780 made it last as long as the verdict does', async () => {
    vi.useFakeTimers()
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, cleared: true, verdict: 'expected', verdictBy: 'alice', verdictAt: 't' }),
    )

    await flagsState.judgeAndClear(id, 'expected')
    expect(flagsState.isUndoable(id)).toBe(true)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(flagsState.isUndoable(id)).toBe(true)
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)
    expect(deleteFlagVerdict).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('undoVerdict sends a real DELETE and reopens the flag, within the window', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, cleared: true, verdict: 'checked', verdictBy: 'alice', verdictAt: 't' }),
    )
    await flagsState.judgeAndClear(id, 'checked')

    vi.mocked(deleteFlagVerdict).mockResolvedValue(flag('port_scan', '203.0.113.9', { id, cleared: false }))
    await flagsState.undoVerdict(id)

    expect(deleteFlagVerdict).toHaveBeenCalledWith(id)
    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
    expect(flagsState.isUndoable(id)).toBe(false)
  })

  it('undoVerdict is a no-op on a flag that was never judged -- nothing to undo', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id

    await flagsState.undoVerdict(id)

    expect(deleteFlagVerdict).not.toHaveBeenCalled()
    expect(flagsState.list[0].cleared).toBe(false)
  })

  it('undoVerdict sends a real DELETE for a standing investigate verdict, with no window at all (#780 item 3)', async () => {
    flagsState.list = [flag('critical_port', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('critical_port', '203.0.113.9', { id, verdict: 'investigate', verdictBy: 'alice', verdictAt: 't' }),
    )
    await flagsState.judgeInvestigate(id, 'alice')
    expect(flagsState.isUndoable(id)).toBe(true)

    vi.mocked(deleteFlagVerdict).mockResolvedValue(flag('critical_port', '203.0.113.9', { id, cleared: false }))
    await flagsState.undoVerdict(id)

    expect(deleteFlagVerdict).toHaveBeenCalledWith(id)
    expect(flagsState.list[0].verdict).toBeUndefined()
    expect(flagsState.isUndoable(id)).toBe(false)
  })

  it('undoVerdict reverts the optimistic reopen on failure and rethrows', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, cleared: true, verdict: 'checked', verdictBy: 'alice', verdictAt: 't' }),
    )
    await flagsState.judgeAndClear(id, 'checked')

    vi.mocked(deleteFlagVerdict).mockRejectedValue(new Error('boom'))
    await expect(flagsState.undoVerdict(id)).rejects.toThrow('boom')

    expect(flagsState.list[0].cleared).toBe(true)
    expect(flagsState.list[0].verdict).toBe('checked')
  })

  it('judgeInvestigate records the verdict without clearing the flag', async () => {
    flagsState.list = [flag('critical_port', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('critical_port', '203.0.113.9', { id, verdict: 'investigate', verdictBy: 'alice', verdictAt: 't' }),
    )

    await flagsState.judgeInvestigate(id, 'alice')

    expect(setFlagVerdict).toHaveBeenCalledWith(id, 'investigate', '')
    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBe('investigate')
    expect(flagsState.list[0].verdictBy).toBe('alice')
  })

  it('judgeInvestigate reverts the optimistic verdict on failure and rethrows', async () => {
    vi.mocked(setFlagVerdict).mockRejectedValue(new Error('boom'))
    flagsState.list = [flag('critical_port', '203.0.113.9')]

    await expect(flagsState.judgeInvestigate('f1', 'alice')).rejects.toThrow('boom')
    expect(flagsState.list[0].verdict).toBeUndefined()
  })

  it('never re-asks a flag that already carries a verdict', async () => {
    const already: Verdict = 'investigate'
    flagsState.list = [flag('critical_port', '203.0.113.9', { verdict: already, verdictBy: 'alice', verdictAt: 't' })]

    await flagsState.judgeInvestigate('f1', 'bob')

    expect(flagsState.list[0].verdictBy).toBe('alice')
    expect(setFlagVerdict).not.toHaveBeenCalled()
  })
})

// #1232: the note is the operator's reason for a verdict, so it rides
// with the verdict that carries it and is discarded with the verdict
// that is withdrawn.
describe('FlagsState notes (#1232)', () => {
  it('judgeAndClear sends what was written and keeps the server’s copy', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]
    const id = flagsState.list[0].id
    vi.mocked(setFlagVerdict).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, cleared: true, verdict: 'checked', note: 'already blocked upstream' }),
    )

    await flagsState.judgeAndClear(id, 'checked', 'already blocked upstream')

    expect(setFlagVerdict).toHaveBeenCalledWith(id, 'checked', 'already blocked upstream')
    expect(flagsState.list[0].note).toBe('already blocked upstream')
  })

  it('undoVerdict takes the note with the verdict', async () => {
    flagsState.list = [
      flag('port_scan', '203.0.113.9', { cleared: true, verdict: 'checked', verdictBy: 'alice', verdictAt: 't', note: 'my reason' }),
    ]
    const id = flagsState.list[0].id
    vi.mocked(deleteFlagVerdict).mockResolvedValue(flag('port_scan', '203.0.113.9', { id, cleared: false }))

    await flagsState.undoVerdict(id)

    expect(flagsState.list[0].note).toBeUndefined()
  })

  it('editNote saves an edit, and reverts it if the request fails', async () => {
    flagsState.list = [
      flag('port_scan', '203.0.113.9', { verdict: 'investigate', verdictBy: 'alice', verdictAt: 't', note: 'first go' }),
    ]
    const id = flagsState.list[0].id
    vi.mocked(updateFlagNote).mockResolvedValue(
      flag('port_scan', '203.0.113.9', { id, verdict: 'investigate', note: 'reworded' }),
    )

    await flagsState.editNote(id, 'reworded')
    expect(updateFlagNote).toHaveBeenCalledWith(id, 'reworded')
    expect(flagsState.list[0].note).toBe('reworded')

    vi.mocked(updateFlagNote).mockRejectedValue(new Error('boom'))
    await expect(flagsState.editNote(id, 'third go')).rejects.toThrow('boom')
    expect(flagsState.list[0].note).toBe('reworded')
  })

  it('never edits a flag that carries no verdict: the box travels with the click instead', async () => {
    flagsState.list = [flag('port_scan', '203.0.113.9')]

    await flagsState.editNote(flagsState.list[0].id, 'nothing to attach this to')

    expect(updateFlagNote).not.toHaveBeenCalled()
  })
})

// #1074: refresh() replaces .list wholesale with new objects (see its
// own doc comment on the `generation` field in flags.svelte.ts), while
// judgeInvestigate/judgeAndClear/undoVerdict/clearAll mutate an object
// captured from the old list across an await. A refresh already in
// flight when one of those mutations lands used to be able to resolve
// afterwards with its pre-mutation snapshot and stomp the optimistic
// change -- the operator's undo/verdict/clear appeared to revert until
// the next poll (docs/flakes.md's 'live-verdicts' entry).
describe('refresh() racing an optimistic mutation (#1074)', () => {
  function pendingFetch(): { resolve: (res: FlagsResponse) => void } {
    let resolve!: (res: FlagsResponse) => void
    vi.mocked(fetchFlags).mockReturnValue(new Promise<FlagsResponse>((r) => (resolve = r)))
    return { resolve }
  }

  it('does not let a refresh in flight before the mutation revert it once both settle', async () => {
    const original = flag('port_scan', '203.0.113.9', {
      cleared: true,
      verdict: 'checked',
      verdictBy: 'alice',
      verdictAt: 't',
    })
    flagsState.list = [original]

    // Poll starts first and hangs -- its eventual response is the
    // pre-mutation snapshot fetched before undoVerdict ran.
    const { resolve } = pendingFetch()
    const refreshPromise = flagsState.refresh()

    vi.mocked(deleteFlagVerdict).mockResolvedValue(flag('port_scan', '203.0.113.9', { id: original.id, cleared: false }))
    await flagsState.undoVerdict(original.id)
    expect(flagsState.list[0].verdict).toBeUndefined() // optimistic reopen applied

    resolve({
      flags: [
        flag('port_scan', '203.0.113.9', { id: original.id, cleared: true, verdict: 'checked', verdictBy: 'alice', verdictAt: 't' }),
      ],
      timeSeries: [],
      baselinesWarming: undefined,
    })
    await refreshPromise

    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
    expect(flagsState.isUndoable(original.id)).toBe(false)
  })

  it('still applies a refresh that starts after the mutation has landed', async () => {
    const original = flag('port_scan', '203.0.113.9', {
      cleared: true,
      verdict: 'checked',
      verdictBy: 'alice',
      verdictAt: 't',
    })
    flagsState.list = [original]
    vi.mocked(deleteFlagVerdict).mockResolvedValue(flag('port_scan', '203.0.113.9', { id: original.id, cleared: false }))
    await flagsState.undoVerdict(original.id)

    const fresh = flag('critical_port', '198.51.100.4')
    vi.mocked(fetchFlags).mockResolvedValue({ flags: [fresh], timeSeries: [], baselinesWarming: true })

    await flagsState.refresh()

    expect(flagsState.list).toEqual([fresh])
    expect(flagsState.baselinesWarming).toBe(true)
  })

  // Review finding on the #1074 fix: the generation counter stops a
  // refresh that *started before* a mutation from overwriting it, but a
  // refresh that starts *after* the mutation bumped generation (so it
  // passes its own gen check) and resolves *while the mutation's own
  // network call is still pending* replaces .list with fresh objects,
  // detaching the object the mutation captured. The mutation's post-await
  // write then lands on that detached object, invisible to the UI.
  it('does not let a refresh during the mutation swallow the mutation`s post-await write', async () => {
    const original = flag('port_scan', '203.0.113.9', {
      cleared: true,
      verdict: 'checked',
      verdictBy: 'alice',
      verdictAt: 't',
    })
    flagsState.list = [original]

    // undoVerdict's own request hangs...
    let resolveDelete!: (f: Flag) => void
    vi.mocked(deleteFlagVerdict).mockReturnValue(new Promise<Flag>((r) => (resolveDelete = r)))
    const undoPromise = flagsState.undoVerdict(original.id)
    expect(flagsState.list[0].verdict).toBeUndefined() // optimistic reopen applied

    // ...a refresh starts after undoVerdict bumped generation (so its gen
    // check passes) and resolves with the pre-undo snapshot before
    // undoVerdict's own request does.
    vi.mocked(fetchFlags).mockResolvedValue({
      flags: [
        flag('port_scan', '203.0.113.9', { id: original.id, cleared: true, verdict: 'checked', verdictBy: 'alice', verdictAt: 't' }),
      ],
      timeSeries: [],
      baselinesWarming: undefined,
    })
    await flagsState.refresh()

    // undoVerdict's request finally resolves with the server-confirmed undo.
    resolveDelete(flag('port_scan', '203.0.113.9', { id: original.id, cleared: false }))
    await undoPromise

    const current = flagsState.list.find((f) => f.id === original.id)
    expect(current?.cleared).toBe(false)
    expect(current?.verdict).toBeUndefined()
  })
})

// #1841: changes to one flag wait their turn -- a request for a flag is
// sent only once the one before it for that flag was answered -- while
// the row still changes at once on the click, and different flags never
// wait for each other. Every answer here is held back by a promise the
// test settles itself; only the public functions and the mocked api
// calls are used, so how the waiting is done is the builder's choice.
describe('verdicts on one flag are sent in click order (#1841)', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void
    let reject!: (e: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  // Lets already-settled promise chains run, without any timer.
  async function flush() {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  }

  const T = '203.0.113.9'

  beforeEach(() => {
    vi.mocked(updateFlagNote).mockReset()
    vi.mocked(clearAllFlags).mockReset()
  })

  it('does not send the second request until the first is answered, and ends on the second verdict', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(
      flag('port_scan', T, { id, cleared: true, verdict: 'resolved', verdictBy: 'server' }),
    )

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    await flush()

    expect(setFlagVerdict).toHaveBeenCalledTimes(1)
    expect(setFlagVerdict).toHaveBeenLastCalledWith(id, 'investigate', '')

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate', verdictBy: 'server' }))
    await Promise.all([p1, p2])

    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(setFlagVerdict).toHaveBeenLastCalledWith(id, 'resolved', '')
    expect(flagsState.list[0].verdict).toBe('resolved')
    expect(flagsState.list[0].cleared).toBe(true)
  })

  it('changes the row at once on the second click, before the first answer', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(flag('port_scan', T, { id, cleared: true, verdict: 'resolved' }))

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    expect(flagsState.list[0].verdict).toBe('investigate')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    await flush()

    expect(flagsState.list[0].cleared).toBe(true)
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate' }))
    await Promise.all([p1, p2])
  })

  it('still sends the second request when the first fails, reports the failure to the first caller, and ends on the second verdict', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(
      flag('port_scan', T, { id, cleared: true, verdict: 'resolved', verdictBy: 'server' }),
    )

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const outcome1 = p1.then(
      () => 'ok',
      (e: Error) => e.message,
    )
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)

    first.reject(new Error('first failed'))
    await p2

    expect(await outcome1).toBe('first failed')
    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(setFlagVerdict).toHaveBeenLastCalledWith(id, 'resolved', '')
    expect(flagsState.list[0].verdict).toBe('resolved')
    expect(flagsState.list[0].cleared).toBe(true)
  })

  it('puts the row back to what the server last confirmed when the second request fails', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockRejectedValueOnce(new Error('second failed'))

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    const outcome2 = p2.then(
      () => 'ok',
      (e: Error) => e.message,
    )
    await flush()

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate', verdictBy: 'server-bob', verdictAt: 'server-t' }))
    await p1

    expect(await outcome2).toBe('second failed')
    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBe('investigate')
    expect(flagsState.list[0].verdictBy).toBe('server-bob')
    expect(flagsState.list[0].verdictAt).toBe('server-t')
  })

  it('"expected" then a quick undo ends with the flag open, no verdict, and the undo sent only after the first answer', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(deleteFlagVerdict).mockResolvedValueOnce(flag('port_scan', T, { id, cleared: false }))

    const p1 = flagsState.judgeAndClear(id, 'expected')
    const p2 = flagsState.undoVerdict(id)
    await flush()

    // the row reopens at once, the undo request waits for the first answer
    expect(flagsState.list[0].cleared).toBe(false)
    expect(deleteFlagVerdict).not.toHaveBeenCalled()

    first.resolve(flag('port_scan', T, { id, cleared: true, verdict: 'expected', verdictBy: 'server' }))
    await Promise.all([p1, p2])

    expect(deleteFlagVerdict).toHaveBeenCalledTimes(1)
    expect(deleteFlagVerdict).toHaveBeenCalledWith(id)
    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
  })

  it('sends verdicts on two different flags at once', async () => {
    flagsState.list = [flag('port_scan', T), flag('port_scan', '203.0.113.10')]
    const [a, b] = flagsState.list.map((f) => f.id)
    const da = deferred<Flag>()
    const db = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(da.promise)
    vi.mocked(setFlagVerdict).mockReturnValueOnce(db.promise)

    const pa = flagsState.judgeInvestigate(a, 'bob')
    const pb = flagsState.judgeAndClear(b, 'checked')
    await flush()

    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(setFlagVerdict).toHaveBeenCalledWith(a, 'investigate', '')
    expect(setFlagVerdict).toHaveBeenCalledWith(b, 'checked', '')

    da.resolve(flag('port_scan', T, { id: a, verdict: 'investigate' }))
    db.resolve(flag('port_scan', '203.0.113.10', { id: b, cleared: true, verdict: 'checked' }))
    await Promise.all([pa, pb])
  })

  it('sends a note edit made while a verdict is unanswered only after that answer', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(updateFlagNote).mockResolvedValueOnce(flag('port_scan', T, { id, verdict: 'investigate', note: 'reworded' }))

    const p1 = flagsState.judgeInvestigate(id, 'bob', 'first go')
    const p2 = flagsState.editNote(id, 'reworded')
    await flush()

    expect(updateFlagNote).not.toHaveBeenCalled()

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate', note: 'first go' }))
    await Promise.all([p1, p2])

    expect(updateFlagNote).toHaveBeenCalledTimes(1)
    expect(updateFlagNote).toHaveBeenCalledWith(id, 'reworded')
    expect(flagsState.list[0].note).toBe('reworded')
  })

  it('does not let a refresh landing while the second change waits undo what the row shows once all is answered', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(
      flag('port_scan', T, { id, cleared: true, verdict: 'resolved', verdictBy: 'server' }),
    )

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    await flush()

    // the server has not seen either click yet, so a poll shows the flag untouched
    vi.mocked(fetchFlags).mockResolvedValue({
      flags: [flag('port_scan', T, { id })],
      timeSeries: [],
      baselinesWarming: undefined,
    })
    await flagsState.refresh()

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate', verdictBy: 'server' }))
    await Promise.all([p1, p2])

    const current = flagsState.list.find((f) => f.id === id)
    expect(current?.verdict).toBe('resolved')
    expect(current?.cleared).toBe(true)
  })

  it('a refresh during the wait leaves the row showing the second verdict at once, before anything more is answered', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(setFlagVerdict).mockResolvedValueOnce(flag('port_scan', T, { id, cleared: true, verdict: 'resolved' }))

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    await flush()

    vi.mocked(fetchFlags).mockResolvedValue({
      flags: [flag('port_scan', T, { id })],
      timeSeries: [],
      baselinesWarming: undefined,
    })
    await flagsState.refresh()

    // Nothing has been answered since the click: the polled copy must not show.
    const during = flagsState.list.find((f) => f.id === id)
    expect(during?.verdict).toBe('resolved')
    expect(during?.cleared).toBe(true)

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate' }))
    await Promise.all([p1, p2])
  })

  it('clearAll that succeeds while an investigate is unanswered: the late answer does not reopen the row', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)
    vi.mocked(clearAllFlags).mockResolvedValue(1)

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    await flush()
    await flagsState.clearAll()
    expect(flagsState.list[0].cleared).toBe(true)

    first.resolve(flag('port_scan', T, { id, cleared: false, verdict: 'investigate' }))
    await p1
    await flush()

    expect(flagsState.list[0].cleared).toBe(true)
  })

  it('clearAll that succeeds while a note edit is unanswered: the late answer does not reopen the row', async () => {
    flagsState.list = [flag('port_scan', T, { verdict: 'investigate', verdictBy: 'alice', verdictAt: 't', note: 'a' })]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(updateFlagNote).mockReturnValueOnce(first.promise)
    vi.mocked(clearAllFlags).mockResolvedValue(1)

    const p1 = flagsState.editNote(id, 'b')
    await flush()
    await flagsState.clearAll()
    expect(flagsState.list[0].cleared).toBe(true)

    first.resolve(flag('port_scan', T, { id, cleared: false, verdict: 'investigate', note: 'b' }))
    await p1
    await flush()

    expect(flagsState.list[0].cleared).toBe(true)
  })

  it('three quick changes (investigate, resolved, undo) go out one at a time and the row ends open with no verdict', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const d1 = deferred<Flag>()
    const d2 = deferred<Flag>()
    const d3 = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise)
    vi.mocked(deleteFlagVerdict).mockReturnValueOnce(d3.promise)

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    const p3 = flagsState.undoVerdict(id)
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)
    expect(deleteFlagVerdict).not.toHaveBeenCalled()

    d1.resolve(flag('port_scan', T, { id, verdict: 'investigate' }))
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(deleteFlagVerdict).not.toHaveBeenCalled()

    d2.resolve(flag('port_scan', T, { id, cleared: true, verdict: 'resolved' }))
    await flush()
    expect(deleteFlagVerdict).toHaveBeenCalledTimes(1)

    d3.resolve(flag('port_scan', T, { id, cleared: false }))
    await Promise.all([p1, p2, p3])

    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
  })

  it('the same three changes with the middle one failing: the undo is still sent and the row ends open with no verdict', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const d1 = deferred<Flag>()
    const d2 = deferred<Flag>()
    const d3 = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise)
    vi.mocked(deleteFlagVerdict).mockReturnValueOnce(d3.promise)

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    const outcome2 = p2.then(
      () => 'ok',
      (e: Error) => e.message,
    )
    const p3 = flagsState.undoVerdict(id)
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)

    d1.resolve(flag('port_scan', T, { id, verdict: 'investigate' }))
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(2)
    expect(deleteFlagVerdict).not.toHaveBeenCalled()

    d2.reject(new Error('middle failed'))
    await flush()
    expect(deleteFlagVerdict).toHaveBeenCalledTimes(1)

    d3.resolve(flag('port_scan', T, { id, cleared: false }))
    await Promise.all([p1, p3])

    expect(await outcome2).toBe('middle failed')
    expect(flagsState.list[0].cleared).toBe(false)
    expect(flagsState.list[0].verdict).toBeUndefined()
  })

  // lib/auth.svelte.ts clearSessionState() empties flagsState by hand today
  // (flagsState has no reset()); done the same way here. If a flagsState.reset()
  // is added, this test should call it instead.
  it('a change still waiting when the flag list is emptied at sign-out is never sent', async () => {
    flagsState.list = [flag('port_scan', T)]
    const id = flagsState.list[0].id
    const first = deferred<Flag>()
    vi.mocked(setFlagVerdict).mockReturnValueOnce(first.promise)

    const p1 = flagsState.judgeInvestigate(id, 'bob')
    const p2 = flagsState.judgeAndClear(id, 'resolved')
    p2.catch(() => {})
    await flush()
    expect(setFlagVerdict).toHaveBeenCalledTimes(1)

    flagsState.list = []
    flagsState.timeSeries = []
    flagsState.loaded = false
    flagsState.baselinesWarming = undefined
    flagsState.clearPins()

    first.resolve(flag('port_scan', T, { id, verdict: 'investigate' }))
    await p1
    await flush()

    expect(setFlagVerdict).toHaveBeenCalledTimes(1)
    expect(flagsState.list).toEqual([])
  })
})

// #642: the open-flags count is the settled ledger's count. A
// provisional flag -- raised while its baseline was still warming -- is
// visible on the learning shelf but never counted as an open flag, so
// the scene bar's flag mark and the bottom bar's badge only ever claim
// judgements mikroview actually trusts.
describe('provisional flags and the open-flags count (#642)', () => {
  it('activeCount excludes provisional flags', () => {
    flagsState.list = [flag('port_scan', '203.0.113.9'), flag('activity_spike', '203.0.113.10', { provisional: true })]
    expect(flagsState.activeCount).toBe(1)
  })

  it('provisionalCount counts open provisional flags only', () => {
    flagsState.list = [
      flag('port_scan', '203.0.113.9'),
      flag('activity_spike', '203.0.113.10', { provisional: true }),
      flag('port_scan', '203.0.113.11', { provisional: true, cleared: true }),
    ]
    expect(flagsState.provisionalCount).toBe(1)
  })

  it('a cleared provisional flag counts toward neither', () => {
    flagsState.list = [flag('port_scan', '203.0.113.9', { provisional: true, cleared: true })]
    expect(flagsState.activeCount).toBe(0)
    expect(flagsState.provisionalCount).toBe(0)
  })
})
