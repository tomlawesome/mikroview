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

// Only the network boundary is faked: the step's own markup, the run
// and wizardState are real, so what is checked is the calls the modal
// used to make -- POST /api/devices for the record, then POST
// /api/devices/{id}/enrolment with the password and the address, and
// (#1383) POST /api/tokens for the ingest token push/backup need,
// minted inside this same act.
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchSetupCommands: vi.fn(),
  createDevice: vi.fn(),
  createToken: vi.fn(),
  mintEnrolment: vi.fn(),
}))

import { createDevice, createToken, fetchDevices, fetchSetupCommands, fetchSetupStatus, mintEnrolment } from '../../lib/api'
import { wizardState } from '../../lib/wizard.svelte'
import { wizardRun } from '../../lib/wizardRun.svelte'
import { rowState } from '../../lib/wizardRun'
import type { Device, SetupCommandsRequest, SetupCommandsResponse, SetupStatus } from '../../lib/types'
import StepMint from './StepMint.svelte'

function status(): SetupStatus {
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
  }
}

function device(over: Partial<Device> = {}): Device {
  return {
    id: 'rb5009',
    name: 'rb5009',
    sourceIp: '',
    configured: true,
    firstSeen: '0001-01-01T00:00:00Z',
    lastSeen: '0001-01-01T00:00:00Z',
    eventCount: 0,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'never_seen',
    ...over,
  }
}

// The router step's four answers, as the run holds them on arrival here.
function answered() {
  wizardRun.name = 'rb5009'
  wizardRun.addr = '192.0.2.1'
  wizardRun.push = true
  wizardRun.backup = false
  wizardRun.q = 4
}

function password(): HTMLInputElement {
  return screen.getByLabelText('Your password') as HTMLInputElement
}

