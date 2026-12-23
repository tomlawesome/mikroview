// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import { tick } from 'svelte'

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load somewhere down the import chain.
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

// Only the network boundary is faked: the block the server rendered, the
// devices/status it is read against, and the two acts this step can take
// (Reroll, "enrol at <other> instead") both go through mintEnrolment, the
// same call Mint uses.
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchEvents: vi.fn(),
  mintEnrolment: vi.fn(),
  createToken: vi.fn(),
}))

import {
  createToken,
  fetchDevices,
  fetchEvents,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchSetupCommands,
  fetchSetupStatus,
  mintEnrolment,
} from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import type { Device, SetupCommandsRequest, SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepPaste from './StepPaste.svelte'
import Wizard from './Wizard.svelte'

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
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    acceptedIp: '192.0.2.1',
    enrolledAt: '2026-09-27T14:03:04Z',
    ...over,
  }
}

const ENROL_LINE = '/log info "mikroview-enrol demo0000demo0000demo"'

function commands(steps: Partial<SetupCommandsResponse['steps']> = {}): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '/tool fetch url="https://mikroview.lan/ca.crt" dst-path=mikroview-ca.crt', note: '', blocked: [] },
      syslog: {
        commands: `:if ([:len [/system logging action find name=mikroview]] = 0) do={ /system logging action add name=mikroview }\n${ENROL_LINE}`,
        note: '',
        blocked: [],
      },
      ruleTagging: { commands: '', note: '', blocked: [] },
      push: { commands: '', note: '', blocked: [] },
      schedule: { commands: '/system script add name=mv-push ...\n/system scheduler add name=mv-push interval=20m ...', note: '', blocked: [] },
      backup: { commands: '/system script add name=mv-backup ...', note: '', blocked: [] },
      backupSchedule: { commands: '/system scheduler add name=mv-backup start-time=03:00:00 ...', note: '', blocked: [] },
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
      ...steps,
    },
  }
}

// The run as it stands when Copy on the paste step lands here: named,
// addressed, a token minted, both push and backup answered.
function landOnPaste(over: { push?: boolean; backup?: boolean } = {}) {
  wizardState.ledgerDevice = 'rb5009'
  wizardState.devices = [device()]
  wizardState.status = status()
  wizardState.enrolment = { token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' }
  wizardState.enrolmentMintedAt = '2026-09-27T14:00:00Z'
  // Set already, so the step's own ingest-token effect (needed only for
  // push/backup) has nothing to do -- its own test below leaves this
  // unset on purpose.
  wizardState.token = 'ingest0000ingest0000'
  wizardState.tokenDevice = 'rb5009'
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = over.push ?? true
  wizardRun.backup = over.backup ?? true
  wizardRun.stage = 'paste'
}

function block(): string {
  return screen.getByLabelText('The block to paste').textContent ?? ''
}

function copyButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement
}

