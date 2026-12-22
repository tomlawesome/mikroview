// SPDX-License-Identifier: AGPL-3.0-only
//
// #1606 (F2, the long wait): the "What to check" box after the usual wait
// no longer says nothing needs doing and the token is good once the token
// has expired; it says so, says a late enrol line is refused, and offers
// Reroll. Reached the way StepPaste.bar1585.svelte.test.ts reaches it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/svelte'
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

vi.mock('../../lib/clipboard', () => ({ copyToClipboard: vi.fn() }))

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

import { fetchEvents, fetchSetupCommands, mintEnrolment } from '../../lib/api'
import { copyToClipboard } from '../../lib/clipboard'
import { formatHM } from '../../lib/format'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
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

const longwait = () => document.querySelector<HTMLElement>('.longwait')
const tokenLine = () => norm(document.querySelector('.token-life')?.textContent)
const rerollIn = (el: HTMLElement | null) => [...(el?.querySelectorAll('button') ?? [])].find((b) => norm(b.textContent) === 'Reroll')

// Past the usual wait (3 minutes from the certificate) and the token's
// expiry is 14:17:00.
async function overAt(iso: string, arrived: { cert?: boolean; enrol?: boolean } = { cert: true }) {
  vi.setSystemTime(Date.parse(iso))
  afterCopy(arrived)
  render(StepPaste)
  await tick()
}

describe('#1606: the long-wait box once the token has expired', () => {
  it('says the token has expired and a late enrol line is refused, and offers Reroll', async () => {
    await overAt('2026-09-27T14:20:00Z')
    const box = norm(longwait()?.textContent)
    expect(box).toMatch(/expired/i)
    expect(box).toMatch(/refused/i)
    expect(box).not.toMatch(/nothing needs doing/i)
    expect(box).not.toMatch(/good until/i)
    expect(rerollIn(longwait())).toBeTruthy()
  })

  it('Reroll goes back to the paste step with the password field open', async () => {
    await overAt('2026-09-27T14:20:00Z')
    await fireEvent.click(rerollIn(longwait())!)
    await tick()
    expect(longwait()).toBeNull()
    expect(screen.getByLabelText('Your password, to reroll the token')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
  })

  it('changes by itself when the time passes', async () => {
    await overAt('2026-09-27T14:10:00Z')
    expect(norm(longwait()?.textContent)).not.toMatch(/expired/i)
    await advance(7 * 60_000 + 2_000)
    expect(norm(longwait()?.textContent)).toMatch(/expired/i)
    expect(rerollIn(longwait())).toBeTruthy()
  })

  it('reads as today while the token is good, with no Reroll button', async () => {
    await overAt('2026-09-27T14:10:00Z')
    const box = norm(longwait()?.textContent)
    expect(box).toContain('nothing needs doing over')
    expect(box).toMatch(/the token is good until \d\d:\d\d/)
    expect(rerollIn(longwait())).toBeUndefined()
  })

  it('says nothing about an expired token once the enrol line has arrived, whatever the time', async () => {
    await overAt('2026-09-27T14:20:00Z', { cert: true, enrol: true })
    expect(norm(document.body.textContent)).not.toMatch(/expired/i)
  })

  it('no token line ends in a dot with nothing after it', async () => {
    // No certificate yet: the block is unfolded, and with it the token line.
    await overAt('2026-09-27T14:20:00Z', {})
    expect(tokenLine()).not.toBe('')
    expect(tokenLine()).not.toMatch(/·$/)
    cleanup()
    await overAt('2026-09-27T14:10:00Z', {})
    expect(tokenLine()).not.toMatch(/·$/)
  })
})

describe('#1606: the Reroll round trip from the long-wait box', () => {
  const OLD_TOKEN = 'demo0000demo0000demo'
  const NEW_TOKEN = 'fresh1111fresh1111fre'
  const NEW_LINE = `/log info "mikroview-enrol ${NEW_TOKEN}"`
  const NEW_EXPIRY = '2026-09-27T14:35:00Z'
  const pw = () => screen.queryByLabelText('Your password, to reroll the token') as HTMLInputElement | null
  const body = () => norm(document.body.textContent)

  async function settleAll() {
    await advance(0)
    await advance(0)
  }

  async function rerollWith(password: string) {
    await overAt('2026-09-27T14:20:00Z')
    await fireEvent.click(rerollIn(longwait())!)
    await tick()
    const field = pw()!
    await fireEvent.input(field, { target: { value: password } })
    await fireEvent.keyDown(field, { key: 'Enter' })
    await settleAll()
  }

  beforeEach(() => {
    const fresh = commands()
    fresh.steps.syslog.commands = NEW_LINE
    vi.mocked(mintEnrolment).mockResolvedValue({ token: NEW_TOKEN, expiresAt: NEW_EXPIRY })
    vi.mocked(fetchSetupCommands).mockResolvedValue(fresh)
    vi.mocked(copyToClipboard).mockResolvedValue(true)
  })

  it('shows the new block and the new expiry, and the old token nowhere', async () => {
    await rerollWith('right password')
    expect(mintEnrolment).toHaveBeenCalledTimes(1)
    expect(document.querySelector('pre.script')?.textContent).toContain(NEW_LINE)
    expect(tokenLine()).toContain(`Token good until ${formatHM(NEW_EXPIRY, '')} (15 minutes)`)
    // The whole page's markup, so a token left in an attribute counts too.
    const markup = new XMLSerializer().serializeToString(document.body)
    expect(markup).toContain('Token good until')
    expect(markup).not.toContain(OLD_TOKEN)
    expect(body()).not.toMatch(/expired/i)
  })

  it('Copy puts the new block on the clipboard and the wait starts again from there', async () => {
    await rerollWith('right password')
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await settleAll()
    expect(vi.mocked(copyToClipboard).mock.calls.at(-1)![0]).toContain(NEW_LINE)
    expect(longwait()).toBeNull()
    await advance(170_000)
    expect(longwait()).toBeNull()
    await advance(20_000)
    expect(longwait()).not.toBeNull()
  })

  it('a wrong password keeps the user on the paste step with the error showing', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue('incorrect password')
    await rerollWith('wrong')
    expect(pw()).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(body()).toContain('incorrect password')
    expect(longwait()).toBeNull()
  })
})
