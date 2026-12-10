// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings' "drop list" group at the component (#1225, #461): the
// drift line per router (and the honest no-routers state), the pull
// key's present/absent rows and its one-time mint reveal, the add
// form's success/400/warning paths, the entries list and its two-step
// remove, the setup card's four blocks, and #1225's flag-drawer draft
// handoff.
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  createDroplistEntry: vi.fn(),
  deleteDroplistEntry: vi.fn(),
  mintDroplistKey: vi.fn(),
  revokeDroplistKey: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchBlocklistBuilder: vi.fn(() => new Promise(() => {})),
  fetchBlocklistCommands: vi.fn(),
  createToken: vi.fn(),
}))

import {
  createDroplistEntry,
  deleteDroplistEntry,
  mintDroplistKey,
  revokeDroplistKey,
  fetchSetupCommands,
} from '../lib/api'
import type { SetupCommandsResponse } from '../lib/types'
import { droplistNavState } from '../lib/droplistNav.svelte'
import { wizardState } from '../lib/wizard.svelte'
import Droplist from './Droplist.svelte'
import type { DroplistResponse } from '../lib/types'

function resp(over: Partial<DroplistResponse> = {}): DroplistResponse {
  return {
    listName: 'mikroview-drops',
    entries: [],
    key: { present: false },
    ownRangesKnown: true,
    setup: {
      scheduler: '/system scheduler add name=mikroview-drop-pull ... <DROP-LIST-KEY> ...',
      rule: '/ip firewall filter add chain=forward src-address-list=mikroview-drops action=drop',
      disableRule: '/ip firewall filter disable [find where address-list=mikroview-drops]',
      emptyList: '/ip firewall address-list remove [find where list=mikroview-drops]',
    },
    ...over,
  }
}

// #1447: minting asks for the admin's password first, like the wizard's
// mint step: a field labelled "Your password", Enter to submit.
async function typePasswordAndSubmit(value = 'correct horse') {
  const field = screen.getByLabelText('Your password') as HTMLInputElement
  await fireEvent.input(field, { target: { value } })
  await fireEvent.keyDown(field, { key: 'Enter' })
}

const entry = {
  cidr: '203.0.113.0/24',
  addedBy: 'alex',
  addedAt: '2026-09-14T00:00:00Z',
  reason: 'ssh brute force',
}

function setupCommands(over: Partial<SetupCommandsResponse> = {}): SetupCommandsResponse {
  return {
    routeros: { minimum: '7.18', newest: '7.24.4', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '', note: '' },
      syslog: { commands: '', note: '' },
      ruleTagging: { commands: '', note: '' },
      push: { commands: '', note: '' },
      schedule: { commands: '', note: '' },
      backup: { commands: '', note: '' },
      backupSchedule: { commands: '', note: '' },
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
    },
    ...over,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  droplistNavState.pendingDraft = null
  vi.mocked(fetchSetupCommands).mockResolvedValue(setupCommands())
})

describe('entries', () => {
  it('renders one row per entry, and the empty state when there are none', () => {
    render(Droplist, { props: { resp: resp({ entries: [entry] }), onrefresh: vi.fn() } })
    expect(screen.getByText('203.0.113.0/24')).toBeTruthy()
    expect(screen.getByText('ssh brute force')).toBeTruthy()
    expect(screen.getByText(/by alex/)).toBeTruthy()
  })

  it('says nothing is dropped, and points at block… on a flag, when the list is empty', () => {
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    expect(screen.getByText(/nothing dropped — add an address here, or use Block… on a flag/)).toBeTruthy()
  })

  it('offers a "from flag" link only where the entry carries a flagID', () => {
    render(Droplist, {
      props: {
        resp: resp({ entries: [entry, { ...entry, cidr: '198.51.100.9', flagID: 'f1' }] }),
        onrefresh: vi.fn(),
      },
    })
    expect(screen.getAllByRole('button', { name: 'from flag' })).toHaveLength(1)
  })

  it('removes only behind a two-step confirm', async () => {
    vi.mocked(deleteDroplistEntry).mockResolvedValue(null)
    const onrefresh = vi.fn(async () => {})
    render(Droplist, { props: { resp: resp({ entries: [entry] }), onrefresh } })

    await fireEvent.click(screen.getByRole('button', { name: 'remove' }))
    expect(deleteDroplistEntry).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /confirm/ })).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: /confirm/ }))
    expect(deleteDroplistEntry).toHaveBeenCalledWith('203.0.113.0/24')
    expect(onrefresh).toHaveBeenCalled()
  })
})