// norm collapses the whitespace a multi-line template literally puts
// into textContent (the browser only collapses it visually) so an
// assertion can compare against one wrapped sentence.
function norm(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

describe('StepPaste: the block and Copy', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands())
    vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste()
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('numbers and titles every section, in order, with the enrol line ending the logs part -- and never calls it a script', async () => {
    render(StepPaste)
    await tick()
    expect(norm(screen.getByText(/^4 parts — /).textContent)).toBe(
      '4 parts — trust the certificate, send logs, push router state, back up the router. MikroView takes nothing from a router until its enrol line has arrived, so the router starts its first push and backup in the background and keeps trying them by itself.',
    )
    const text = block()
    const lines = text.split('\n')
    expect(lines[1]).toBe('# 1 · Trust the certificate')
    expect(lines.find((l) => l.startsWith('# 2 ·'))).toBe('# 2 · Send logs')
    expect(lines.find((l) => l.startsWith('# 3 ·'))).toBe('# 3 · Push router state')
    expect(lines.find((l) => l.startsWith('# 4 ·'))).toBe('# 4 · Back up the router')
    // #1589: the whole block is wrapped, so { and } are the outer lines;
    // the enrol line stays last of the logging section.
    expect(lines[0]).toBe('{')
    expect(lines.at(-1)).toBe('}')
    // Present, and the very last line of the "# 2" section: the line just
    // before the "# 3" heading (a missing line is -1, which must not pass).
    const enrolAt = lines.indexOf(ENROL_LINE)
    const step3At = lines.findIndex((l) => l.startsWith('# 3 ·'))
    expect(enrolAt).toBeGreaterThan(lines.findIndex((l) => l.startsWith('# 2 ·')))
    expect(step3At).toBeGreaterThan(-1)
    expect(enrolAt).toBe(step3At - 1)
    // "not a script" is the ratified wording (#1368) -- nowhere in the
    // step's own prose (outside the pasted RouterOS commands themselves,
    // which legitimately use RouterOS's own "/system script" feature)
    // calls the block a script.
    const prose = Array.from(document.querySelectorAll('h3, p, .obs, .copyrow, .warnbox, .cautionbox'))
      .map((el) => el.textContent ?? '')
      .join(' ')
    expect(prose).toContain('not a script')
    expect(prose.replace('not a script', '')).not.toMatch(/script/i)
  })

  it('drops a section with nothing said yes to', async () => {
    landOnPaste({ push: false, backup: false })
    render(StepPaste)
    await tick()
    expect(norm(screen.getByText(/^2 parts — /).textContent)).toMatch(
      /^2 parts — trust the certificate, send logs\. MikroView takes nothing from a router until its enrol line has arrived\.$/,
    )
    expect(block()).not.toContain('Push router state')
    expect(block()).not.toContain('Back up the router')
  })

  it('Copy puts the whole block on the clipboard and starts the router’s turn', async () => {
    let written = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => ((written = t), Promise.resolve()) },
    })
    render(StepPaste)
    await tick()
    expect(wizardRun.copied).toBe(false)
    await fireEvent.click(copyButton())
    await tick()
    expect(wizardRun.copied).toBe(true)
    expect(wizardRun.stage).toBe('watch')
    expect(written).toContain(ENROL_LINE)
    expect(written.split('\n')[0]).toBe('{')
    expect(written.split('\n')[1]).toBe('# 1 · Trust the certificate')
  })

  // A2-F1: the drop box is closed, so the server blanks the backup part
  // and lists why. The wizard must say so and must not wait for it.
  const BACKUP_BLOCKED = { commands: '', note: '', blocked: ['backups-off'] }
  function leftOutCommands() {
    return commands({ backup: BACKUP_BLOCKED, backupSchedule: BACKUP_BLOCKED })
  }

  it('says why the backup part is left out when the drop box is closed', async () => {
    wizardState.commands = leftOutCommands()
    landOnPaste()
    render(StepPaste)
    await tick()
    expect(norm(screen.getByText(/^3 parts — /).textContent)).toMatch(
      /^3 parts — trust the certificate, send logs, push router state\. MikroView takes nothing from a router until its enrol line has arrived, so the router starts its first push in the background and keeps trying it by itself\.$/,
    )
    expect(block()).not.toContain('Back up the router')
    expect(norm(document.querySelector('.cautionbox')?.textContent)).toBe(
      'The backup part is left out — the drop box is closed, so a backup would have nowhere to arrive. Open the drop box from step 1, The router, and the part appears here; or paste without it and set up backups later from Settings → router backups.',
    )
  })

  it('says nothing about a left-out backup part when the part is present', async () => {
    render(StepPaste)
    await tick()
    expect(document.querySelector('.cautionbox')).toBeNull()
  })

  it('Copy with the backup part left out stops waiting for a backup; with it present, still waits', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.resolve() },
    })
    wizardState.commands = leftOutCommands()
    landOnPaste()
    const first = render(StepPaste)
    await tick()
    await fireEvent.click(copyButton())
    await tick()
    expect(wizardRun.backupLeftOut).toBe(true)
    expect(wizardRun.answers.backupLeftOut).toBe(true)
    const b = wizardRun.trackStations.find((x) => x.id === 'backup')
    expect(b?.state).toBe('skip')
    expect(b?.st).toBe('left out · the drop box was closed')
    first.unmount()

    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste()
    render(StepPaste)
    await tick()
    await fireEvent.click(copyButton())
    await tick()
    expect(wizardRun.backupLeftOut).toBe(false)
    expect(wizardRun.trackStations.find((x) => x.id === 'backup')?.state).not.toBe('skip')
  })

  it('Next is disabled until Copy, in the shell', async () => {
    render(Wizard)
    await tick()
    landOnPaste()
    await tick()
    const next = screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement
    expect(next.disabled).toBe(true)
    expect(screen.getByText('Next checks what has arrived')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await tick()
    // Now on the router's turn: Next stays disabled until everything
    // chosen has arrived (wizardRun.test.ts covers the gating itself).
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true)
  })

  it('Reroll asks for the password again and mints again for the same address', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'reroll00000reroll0000', expiresAt: '2026-09-27T14:32:00Z' })
    render(StepPaste)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Reroll' }))
    await tick()
    const pass = screen.getByLabelText('Your password, to reroll the token') as HTMLInputElement
    await fireEvent.input(pass, { target: { value: 'correct horse' } })
    await fireEvent.keyDown(pass, { key: 'Enter' })
    await waitFor(() => expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.1'))
    // Reroll never advances the stage -- it is only offered before Copy.
    expect(wizardRun.stage).toBe('paste')
    expect(wizardState.enrolment?.token).toBe('reroll00000reroll0000')
  })
})

