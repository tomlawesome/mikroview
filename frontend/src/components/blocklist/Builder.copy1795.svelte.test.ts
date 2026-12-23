// SPDX-License-Identifier: AGPL-3.0-only
//
// #1202 (spec 33): the blocklist page mints one ingest token for the router
// when it opens. Gauntlet's POST /api/tokens takes the calling admin's own
// password, so the page must ask for it before minting and send it:
// createToken(name, kind, device, password).
//
// Assumption the build may change (named in the commit message): the page
// shows a field labelled with the word "password" and Enter in it submits.

// #1795: the Copy buttons on "Block known-bad addresses" say whether the copy
// worked, and the footer's Copy brings the key prompt into view when no key
// is made. Same words and timing as copyFlash.svelte.ts (as StepTune uses it).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchBlocklistBuilder: vi.fn(),
  fetchBlocklistCommands: vi.fn(),
  createToken: vi.fn(),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
}))

import {
  createToken,
  fetchBlocklistBuilder,
  fetchBlocklistCommands,
  fetchDevices,
  fetchSetupStatus,
  type BlocklistBuilder,
  type BlocklistCatalogueEntry,
  type BlocklistChoice,
  type BlocklistPart,
} from '../../lib/api'
import { blocklistState } from '../../lib/blocklist.svelte'
import Builder from './Builder.svelte'

function entry(key: string, name: string, over: Partial<BlocklistCatalogueEntry> = {}): BlocklistCatalogueEntry {
  return {
    key,
    name,
    short: name,
    url: `https://example.invalid/${key}`,
    terms: 'terms',
    default: false,
    defaultDirection: 'from',
    ipv6: false,
    refresh: [{ value: 'daily' }, { value: 'weekly' }],
    refreshDefault: 'daily',
    facts: `**1** hosts · ${key}`,
    guide: `About ${name}.`,
    flaggedByMikroView: false,
    startTime: '04:17',
    ...over,
  }
}

const ET_REFRESH_724 = [{ value: 'daily' as const }, { value: 'weekdays' as const, since: '7.24' }, { value: 'weekly' as const }]

function builder(over: Partial<BlocklistBuilder> = {}): BlocklistBuilder {
  return {
    device: 'rb5009',
    deviceName: 'rb5009',
    devices: [{ id: 'rb5009', name: 'rb5009' }],
    routerosVersion: '7.24.4',
    reportedAt: '2026-10-01T14:32:00Z',
    reviewedVersion: '7.24.4',
    minimumVersion: '7.18',
    standing: 'ok',
    pushCurrent: true,
    catalogueDate: '2026-10-01',
    catalogue: [
      entry('spamhaus', 'Spamhaus DROP', { default: true, ipv6: true, flaggedByMikroView: true, facts: '**1,692** ranges · credited', guide: 'Spamhaus says **no legitimate traffic**.' }),
      entry('et', 'Emerging Threats compromised IPs', { default: true, defaultDirection: 'both', refresh: ET_REFRESH_724, refreshDefault: 'weekdays', flaggedByMikroView: true }),
      entry('cins', 'CINS Army'),
      entry('blde', 'blocklist.de strongips', { caveat: 'no licence stated', facts: '**385** hosts · no licence stated' }),
      entry('greensnow', 'GreenSnow', { caveat: 'no licence stated', facts: '**4,935** hosts · no licence stated' }),
      entry('dshield', 'DShield top 20', { caveat: 'not for business use', facts: '**20** /24 networks · not for business use' }),
      entry('bindef', 'Binary Defense banlist', { caveat: 'not for business use', facts: '**1,514** hosts · not for business use' }),
    ],
    leftOut: [{ name: 'FireHOL level 1', why: 'would drop your LAN' }],
    lists: [
      { key: 'spamhaus', state: 'held', count: 1692, count6: 91, loadedAt: '2026-10-01 04:17:02', firedToday: 412, flags24h: 0, undo: '/ip firewall raw remove [find comment="mikroview blocklist: spamhaus (from)"]' },
      ...['et', 'cins', 'blde', 'greensnow', 'dshield', 'bindef'].map((key) => ({ key, state: 'off' as const, count: 0, count6: 0, firedToday: null, flags24h: null, undo: `undo ${key}` })),
    ],
    ownDroplist: { held: 3, total: 3 },
    undoAll: '/ip firewall raw remove [find comment~"^mikroview blocklist: "]',
    disableAll: '/ip firewall raw disable [find comment~"^mikroview blocklist"]',
    ...over,
  }
}

// commandsFor answers the commands route the way the server numbers its
// parts: the push, three per list, then run now.
function commandsFor(lists: BlocklistChoice[]) {
  const parts: BlocklistPart[] = [{ ordinal: 1, ink: 'push', title: 'The push', note: [{ text: 'updated once for every list' }], shown: [[{ text: '/system script …' }]], commands: 'PUSH' }]
  for (const l of lists) {
    for (const what of ['the fetch-and-load script', 'the schedule: daily, 04:17', 'the drop rule']) {
      parts.push({ ordinal: parts.length + 1, ink: l.key, title: l.key, note: [{ text: what }], shown: [[{ text: `${l.key} ${what}` }]], commands: `${l.key}:${what}` })
    }
  }
  if (lists.length) parts.push({ ordinal: parts.length + 1, ink: '', title: '', note: [{ text: 'Run them now' }], shown: [[{ text: 'run' }]], commands: 'RUN' })
  return { parts, copyText: parts.map((p) => p.commands).join('\n') }
}