describe('the drift line', () => {
  it('reads holds N of M and when each router confirmed', () => {
    render(Droplist, {
      props: {
        resp: resp({ routers: [{ device: 'rb5009', held: 40, total: 42, confirmedAt: '2026-09-14T00:00:00Z' }] }),
        onrefresh: vi.fn(),
      },
    })
    expect(screen.getByText('rb5009')).toBeTruthy()
    expect(screen.getByText(/holds 40 of 42/)).toBeTruthy()
  })

  it('says nothing heard yet, without reading it as agreement, when no router has reported', () => {
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    expect(screen.getByText(/nothing heard yet — no router has reported its address lists/)).toBeTruthy()
  })
})

describe('the pull key', () => {
  it('absent: offers to mint one', () => {
    render(Droplist, { props: { resp: resp({ key: { present: false } }), onrefresh: vi.fn() } })
    expect(screen.getByText(/no key — the router cannot fetch the list until one is minted/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'mint key' })).toBeTruthy()
  })

  it('present: states who minted it and when it last fetched, or never', () => {
    render(Droplist, {
      props: {
        resp: resp({
          key: { present: true, createdAt: '2026-09-13T00:00:00Z', createdBy: 'alex', lastUsedAt: undefined },
        }),
        onrefresh: vi.fn(),
      },
    })
    expect(screen.getByText(/minted .* by alex/)).toBeTruthy()
    expect(screen.getByText(/never fetched/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'replace key' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'revoke' })).toBeTruthy()
  })

  it('revoke needs a two-step confirm', async () => {
    vi.mocked(revokeDroplistKey).mockResolvedValue(null)
    const onrefresh = vi.fn(async () => {})
    render(Droplist, {
      props: { resp: resp({ key: { present: true, createdAt: '2026-09-13T00:00:00Z', createdBy: 'alex' } }), onrefresh },
    })

    await fireEvent.click(screen.getByRole('button', { name: 'revoke' }))
    expect(revokeDroplistKey).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: /confirm/ }))
    expect(revokeDroplistKey).toHaveBeenCalled()
    expect(onrefresh).toHaveBeenCalled()
  })

  it('replace key needs the same two-step confirm as revoke', async () => {
    vi.mocked(mintDroplistKey).mockResolvedValue({ key: 'k', createdAt: '2026-09-13T00:00:00Z', scheduler: '/system scheduler add' })
    const onrefresh = vi.fn(async () => {})
    render(Droplist, {
      props: { resp: resp({ key: { present: true, createdAt: '2026-09-13T00:00:00Z', createdBy: 'alex' } }), onrefresh },
    })

    await fireEvent.click(screen.getByRole('button', { name: 'replace key' }))
    expect(mintDroplistKey).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: /confirm/ }))
    await typePasswordAndSubmit()
    await waitFor(() => expect(mintDroplistKey).toHaveBeenCalled())
    expect(onrefresh).toHaveBeenCalled()
  })

  it('arming replace key then clicking elsewhere disarms it', async () => {
    render(Droplist, {
      props: { resp: resp({ key: { present: true, createdAt: '2026-09-13T00:00:00Z', createdBy: 'alex' } }), onrefresh: vi.fn() },
    })
    await fireEvent.click(screen.getByRole('button', { name: 'replace key' }))
    expect(screen.getByRole('button', { name: /confirm/ })).toBeTruthy()
    await fireEvent.click(window)
    expect(screen.getByRole('button', { name: 'replace key' })).toBeTruthy()
    expect(mintDroplistKey).not.toHaveBeenCalled()
  })

  it('minting reveals the key and the filled-in scheduler once', async () => {
    vi.mocked(mintDroplistKey).mockResolvedValue({
      key: 'the-fresh-key',
      createdAt: '2026-09-14T00:00:00Z',
      scheduler: '/system scheduler add name=mikroview-drop-pull ... the-fresh-key ...',
    })
    const onrefresh = vi.fn(async () => {})
    render(Droplist, { props: { resp: resp(), onrefresh } })

    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    await typePasswordAndSubmit()
    await waitFor(() => expect(screen.getByText('the-fresh-key')).toBeTruthy())
    expect(screen.getByText(/\/system scheduler add name=mikroview-drop-pull \.\.\. the-fresh-key/)).toBeTruthy()
    expect(screen.getByText(/shown once/)).toBeTruthy()
    expect(onrefresh).toHaveBeenCalled()

    await fireEvent.click(screen.getByRole('button', { name: 'done' }))
    expect(screen.queryByText('the-fresh-key')).toBeNull()
  })

  // #1260: the mint call used to build the router's pull command from
  // this browser tab's own window.location.host rather than
  // wizardState.address (#1213 -- the operator's own saved answer to
  // "what address can your router reach mikroview on?"), so a router
  // ended up pointed at whatever host the admin happened to be browsing
  // from rather than the address they actually saved.
  it('mints the key against the operator saved address, not this tab\'s own host', async () => {
    wizardState.address = 'operator-saved.example:8443'
    vi.mocked(mintDroplistKey).mockResolvedValue({
      key: 'the-fresh-key',
      createdAt: '2026-09-14T00:00:00Z',
      scheduler: '/system scheduler add name=mikroview-drop-pull ... the-fresh-key ...',
    })
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn(async () => {}) } })

    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    await typePasswordAndSubmit()
    await waitFor(() => expect(mintDroplistKey).toHaveBeenCalledWith('operator-saved.example:8443', 'correct horse'))
  })

  it('asks for the password first: clicking mint key alone calls nothing (#1447)', async () => {
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    expect(screen.getByLabelText('Your password')).toBeTruthy()
    expect(mintDroplistKey).not.toHaveBeenCalled()
  })

  it('shows the server error text on a refused mint and reveals no key (#1447)', async () => {
    vi.mocked(mintDroplistKey).mockResolvedValue('password is incorrect')
    const onrefresh = vi.fn(async () => {})
    render(Droplist, { props: { resp: resp(), onrefresh } })
    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    await typePasswordAndSubmit('wrong')
    await waitFor(() => expect(screen.getByText('Could not mint the key: password is incorrect')).toBeTruthy())
    expect(screen.queryByText(/shown once/)).toBeNull()
    expect(onrefresh).not.toHaveBeenCalled()
  })
})

