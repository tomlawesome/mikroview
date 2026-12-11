// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  fetchSetupStatus: vi.fn(),
  fetchSetupCommands: vi.fn(),
  mintEnrolment: vi.fn(),
  fetchDevices: vi.fn(),
  markSetupStep: vi.fn(),
  saveSetupAddress: vi.fn(),
  saveSetupBackupTransport: vi.fn(),
  rebindEnrolment: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  createDevice: vi.fn(),
}))

import {
  createDevice,
  fetchDevices,
  fetchRefusedSenders,
  fetchSetupCommands,
  fetchSetupStatus,
  mintEnrolment,
  rebindEnrolment,
  saveSetupAddress,
  saveSetupBackupTransport,
} from './api'
import { ROUTER_STEPS, SETUP_STEPS } from './setupsteps'
import { wizardState } from './wizard.svelte'
import type { SetupStatus } from './types'

function status(over: Partial<SetupStatus> = {}): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: ['localhost'],
      syslogPort: ':6514',
      syslogEnabled: true,
      address: '',
      addressCandidates: [],
      effectiveHosts: [],
      certificateCoversAddress: true,
      addressHost: '',
      backupTransport: 'sftp',
    },
    sources: [],
    devices: [],
    pushKinds: [],
    marks: [],
    witnesses: [],
    ...over,
  }
}

// wizardState is a module singleton and "auto-launch, once" is a
// module-lifetime fact, so these run in order against one instance --
// which is the honest way to test a once-only rule, and why they live in
// a file of their own rather than beside the ledger's arithmetic.
describe('auto-launch, once', () => {
  it('waits for an answer rather than treating "no ledger yet" as "nothing has arrived"', () => {
    wizardState.status = null
    wizardState.maybeAutoLaunch(false)
    expect(wizardState.open).toBe(false)
  })

  it('opens on first run: an admin, a painted shell, and no router sending', () => {
    wizardState.status = status()
    wizardState.maybeAutoLaunch(false)
    expect(wizardState.open).toBe(true)
    expect(wizardState.pane).toBe(1)
  })

  // An explicit close that undoes itself is worse than no close at all.
  // The once-ness is spent on the first answerable call, so closing
  // cannot re-arm it.
  it('does not reopen itself when the operator closes it', () => {
    wizardState.close()
    wizardState.maybeAutoLaunch(false)
    expect(wizardState.open).toBe(false)
  })
})

describe('relaunch is the same door', () => {
  it('reopens at the first step still waiting', () => {
    // address (#1213) is ordinarily set by refresh() before the modal
    // can ever open; this test drives wizardState.status directly, so
    // it sets the answer itself -- a host the fixture's tls.hosts covers,
    // so step 1's own certificate check does not itself read as blocked.
    wizardState.address = 'localhost'
    wizardState.status = status({
      sources: [{ source: '192.0.2.1', caFetchedAt: '2026-08-23T09:00:00Z' }],
    })
    wizardState.launch()
    expect(wizardState.open).toBe(true)
    // Step 1 has its evidence, so the first thing still unanswered is
    // step 2 -- naming, which asks for something even though it waits
    // for nothing (#1284).
    expect(wizardState.pane).toBe(2)
  })

  it('carries the ledger to the surfaces that have a silence to explain', () => {
    wizardState.status = status()
    expect(wizardState.silence).toBeNull()

    wizardState.status = status({
      marks: [{ step: 2, outcome: 'forced', actor: 'alex', at: '2026-08-23T09:00:00Z', note: 'nothing arrived' }],
    })
    expect(wizardState.silence).toContain('step 2')
    expect(wizardState.silence).toContain('forced past')
  })
})

describe('openLostRouter (#394)', () => {
  it('jumps to step 6 for the named router, not the first step still waiting', () => {
    wizardState.close()
    wizardState.openLostRouter('hap-ax2')
    expect(wizardState.open).toBe(true)
    expect(wizardState.pane).toBe(6)
    expect(wizardState.lostRouterDevice).toBe('hap-ax2')
  })

  it('is cleared by an ordinary close or relaunch, so it never leaks into the next visit', () => {
    wizardState.openLostRouter('hap-ax2')
    wizardState.close()
    expect(wizardState.lostRouterDevice).toBeNull()

    wizardState.status = status()
    wizardState.openLostRouter('hap-ax2')
    wizardState.launch()
    expect(wizardState.lostRouterDevice).toBeNull()
  })
})

