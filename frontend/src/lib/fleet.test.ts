// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { deleteContract, leftoverFixCommands, loggingLeftovers, RECENT_WINDOW_MS, recentCount, routerAddress, setupEcho } from './fleet'
import type { ClientEvent, Device, LoggingLeftover } from './types'
import { clientEvent } from './testing/fixtures'

function device(setup?: Device['setup']): Device {
  return {
    id: 'core',
    name: 'Core',
    sourceIp: '192.168.1.1',
    configured: true,
    firstSeen: '2026-09-15T10:00:00Z',
    lastSeen: '2026-09-15T10:05:00Z',
    eventCount: 12,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    setup,
  }
}

// #1241: the router reports the logging setup the wizard left on it, and
// the card says one thing about it -- the fuller upgrade notice is
// #1240's.
describe('setupEcho', () => {
  // #1846: the line names the button that gives the block, Re-enrol…,
  // and only to someone who has it (absent rather than disabled).
  it('names Re-enrol… as the way to the block while a router is behind, for someone who can fix it', () => {
    expect(setupEcho(device({ standing: 'behind', scriptVersion: 4, currentVersion: 5 }), true)).toBe(
      'setup behind · Re-enrol… gives the setup block to paste again',
    )
  })

  it('names Re-enrol… when a router has never reported its setup, for someone who can fix it', () => {
    expect(setupEcho(device({ standing: 'never reported', scriptVersion: 0, currentVersion: 5 }), true)).toBe(
      'setup never reported · Re-enrol… gives the setup block to paste again',
    )
  })

  it('gives anyone else the bare fact, behind', () => {
    expect(setupEcho(device({ standing: 'behind', scriptVersion: 4, currentVersion: 5 }), false)).toBe('setup behind')
  })

  it('gives anyone else the bare fact, never reported', () => {
    expect(setupEcho(device({ standing: 'never reported', scriptVersion: 0, currentVersion: 5 }), false)).toBe(
      'setup never reported',
    )
  })

  it('never sends anyone to "open setup" or "Run setup"', () => {
    for (const standing of ['behind', 'never reported'] as const) {
      for (const canFix of [true, false]) {
        const line = setupEcho(device({ standing, scriptVersion: 4, currentVersion: 5 }), canFix) ?? ''
        expect(line).not.toContain('open setup')
        expect(line).not.toContain('Run setup')
      }
    }
  })

  it('says nothing at all when the setup is current', () => {
    expect(setupEcho(device({ standing: 'current', scriptVersion: 5, currentVersion: 5 }), true)).toBeNull()
    expect(setupEcho(device({ standing: 'current', scriptVersion: 5, currentVersion: 5 }), false)).toBeNull()
  })

  it('says nothing when the server served no setup answer', () => {
    expect(setupEcho(device(), true)).toBeNull()
    expect(setupEcho(device(), false)).toBeNull()
  })
})

// #1373: another action, or a built-in RouterOS action, still sending
// logs here from a setup this instance's wizard has moved past.
describe('loggingLeftovers and leftoverFixCommands', () => {
  const memory: LoggingLeftover = {
    name: 'memory',
    builtin: true,
    description: 'The built-in `memory` action was repointed here.',
    commands: ['/system logging action set [find name=memory] target=memory'],
  }
  const remote: LoggingLeftover = {
    name: 'remote',
    builtin: true,
    description: 'The built-in `remote` action was repointed here.',
    commands: ['/system logging action set [find name=remote] target=remote remote=0.0.0.0 src-address=0.0.0.0'],
  }

  it('reads the empty list when the server named none', () => {
    expect(loggingLeftovers(device())).toEqual([])
  })

  it('passes through what the server found', () => {
    const d = { ...device(), loggingLeftovers: [memory] }
    expect(loggingLeftovers(d)).toEqual([memory])
  })

  it('joins every leftover into one paste-ready block, in order', () => {
    expect(leftoverFixCommands([memory, remote])).toBe(
      '/system logging action set [find name=memory] target=memory\n' +
        '/system logging action set [find name=remote] target=remote remote=0.0.0.0 src-address=0.0.0.0',
    )
  })
})