describe('the setup card', () => {
  it('is closed by default, and the toggle reveals all four blocks', async () => {
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    expect(screen.queryByText(/printed, never applied/)).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'setup ▸' }))
    expect(screen.getByText(/printed, never applied — paste these on the router yourself/)).toBeTruthy()
    expect(screen.getByText('scheduler')).toBeTruthy()
    expect(screen.getByText('drop rule')).toBeTruthy()
    expect(screen.getByText('emergency: disable the rule')).toBeTruthy()
    expect(screen.getByText('emergency: empty the list')).toBeTruthy()
  })
})

describe('upgrade warnings on the setup card (#1378)', () => {
  it('shows the block once the card is opened when the setup commands response carries one', async () => {
    vi.mocked(fetchSetupCommands).mockResolvedValue(
      setupCommands({
        routeros: {
          minimum: '7.18',
          newest: '7.24.4',
          rows: [],
          upgrades: [
            {
              id: 'cert-store-7.24.3',
              from: '7.24.3',
              steps: ['droplist'],
              heading: 'RouterOS 7.24.3 stopped trusting one public root certificate, GoDaddy Class 2.',
              body: 'Check the chain your certificate uses.',
            },
          ],
        },
        routers: [
          { id: 'core', name: 'core', routerosVersion: '7.24.4', standing: 'reviewed', upgrades: ['cert-store-7.24.3'] },
        ],
      }),
    )
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })

    await fireEvent.click(screen.getByRole('button', { name: 'setup ▸' }))

    await waitFor(() => {
      expect(screen.getByText(/core \(7\.24\.4\) runs RouterOS 7\.24\.3 or later\./)).toBeTruthy()
    })
  })

  it('renders no block when the response carries no upgrade for any router', async () => {
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    await fireEvent.click(screen.getByRole('button', { name: 'setup ▸' }))
    await waitFor(() => expect(fetchSetupCommands).toHaveBeenCalled())
    expect(document.querySelector('.note.upgrade')).toBeNull()
  })
})

