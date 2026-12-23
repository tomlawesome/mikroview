// SPDX-License-Identifier: AGPL-3.0-only
//
// #1585 (Copy must not hide the instructions and the block) and #1594
// (say the enrol line can take a few minutes), built together from
// round 17's AV, the bar (owner verdict 55a): instructions and one
// wrapped block stay below the progress bar; the enrol timer is a bar
// running 0 to 3:00 from the certificate fetch, blue -> amber -> orange,
// green when the enrol line lands.
//
// Contract pinned for the timer's markup (StepPaste.svelte):
//   [role="timer"][aria-label="Waiting for the enrol line"] with class
//   run | landed | over, custom properties --f (fraction 0..1) and --ink
//   on its style, and the time as m:ss in its [data-tm] child.
// The block, its Copy and the instruction come before/after the track as
// round 17 draws: the track first, then the instruction, block and Copy.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'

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
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchEvents: vi.fn(),
  mintEnrolment: vi.fn(),
}))

import { fetchEvents } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import { ENROL_USUAL_SECONDS } from '../../lib/wizardRun'
import type { Device, SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepPaste from './StepPaste.svelte'

const CERT = '2026-09-27T14:02:58Z'
const ENROL = '2026-09-27T14:03:40Z' // 42 s after the certificate
const ENROL_LINE = '/log info "mikroview-enrol demo0000demo0000demo"'

function status(over: Partial<SetupStatus> = {}): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: [],
      syslogPort: '6514',
      syslogEnabled: true,
      address: '192.0.2.15:8080',
      addressCandidates: [],
      effectiveHosts: [],
      certificateCoversAddress: true,
      addressHost: '',
      backupTransport: 'sftp',
    },
    sources: [],
    devices: [],
    pushKinds: ['filter-rule'],
    marks: [],
    witnesses: [],
    ...over,
  }
}

function device(over: Partial<Device> = {}): Device {
  return {
    id: 'rb5009',
    name: 'rb5009',
    sourceIp: '192.0.2.1',
    configured: true,
    firstSeen: '2026-09-27T14:03:04Z',
    lastSeen: '2026-09-27T14:05:00Z',
    eventCount: 0,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    ...over,
  }
}

function commands(): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '/tool fetch url="https://mikroview.lan/ca.crt" dst-path=mikroview-ca.crt', note: '', blocked: [] },
      syslog: { commands: ENROL_LINE, note: '', blocked: [] },
      ruleTagging: { commands: '', note: '', blocked: [] },
      push: { commands: '', note: '', blocked: [] },
      schedule: { commands: '/system script add name=mv-push ...', note: '', blocked: [] },
      backup: { commands: '/system script add name=mv-backup ...', note: '', blocked: [] },
      backupSchedule: { commands: '/system scheduler add name=mv-backup ...', note: '', blocked: [] },
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
    },
  }
}

// The run as it stands after Copy: the stage is the router's turn, the
// certificate has (or has not) arrived, the enrol line has (or has not).
function afterCopy(arrived: { cert?: boolean; enrol?: boolean } = {}) {
  wizardState.reset()
  wizardRun.reset()
  wizardState.commands = commands()
  wizardState.ledgerDevice = 'rb5009'
  wizardState.devices = [
    arrived.enrol ? device({ acceptedIp: '192.0.2.1', enrolledAt: ENROL }) : device(),
  ]
  wizardState.status = status({
    sources: arrived.cert || arrived.enrol ? [{ source: '192.0.2.1', caFetchedAt: CERT, ...(arrived.enrol ? { syslogFirstSeenAt: ENROL } : {}) }] : [],
    devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 0, decodedActions: 0, acceptedIp: '' }],
  })
  wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
  wizardState.enrolmentMintedAt = '2026-09-27T14:00:00Z'
  wizardState.token = 'ingest0000ingest0000'
  wizardState.tokenDevice = 'rb5009'
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = true
  wizardRun.backup = true
  wizardRun.copied = true
  wizardRun.copiedAt = '2026-09-27T14:02:50Z'
  wizardRun.stage = 'watch'
  wizardState.open = true
}

const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim()
const timerEl = () => document.querySelector<HTMLElement>('[role="timer"]')
const clockText = () => timerEl()?.querySelector('[data-tm]')?.textContent?.trim()
const ink = () => timerEl()?.style.getPropertyValue('--ink') ?? ''
const frac = () => Number(timerEl()?.style.getPropertyValue('--f'))

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await tick()
}

beforeEach(() => {
  vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  wizardState.reset()
  wizardRun.reset()
  vi.clearAllMocks()
})