describe('reset() clears module-lifetime walk state', () => {
  // syslogCopiedAddress (#1370) is a module-lifetime field the same way
  // token and address are -- what one account's session
  // last copied the Send logs block for is not something the next
  // account signing in on this tab should see a stale warning about.
  it('reset() clears which address the Send logs block was last copied for', () => {
    wizardState.syslogCopiedAddress = '192.0.2.10'

    wizardState.reset()

    expect(wizardState.syslogCopiedAddress).toBeNull()
  })
})

// #1218 audit finding 11: saveSetupAddress/saveSetupBackupTransport
// used to reject on a dropped connection, and neither setter caught
// that. Left uncaught, the rejection propagated to a fire-and-forget
// onclick/onblur caller in SetupWizard.svelte with nothing there to
// catch it either, so addressSaveError/backupTransportError were never
// set: no message beside the field, which then just looked saved.
// api.ts's send() now answers a dropped connection as a refusal string
// (api.test.ts proves that); this keeps the setters honest about
// anything the call can still throw.
describe('a thrown call surfaces the same way a refusal does', () => {
  it('saveAddress', async () => {
    wizardState.address = '192.0.2.1'
    wizardState.addressSaveError = null
    vi.mocked(saveSetupAddress).mockRejectedValue(new Error('network unreachable'))

    await wizardState.saveAddress()

    expect(wizardState.addressSaveError).toBe('Could not save the address: network unreachable')
  })

  it('setBackupTransport, without silently applying the switch it never confirmed', async () => {
    wizardState.backupTransport = 'sftp'
    wizardState.backupTransportError = null
    vi.mocked(saveSetupBackupTransport).mockRejectedValue(new Error('network unreachable'))

    await wizardState.setBackupTransport('https')

    expect(wizardState.backupTransportError).toBe('Could not switch the backup transport: network unreachable')
    expect(wizardState.backupTransport).toBe('sftp')
  })
})

// The server writes the enrol line, and only from a token the caller
// echoes back -- it stores nothing but a hash, so it cannot look the
// value up. A minted token that never reaches POST /api/setup/commands
// is therefore a block that configures logging and enrols nothing: the
// operator pastes it, the router logs, and every line is refused.
describe('the minted token reaches the block the operator pastes (#1281)', () => {
  it('re-renders the commands with the token as soon as it is minted', async () => {
    wizardState.status = status()
    wizardState.open = true
    wizardState.ledgerDevice = 'edge-1'
    wizardState.enrolment = null
    // #1291: minting now needs the router's own address, which the
    // enrolment window binds to, and the admin's password re-typed at
    // that moment.
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'password123'
    vi.mocked(mintEnrolment).mockResolvedValue({
      token: 'examplenotarealtoken',
      expiresAt: '2026-09-19T12:15:00Z',
    })
    vi.mocked(fetchSetupCommands).mockResolvedValue('unused')

    await wizardState.mintEnrolmentToken()

    expect(mintEnrolment).toHaveBeenCalledWith('edge-1', 'password123', '192.0.2.50')
    expect(fetchSetupCommands).toHaveBeenCalledWith(
      expect.objectContaining({ device: 'edge-1', enrolToken: 'examplenotarealtoken' }),
    )
  })

  // The password is held only long enough to make the call. Left
  // standing it would weaken "re-prove at the moment of minting" to
  // "once per modal", which is the thing #1291 exists to stop.
  it('clears the password whether the mint succeeded or failed', async () => {
    wizardState.status = status()
    wizardState.open = true
    wizardState.ledgerDevice = 'edge-1'
    wizardState.enrolExpectedAddress = '192.0.2.50'

    wizardState.enrolPassword = 'password123'
    vi.mocked(mintEnrolment).mockResolvedValue({
      token: 'examplenotarealtoken',
      expiresAt: '2026-09-19T12:15:00Z',
    })
    await wizardState.mintEnrolmentToken()
    expect(wizardState.enrolPassword).toBe('')

    wizardState.enrolPassword = 'wrong-password'
    vi.mocked(mintEnrolment).mockResolvedValue('password is incorrect')
    await wizardState.mintEnrolmentToken()
    expect(wizardState.enrolPassword).toBe('')
    expect(wizardState.enrolmentError).toBe('password is incorrect')
  })

  // Neither field is something the wizard can supply on the operator's
  // behalf, so it says which one is missing rather than calling the
  // endpoint and reporting whatever it answers.
  it('will not mint without an address or without a password', async () => {
    wizardState.status = status()
    wizardState.ledgerDevice = 'edge-1'
    vi.mocked(mintEnrolment).mockClear()

    wizardState.enrolExpectedAddress = ''
    wizardState.enrolPassword = 'password123'
    await wizardState.mintEnrolmentToken()
    expect(mintEnrolment).not.toHaveBeenCalled()
    expect(wizardState.enrolmentError).toContain('address')

    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = ''
    await wizardState.mintEnrolmentToken()
    expect(mintEnrolment).not.toHaveBeenCalled()
    expect(wizardState.enrolmentError).toContain('password')
  })

  // A later re-render -- the operator corrects the address, or picks a
  // RouterOS version -- must not drop the line back out again.
  it('keeps sending it on a re-render the mint did not cause', async () => {
    vi.mocked(fetchSetupCommands).mockClear()
    wizardState.address = '192.0.2.10'

    await wizardState.refreshCommands({ device: 'edge-1' })

    expect(fetchSetupCommands).toHaveBeenCalledWith(
      expect.objectContaining({ enrolToken: 'examplenotarealtoken' }),
    )
  })
})