describe('the own-ranges hint', () => {
  it('warns that new entries go unchecked while no router has reported its ranges', () => {
    render(Droplist, { props: { resp: resp({ ownRangesKnown: false }), onrefresh: vi.fn() } })
    expect(
      screen.getByText(/no router has reported its addresses yet, so new entries are not checked/),
    ).toBeTruthy()
  })

  it('says nothing when a router has', () => {
    render(Droplist, { props: { resp: resp({ ownRangesKnown: true }), onrefresh: vi.fn() } })
    expect(screen.queryByText(/not checked against the router's own ranges/)).toBeNull()
  })
})

describe('the add form', () => {
  it('adds, then clears the form and refreshes', async () => {
    vi.mocked(createDroplistEntry).mockResolvedValue({ ...entry, cidr: '198.51.100.0/24' })
    const onrefresh = vi.fn(async () => {})
    render(Droplist, { props: { resp: resp(), onrefresh } })

    await fireEvent.input(screen.getByLabelText('address'), { target: { value: '198.51.100.0/24' } })
    await fireEvent.input(screen.getByLabelText('reason'), { target: { value: 'why' } })
    await fireEvent.click(screen.getByRole('button', { name: 'add' }))

    expect(createDroplistEntry).toHaveBeenCalledWith({ cidr: '198.51.100.0/24', reason: 'why', flagID: undefined })
    expect(onrefresh).toHaveBeenCalled()
    expect((screen.getByLabelText('address') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('reason') as HTMLInputElement).value).toBe('')
  })

  it('shows a 400 message inline, without clearing the form', async () => {
    vi.mocked(createDroplistEntry).mockResolvedValue('the address is not valid')
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })

    await fireEvent.input(screen.getByLabelText('address'), { target: { value: 'not-an-address' } })
    await fireEvent.input(screen.getByLabelText('reason'), { target: { value: 'why' } })
    await fireEvent.click(screen.getByRole('button', { name: 'add' }))

    expect(screen.getByText('Could not add this address: the address is not valid')).toBeTruthy()
    expect((screen.getByLabelText('address') as HTMLInputElement).value).toBe('not-an-address')
  })

  it('shows a warning alongside a successful add, not as an error', async () => {
    vi.mocked(createDroplistEntry).mockResolvedValue({
      ...entry,
      cidr: '198.51.100.0/24',
      warning: "this falls inside the router's own ranges",
    })
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn(async () => {}) } })

    await fireEvent.input(screen.getByLabelText('address'), { target: { value: '198.51.100.0/24' } })
    await fireEvent.input(screen.getByLabelText('reason'), { target: { value: 'why' } })
    await fireEvent.click(screen.getByRole('button', { name: 'add' }))

    const warning = screen.getByText("this falls inside the router's own ranges")
    expect(warning.className).not.toMatch(/err/)
  })
})

describe('a pending draft from a flag\'s block… (#1225)', () => {
  it('prefills the form and focuses the address input, without submitting', () => {
    droplistNavState.pendingDraft = { cidr: '203.0.113.5', reason: 'distributed brute-force from 203.0.113.5', flagID: 'f1' }
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    flushSync()

    expect((screen.getByLabelText('address') as HTMLInputElement).value).toBe('203.0.113.5')
    expect((screen.getByLabelText('reason') as HTMLInputElement).value).toBe('distributed brute-force from 203.0.113.5')
    expect(createDroplistEntry).not.toHaveBeenCalled()
    expect(droplistNavState.pendingDraft).toBeNull()
  })
})