describe('#1585: after Copy the block, Copy and the instruction stay (until the first station lights)', () => {
  it('keeps the block, its Copy and the terminal instruction on screen, below the track', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    afterCopy()
    render(StepPaste)
    await tick()
    const pre = screen.getByLabelText('The block to paste')
    expect(pre.textContent?.split('\n')[0]).toBe('{')
    expect(pre.textContent).toContain(ENROL_LINE)
    expect(screen.getByRole('button', { name: /^copy/i })).toBeTruthy()
    expect(norm(document.body.textContent)).toMatch(
      /into the router’s terminal \(WinBox ▸ New Terminal, or ssh\), not a script/i,
    )
    // The track comes first, the instruction and block after it.
    const track = document.querySelector('.track')!
    expect(track).toBeTruthy()
    expect(track.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('Copy works again before anything arrives: a second press puts the whole block on the clipboard again', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
    })
    afterCopy()
    wizardRun.copied = false
    wizardRun.stage = 'paste'
    render(StepPaste)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: /^copy/i }))
    await tick()
    expect(wizardRun.copied).toBe(true)
    // The block, Copy and the instruction are still there to press again.
    const again = screen.getByRole('button', { name: /^copy/i })
    await advance(1500) // past the "copied" flash
    await fireEvent.click(screen.getByRole('button', { name: /^copy/i }))
    await tick()
    expect(again).toBeTruthy()
    expect(written).toHaveLength(2)
    expect(written[1]).toBe(written[0])
    expect(written[1].split('\n')[0]).toBe('{')
    expect(screen.getByLabelText('The block to paste')).toBeTruthy()
  })

  it('has no timer before the certificate fetch, and says the old waiting line', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    afterCopy()
    render(StepPaste)
    await tick()
    expect(timerEl()).toBeNull()
    expect(document.querySelector('.obs.waiting')?.textContent).toBe(
      'Copied. Waiting for the router — the certificate fetch comes first.',
    )
  })
})