beforeEach(() => {
  blocklistState.reset()
  installScroll()
  vi.mocked(createToken).mockResolvedValue({ id: 't1', name: 'blocklist-rb5009', kind: 'ingest', value: 'tok-1' } as never)
  vi.mocked(fetchBlocklistCommands).mockImplementation(async (req) => commandsFor(req.lists))
  vi.mocked(fetchSetupStatus).mockRejectedValue(new Error('not in this test'))
  vi.mocked(fetchDevices).mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  removeScroll()
  cleanup()
  vi.clearAllMocks()
})

const IDLE = /^Copy — /
let written: string[] = []

function fakeClipboard(refuse: boolean) {
  written = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (t: string) => {
        if (refuse) return Promise.reject(new Error('denied'))
        written.push(t)
        return Promise.resolve()
      },
    },
  })
}

// jsdom has no scrollIntoView: a spy, removed afterwards.
const scroll = vi.fn()
function installScroll() {
  scroll.mockClear()
  ;(Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scroll
}
function removeScroll() {
  delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
}

const FOOT = () => document.querySelector<HTMLButtonElement>('.foot button.primary')!

async function setup(haveKey: boolean) {
  vi.mocked(fetchBlocklistBuilder).mockResolvedValue(builder())
  render(Builder)
  await blocklistState.openFor('rb5009')
  await screen.findByRole('region', { name: 'Spamhaus DROP' })
  if (haveKey) await blocklistState.mintToken('pw')
  await waitFor(() => expect(document.querySelector('.copyrow button')?.textContent).toMatch(IDLE))
  await waitFor(() => expect(blocklistState.block?.copyText).toContain('PUSH'))
  await waitFor(() => expect(!!document.querySelector('.keyask')).toBe(!haveKey))
}

describe('Builder page: what the Copy buttons say (#1795)', () => {

const WHICH = [
  { which: 'beside the block', get: () => document.querySelector<HTMLButtonElement>('.copyrow button')!, other: () => FOOT() },
  { which: 'in the footer', get: () => FOOT(), other: () => document.querySelector<HTMLButtonElement>('.copyrow button')! },
] as const
const OUTCOMES = [
  { name: 'a copy that succeeds', refuse: false, word: 'Copied' },
  { name: 'a refused clipboard', refuse: true, word: 'copy failed' },
] as const
function suite(setup: (haveKey: boolean) => Promise<void>) {
  describe.each(WHICH)('Copy $which', ({ get, other }) => {
    it.each(OUTCOMES)('says its word for 1.5 s after $name, then its idle label; the other button keeps its own', async ({ refuse, word }) => {
      await setup(false)
      fakeClipboard(refuse)
      const idleBtn = get().textContent!.trim()
      const otherIdle = other().textContent!.trim()
      expect(idleBtn).toMatch(IDLE)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await fireEvent.click(get())
      await vi.advanceTimersByTimeAsync(10)
      expect(get().textContent!.trim()).toBe(word)
      expect(other().textContent!.trim()).toBe(otherIdle)
      await vi.advanceTimersByTimeAsync(1000)
      expect(get().textContent!.trim()).toBe(word)
      await vi.advanceTimersByTimeAsync(600)
      expect(get().textContent!.trim()).toBe(idleBtn)
      expect(other().textContent!.trim()).toBe(otherIdle)
    })
  })

  describe('the key prompt', () => {
    it('with no key, the footer Copy scrolls .keyask into view (nearest) and still copies the block', async () => {
      await setup(false)
      fakeClipboard(false)
      const ask = document.querySelector('.keyask')!
      expect(ask).toBeTruthy()
      await fireEvent.click(FOOT())
      await waitFor(() => expect(written).toHaveLength(1))
      expect(written[0]).toContain('PUSH')
      expect(scroll).toHaveBeenCalledTimes(1)
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
      expect(scroll.mock.contexts[0]).toBe(ask)
    })

    it('with a key made there is no prompt, and the footer Copy copies without scrolling', async () => {
      await setup(true)
      fakeClipboard(false)
      expect(document.querySelector('.keyask')).toBeNull()
      await fireEvent.click(FOOT())
      await waitFor(() => expect(written).toHaveLength(1))
      expect(written[0]).toContain('PUSH')
      expect(scroll).not.toHaveBeenCalled()
    })

    it.each([false, true])('the Copy beside the block scrolls nothing (key made: %s) and still copies', async (haveKey) => {
      await setup(haveKey)
      fakeClipboard(false)
      await fireEvent.click(document.querySelector<HTMLButtonElement>('.copyrow button')!)
      await waitFor(() => expect(written).toHaveLength(1))
      expect(scroll).not.toHaveBeenCalled()
    })
  })
}

  suite(setup)
})