describe('StepPaste: the router’s turn -- the track', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands())
    vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste({ backup: false })
    wizardRun.copied = true
    wizardRun.copiedAt = '2026-09-27T14:00:05Z'
    wizardRun.stage = 'watch'
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  function stations(): HTMLDivElement[] {
    return Array.from(document.querySelectorAll<HTMLDivElement>('.track .stn'))
  }

  it('lights each station from the receipts that arrived, and struck the one set aside', async () => {
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
      devices: [{ device: 'rb5009', configured: true, sourceIp: '192.0.2.1', events: 12, decodedActions: 0, acceptedIp: '' }],
    })
    render(StepPaste)
    await tick()
    const rows = stations()
    // copy, cert, enrol, push, backup -- push was answered yes but has
    // not arrived, backup was answered no and is set aside.
    expect(rows).toHaveLength(5)
    expect(rows.map((r) => r.classList.contains('done'))).toEqual([true, true, true, false, false])
    expect(rows[4].classList.contains('skip')).toBe(true)
    expect(rows[4].querySelector('.lab')?.textContent).toBe('backup')
    expect(rows[3].classList.contains('wait')).toBe(true)
    // The latest arrival's own headline, in its ink via the shared .obs
    // classes -- the certificate is the most recent (real) arrival here.
    expect(document.querySelector('.obs.arrived')?.textContent).toMatch(/^Enrol line from 192\.0\.2\.1/)
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('The router’s turn.')
  })

  it('reads "<name> is sending" once everything chosen has arrived', async () => {
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-09-27T14:02:58Z', syslogFirstSeenAt: '2026-09-27T14:03:04Z' }],
      devices: [
        {
          device: 'rb5009',
          configured: true,
          sourceIp: '192.0.2.1',
          events: 12,
          decodedActions: 0,
          acceptedIp: '',
          pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' },
        },
      ],
    })
    wizardRun.push = true
    render(StepPaste)
    await waitFor(() => expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('rb5009 is sending.'))
    expect(document.querySelector('.obs.arrived')?.textContent).toMatch(/^First push from rb5009/)
  })

  it('shows the ahead-of-review caution box and names the reviewed version', async () => {
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: 'x', syslogFirstSeenAt: 'y' }],
      devices: [
        {
          device: 'rb5009',
          configured: true,
          sourceIp: '192.0.2.1',
          events: 12,
          decodedActions: 0,
          acceptedIp: '',
          pushedKinds: { 'filter-rule': '2026-09-27T14:03:31Z' },
        },
      ],
    })
    wizardState.devices = [device({ routerosVersion: '7.25.1', routerosStanding: 'ahead-of-review' })]
    wizardRun.push = true
    render(StepPaste)
    await waitFor(() => expect(document.querySelector('.cautionbox')).not.toBeNull())
    expect(norm(document.querySelector('.cautionbox')?.textContent)).toBe(
      'RouterOS 7.25.1 is newer than these commands were reviewed on (7.24.1). They ran and the push arrived. If anything reads wrong, this is the first suspect.',
    )
  })
})