describe('#1594: the bar, 0 to 3:00 from the certificate fetch', () => {
  it('starts at 0:00 when the certificate is fetched and says the enrol line can take up to 3 minutes', async () => {
    vi.setSystemTime(Date.parse(CERT))
    afterCopy({ cert: true })
    render(StepPaste)
    await tick()
    const t = timerEl()!
    expect(t).toBeTruthy()
    expect(t.getAttribute('aria-label')).toBe('Waiting for the enrol line')
    expect(t.classList.contains('run')).toBe(true)
    expect(clockText()).toBe('0:00')
    expect(frac()).toBe(0)
    const say = norm(t.textContent)
    expect(say).toContain('Waiting for the enrol line.')
    expect(say).toContain('It can take up to 3 minutes.')
    expect(say).toContain('nothing to paste again')
  })

  it('runs with the clock and changes colour through the bands', async () => {
    vi.setSystemTime(Date.parse(CERT))
    afterCopy({ cert: true })
    render(StepPaste)
    await tick()
    const start = ink()
    expect(start).toBe('color-mix(in oklab, var(--now) 0%, var(--log))')

    await advance(20_000)
    expect(clockText()).toBe('0:20')
    expect(frac()).toBeCloseTo(20 / 180, 3)

    await advance(75_000)
    expect(clockText()).toBe('1:35')
    expect(frac()).toBeCloseTo(95 / 180, 3)
    const mid = ink()
    expect(mid).toMatch(/var\(--warn\)/)
    expect(mid).toMatch(/var\(--now\)/)
    expect(mid).not.toBe(start)

    await advance(70_000)
    expect(clockText()).toBe('2:45')
    const late = ink()
    expect(late).not.toBe(mid)
    expect(late).toMatch(/var\(--warn\) 9\d%|var\(--warn\) 8\d%/)
  })

  it('past 3:00 it stays full, keeps counting, and says what to check', async () => {
    vi.setSystemTime(Date.parse(CERT))
    afterCopy({ cert: true })
    render(StepPaste)
    await tick()
    await advance(260_000)
    const t = timerEl()!
    expect(t.classList.contains('over')).toBe(true)
    expect(clockText()).toBe('4:20')
    expect(frac()).toBe(1)
    expect(norm(t.textContent)).toContain('3 minutes have passed, and no enrol line.')
    const body = norm(document.body.textContent)
    expect(body).toContain('What to check')
    expect(body).toContain('mikroview-enrol')
    expect(body).toMatch(/a line in red there is where the block stopped/i)
    expect(ink()).not.toMatch(/--(bad|alarm|err|danger|red)/)
  })

  it('turns green and stops where it is when the enrol line lands', async () => {
    vi.setSystemTime(Date.parse(ENROL) + 5_000)
    afterCopy({ cert: true, enrol: true })
    render(StepPaste)
    await tick()
    const t = timerEl()!
    expect(t.classList.contains('landed')).toBe(true)
    expect(clockText()).toBe('0:42')
    expect(ink()).toBe('var(--accept)')
    expect(norm(t.textContent)).toContain('The enrol line arrived after 0:42.')
    await advance(120_000)
    expect(clockText()).toBe('0:42')
    expect(timerEl()!.classList.contains('landed')).toBe(true)
    expect(norm(timerEl()!.textContent)).not.toContain('What to check')
  })

  // a:A2-F1 (#1606): the enrol line landing after the usual wait must not
  // claim the router is still trying by itself; it says what the 'over'
  // branch says. Before the usual time the wording is unchanged.
  describe('wording when the enrol line lands', () => {
    const STOPPED = 'The router has stopped trying its first push and backup; they will come on their schedule.'
    const STILL = 'The router is still trying its first push and backup by itself; that station lights when it lands.'

    async function landAfter(seconds: number) {
      const land = new Date(Date.parse(CERT) + seconds * 1000).toISOString()
      wizardState.reset()
      afterCopy({ cert: true, enrol: true })
      // the enrol line arrived `seconds` after the certificate
      wizardState.devices = [device({ acceptedIp: '192.0.2.1', enrolledAt: land })]
      wizardState.status = status({
        sources: [{ source: '192.0.2.1', caFetchedAt: CERT, syslogFirstSeenAt: land }],
        devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 0, decodedActions: 0, acceptedIp: '' }],
      })
      wizardState.commands = commands()
      wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
      wizardState.enrolmentMintedAt = '2026-09-27T14:00:00Z'
      wizardState.token = 'ingest0000ingest0000'
      wizardState.tokenDevice = 'rb5009'
      vi.setSystemTime(Date.parse(land) + 5_000)
      render(StepPaste)
      await tick()
      return norm(timerEl()?.textContent)
    }

    it('lands after the usual time: says the router has stopped trying, never that it still is', async () => {
      const t = await landAfter(ENROL_USUAL_SECONDS + 60)
      expect(timerEl()!.classList.contains('landed')).toBe(true)
      expect(t).toContain(STOPPED)
      expect(t).not.toMatch(/still trying/)
      expect(t).not.toContain('by itself')
    })

    it('lands in time, then the usual time passes: the wording changes, the bar stays where it stopped', async () => {
      expect(await landAfter(42)).toContain(STILL)
      // 47 seconds in; to exactly the usual time, then past it.
      await advance((ENROL_USUAL_SECONDS - 47) * 1000)
      expect(norm(timerEl()!.textContent)).toContain(STILL)
      await advance(2_000)
      expect(norm(timerEl()!.textContent)).toContain(STOPPED)
      expect(norm(timerEl()!.textContent)).not.toMatch(/still trying/)
      expect(clockText()).toBe('0:42')
    })

    it('lands before the usual time: wording unchanged', async () => {
      const t = await landAfter(42)
      expect(t).toContain(STILL)
      expect(t).not.toContain('stopped trying')
    })
  })
})

describe('#1594: the lead before Copy says why nothing more is asked', () => {
  it('says MikroView takes nothing until the enrol line arrives, and the router keeps trying by itself', async () => {
    vi.setSystemTime(Date.parse(CERT) - 30_000)
    afterCopy()
    wizardRun.copied = false
    wizardRun.stage = 'paste'
    render(StepPaste)
    await tick()
    expect(norm(document.body.textContent)).toContain(
      'MikroView takes nothing from a router until its enrol line has arrived, so the router starts its first push and backup in the background and keeps trying them by itself.',
    )
  })
})

// ---- review regressions on the build (be6c288fe) ----

function clipboardSpy(): string[] {
  const written: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
  })
  return written
}

describe('review 1: the folded Copy again keeps its name and is announced', () => {
  it('stays "Copy ..." through the copied flash, and a status region says copied', async () => {
    vi.setSystemTime(Date.parse(CERT) + 5_000)
    const written = clipboardSpy()
    afterCopy({ cert: true })
    render(StepPaste)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Show the block' }))
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: /^Copy/ }))
    await tick()
    expect(written).toHaveLength(1)
    // case-sensitive: the flash label alone ("copied") must not be the name
    expect(screen.getByRole('button', { name: /^Copy/ })).toBeTruthy()
    const status = screen.getAllByRole('status').map((e) => e.textContent ?? '')
    expect(status.join(' ')).toMatch(/copied/i)
  })
})