describe('StepMint: your password, to mint the token', () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([device()])
    vi.mocked(fetchSetupCommands).mockResolvedValue(null as never)
    vi.mocked(createDevice).mockResolvedValue(device())
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' })
    vi.mocked(createToken).mockResolvedValue({
      id: 't1',
      name: 'setup-rb5009',
      kind: 'ingest',
      device: 'rb5009',
      createdAt: '2026-09-27T14:00:00Z',
      value: 'ingest0000ingest0000',
    })
    wizardState.reset()
    wizardRun.reset()
    wizardState.status = status()
    wizardState.open = true
    answered()
  })

  afterEach(() => {
    wizardState.reset()
    wizardRun.reset()
    vi.clearAllMocks()
  })

  it("names the router and its address in the lead, and gives the password field focus", async () => {
    render(StepMint)
    await tick()
    expect(screen.getByText('Your password, to mint rb5009’s token.')).toBeTruthy()
    expect(screen.getByText(/Minting opens the log port for 192\.0\.2\.1, for 15 minutes/)).toBeTruthy()
    expect(screen.getByText(/The token goes at the end of the logs part\./)).toBeTruthy()
    expect(password().type).toBe('password')
    expect(document.activeElement).toBe(password())
    // Nothing of the token is drawn here: it goes at the end of the
    // block, on the paste step.
    expect(document.querySelector('pre')).toBeNull()
  })

  it('Enter mints: the record is made, the password is spent on the one call, and the run moves to the paste step', async () => {
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    expect(wizardRun.pass).toBe('correct horse')
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(createDevice).toHaveBeenCalledWith('rb5009')
    expect(wizardState.ledgerDevice).toBe('rb5009')
    expect(mintEnrolment).toHaveBeenCalledTimes(1)
    expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.1')
    // Spent: neither copy of the password outlives the call.
    expect(wizardRun.pass).toBe('')
    expect(wizardState.enrolPassword).toBe('')
    expect(wizardState.enrolment?.token).toBe('demo0000demo0000demo')
    expect(wizardState.enrolmentError).toBeNull()
    // The rail's receipt for this step, in decision blue until the
    // certificate lands.
    const row = rowState(wizardRun.answers, wizardRun.evidence, 'pass')
    expect(row.cls).toBe('chosen')
    expect(row.ink).toBe('token')
    expect(row.receipt).toMatch(/^token good until \d\d:\d\d$/)
  })

  it('does not make a second record for a router the walk already has (Re-enrol…)', async () => {
    wizardState.ledgerDevice = 'rb5009'
    wizardState.devices = [device()]
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(createDevice).not.toHaveBeenCalled()
    expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.1')
  })

  it('reads a refusal back under the field and asks again', async () => {
    vi.mocked(mintEnrolment).mockResolvedValue('password: not accepted')
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'wrong' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(screen.getByText('password: not accepted')).toBeTruthy())
    expect(document.querySelector('.form .problem')?.getAttribute('aria-live')).toBe('polite')
    expect(wizardRun.stage).toBe('ask')
    expect(wizardRun.pass).toBe('')
    expect(wizardState.enrolment).toBeNull()
    expect(rowState(wizardRun.answers, wizardRun.evidence, 'pass').receipt).toBe('your password, once')

    // The record was made on the first try; a second Enter mints again
    // without making another.
    vi.mocked(mintEnrolment).mockResolvedValue({ token: 'demo0000demo0000demo', expiresAt: '2026-09-27T14:17:00Z' })
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(createDevice).toHaveBeenCalledTimes(1)
    expect(mintEnrolment).toHaveBeenCalledTimes(2)
  })

  it("reads a refused record where the mint's refusal would, and mints nothing", async () => {
    vi.mocked(createDevice).mockResolvedValue('a router named rb5009 already exists')
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(screen.getByText('a router named rb5009 already exists')).toBeTruthy())
    expect(mintEnrolment).not.toHaveBeenCalled()
    expect(wizardRun.pass).toBe('')
    expect(wizardRun.stage).toBe('ask')
  })

  it('does nothing on Enter with no password typed', async () => {
    render(StepMint)
    await tick()
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await tick()
    expect(createDevice).not.toHaveBeenCalled()
    expect(mintEnrolment).not.toHaveBeenCalled()
  })

  // #1383: the paste block's push and backup sections need a second,
  // persistent ingest token -- distinct from the enrolment marker
  // above -- and it is minted inside this same password-checked act,
  // never from a form toggle on The router.
  it('also mints the ingest token when push (or backup) was answered yes', async () => {
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(createToken).toHaveBeenCalledWith('setup-rb5009', 'ingest', 'rb5009', 'correct horse')
    expect(wizardState.token).toBe('ingest0000ingest0000')
    expect(wizardState.tokenDevice).toBe('rb5009')
  })

  it('mints only the enrolment token when both push and backup are answered no', async () => {
    wizardRun.push = false
    wizardRun.backup = false
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(mintEnrolment).toHaveBeenCalledTimes(1)
    expect(createToken).not.toHaveBeenCalled()
    expect(wizardState.token).toBe('')
  })

  it('creates no token by itself when The router’s Yes/No toggle changes -- only Mint does that', async () => {
    render(StepMint)
    await tick()
    // Simulates ticking Yes on The router, without going through Mint.
    wizardRun.push = true
    wizardRun.backup = true
    await tick()
    expect(createToken).not.toHaveBeenCalled()
    expect(mintEnrolment).not.toHaveBeenCalled()
  })

  it('going Back to The router and forward again re-enters Mint, which mints the ingest token a newly-answered Yes needs', async () => {
    wizardRun.push = false
    wizardRun.backup = false
    render(StepMint)
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(createToken).not.toHaveBeenCalled()
    // Back to The router (the rail lets it, before the paste lands),
    // answer push Yes this time, and forward to Mint again.
    wizardRun.gotoStep(0)
    expect(wizardRun.stage).toBe('ask')
    wizardRun.push = true
    wizardRun.routerNext()
    expect(wizardRun.q).toBe(4)
    // StepMint's own body does not gate on wizardRun.stage/q -- that is
    // Wizard.svelte's job -- so the same rendered instance still shows
    // the password field here, exactly as it would inside the shell.
    await tick()
    await fireEvent.input(password(), { target: { value: 'correct horse' } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
    await waitFor(() => expect(wizardRun.stage).toBe('paste'))
    expect(mintEnrolment).toHaveBeenCalledTimes(2)
    expect(createToken).toHaveBeenCalledWith('setup-rb5009', 'ingest', 'rb5009', 'correct horse')
    expect(wizardState.token).toBe('ingest0000ingest0000')
  })

  // What the server answers: the push and backup parts are blank when the
  // request carries no ingest token.
  function serverAnswer(req: SetupCommandsRequest): SetupCommandsResponse {
    const blank = { commands: '', note: '', blocked: ['no-token'] }
    const part = (text: string) => (req.token ? { commands: text, note: '', blocked: [] } : blank)
    return {
      routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
      picked: null,
      routers: [],
      steps: {
        caTrust: { commands: '/tool fetch ...', note: '', blocked: [] },
        syslog: { commands: `/log info "mikroview-enrol ${req.enrolToken ?? ''}"`, note: '', blocked: [] },
        ruleTagging: { commands: '', note: '', blocked: [] },
        push: { commands: '', note: '', blocked: [] },
        schedule: part('/system script add name=mv-push ...'),
        backup: part('/system script add name=mv-backup ...'),
        backupSchedule: part('/system scheduler add name=mv-backup ...'),
        undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
      },
    }
  }

  function requests(): SetupCommandsRequest[] {
    return vi.mocked(fetchSetupCommands).mock.calls.map((c) => c[0])
  }

  // The last block request made for one enrol token.
  function lastFor(enrolToken: string): SetupCommandsRequest | undefined {
    return requests().filter((r) => r.enrolToken === enrolToken).at(-1)
  }

  async function mint(pw = 'correct horse') {
    await fireEvent.input(password(), { target: { value: pw } })
    await fireEvent.keyDown(password(), { key: 'Enter' })
  }

  describe('the ingest token and the block (A2-R3)', () => {
    beforeEach(() => {
      vi.mocked(fetchSetupCommands).mockImplementation(async (req) => serverAnswer(req))
    })

    it('asks for the block with the device, the new ingest token and the enrol token', async () => {
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createToken).toHaveBeenCalledTimes(1)
      expect(lastFor('demo0000demo0000demo')).toMatchObject({ device: 'rb5009', token: 'ingest0000ingest0000' })
    })

    it('asks for the block once, and never without the ingest token', async () => {
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(requests().map((r) => r.token)).toEqual(['ingest0000ingest0000'])
    })

    // The drop box switch on step 1 asks for the block again; asked just
    // before the ingest token exists, its answer has blank parts.
    it('a block asked for without the ingest token and answered last does not replace the one with the push and backup parts', async () => {
      let answerLate: () => void = () => {}
      vi.mocked(fetchSetupCommands).mockImplementation((req) =>
        req.token ? Promise.resolve(serverAnswer(req)) : new Promise((resolve) => (answerLate = () => resolve(serverAnswer(req)))),
      )
      wizardRun.backup = true
      wizardState.commands = serverAnswer({ address: '192.0.2.1' })
      let late: Promise<void> = Promise.resolve()
      vi.mocked(createToken).mockImplementationOnce(async () => {
        late = wizardState.dropBoxSwitched({ open: true, port: '47022' })
        return { id: 't1', name: 'setup-rb5009', kind: 'ingest', device: 'rb5009', createdAt: '2026-09-27T14:00:00Z', value: 'ingest0000ingest0000' } as never
      })
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(requests().map((r) => r.token)).toEqual([undefined, 'ingest0000ingest0000'])
      answerLate()
      await late
      expect(wizardRun.blockSections.map((s) => s.id)).toEqual(['ca', 'syslog', 'push', 'backup'])
    })

    it('an ingest token that arrives after another router’s walk was opened is not taken for that router', async () => {
      let answer: (v: never) => void = () => {}
      vi.mocked(createToken).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(createToken).toHaveBeenCalledTimes(1))
      wizardState.openReEnrol('edge-2')
      wizardRun.begin()
      answer({ id: 't1', name: 'setup-rb5009', kind: 'ingest', device: 'rb5009', createdAt: '2026-09-27T14:00:00Z', value: 'ingest0000ingest0000' } as never)
      await new Promise((resolve) => setTimeout(resolve))
      expect(wizardState.token).toBe('')
      expect(wizardState.tokenDevice).toBe('edge-2')
      expect(requests()).toEqual([])
      expect(wizardRun.stage).toBe('ask')
    })

    it('a wrong password after going Back stays on Mint, with the earlier enrolment still standing', async () => {
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      const enrolmentBefore = wizardState.enrolment
      const mintedAtBefore = wizardState.enrolmentMintedAt
      expect(enrolmentBefore).not.toBeNull()
      expect(mintedAtBefore).not.toBe('')
      vi.mocked(mintEnrolment).mockResolvedValueOnce('password: not accepted')
      wizardRun.gotoStep(1)
      await tick()
      await mint('wrong')
      await waitFor(() => expect(screen.getByText('password: not accepted')).toBeTruthy())
      expect(wizardRun.stage).toBe('ask')
      // The refusal must not touch the earlier enrolment or its time.
      expect(wizardState.enrolment).toEqual(enrolmentBefore)
      expect(wizardState.enrolmentMintedAt).toBe(mintedAtBefore)
    })

    it('going Back and minting again for the same router makes no second ingest token, and the block request still carries it', async () => {
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      vi.mocked(mintEnrolment).mockResolvedValue({ token: 'second0000second0000', expiresAt: '2026-09-27T14:32:00Z' })
      wizardRun.gotoStep(0)
      wizardRun.routerNext()
      expect(wizardRun.q).toBe(4)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createToken).toHaveBeenCalledTimes(1)
      expect(lastFor('second0000second0000')).toMatchObject({ device: 'rb5009', token: 'ingest0000ingest0000' })
    })

    it('adding a different router never sends the earlier router’s ingest token, and makes one for the new router', async () => {
      wizardState.token = 'old-router-ingest'
      wizardState.tokenDevice = 'edge-1'
      wizardState.openAddRouter()
      answered()
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createToken).toHaveBeenCalledWith('setup-rb5009', 'ingest', 'rb5009', 'correct horse')
      expect(requests().length).toBeGreaterThan(0)
      expect(requests().some((r) => r.token === 'old-router-ingest')).toBe(false)
      expect(lastFor('demo0000demo0000demo')).toMatchObject({ device: 'rb5009', token: 'ingest0000ingest0000' })
    })

    it('re-enrolling a different router never sends the earlier router’s ingest token, and makes one for it', async () => {
      wizardState.token = 'old-router-ingest'
      wizardState.tokenDevice = 'edge-1'
      wizardState.devices = [device()]
      wizardState.openReEnrol('rb5009')
      answered()
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createToken).toHaveBeenCalledWith('setup-rb5009', 'ingest', 'rb5009', 'correct horse')
      expect(requests().some((r) => r.token === 'old-router-ingest')).toBe(false)
    })

    it('re-enrolling the router whose ingest token this session holds reuses it', async () => {
      wizardState.token = 'held0000held0000held'
      wizardState.tokenDevice = 'rb5009'
      wizardState.devices = [device()]
      wizardState.openReEnrol('rb5009')
      answered()
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createToken).not.toHaveBeenCalled()
      expect(lastFor('demo0000demo0000demo')).toMatchObject({ device: 'rb5009', token: 'held0000held0000held' })
    })

    it('treats a block with blank parts as an answer, not a failure', async () => {
      vi.mocked(fetchSetupCommands).mockResolvedValue({
        ...serverAnswer({ address: '192.0.2.1' }),
      })
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(wizardState.enrolmentError).toBeNull()
    })

    describe.each([
      ['the server refuses it', async () => 'token limit reached' as never, 'token limit reached'],
      ['the call throws', async () => { throw new Error('connection lost') }, 'connection lost'],
      [
        'the answer has no value',
        async () => ({ id: 't1', name: 'setup-rb5009', kind: 'ingest', device: 'rb5009', createdAt: '2026-09-27T14:00:00Z' }) as never,
        'the server did not send one',
      ],
    ])('when the ingest token cannot be created: %s', (_label, failing, reason) => {
      const text = `Could not create the ingest token: ${reason}`

      async function failFirstMint() {
        vi.mocked(createToken).mockImplementationOnce(failing as never)
        render(StepMint)
        await tick()
        await mint()
        await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
      }

      it('stays on Mint and says why under the password field', async () => {
        await failFirstMint()
        expect(wizardRun.stage).toBe('ask')
        expect(wizardRun.q).toBe(4)
        expect(document.querySelector('.form p.problem')?.getAttribute('aria-live')).toBe('polite')
        expect(document.querySelector('.form p.problem')?.textContent).toContain(text)
        expect(wizardState.enrolmentError).toContain(text)
        expect(wizardState.enrolment).toBeNull()
        expect(wizardState.enrolmentMintedAt).toBe('')
      })

      it('retries everything when the password is typed again', async () => {
        await failFirstMint()
        await mint()
        await waitFor(() => expect(wizardRun.stage).toBe('paste'))
        expect(createToken).toHaveBeenCalledTimes(2)
        expect(wizardState.enrolment?.token).toBe('demo0000demo0000demo')
        expect(wizardState.token).toBe('ingest0000ingest0000')
      })

      it('goes on without it after Back and No to push and backup', async () => {
        await failFirstMint()
        wizardRun.gotoStep(0)
        wizardRun.push = false
        wizardRun.backup = false
        wizardRun.routerNext()
        expect(wizardRun.q).toBe(4)
        await tick()
        await mint()
        await waitFor(() => expect(wizardRun.stage).toBe('paste'))
        expect(createToken).toHaveBeenCalledTimes(1)
        expect(wizardState.token).toBe('')
      })
    })

    describe.each([
      ['the server refuses it', async () => 'render refused' as never, 'render refused'],
      ['the call throws', async () => { throw new Error('connection lost') }, 'connection lost'],
    ])('when the block cannot be built: %s', (_label, failing, reason) => {
      const text = `Could not build the block to paste: ${reason}`

      it('stays on Mint and says why under the password field', async () => {
        vi.mocked(fetchSetupCommands).mockImplementation(failing as never)
        render(StepMint)
        await tick()
        await mint()
        await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
        expect(wizardRun.stage).toBe('ask')
        expect(wizardRun.q).toBe(4)
        expect(document.querySelector('.form p.problem')?.getAttribute('aria-live')).toBe('polite')
        expect(wizardState.enrolmentError).toContain(text)
        expect(wizardState.enrolment).toBeNull()
        expect(wizardState.enrolmentMintedAt).toBe('')
      })

      it('says the same with push and backup both No, and mints no ingest token', async () => {
        wizardRun.push = false
        wizardRun.backup = false
        vi.mocked(fetchSetupCommands).mockImplementation(failing as never)
        render(StepMint)
        await tick()
        await mint()
        await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
        expect(wizardRun.stage).toBe('ask')
        expect(createToken).not.toHaveBeenCalled()
      })

      it('keeps the ingest token it created, and the retry does not create another', async () => {
        vi.mocked(fetchSetupCommands).mockImplementationOnce(failing as never)
        render(StepMint)
        await tick()
        await mint()
        await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
        expect(wizardState.token).toBe('ingest0000ingest0000')
        await mint()
        await waitFor(() => expect(wizardRun.stage).toBe('paste'))
        expect(createToken).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe('a record left unfinished by an earlier try (A2-R5)', () => {
    const REFUSAL = 'a router named rb5009 already exists'

    function unfinishedStatus(extra: Partial<SetupStatus['devices'][number]> = {}): SetupStatus {
      return { ...status(), devices: [{ device: 'rb5009', configured: false, sourceIp: '', events: 0, decodedActions: 0, acceptedIp: '', ...extra }] }
    }

    beforeEach(() => {
      vi.mocked(createDevice).mockResolvedValue(REFUSAL)
      vi.mocked(fetchDevices).mockResolvedValue([device({ configured: false })])
    })

    it('takes the unfinished record up and goes on to mint, with no message and no second record', async () => {
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createDevice).toHaveBeenCalledTimes(1)
      expect(screen.queryByText(REFUSAL)).toBeNull()
      expect(wizardState.ledgerDevice).toBe('rb5009')
      expect(mintEnrolment).toHaveBeenCalledWith('rb5009', 'correct horse', '192.0.2.1')
      expect(createToken).toHaveBeenCalledWith('setup-rb5009', 'ingest', 'rb5009', 'correct horse')
    })

    it('takes it up even when a pending enrolment is on it', async () => {
      vi.mocked(fetchDevices).mockResolvedValue([device({ configured: false, enrolment: { pending: true, expiresAt: '2026-09-27T14:17:00Z' } })])
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(screen.queryByText(REFUSAL)).toBeNull()
    })

    it('a wrong password after taking it up is the normal refusal, and typing it again works', async () => {
      vi.mocked(mintEnrolment).mockResolvedValueOnce('password: not accepted')
      render(StepMint)
      await tick()
      await mint('wrong')
      await waitFor(() => expect(screen.getByText('password: not accepted')).toBeTruthy())
      expect(wizardRun.stage).toBe('ask')
      await mint()
      await waitFor(() => expect(wizardRun.stage).toBe('paste'))
      expect(createDevice).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['enrolled', { acceptedIp: '192.0.2.1' }, undefined],
      ['enrolled at a time', { enrolledAt: '2026-09-27T14:03:04Z' }, undefined],
      ['sending', { eventCount: 5 }, undefined],
      ['declared in config.yaml', { configured: true }, undefined],
      ['pushing', {}, { 'filter-rule': '2026-09-27T14:03:31Z' }],
    ])('refuses as before when the router is %s, and mints nothing', async (_label, over, pushed) => {
      vi.mocked(fetchDevices).mockResolvedValue([device({ configured: false, ...over })])
      if (pushed) vi.mocked(fetchSetupStatus).mockResolvedValue(unfinishedStatus({ pushedKinds: pushed }))
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(screen.getByText(REFUSAL)).toBeTruthy())
      expect(mintEnrolment).not.toHaveBeenCalled()
      expect(wizardRun.stage).toBe('ask')
    })

    it('refuses as before when the record found has a different id', async () => {
      vi.mocked(fetchDevices).mockResolvedValue([device({ id: 'RB5009', name: 'RB5009', configured: false })])
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(screen.getByText(REFUSAL)).toBeTruthy())
      expect(mintEnrolment).not.toHaveBeenCalled()
    })

    it('refuses as before when the fresh read of the routers fails, even if an older list held the record', async () => {
      wizardState.devices = [device({ configured: false })]
      vi.mocked(fetchDevices).mockRejectedValue(new Error('unavailable'))
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(screen.getByText(REFUSAL)).toBeTruthy())
      expect(mintEnrolment).not.toHaveBeenCalled()
      expect(wizardRun.stage).toBe('ask')
    })

    it('refuses as before for any other refusal, such as a bad name', async () => {
      vi.mocked(createDevice).mockResolvedValue('the name is not allowed')
      vi.mocked(fetchDevices).mockResolvedValue([])
      render(StepMint)
      await tick()
      await mint()
      await waitFor(() => expect(screen.getByText('the name is not allowed')).toBeTruthy())
      expect(mintEnrolment).not.toHaveBeenCalled()
    })
  })
})