// #1360: the blocklist builder's door is one line in the group.
describe('the blocklist builder door', () => {
  it('opens the builder for the group’s router', async () => {
    const { blocklistState } = await import('../lib/blocklist.svelte')
    blocklistState.reset()
    render(Droplist, {
      props: {
        resp: resp({ routers: [{ device: 'rb5009', held: 3, total: 3, confirmedAt: '2026-09-14T00:00:00Z' }] }),
        onrefresh: vi.fn(),
      },
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Block known-bad addresses…' }))
    expect(blocklistState.open).toBe(true)
    expect(blocklistState.device).toBe('rb5009')
    blocklistState.reset()
  })
})

// #1539 C2 (decision 18a): Escape disarms an armed control, same as a
// click elsewhere. Today each stays armed (red) after Escape.
describe('Escape disarms every armed control (#1539 C2)', () => {
  it('an armed entry remove goes back to "remove" on Escape and deletes nothing', async () => {
    render(Droplist, { props: { resp: resp({ entries: [entry] }), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'remove' }))
    expect(screen.getByRole('button', { name: /^confirm/ })).toBeTruthy()

    await fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(screen.queryByRole('button', { name: /^confirm/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'remove' })).toBeTruthy()
    expect(deleteDroplistEntry).not.toHaveBeenCalled()
  })

  it('an armed revoke goes back to "revoke" on Escape and revokes nothing', async () => {
    render(Droplist, { props: { resp: resp({ key: { present: true } as never }), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'revoke' }))
    expect(screen.getByRole('button', { name: /^confirm/ })).toBeTruthy()

    await fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(screen.queryByRole('button', { name: /^confirm/ })).toBeNull()
    expect(revokeDroplistKey).not.toHaveBeenCalled()
  })

  it('an armed replace key goes back to "replace key" on Escape', async () => {
    render(Droplist, { props: { resp: resp({ key: { present: true } as never }), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'replace key' }))
    expect(screen.getByRole('button', { name: /^confirm/ })).toBeTruthy()

    await fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(screen.queryByRole('button', { name: /^confirm/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'replace key' })).toBeTruthy()
  })
})

// #1540 (C4): the three failure paths go through the shared failure line:
// role="alert", a "Could not <verb> <thing>:" lead-in, the server's words kept.
describe('failures use the shared failure line (#1540 C4)', () => {
  function expectSharedLine(words: string) {
    const line = screen.getByRole('alert')
    expect(line.textContent?.trim()).toMatch(new RegExp(`^Could not [a-z]+ .+: ${words}$`))
    expect(line.classList.contains('failure-line')).toBe(true)
  }

  it('a refused add', async () => {
    vi.mocked(createDroplistEntry).mockResolvedValue('the address is not valid')
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn() } })
    await fireEvent.input(screen.getByLabelText('address'), { target: { value: 'not-an-address' } })
    await fireEvent.input(screen.getByLabelText('reason'), { target: { value: 'why' } })
    await fireEvent.click(screen.getByRole('button', { name: 'add' }))
    expectSharedLine('the address is not valid')
  })

  it('a refused remove', async () => {
    vi.mocked(deleteDroplistEntry).mockResolvedValue('the router said no')
    render(Droplist, { props: { resp: resp({ entries: [entry] }), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'remove' }))
    await fireEvent.click(screen.getByRole('button', { name: /confirm/ }))
    await waitFor(() => expectSharedLine('the router said no'))
  })

  it('a refused key mint', async () => {
    vi.mocked(mintDroplistKey).mockResolvedValue('password is incorrect')
    render(Droplist, { props: { resp: resp(), onrefresh: vi.fn(async () => {}) } })
    await fireEvent.click(screen.getByRole('button', { name: 'mint key' }))
    await typePasswordAndSubmit('wrong')
    await waitFor(() => expectSharedLine('password is incorrect'))
  })
})