describe('review 2: a reopen with copied set and no copiedAt shows no bare "Copied"', () => {
  it('has no "Copied" line without a time before the certificate lights', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    afterCopy()
    wizardRun.copiedAt = ''
    render(StepPaste)
    await tick()
    for (const el of document.querySelectorAll('.copied-at')) expect(el.textContent).toMatch(/\d/)
    expect(norm(document.body.textContent)).not.toMatch(/\bCopied(?! ?[.\d])/)
  })
})

describe('review 3: past 3:00 names only what the router started', () => {
  async function overText(push: boolean, backup: boolean): Promise<string> {
    vi.setSystemTime(Date.parse(CERT))
    afterCopy({ cert: true })
    wizardRun.push = push
    wizardRun.backup = backup
    render(StepPaste)
    await tick()
    await advance(260_000)
    return norm(timerEl()?.textContent)
  }

  it('push off, backup on: no push mentioned', async () => {
    const t = await overText(false, true)
    expect(t).toContain('3 minutes have passed, and no enrol line.')
    expect(t).toMatch(/backup/i)
    expect(t).not.toMatch(/push/i)
  })

  it('push on, backup off: no backup mentioned', async () => {
    const t = await overText(true, false)
    expect(t).toContain('3 minutes have passed, and no enrol line.')
    expect(t).toMatch(/push/i)
    expect(t).not.toMatch(/backup/i)
  })

  it('both off: neither named', async () => {
    const t = await overText(false, false)
    expect(t).toContain('3 minutes have passed, and no enrol line.')
    expect(t.length).toBeGreaterThan(0)
    expect(t).not.toMatch(/push|backup/i)
  })
})

describe('review 4: Re-enrol does not read the old enrolment as this paste', () => {
  const MINT = '2026-09-27T14:10:00Z'

  function reEnrol() {
    afterCopy({ cert: true, enrol: true }) // old cert 14:02:58, old enrol 14:03:40
    wizardState.walkMintedAt = MINT
    wizardState.enrolmentMintedAt = MINT
    wizardRun.reEnrol = true
  }

  it('after Copy it is not green and not folded until a fetch and enrol line newer than the mint arrive', async () => {
    vi.setSystemTime(Date.parse(MINT) + 30_000)
    reEnrol()
    render(StepPaste)
    await tick()
    expect(norm(document.body.textContent)).not.toContain('arrived after')
    expect(document.querySelector('[role="timer"].landed')).toBeNull()
    expect(screen.getByLabelText('The block to paste')).toBeTruthy()
    expect(wizardRun.arrivedAll).toBe(false)
  })

  it('a fetch newer than the mint starts the bar running, still not landed', async () => {
    vi.setSystemTime(Date.parse(MINT) + 30_000)
    reEnrol()
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:10:20Z' }],
      devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 0, decodedActions: 0, acceptedIp: '' }],
    })
    render(StepPaste)
    await tick()
    expect(timerEl()?.classList.contains('run')).toBe(true)
    expect(clockText()).toBe('0:10')
    expect(screen.queryByLabelText('The block to paste')).toBeNull()
  })

  it('the enrol line newer than the mint lands it', async () => {
    vi.setSystemTime(Date.parse(MINT) + 60_000)
    reEnrol()
    wizardState.devices = [device({ acceptedIp: '192.0.2.1', enrolledAt: '2026-09-27T14:10:50Z' })]
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:10:20Z', syslogFirstSeenAt: '2026-09-27T14:10:50Z' }],
      devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 0, decodedActions: 0, acceptedIp: '' }],
    })
    render(StepPaste)
    await tick()
    expect(timerEl()?.classList.contains('landed')).toBe(true)
    expect(clockText()).toBe('0:30')
  })
})

describe('review gaps', () => {
  it('a second Copy does not change copiedAt', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    clipboardSpy()
    afterCopy()
    wizardRun.copied = false
    wizardRun.copiedAt = ''
    wizardRun.stage = 'paste'
    render(StepPaste)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: /^copy/i }))
    await tick()
    const first = wizardRun.copiedAt
    expect(first).not.toBe('')
    await advance(5_000)
    await fireEvent.click(screen.getByRole('button', { name: /^copy/i }))
    await tick()
    expect(wizardRun.copiedAt).toBe(first)
  })

  it('Reroll is hidden after Copy', async () => {
    vi.setSystemTime(Date.parse(CERT) - 8_000)
    afterCopy()
    render(StepPaste)
    await tick()
    expect(screen.queryByRole('button', { name: 'Reroll' })).toBeNull()
  })
})