function clientEvt(overrides: Partial<ClientEvent> = {}): ClientEvent {
  return clientEvent({
    id: 1,
    time: '2026-01-01T00:00:00Z',
    deviceId: 'core',
    sourceIp: '10.0.0.1',
    action: 'accept',
    ruleLabel: 'lan-wan',
    chain: 'forward',
    raw: 'A|lan-wan|forward: ...',
    receivedAt: 0,
    ...overrides,
  })
}

describe('recentCount', () => {
  it('counts only the named device\'s events inside the recent window', () => {
    const now = 1_000_000
    const events = [
      clientEvt({ deviceId: 'core', receivedAt: now - 1_000 }),
      clientEvt({ deviceId: 'edge', receivedAt: now - 1_000 }),
      // Outside RECENT_WINDOW_MS -- must not count.
      clientEvt({ deviceId: 'core', receivedAt: now - RECENT_WINDOW_MS - 1_000 }),
    ]
    expect(recentCount(events, 'core', now)).toBe(1)
    expect(recentCount(events, 'edge', now)).toBe(1)
    expect(recentCount(events, 'never-seen', now)).toBe(0)
  })

  // #1304 E3: each router card called recentCount once per device, and
  // every call rescanned the whole buffer -- N cards meant N full scans
  // of the same buffer on the same tick. Fixed by counting every device
  // in one pass the first time a given (events, nowMs) pair is asked
  // about, and reusing that for the rest of that tick's cards. Proven by
  // instrumenting reads of `deviceId` (the field the scan tests) rather
  // than timing, so this cannot flake on a slow runner.
  it('scans the buffer once per (events, nowMs) pair, not once per device asked about', () => {
    const now = 2_000_000
    let reads = 0
    const events: ClientEvent[] = Array.from({ length: 500 }, (_, i) => {
      const base = clientEvt({ deviceId: i % 3 === 0 ? 'core' : 'edge', receivedAt: now - 1_000 })
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'deviceId') reads++
          return Reflect.get(target, prop, receiver)
        },
      })
    })

    recentCount(events, 'core', now) // the first card's call -- the one real pass
    reads = 0
    // Three more cards' worth of calls against the identical buffer and
    // clock reading. A rescan-per-call implementation would read
    // deviceId another 500 times for each of these.
    recentCount(events, 'edge', now)
    recentCount(events, 'core', now)
    recentCount(events, 'never-seen', now)

    expect(reads).toBe(0)
  })
})

// routerAddress (#1372): the card's under-the-name line. acceptedIp is
// evidence a token was actually redeemed, so it outranks sourceIp, which
// can be no more than a config.yaml claim or the first address a push
// happened to arrive from.
describe('routerAddress', () => {
  it('prefers acceptedIp when the router has enrolled', () => {
    const d = { ...device(), sourceIp: '192.168.1.1', acceptedIp: '192.168.1.5' }
    expect(routerAddress(d)).toBe('192.168.1.5')
  })

  it('falls back to sourceIp when nothing has enrolled', () => {
    const d = { ...device(), sourceIp: '192.168.1.1', acceptedIp: '' }
    expect(routerAddress(d)).toBe('192.168.1.1')
  })

  it('says "no address yet" when neither is known', () => {
    const d = { ...device(), sourceIp: '', acceptedIp: '' }
    expect(routerAddress(d)).toBe('no address yet')
  })
})

// #1547 A5-S4: Remove… also revokes the router's ingest key, so the
// confirm sentence has to say so.
describe('deleteContract (followup A5-S4)', () => {
  it('says the router’s ingest token is revoked', () => {
    expect(deleteContract(device())).toMatch(/revokes its ingest token/)
  })

  it('still names what goes and what stays', () => {
    const d = { ...device(), acceptedIp: '192.0.2.7', enrolment: { pending: true } }
    const s = deleteContract(d)
    expect(s).toContain('Core')
    expect(s).toContain('its enrolled address 192.0.2.7')
    expect(s).toContain('its pending enrolment')
    expect(s).toContain('Its events stay.')
  })
})