describe('StepPaste: the refused-sender recovery', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    // refreshRefused polls this while the wizard is open (Wizard.svelte),
    // so the refusal has to come from here -- setting wizardState.refused
    // directly would just be overwritten by the next poll tick.
    vi.mocked(fetchRefusedSenders).mockResolvedValue([
      { ip: '192.0.2.99', firstSeen: '2026-09-27T14:01:00Z', lastSeen: '2026-09-27T14:01:30Z', lines: 3 },
    ])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands())
    vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste({ push: false, backup: false })
    wizardRun.copied = true
    wizardRun.stage = 'watch'
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('shows the warning box with the fix and the enrol line as one block, and a chip in the bar', async () => {
    render(Wizard)
    await tick()
    await waitFor(() => expect(document.querySelector('.warnbox')).not.toBeNull())
    expect(document.querySelector('.warnbox')?.textContent).toContain(
      'Lines from 192.0.2.99 arrived without the enrol line and were refused.',
    )
    const fix = document.querySelector('.warnbox pre')?.textContent ?? ''
    expect(fix.split('\n')).toEqual([
      ':if ([:len [/system logging action find name=mikroview]] = 0) do={ /system logging action add name=mikroview }',
      ENROL_LINE,
    ])
    expect(screen.getByRole('button', { name: 'enrol at 192.0.2.99 instead' })).toBeTruthy()
    expect(document.querySelector('.bar .chips .att.alarm')?.textContent).toBe('refused · 192.0.2.99')
  })

  it('"enrol at <other> instead" mints again for that address, and the box clears', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'other000000other00000', expiresAt: '2026-09-27T14:35:00Z' })
    render(Wizard)
    await tick()
    await fireEvent.click(await screen.findByRole('button', { name: 'enrol at 192.0.2.99 instead' }))
    await tick()
    const pass = screen.getByLabelText('Your password, to enrol at 192.0.2.99 instead') as HTMLInputElement
    await fireEvent.input(pass, { target: { value: 'correct horse' } })
    await fireEvent.keyDown(pass, { key: 'Enter' })
    await waitFor(() => expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.99'))
    // Never an accept by itself: only the mint happened, and the walk's
    // own "since" moved to now, so the old refusal drops out on its own.
    await waitFor(() => expect(document.querySelector('.warnbox')).toBeNull())
  })
})