// #1547: a device list asked for before a mint knows nothing of the token
// the mint made, so its answer, landing after it, must not clear it.
it('a device list asked for before the mint does not clear the new enrolment', async () => {
  wizardState.reset()
  vi.mocked(fetchSetupStatus).mockResolvedValue(status())
  let land: (d: import('./types').Device[]) => void = () => {}
  vi.mocked(fetchDevices).mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
  wizardState.ledgerDevice = 'edge-1'
  const read = wizardState.refresh()
  wizardState.enrolment = { token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' }
  land([
    { id: 'edge-1', name: 'edge-1', sourceIp: '', configured: false, firstSeen: '', lastSeen: '', eventCount: 0, status: 'never_seen', acceptedIp: '', nameSource: 'none', enrolment: { pending: false } },
  ])
  await read
  expect(wizardState.enrolment?.token).toBe('examplenotarealtoken')
  wizardState.reset()
})

// 2026-09-18 audit, stage 4 finding 14: refresh() already polls the
// device list, which carries whether the server still considers an
// enrolment pending -- but nothing reconciled the cached token against
// it. After a restart the pending token is gone server-side (it was
// never persisted), yet the wizard went on counting its cached
// `enrolment` down to zero, showing a countdown against a token the
// server had already forgotten.
describe('refresh reconciles the cached enrolment against the poll', () => {
  function deviceRow(over: Partial<import('./types').Device> = {}): import('./types').Device {
    return {
      id: 'edge-1',
      name: 'edge-1',
      sourceIp: '',
      configured: true,
      firstSeen: '2026-09-19T09:00:00Z',
      lastSeen: '2026-09-19T09:00:00Z',
      eventCount: 0,
      acceptedIp: '',
      nameSource: 'none',
      enrolment: { pending: false },
      status: 'live',
      ...over,
    }
  }

  it('drops the cached token once the polled device no longer shows one pending', async () => {
    wizardState.status = status()
    wizardState.ledgerDevice = 'edge-1'
    wizardState.enrolment = { token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' }
    wizardState.enrolmentMintedAt = '2026-09-19T12:00:00Z'

    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([deviceRow()])

    await wizardState.refresh()

    expect(wizardState.enrolment).toBeNull()
    expect(wizardState.enrolmentMintedAt).toBe('')
  })

  it('keeps the cached token while the poll still shows it pending', async () => {
    wizardState.status = status()
    wizardState.ledgerDevice = 'edge-1'
    wizardState.enrolment = { token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' }
    wizardState.enrolmentMintedAt = '2026-09-19T12:00:00Z'

    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([
      deviceRow({ enrolment: { pending: true, expiresAt: '2026-09-19T12:15:00Z' } }),
    ])

    await wizardState.refresh()

    expect(wizardState.enrolment).not.toBeNull()
  })
})

// close() deliberately keeps a walk's state so reopening the same door
// resumes it. Run setup… is a different door: it asks about the
// instance, not about whichever router a Re-enrol… walk was in the
// middle of. Left behind, ledgerDevice made the first-run ledger read
// as that router's -- Name your router already done, and Send logs
// offering its live token to reroll.
describe('Run setup… does not inherit a router walk (#1284)', () => {
  it('clears the router and its token', () => {
    wizardState.status = status()
    wizardState.openReEnrol('edge-1')
    wizardState.enrolment = { token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' }
    wizardState.enrolmentMintedAt = '2026-09-19T12:00:00Z'
    wizardState.token = 'an-ingest-token'
    wizardState.close()

    wizardState.launch()

    expect(wizardState.ledgerDevice).toBe('')
    expect(wizardState.tokenDevice).toBe('')
    expect(wizardState.token).toBe('')
    expect(wizardState.enrolment).toBeNull()
    expect(wizardState.enrolmentMintedAt).toBe('')
    expect(wizardState.steps).toEqual(SETUP_STEPS)
  })

  // Reopening the router door itself must still resume where it was.
  it('but Re-enrol… still reopens at Send logs for its own router', () => {
    wizardState.openReEnrol('edge-1')
    expect(wizardState.ledgerDevice).toBe('edge-1')
    expect(wizardState.steps).toEqual(ROUTER_STEPS)
  })
})

// The mint form binds straight to the singleton, so whatever is typed
// into it belongs to the walk it was typed in and to nothing after.
// Found by the v0.6.0 audit's Safety stage (#1257).
describe('a typed password and address do not outlive their walk (#1291)', () => {
  it('closing the wizard clears the mint form', () => {
    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'

    wizardState.close()

    expect(wizardState.enrolPassword).toBe('')
    expect(wizardState.enrolExpectedAddress).toBe('')
  })

  // The one that mints a real token against the wrong address: the
  // operator abandons router A's walk and opens router B's, and the
  // form still holds A's address with nothing marking it stale. The
  // server cannot catch this -- it only checks the address parses.
  it('opening a second router does not inherit the first one\'s address', () => {
    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'
    wizardState.close()

    wizardState.openReEnrol('edge-2')

    expect(wizardState.enrolExpectedAddress).toBe('')
    expect(wizardState.enrolPassword).toBe('')
  })

  it('Add a router does not inherit them either', () => {
    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'

    wizardState.openAddRouter()

    expect(wizardState.enrolExpectedAddress).toBe('')
    expect(wizardState.enrolPassword).toBe('')
  })
})

// Two refused addresses are offered side by side, so clicking the wrong
// one and then the right one is an ordinary correction. Without a guard
// the window ends up at whichever answer came back last, both calls
// report success, and the bound address is never shown again -- so the
// router keeps being refused with nothing on screen explaining why.
// Found by the v0.6.0 audit's Safety stage (#1257).
describe('rebinding the enrolment window is one at a time (#1291)', () => {
  it('ignores a second click while the first is still in flight', async () => {
    vi.mocked(fetchRefusedSenders).mockResolvedValue([])
    let settleFirst: (v: string | null) => void = () => {}
    vi.mocked(rebindEnrolment)
      .mockReturnValueOnce(
        new Promise<string | null>((resolve) => {
          settleFirst = resolve
        }),
      )
      .mockResolvedValue(null)

    wizardState.openReEnrol('edge-1')
    const first = wizardState.rebindEnrolmentWindow('192.0.2.50')
    await wizardState.rebindEnrolmentWindow('192.0.2.99')

    expect(rebindEnrolment).toHaveBeenCalledTimes(1)
    settleFirst(null)
    await first
    expect(wizardState.enrolExpectedAddress).toBe('192.0.2.50')
    expect(wizardState.enrolRebinding).toBe(false)
  })
})

// The mint button disables itself while a mint is in flight, but the
// address field's Enter key calls mintEnrolmentToken directly and never
// saw that button. Two quick presses mint twice, and the second
// invalidates the first -- which the operator may already have pasted
// into the router, so they are left pasting a token the server has
// forgotten. The guard belongs on the state object, where both entry
// points meet. Found by the v0.6.0 audit (#1257).
describe('minting is one at a time whichever way it is asked for (#1291)', () => {
  it('ignores a second mint while the first is still in flight', async () => {
    let settleFirst: (v: { token: string; expiresAt: string }) => void = () => {}
    vi.mocked(mintEnrolment).mockReturnValueOnce(
      new Promise((resolve) => {
        settleFirst = resolve
      }),
    )
    vi.mocked(fetchSetupCommands).mockResolvedValue({ commands: [], generatedAt: '' } as never)

    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'
    const first = wizardState.mintEnrolmentToken()
    await wizardState.mintEnrolmentToken()

    expect(mintEnrolment).toHaveBeenCalledTimes(1)
    settleFirst({ token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' })
    await first
  })
})

// A slow mint response can still be in flight once the
// operator has clicked Back/Next, closed the modal, or opened a
// different router's walk. Applying it then would flash a token or a
// refusal onto a pane nobody is looking at any more. v0.6.0 audit Lows,
// F4.
describe('a stale enrol response is ignored once the operator has left (F4)', () => {
  it('mintEnrolmentToken drops a response that lands after the pane changed', async () => {
    wizardState.status = status()
    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'
    let settle: (v: { token: string; expiresAt: string }) => void = () => {}
    vi.mocked(mintEnrolment).mockReturnValueOnce(
      new Promise((resolve) => {
        settle = resolve
      }),
    )

    const mint = wizardState.mintEnrolmentToken()
    wizardState.back()
    settle({ token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' })
    await mint

    expect(wizardState.enrolment).toBeNull()
  })

  it('mintEnrolmentToken drops a response for a router the operator has left', async () => {
    wizardState.status = status()
    wizardState.openReEnrol('edge-1')
    wizardState.enrolExpectedAddress = '192.0.2.50'
    wizardState.enrolPassword = 'the-admin-password'
    let settle: (v: { token: string; expiresAt: string }) => void = () => {}
    vi.mocked(mintEnrolment).mockReturnValueOnce(
      new Promise((resolve) => {
        settle = resolve
      }),
    )

    const mint = wizardState.mintEnrolmentToken()
    wizardState.openReEnrol('edge-2')
    settle({ token: 'examplenotarealtoken', expiresAt: '2026-09-19T12:15:00Z' })
    await mint

    expect(wizardState.enrolment).toBeNull()
    expect(wizardState.ledgerDevice).toBe('edge-2')
  })
})

// #1361: what The router's Back up nightly choice reads and does.
describe('the drop box (#1361)', () => {
  function backups(port?: string) {
    return {
      enabled: true,
      keyUnreadable: false,
      transport: 'sftp' as const,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lowSpace: false,
      port,
      lock: { passphraseSet: false, locked: false, unlockedForYou: false, minPassphraseLength: 12, maxCommentLength: 120, idleTimeoutSeconds: 900 },
    }
  }

  it('dropBoxClosed is only ever true after the backups read landed with no port, on an SFTP install', () => {
    wizardState.reset()
    expect(wizardState.dropBoxClosed).toBe(false)
    wizardState.backups = backups(':47022')
    expect(wizardState.dropBoxClosed).toBe(false)
    wizardState.backups = backups(undefined)
    expect(wizardState.dropBoxClosed).toBe(true)
    wizardState.backupTransport = 'https'
    expect(wizardState.dropBoxClosed).toBe(false)
    wizardState.reset()
  })

  it('dropBoxSwitched folds the switch into the backups read, and re-renders the block only once one stands', async () => {
    wizardState.reset()
    vi.mocked(fetchSetupCommands).mockReset()
    wizardState.backups = backups(undefined)
    await wizardState.dropBoxSwitched({ open: true, port: '47022' })
    expect(wizardState.backups?.port).toBe('47022')
    expect(vi.mocked(fetchSetupCommands)).not.toHaveBeenCalled()

    await wizardState.dropBoxSwitched({ open: false })
    expect(wizardState.backups?.port).toBeUndefined()

    wizardState.status = status()
    wizardState.ledgerDevice = 'rb5009'
    wizardState.token = 'tok-ingest'
    const rendered = { steps: {} } as never
    wizardState.commands = rendered
    vi.mocked(fetchSetupCommands).mockResolvedValue(rendered)
    await wizardState.dropBoxSwitched({ open: true, port: '47022' })
    expect(vi.mocked(fetchSetupCommands)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchSetupCommands).mock.calls[0][0]).toMatchObject({ device: 'rb5009', token: 'tok-ingest' })
    wizardState.reset()
  })
})


// #1507 review decision: Go judges the certificate for the address being
// typed, so refresh() must hand the wizard's current typed address to the
// status fetch, and the CA step must block on the served verdict for it
// even with nothing stored.
describe('status is fetched for the typed address (#1507)', () => {
  it('sends the current typed address when it fetches status', async () => {
    vi.mocked(fetchSetupStatus).mockReset()
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(fetchDevices).mockResolvedValue([])
    wizardState.address = '2001:db8::10'
    // Already initialised: refresh() must not overwrite the typed value.
    await wizardState.refresh()
    expect(fetchSetupStatus).toHaveBeenCalledWith('2001:db8::10')
  })

  it('blocks the CA step for an uncovered typed address with nothing stored', async () => {
    vi.mocked(fetchSetupStatus).mockReset()
    // The server answers for whatever address it is asked about.
    vi.mocked(fetchSetupStatus).mockImplementation(async (address?: string) => {
      const base = status()
      const uncovered = address === '192.0.2.99:8443'
      return {
        ...base,
        instance: { ...base.instance, hosts: ['router.example.net'], effectiveHosts: ['router.example.net'], certificateCoversAddress: !uncovered, addressHost: uncovered ? '192.0.2.99' : '' },
      } as SetupStatus
    })
    vi.mocked(fetchDevices).mockResolvedValue([])
    wizardState.address = '192.0.2.99:8443'
    await wizardState.refresh()
    expect(wizardState.address).toBe('192.0.2.99:8443')
    const ca = wizardState.ledger.find((st) => st.key === 'ca')
    expect(ca?.status.state).toBe('blocked')
  })
})

// A2-R3: the ingest token belongs to the router it was made for.
describe('the ingest token follows its router through the doors (A2-R3)', () => {
  function held(device: string) {
    wizardState.token = 'held0000held0000held'
    wizardState.tokenDevice = device
  }

  it('Add a router, and Re-enrol… for another router, let go of it', () => {
    wizardState.reset()
    held('edge-1')
    wizardState.openAddRouter()
    expect(wizardState.token).toBe('')
    held('edge-1')
    wizardState.openReEnrol('edge-2')
    expect(wizardState.token).toBe('')
    expect(wizardState.tokenDevice).toBe('edge-2')
  })

  it('the drop box switch never sends it for another router', async () => {
    wizardState.reset()
    wizardState.status = status()
    wizardState.commands = { steps: {} } as never
    wizardState.ledgerDevice = 'edge-2'
    held('edge-1')
    vi.mocked(fetchSetupCommands).mockReset()
    vi.mocked(fetchSetupCommands).mockResolvedValue({ steps: {} } as never)
    await wizardState.dropBoxSwitched({ open: true, port: '47022' })
    expect(vi.mocked(fetchSetupCommands).mock.calls.map((c) => [c[0].device, c[0].token])).toEqual([['edge-2', undefined]])
    wizardState.reset()
  })

  it('Re-enrol… again for the router whose token this session holds keeps it', () => {
    wizardState.reset()
    held('edge-1')
    wizardState.openReEnrol('edge-1')
    expect(wizardState.token).toBe('held0000held0000held')
  })
})

// A2-R5: createRouter takes up a record an earlier try left unfinished.
describe('createRouter takes up an unfinished record (A2-R5)', () => {
  const REFUSAL = 'a router named edge-9 already exists'

  function record(over: Partial<import('./types').Device> = {}): import('./types').Device {
    return {
      id: 'edge-9',
      name: 'edge-9',
      sourceIp: '',
      configured: false,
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

  function fresh() {
    wizardState.reset()
    vi.mocked(createDevice).mockReset()
    vi.mocked(fetchDevices).mockReset()
    vi.mocked(fetchSetupStatus).mockReset()
    vi.mocked(fetchSetupStatus).mockResolvedValue(status())
    vi.mocked(createDevice).mockResolvedValue(REFUSAL)
    vi.mocked(fetchDevices).mockResolvedValue([record()])
    wizardState.openAddRouter()
  }

  it('makes a new record for a new name, as before', async () => {
    fresh()
    vi.mocked(createDevice).mockResolvedValue(record())
    expect(await wizardState.createRouter('edge-9')).toBeNull()
    expect(createDevice).toHaveBeenCalledTimes(1)
    expect(wizardState.ledgerDevice).toBe('edge-9')
    expect(wizardState.tokenDevice).toBe('edge-9')
    expect(wizardState.token).toBe('')
  })

  it('answers null for the refused name when its record was never finished, and sets it as the router', async () => {
    fresh()
    expect(await wizardState.createRouter('edge-9')).toBeNull()
    expect(createDevice).toHaveBeenCalledTimes(1)
    expect(wizardState.ledgerDevice).toBe('edge-9')
    expect(wizardState.tokenDevice).toBe('edge-9')
    expect(wizardState.token).toBe('')
  })

  it('never labels a token already held as the new router’s, whether made or taken up', async () => {
    for (const answer of [record(), REFUSAL]) {
      fresh()
      vi.mocked(createDevice).mockResolvedValue(answer)
      wizardState.token = 'held0000held0000held'
      wizardState.tokenDevice = 'edge-1'
      expect(await wizardState.createRouter('edge-9')).toBeNull()
      expect(wizardState.tokenDevice).toBe('edge-9')
      expect(wizardState.token).toBe('')
    }
  })

  it('takes nothing up when another router’s walk was opened during the read', async () => {
    fresh()
    let land: (d: import('./types').Device[]) => void = () => {}
    vi.mocked(fetchDevices).mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
    const creating = wizardState.createRouter('edge-9')
    await vi.waitFor(() => expect(fetchDevices).toHaveBeenCalled())
    wizardState.openReEnrol('edge-2')
    land([record()])
    expect(await creating).toBe(REFUSAL)
    expect(wizardState.ledgerDevice).toBe('edge-2')
  })

  it('matches the trimmed name', async () => {
    fresh()
    expect(await wizardState.createRouter('  edge-9 ')).toBeNull()
    expect(wizardState.ledgerDevice).toBe('edge-9')
  })

  it('takes it up when a pending enrolment is on it', async () => {
    fresh()
    vi.mocked(fetchDevices).mockResolvedValue([record({ enrolment: { pending: true, expiresAt: '2026-09-19T12:15:00Z' } })])
    expect(await wizardState.createRouter('edge-9')).toBeNull()
  })

  it.each([
    ['configured', { configured: true }],
    ['accepting a sender', { acceptedIp: '192.0.2.1' }],
    ['enrolled', { enrolledAt: '2026-09-19T12:00:00Z' }],
    ['sending', { eventCount: 3 }],
  ])('returns the server’s text when the router is %s', async (_label, over) => {
    fresh()
    vi.mocked(fetchDevices).mockResolvedValue([record(over)])
    expect(await wizardState.createRouter('edge-9')).toBe(REFUSAL)
    expect(wizardState.ledgerDevice).toBe('')
  })

  it('returns the server’s text when the router has pushed', async () => {
    fresh()
    vi.mocked(fetchSetupStatus).mockResolvedValue(
      status({ devices: [{ device: 'edge-9', configured: false, sourceIp: '', events: 0, decodedActions: 0, acceptedIp: '', pushedKinds: { 'filter-rule': '2026-09-19T12:00:00Z' } }] }),
    )
    expect(await wizardState.createRouter('edge-9')).toBe(REFUSAL)
    expect(wizardState.ledgerDevice).toBe('')
  })

  it('returns the server’s text when no record has that exact id', async () => {
    fresh()
    vi.mocked(fetchDevices).mockResolvedValue([record({ id: 'Edge-9', name: 'Edge-9' })])
    expect(await wizardState.createRouter('edge-9')).toBe(REFUSAL)
  })

  it('returns the server’s text, and takes up nothing from an older list, when the fresh read fails', async () => {
    fresh()
    wizardState.devices = [record()]
    vi.mocked(fetchDevices).mockRejectedValue(new Error('unavailable'))
    expect(await wizardState.createRouter('edge-9')).toBe(REFUSAL)
    expect(wizardState.ledgerDevice).toBe('')
  })

  it('returns the server’s text for any other refusal', async () => {
    fresh()
    vi.mocked(createDevice).mockResolvedValue('the name is not allowed')
    vi.mocked(fetchDevices).mockResolvedValue([])
    expect(await wizardState.createRouter('edge-9')).toBe('the name is not allowed')
  })
})