// A2-F2 (#1365): the certificate does not cover the address the block tells
// the router to use. The router refuses the CA fetch and nothing arrives.
describe('StepPaste: the certificate does not cover the address (#1365)', () => {
  const WARN =
    'MikroView\'s certificate does not cover 192.0.2.15, so the router will refuse it ("name verification failed"). Paste the block below into config.yaml\'s tls: section, replacing its tls.hosts line, and restart mikroview, then come back — the router needs no change, the same CA signs the new certificate.'
  const PASTE = 'hosts: ["localhost", "127.0.0.1", "192.0.2.15"]'

  function uncovered() {
    return status({
      instance: {
        ...status().instance,
        hosts: [],
        effectiveHosts: ['localhost', '127.0.0.1'],
        certificateCoversAddress: false,
        addressHost: '192.0.2.15',
      },
    })
  }
  function covered() {
    return status({
      instance: {
        ...status().instance,
        hosts: ['192.0.2.15'],
        effectiveHosts: ['192.0.2.15'],
        certificateCoversAddress: true,
        addressHost: '192.0.2.15',
      },
    })
  }

  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockResolvedValue(commands())
    vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
    landOnPaste()
    wizardState.address = '192.0.2.15:8080'
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it('shows the tls.hosts line to paste above the block', async () => {
    wizardState.status = uncovered()
    render(StepPaste)
    await tick()
    const warn = document.querySelector('.warnbox')
    expect(warn).not.toBeNull()
    expect(norm(warn?.textContent)).toContain(WARN)
    expect(document.querySelector('.warnbox pre')?.textContent).toBe(PASTE)
    const blockPre = screen.getByLabelText('The block to paste')
    expect(blockPre).toBeTruthy()
    expect(warn!.compareDocumentPosition(blockPre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
  })

  it('keeps the warning through the router\'s turn', async () => {
    wizardState.status = uncovered()
    // landOnPaste's fixture router is already enrolled; nothing at all has
    // arrived on this walk, which is the case the warning matters for.
    wizardState.devices = []
    wizardRun.markCopied()
    render(StepPaste)
    await tick()
    expect(screen.getByText('Copied. Waiting for the router — the certificate fetch comes first.')).toBeTruthy()
    const warn = document.querySelector('.warnbox')
    expect(warn).not.toBeNull()
    expect(norm(warn?.textContent)).toContain('MikroView\'s certificate does not cover 192.0.2.15')
    expect(document.querySelector('.warnbox pre')?.textContent).toBe(PASTE)
    expect(screen.queryByText(/arrived without the enrol line/)).toBeNull()
  })

  it('says nothing when the certificate covers the address', async () => {
    wizardState.status = covered()
    render(StepPaste)
    await tick()
    expect(document.querySelector('.warnbox')).toBeNull()
    expect(screen.queryByText(/does not cover/)).toBeNull()
    expect(screen.getByText('Nothing has arrived yet. Copy, paste, and this line will say what the router did.')).toBeTruthy()
    wizardRun.markCopied()
    await tick()
    expect(document.querySelector('.warnbox')).toBeNull()
  })

  it('the warning goes once the server reports coverage', async () => {
    wizardState.status = uncovered()
    render(StepPaste)
    await tick()
    expect(document.querySelector('.warnbox')).not.toBeNull()
    expect(document.querySelector('.warnbox pre')?.textContent).toBe(PASTE)
    wizardState.status = covered()
    await tick()
    expect(document.querySelector('.warnbox')).toBeNull()
  })
})

// A2-R3: the block must keep its push and backup parts when the enrol token
// is replaced. The server blanks those parts when the request has no ingest
// token, so the mock does the same.
describe('StepPaste: a new enrol token keeps the push and backup parts (A2-R3)', () => {
  function serverAnswer(req: SetupCommandsRequest): SetupCommandsResponse {
    const blank = { commands: '', note: '', blocked: ['no-token'] }
    const part = (text: string) => (req.token ? { commands: text, note: '', blocked: [] } : blank)
    return commands({
      syslog: { commands: `/log info "mikroview-enrol ${req.enrolToken ?? ''}"`, note: '', blocked: [] },
      schedule: part('/system script add name=mv-push ...'),
      backup: part('/system script add name=mv-backup ...'),
      backupSchedule: part('/system scheduler add name=mv-backup ...'),
    })
  }

  function requests(): SetupCommandsRequest[] {
    return vi.mocked(fetchSetupCommands).mock.calls.map((c) => c[0])
  }

  // The last block request made for one enrol token.
  function lastFor(enrolToken: string): SetupCommandsRequest | undefined {
    return requests().filter((r) => r.enrolToken === enrolToken).at(-1)
  }

  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: 'open',
    } as never)
    vi.mocked(fetchSetupCommands).mockImplementation(async (req) => serverAnswer(req))
    vi.mocked(fetchEvents).mockResolvedValue({ events: [], hasMore: false, cursorEvicted: false, windowStart: '', serverTime: '' })
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = serverAnswer({ address: '192.0.2.1', token: 'ingest0000ingest0000', enrolToken: 'demo0000demo0000demo' })
    landOnPaste()
    wizardState.open = true
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  async function reroll(pw = 'correct horse') {
    await fireEvent.click(screen.getByRole('button', { name: 'Reroll' }))
    await tick()
    const pass = screen.getByLabelText('Your password, to reroll the token') as HTMLInputElement
    await fireEvent.input(pass, { target: { value: pw } })
    await fireEvent.keyDown(pass, { key: 'Enter' })
  }

  it('Reroll sends the standing ingest token with the new enrol token, makes no second one, and the block keeps its parts', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'reroll00000reroll0000', expiresAt: '2026-09-27T14:32:00Z' })
    render(StepPaste)
    await tick()
    await reroll()
    await waitFor(() => expect(block()).toContain('mikroview-enrol reroll00000reroll0000'))
    expect(lastFor('reroll00000reroll0000')).toMatchObject({ device: 'rb5009', token: 'ingest0000ingest0000' })
    expect(createToken).not.toHaveBeenCalled()
    expect(block()).toContain('mv-push')
    expect(block()).toContain('mv-backup')
    expect(wizardRun.stage).toBe('paste')
  })

  it('a wrong password on Reroll reads as it did and leaves the block as it was', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue('password: not accepted')
    render(StepPaste)
    await tick()
    await reroll('wrong')
    await waitFor(() => expect(screen.getByText('password: not accepted')).toBeTruthy())
    expect(wizardRun.stage).toBe('paste')
    expect(block()).toContain('mikroview-enrol demo0000demo0000demo')
  })

  describe.each([
    ['the server refuses it', async () => 'render refused' as never, 'render refused'],
    ['the call throws', async () => { throw new Error('connection lost') }, 'connection lost'],
  ])('when the new block cannot be built on Reroll: %s', (_label, failing, reason) => {
    it('goes back to Mint with the reason, since the block on screen holds a cancelled token', async () => {
      vi.mocked(mintEnrolment).mockResolvedValue({ token: 'reroll00000reroll0000', expiresAt: '2026-09-27T14:32:00Z' })
      vi.mocked(fetchSetupCommands).mockImplementation(failing as never)
      render(StepPaste)
      await tick()
      await reroll()
      await waitFor(() => expect(wizardRun.stage).toBe('ask'))
      expect(wizardRun.q).toBe(4)
      expect(wizardState.enrolmentError).toContain(`Could not build the block to paste: ${reason}`)
      expect(wizardState.enrolment).toBeNull()
      expect(wizardState.enrolmentMintedAt).toBe('')
    })
  })

  it('goes back to Mint with the reason when the ingest token cannot be created on Reroll', async () => {
    wizardState.token = ''
    wizardState.tokenDevice = ''
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'reroll00000reroll0000', expiresAt: '2026-09-27T14:32:00Z' })
    vi.mocked(createToken).mockResolvedValue('token limit reached')
    render(StepPaste)
    await tick()
    await reroll()
    await waitFor(() => expect(wizardRun.stage).toBe('ask'))
    expect(wizardRun.q).toBe(4)
    expect(wizardState.enrolmentError).toContain('Could not create the ingest token: token limit reached')
    expect(wizardState.enrolment).toBeNull()
  })

  describe('"enrol at <other> instead"', () => {
    beforeEach(() => {
      vi.mocked(fetchRefusedSenders).mockResolvedValue([
        { ip: '192.0.2.99', firstSeen: '2026-09-27T14:01:00Z', lastSeen: '2026-09-27T14:01:30Z', lines: 3 },
      ])
      landOnPaste()
      wizardRun.copied = true
      wizardRun.stage = 'watch'
    })

    async function enrolAt() {
      render(Wizard)
      await tick()
      await fireEvent.click(await screen.findByRole('button', { name: 'enrol at 192.0.2.99 instead' }))
      await tick()
      const pass = screen.getByLabelText('Your password, to enrol at 192.0.2.99 instead') as HTMLInputElement
      await fireEvent.input(pass, { target: { value: 'correct horse' } })
      await fireEvent.keyDown(pass, { key: 'Enter' })
    }

    it('sends the standing ingest token with the new enrol token, and stays on the router’s turn with the parts intact', async () => {
      vi.mocked(mintEnrolment).mockResolvedValue({ token: 'other000000other00000', expiresAt: '2026-09-27T14:35:00Z' })
      await enrolAt()
      await waitFor(() => expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.99'))
      await waitFor(() => expect(lastFor('other000000other00000')).toBeDefined())
      expect(lastFor('other000000other00000')).toMatchObject({ device: 'rb5009', token: 'ingest0000ingest0000' })
      expect(createToken).not.toHaveBeenCalled()
      await waitFor(() => expect(wizardState.commands?.steps.schedule.commands).toContain('mv-push'))
      expect(wizardState.commands?.steps.backup.commands).toContain('mv-backup')
      expect(wizardRun.stage).toBe('watch')
    })

    it('keeps the form open with the reason, the refused-sender box, and the earlier mint time when the block cannot be built', async () => {
      vi.mocked(mintEnrolment).mockResolvedValue({ token: 'other000000other00000', expiresAt: '2026-09-27T14:35:00Z' })
      vi.mocked(fetchSetupCommands).mockImplementation(async (req) =>
        req.enrolToken === 'other000000other00000' ? ('render refused' as never) : serverAnswer(req),
      )
      await enrolAt()
      await waitFor(() => expect(screen.getByText('Could not build the block to paste: render refused')).toBeTruthy())
      expect(screen.getByLabelText('Your password, to enrol at 192.0.2.99 instead')).toBeTruthy()
      expect(document.querySelector('.warnbox')).not.toBeNull()
      expect(wizardState.enrolmentMintedAt).toBe('2026-09-27T14:00:00Z')
      expect(wizardRun.stage).toBe('watch')
      // The block on screen holds a cancelled token: no life is claimed for it.
      expect(wizardState.enrolment).toBeNull()
      expect(document.querySelector('.token-life')?.textContent).not.toContain('good until')
    })
  })
})
