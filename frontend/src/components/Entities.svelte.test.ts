// SPDX-License-Identifier: AGPL-3.0-only
//
// Entities built to round 29's ratified scene (#675): router cards, then
// one table of named things with inline rename. Replaces the #647-era
// suite entirely -- that page's separate add-entity form, discovered-
// rules/-ports sections and the "Fleet absorbed" framing are gone, per
// the ratified scene, which has exactly one table and no other CRUD
// surface (see this file's own component for the reasoning).
//
// #681 put hosts/rules/ports back over that one table as a tab strip.
// Round 30 drew no strip, so it was unmounted behind TABS_ENABLED and
// the rules/ports blocks below were skipped -- every one of their tests
// reaches its table through a control that was not rendered.
//
// Rounds 37-38 (#804) settle it the other way: the three are views, not
// tabs -- the metrics page's idiom, names carrying their counts, one
// underlined, over the same table. The gate is gone, so those blocks
// run again, now clicking a view button instead of a tab. Round 38 also
// removed the descriptor line under each view on the owner's word, and
// the read-only viewer is declared once on the account chip rather than
// anywhere on this page -- both asserted below, as absences.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import type { Device, Entity, Flag, FlagType, RefusedSender, RuleUsage, UnattributedSource } from '../lib/types'
import type { RouterFilterRule } from '../lib/api'

const fetchEntities = vi.fn(async (): Promise<Entity[]> => [])
const upsertEntity = vi.fn(async (_e: Entity): Promise<string | null> => null)
const fetchRules = vi.fn(async (): Promise<RuleUsage[]> => [])
const fetchRouterRules = vi.fn(async (): Promise<{ available: boolean; rules: RouterFilterRule[] }> => ({
  available: false,
  rules: [],
}))
// #1170: GET /api/devices' second list, fetched on its own so
// fetchDevices' signature (and every mock of it) stays as it was.
const fetchUnattributedSources = vi.fn(async (): Promise<UnattributedSource[]> => [])
// #1281's refused senders, moved here from Fleet.svelte: an admin's
// deck answers the fleet view with this card and never draws that one
// (deckCards.ts, #785), and the endpoint behind it is admin-only.
const fetchRefusedSenders = vi.fn(async (): Promise<RefusedSender[]> => [])
// #1369: Remove…'s DELETE call and the refresh it triggers on success
// (appState.refreshDevicesAndStats -- fetchDevices/fetchStats).
const deleteDevice = vi.fn(async (_id: string): Promise<string | null> => null)
const fetchDevices = vi.fn(async (): Promise<Device[]> => [])
const fetchStats = vi.fn(async () => ({ total: 0, byAction: {}, topRules: [], timeline: [] }) as unknown)

vi.mock('../lib/api', () => ({
  fetchEntities: () => fetchEntities(),
  upsertEntity: (e: Entity) => upsertEntity(e),
  deleteEntity: vi.fn(),
  deleteDevice: (id: string) => deleteDevice(id),
  fetchDevices: () => fetchDevices(),
  fetchStats: () => fetchStats(),
  fetchDeviceMACs: vi.fn(async () => []),
  fetchRouterRules: () => fetchRouterRules(),
  fetchRouterAddresses: vi.fn(async () => ({ available: false, rules: [] })),
  fetchRules: () => fetchRules(),
  fetchUnattributedSources: () => fetchUnattributedSources(),
  fetchRefusedSenders: () => fetchRefusedSenders(),
  fetchSetupStatus: vi.fn(
    async () =>
      ({
        instance: { tlsEnabled: true, syslogPort: ':16893', hosts: [] },
      }) as unknown,
  ),
  // The berth panel's paste lines (#436 moved the RouterOS syntax
  // server-side) -- built from the request's own syslogPort, the same
  // way the retired client-side syslogCommands() did, so the port
  // assertion below still means something.
  fetchSetupCommands: vi.fn(async (req: { syslogPort?: string }) => ({
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '', note: '' },
      syslog: {
        commands:
          `/system logging action add name=mikroview target=remote remote=localhost ` +
          `remote-port=${(req.syslogPort ?? ':6514').replace(/^:/, '')} remote-protocol=tls ` +
          `check-certificate=yes\n/system logging add topics=firewall,info action=mikroview`,
        note: '',
      },
      ruleTagging: { commands: '', note: '' },
      push: { commands: '', note: '' },
      schedule: { commands: '', note: '' },
    },
  })),
}))

// #1304 E4: discoverHosts/discoverPorts each walk the whole client event
// buffer. Wrapping the real implementation (rather than replacing it)
// keeps every other test's rendered output unchanged and only adds a
// call-count spy for the one test below that needs it.
vi.mock('../lib/discoveredEntities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/discoveredEntities')>()
  return {
    ...actual,
    discoverHosts: vi.fn(actual.discoverHosts),
    discoverPorts: vi.fn(actual.discoverPorts),
  }
})

import { appState } from '../lib/state.svelte'
import { entitiesState } from '../lib/entities.svelte'
import { flagsState } from '../lib/flags.svelte'
import { watchlistState } from '../lib/watchlist.svelte'
import { zonesState } from '../lib/zones.svelte'
import { authState } from '../lib/auth.svelte'
import { UNATTRIBUTED_FIX, unattributedLabel } from '../lib/fleet'
import { ROUTER_STEPS } from '../lib/setupsteps'
import { wizardState } from '../lib/wizard.svelte'
import { discoverHosts, discoverPorts } from '../lib/discoveredEntities'
import Entities from './Entities.svelte'
import { flag as flagFixture } from '../lib/testing/fixtures'

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchEntities.mockResolvedValue([])
  upsertEntity.mockResolvedValue(null)
  fetchRules.mockResolvedValue([])
  fetchRouterRules.mockResolvedValue({ available: false, rules: [] })
  fetchUnattributedSources.mockResolvedValue([])
  deleteDevice.mockResolvedValue(null)
  fetchDevices.mockResolvedValue([])
  fetchStats.mockResolvedValue({ total: 0, byAction: {}, topRules: [], timeline: [] } as unknown)
  appState.devices = []
  appState.events = []
  appState.initialLoadDone = true
  entitiesState.list = []
  flagsState.list = []
  watchlistState.entries = []
  watchlistState.coverage = {}
  zonesState.pushed = []
  // Renaming is tier-gated since #804 (the read-only viewer), and an
  // unset role is least-privileged by design (see auth.svelte.ts), so a
  // suite that exercises renaming has to say who is signed in. The
  // viewer's own view of the same table has its own block below.
  authState.role = 'admin'
})

// A pushed rule: comment is the operator-facing label RouterOS shows,
// logPrefix is the "<ACTION>|<slug>|" convention mikroview's own ingest
// decodes -- the slug (not comment) is the rule's entity key throughout
// this suite, matching ruleLabelFromLogPrefix (lib/routerLookup.svelte.ts).
function filterRule(over: Partial<RouterFilterRule> = {}): RouterFilterRule {
  return {
    id: '',
    dstPort: '',
    protocol: '',
    dstAddress: '',
    srcAddress: '',
    connectionState: [],
    inInterface: '',
    inInterfaceList: '',
    outInterface: '',
    disabled: false,
    packets: 0,
    bytes: 0,
    dynamic: false,
    ordinal: 0,
    comment: 'a filter rule',
    chain: 'forward',
    action: 'accept',
    srcAddressList: '',
    logPrefix: 'A|lan-wan|',
    log: true,
    ...over,
  }
}

describe('Entities router cards (#675)', () => {
  it('renders one card per router, its live state and RouterOS version', async () => {
    appState.devices = [
      {
        id: 'rb5009',
        name: 'rb5009',
        configured: true,
        status: 'live',
        lastSeen: new Date().toISOString(),
        sourceIp: '10.0.0.1',
        eventCount: 3,
        routerosVersion: '7.20.1 (stable)',
      },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    const card = container.querySelector('.fcard.live')
    expect(card?.querySelector('.fhead b')?.textContent).toBe('rb5009')
    expect(card?.querySelector('.fstate')?.textContent).toContain('LIVE')
    expect(card?.textContent).toContain('RouterOS 7.20.1 (stable)')
  })

  it('keeps a space after the middot on the push-rate line, same as the rule/zone line above it (#718)', async () => {
    appState.devices = [
      {
        id: 'rb5009',
        name: 'rb5009',
        configured: true,
        status: 'live',
        lastSeen: new Date().toISOString(),
        sourceIp: '10.0.0.1',
        eventCount: 3,
      },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [filterRule()],
      updatedAt: new Date().toISOString(),
    } as unknown as { available: boolean; rules: ReturnType<typeof filterRule>[] })
    const { container } = render(Entities)
    await settle()

    const card = container.querySelector('.fcard.live')
    expect(card?.textContent).toContain('last push')
    expect(card?.textContent).not.toMatch(/·\d/)
    expect(card?.textContent).toMatch(/· \d/)
  })

  it('renders every router card\'s events/s figure at the same one-decimal precision, never a bare whole number (#718)', async () => {
    const now = Date.now()
    appState.now = now
    appState.devices = [
      {
        id: 'quiet-rate',
        name: 'quiet-rate',
        configured: true,
        status: 'live',
        lastSeen: new Date(now).toISOString(),
        sourceIp: '10.0.0.1',
        eventCount: 3,
      },
      {
        id: 'busy-rate',
        name: 'busy-rate',
        configured: true,
        status: 'live',
        lastSeen: new Date(now).toISOString(),
        sourceIp: '10.0.0.2',
        eventCount: 600,
      },
    ] as unknown as (typeof appState)['devices']
    appState.events = [
      ...Array.from({ length: 3 }, (_, i) => ({ deviceId: 'quiet-rate', receivedAt: now - i })),
      ...Array.from({ length: 600 }, (_, i) => ({ deviceId: 'busy-rate', receivedAt: now - i })),
    ] as unknown as (typeof appState)['events']

    const { container } = render(Entities)
    await settle()

    const cards = [...container.querySelectorAll('.fcard.live')]
    const quiet = cards.find((c) => c.textContent?.includes('quiet-rate'))
    const busy = cards.find((c) => c.textContent?.includes('busy-rate'))
    expect(quiet?.textContent).toMatch(/\d\.\d events\/s now/)
    expect(busy?.textContent).toContain('2.0 events/s now')
    expect(busy?.textContent).not.toContain('2 events/s now')
  })

  it('states a quiet router as a fact, not a fault', async () => {
    appState.devices = [
      {
        id: 'hap-ax2',
        name: 'hap-ax2',
        configured: true,
        status: 'stale',
        lastSeen: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        sourceIp: '10.0.0.2',
        eventCount: 1,
      },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    expect(container.textContent).toContain('QUIET')
    expect(container.textContent).toContain('quiet is a fact, not a fault')
  })

  // #1493: registration is acceptance of the enrol line, so the card no
  // longer reports an unfinished Register step nor offers to finish one.
  // configured: false throughout -- the wizard's routers draw on the
  // unregistered cards.
  it('offers no Finish registering control for an accepted router with no registeredAt', async () => {
    appState.devices = [
      {
        id: 'rb5009',
        name: 'rb5009',
        configured: false,
        status: 'live',
        lastSeen: new Date().toISOString(),
        sourceIp: '10.0.0.1',
        eventCount: 3,
        acceptedIp: '10.0.0.1',
      },
    ] as unknown as (typeof appState)['devices']
    const { container, queryByLabelText } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.unreg')).not.toBeNull()
    expect(queryByLabelText(/Finish registering/)).toBeNull()
    expect(container.textContent).not.toContain('Finish registering')
    // The old unfinished-setup copy, on the state it used to appear in.
    expect(container.textContent).not.toContain('the Register step was never finished')
    expect(container.textContent).not.toContain('still waiting for its enrolment token to arrive')
  })

  // #1372: the address line under a router card's name -- acceptedIp
  // when enrolled, else sourceIp, else an honest "no address yet".
  describe('the address under the name (#1372)', () => {
    it('shows acceptedIp on a registered card when the router has enrolled', async () => {
      appState.devices = [
        {
          id: 'rb5009',
          name: 'rb5009',
          configured: true,
          status: 'live',
          lastSeen: new Date().toISOString(),
          sourceIp: '192.168.1.1',
          acceptedIp: '192.168.1.5',
          eventCount: 3,
        },
      ] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()

      const card = container.querySelector('.fcard')
      expect(card?.textContent).toContain('192.168.1.5')
      expect(card?.textContent).not.toContain('192.168.1.1')
    })

    it('falls back to sourceIp on a registered card when nothing has enrolled', async () => {
      appState.devices = [
        {
          id: 'rb5009',
          name: 'rb5009',
          configured: true,
          status: 'live',
          lastSeen: new Date().toISOString(),
          sourceIp: '192.168.1.1',
          eventCount: 3,
        },
      ] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()

      expect(container.querySelector('.fcard')?.textContent).toContain('192.168.1.1')
    })

    it('says "no address yet" on a registered card when neither is known', async () => {
      appState.devices = [
        {
          id: 'rb5009',
          name: 'rb5009',
          configured: true,
          status: 'never_seen',
          lastSeen: '',
          sourceIp: '',
          eventCount: 0,
        },
      ] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()

      expect(container.querySelector('.fcard')?.textContent).toContain('no address yet')
    })

    it('carries the same address line on an unregistered, pushing-only card', async () => {
      appState.devices = [
        {
          id: 'rb5009',
          name: '',
          configured: false,
          status: 'live',
          lastSeen: new Date().toISOString(),
          sourceIp: '10.0.0.1',
          acceptedIp: '10.0.0.1',
          eventCount: 3,
        },
      ] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()

      expect(container.querySelector('.fcard.unreg')?.textContent).toContain('10.0.0.1')
    })
  })

  // #1369: Remove… (DELETE /api/devices/{id}). Offered admin-only, only
  // on a card whose device the server will actually let go -- a
  // config.yaml-declared device gets the note instead, since the server
  // refuses that delete (ErrDeviceConfigured).
  describe('Remove… (#1369)', () => {
    function unregisteredDevice(overrides: Partial<Device> = {}): Device {
      return {
        id: 'rb5009',
        name: 'rb5009',
        configured: false,
        status: 'live',
        lastSeen: new Date().toISOString(),
        firstSeen: new Date().toISOString(),
        sourceIp: '10.0.0.1',
        eventCount: 3,
        ...overrides,
      } as Device
    }

    it('offers Remove… to an admin on a router that is not declared in config.yaml', async () => {
      appState.devices = [unregisteredDevice()]
      const { getByLabelText } = render(Entities)
      await settle()

      expect(getByLabelText(/Remove rb5009/)).toBeTruthy()
    })

    it('does not offer Remove… to a non-admin', async () => {
      authState.role = 'user'
      appState.devices = [unregisteredDevice()]
      const { queryByText } = render(Entities)
      await settle()

      expect(queryByText('Remove…')).toBeNull()
    })

    it('shows the config.yaml note instead of Remove… on a declared device', async () => {
      appState.devices = [
        {
          id: 'core',
          name: 'core',
          configured: true,
          status: 'live',
          lastSeen: new Date().toISOString(),
          sourceIp: '192.168.1.1',
          eventCount: 3,
        } as Device,
      ]
      const { container, queryByText } = render(Entities)
      await settle()

      expect(container.textContent).toContain('declared in config.yaml — remove it there')
      expect(queryByText('Remove…')).toBeNull()
    })

    it('opens a confirm step naming what goes and what stays, then calls deleteDevice and refreshes on success', async () => {
      appState.devices = [unregisteredDevice({ acceptedIp: '10.0.0.1', enrolment: { pending: true } })]
      const { getByLabelText, getByText, container } = render(Entities)
      await settle()

      getByLabelText(/Remove rb5009/).click()
      flushSync()

      expect(container.textContent).toContain('its enrolled address 10.0.0.1')
      expect(container.textContent).toContain('its pending enrolment')
      expect(container.textContent).toContain('Its events stay')

      getByText('Remove it').click()
      await settle()

      expect(deleteDevice).toHaveBeenCalledTimes(1)
      expect(deleteDevice).toHaveBeenCalledWith('rb5009')
      // The list refresh (#1369's "on success refresh the device list").
      expect(fetchDevices).toHaveBeenCalled()
      expect(container.textContent).not.toContain('Remove it')
    })

    it('shows the server’s error and stays in the confirm step on failure', async () => {
      deleteDevice.mockResolvedValue('device: this device is declared in config.yaml; remove it there instead')
      appState.devices = [unregisteredDevice()]
      const { getByLabelText, getByText, container } = render(Entities)
      await settle()

      getByLabelText(/Remove rb5009/).click()
      flushSync()
      getByText('Remove it').click()
      await settle()

      expect(container.textContent).toContain('declared in config.yaml; remove it there instead')
      expect(getByText('Remove it')).toBeTruthy()
    })

    // #1547 A3-F5: the server answers 500 when the router is already
    // forgotten but its token could not be revoked. The list must still
    // refresh (the router is gone) and the warning stays visible.
    it('refreshes the list and still shows the warning when the delete half-succeeded (followup A3-F5)', async () => {
      deleteDevice.mockResolvedValue(
        'The router is forgotten, but its token could not be revoked and still works. Revoke it elsewhere.',
      )
      appState.devices = [unregisteredDevice()]
      const { getByLabelText, getByText, container } = render(Entities)
      await settle()
      fetchDevices.mockClear()

      getByLabelText(/Remove rb5009/).click()
      flushSync()
      getByText('Remove it').click()
      await settle()

      expect(fetchDevices).toHaveBeenCalled()
      expect(container.textContent).toContain('could not be revoked')
    })

    it('names the removed router in the warning and lets it be dismissed (#1547 A3-F5)', async () => {
      deleteDevice.mockResolvedValue(
        'The router is forgotten, but its token could not be revoked and still works. Revoke it under Settings, keys.',
      )
      appState.devices = [unregisteredDevice({ id: 'r-7', name: 'hap-attic' })]
      const { getByLabelText, getByText, queryByRole } = render(Entities)
      await settle()

      getByLabelText(/Remove hap-attic/).click()
      flushSync()
      getByText('Remove it').click()
      await settle()

      expect(queryByRole('alert')?.textContent).toContain('hap-attic')
      getByText('dismiss').click()
      flushSync()
      expect(queryByRole('alert')).toBeNull()
    })

    it('does not refresh the list when the delete was refused outright (followup A3-F5 guard)', async () => {
      deleteDevice.mockResolvedValue('device: this device is declared in config.yaml; remove it there instead')
      appState.devices = [unregisteredDevice()]
      const { getByLabelText, getByText } = render(Entities)
      await settle()
      fetchDevices.mockClear()

      getByLabelText(/Remove rb5009/).click()
      flushSync()
      getByText('Remove it').click()
      await settle()

      expect(fetchDevices).not.toHaveBeenCalled()
    })
  })

  it('draws the empty berth as one more card at the end of the router row, saying what it does (#718, #1168)', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 3 },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    const cards = [...container.querySelectorAll('.fcards > .fcard')]
    expect(cards.length).toBe(2) // one router card, one berth
    expect(cards.at(-1)?.className).toContain('berth')
    // #1168: the shape alone was the affordance under #718; at rest it
    // now says so in words too, here and on first run.
    expect(cards.at(-1)?.textContent?.trim()).toBe('+ add a router')
  })

  it('is the whole row when there are no routers at all -- the correct first-run state (#718)', async () => {
    const { container } = render(Entities)
    await settle()

    const cards = [...container.querySelectorAll('.fcards > .fcard')]
    expect(cards.length).toBe(1)
    expect(cards[0].className).toContain('berth')
  })

  it('names itself to a screen reader (#718) and on screen at rest (#1168)', async () => {
    const { container, getByRole } = render(Entities)
    await settle()

    expect(getByRole('button', { name: 'Add a router' })).toBeTruthy()
    // #1168: #718 left the resting state wordless, so with no routers
    // registered the operator met one blank dashed box.
    expect(container.querySelector('.berth-trigger')?.textContent?.trim()).toBe('+ add a router')
  })

  it('keeps the add-router explanation and commands off the page (#718, #1284)', async () => {
    const { container } = render(Entities)
    await settle()

    expect(container.textContent).not.toContain('Routers push to MikroView')
    expect(container.querySelector('.paste')).toBeNull()
  })

  // #1284: the berth used to unfold into a second copy of the syslog
  // block. It opens the router ledger instead -- the same modal, the
  // same steps -- so two surfaces can no longer print the same commands
  // in different words.
  it('opens the router ledger at Name your router when the berth is clicked', async () => {
    const { getByRole } = render(Entities)
    await settle()

    await fireEvent.click(getByRole('button', { name: 'Add a router' }))
    await settle()

    expect(wizardState.open).toBe(true)
    expect(wizardState.pane).toBe(1)
    expect(wizardState.steps).toEqual(ROUTER_STEPS)
    expect(wizardState.ledgerDevice).toBe('')
  })

  it('is a real <button> element, focusable and Enter/Space-activatable for free under HTML\'s own semantics (#718)', async () => {
    // jsdom does not implement a real browser's default action of firing
    // a click from Enter/Space on a <button> (that behaviour lives in the
    // browser's event loop, not in JS a test can trigger), so the
    // meaningful assertion here is the element itself: a native <button>
    // gets Enter/Space activation and focusability without any key
    // handler of this component's own -- a <div role="button"> would not.
    const { container, getByRole } = render(Entities)
    await settle()

    const trigger = getByRole('button', { name: 'Add a router' })
    expect(trigger).toBe(container.querySelector('.berth-trigger'))
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('tabindex')).toBeNull() // native focusability, not a synthetic tabindex
  })

  // The berth no longer unfolds in place, so there is no panel of its
  // own to close and nothing on this page moves when it is pressed --
  // the table stays exactly where it was and the modal takes over.
  it('never unfolds a panel of its own, and leaves the table where it was', async () => {
    const { container, getByRole } = render(Entities)
    await settle()

    await fireEvent.click(getByRole('button', { name: 'Add a router' }))
    await settle()

    expect(container.querySelector('.berth-panel')).toBeNull()
    expect(container.querySelector('.etable')).toBeTruthy()
  })

  it('replaces the dashed "another router?" card and the old pill with the empty berth (#718)', async () => {
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.add')).toBeNull()
    expect(container.textContent).not.toContain('another router?')
    expect(container.querySelector('.add-router-btn')).toBeNull()
    expect(container.querySelector('.fcard.berth')).toBeTruthy()
  })
})

// #1373: another action, or a built-in RouterOS action, still sending
// logs here from a setup this instance's wizard has moved past. The
// description shows to anyone; the paste-ready fix is admin-only.
describe('Entities logging leftovers (#1373)', () => {
  const leftover = {
    name: 'memory',
    builtin: true,
    description: 'The built-in `memory` action was repointed here.',
    commands: ['/system logging action set [find name=memory] target=memory'],
  }

  function routerWithLeftovers() {
    return {
      id: 'rb5009',
      name: 'rb5009',
      configured: true,
      status: 'live',
      lastSeen: new Date().toISOString(),
      sourceIp: '10.0.0.1',
      eventCount: 3,
      loggingLeftovers: [leftover],
    } as unknown as Device
  }

  it('gives an admin the paste-ready commands on a registered router card', async () => {
    appState.devices = [routerWithLeftovers()]
    const { container } = render(Entities)
    await settle()

    expect(container.textContent).toContain('The built-in `memory` action was repointed here.')
    expect(container.querySelector('pre')?.textContent).toBe(
      '/system logging action set [find name=memory] target=memory',
    )
    expect(container.textContent).toContain("Paste into the router's terminal")
  })

  it('names the leftover but offers a read-only viewer no fix commands', async () => {
    authState.role = 'viewer'
    appState.devices = [routerWithLeftovers()]
    const { container } = render(Entities)
    await settle()

    expect(container.textContent).toContain('The built-in `memory` action was repointed here.')
    expect(container.querySelector('pre')).toBeNull()
  })
})

describe('Entities named-things table (#675)', () => {
  it('renders name · zone · address · mac · first seen · last seen · marks', async () => {
    const { container } = render(Entities)
    await settle()

    const headers = [...container.querySelectorAll('.etable th')].map((th) => th.textContent)
    expect(headers).toEqual(['name', 'zone', 'address', 'mac', 'first seen', 'last seen', 'marks'])
  })

  it('shows a named host entity with its label and address', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container } = render(Entities)
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('alex-desktop'))
    expect(row).toBeTruthy()
    expect(row?.textContent).toContain('10.0.10.2')
  })

  // v0.6.0 audit Lows, E4: discoverHosts/discoverPorts each walk the
  // whole client event buffer. That walk must run once per buffer
  // change, not again every time entitiesState.list changes for a
  // reason that has nothing to do with hosts or ports (a rule named
  // elsewhere, say) -- rescanning the buffer on every such change costs
  // more the longer a session runs and the buffer fills.
  it('does not rescan the event buffer just because an unrelated entity was named', async () => {
    appState.events = [
      { srcIp: '10.0.10.9', dstIp: '', srcPort: 0, dstPort: 0, time: new Date().toISOString(), receivedAt: Date.now() },
    ] as unknown as (typeof appState)['events']
    render(Entities)
    await settle()

    const hostCalls = vi.mocked(discoverHosts).mock.calls.length
    const portCalls = vi.mocked(discoverPorts).mock.calls.length
    expect(hostCalls).toBeGreaterThan(0)
    expect(portCalls).toBeGreaterThan(0)

    entitiesState.list = [...entitiesState.list, { type: 'rule', key: 'some-rule', label: 'a rule', tags: [] }]
    await settle()

    expect(vi.mocked(discoverHosts).mock.calls.length).toBe(hostCalls)
    expect(vi.mocked(discoverPorts).mock.calls.length).toBe(portCalls)

    // The buffer itself changing is still picked up -- this is not a
    // stale cache, it is scoped to the right dependency.
    appState.events = [
      ...appState.events,
      { srcIp: '10.0.10.10', dstIp: '', srcPort: 0, dstPort: 0, time: new Date().toISOString(), receivedAt: Date.now() },
    ] as unknown as (typeof appState)['events']
    await settle()

    expect(vi.mocked(discoverHosts).mock.calls.length).toBeGreaterThan(hostCalls)
  })

  it('folds a discovered-but-unnamed host into the same table', async () => {
    appState.events = [
      { srcIp: '10.0.10.9', dstIp: '', time: new Date().toISOString(), receivedAt: Date.now() },
    ] as unknown as (typeof appState)['events']
    const { container } = render(Entities)
    await settle()

    expect(container.textContent).toContain('10.0.10.9')
    expect(container.textContent).toContain('— click to name —')
  })

  // #1152: the placeholder is one phrase and broke across two lines at
  // 1100px wide, stranding its closing dash. The nowrap that fixes it
  // rides on this class so a real host name, which may be long, still
  // wraps.
  it('marks the unnamed placeholder so it cannot break mid-phrase, but not a real name', async () => {
    appState.events = [
      { srcIp: '10.0.10.9', dstIp: '', time: new Date().toISOString(), receivedAt: Date.now() },
    ] as unknown as (typeof appState)['events']
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container } = render(Entities)
    await settle()

    const buttons = [...container.querySelectorAll('.etable .rename-btn')]
    const placeholder = buttons.find((b) => b.textContent?.includes('click to name'))
    const named = buttons.find((b) => b.textContent?.includes('alex-desktop'))
    expect(placeholder?.classList.contains('unnamed')).toBe(true)
    expect(named?.classList.contains('unnamed')).toBe(false)
  })

  // #1158: an unknown MAC reads as the table's own em dash. It used to
  // say "private", which on a row for a public address (192.0.2.2) read as
  // a claim about the address rather than a value nothing here knows.
  it('elides a known MAC and falls back to the unknown-value dash', async () => {
    const { fetchDeviceMACs } = await import('../lib/api')
    vi.mocked(fetchDeviceMACs).mockResolvedValue([
      { mac: '2c:f0:5d:11:22:8a', firstSeen: '2025-01-01T00:00:00Z', lastSeen: new Date().toISOString(), lastIp: '10.0.10.2' },
    ])
    fetchEntities.mockResolvedValue([
      { type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] },
      { type: 'host', key: '10.0.30.12', label: 'guest-e8b2', tags: [] },
    ])
    const { container } = render(Entities)
    await settle()

    const rows = [...container.querySelectorAll('.etable tbody tr')]
    const named = rows.find((tr) => tr.textContent?.includes('alex-desktop'))
    const guest = rows.find((tr) => tr.textContent?.includes('guest-e8b2'))
    // name · zone · address · mac · first seen · last seen · marks
    expect(named?.children[3]?.textContent?.trim()).toBe('2c:f0:5d:…:8a')
    expect(guest?.children[3]?.textContent?.trim()).toBe('—')
    expect(container.textContent).not.toContain('private')
  })

  it('renames inline: click the name, edit, Enter saves', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: ['trusted'] }])
    const { container, getByText } = render(Entities)
    await settle()

    await fireEvent.click(getByText('alex-desktop'))
    await settle()
    const input = container.querySelector('.rename-input') as HTMLInputElement
    expect(input).toBeTruthy()
    await fireEvent.input(input, { target: { value: 'kais-desktop' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await settle()

    expect(upsertEntity).toHaveBeenCalledWith({ type: 'host', key: '10.0.10.2', label: 'kais-desktop', tags: ['trusted'] })
  })

  it('Esc cancels a rename without saving', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container, getByText } = render(Entities)
    await settle()

    await fireEvent.click(getByText('alex-desktop'))
    await settle()
    const input = container.querySelector('.rename-input') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'oops' } })
    await fireEvent.keyDown(input, { key: 'Escape' })
    await settle()

    expect(container.querySelector('.rename-input')).toBeNull()
    expect(upsertEntity).not.toHaveBeenCalled()
  })

  it('saves on blur, same as Enter -- and a blur that arrives after a cancel must not resurrect it', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container, getByText } = render(Entities)
    await settle()

    await fireEvent.click(getByText('alex-desktop'))
    await settle()
    let input = container.querySelector('.rename-input') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'kais-desktop' } })
    await fireEvent.blur(input)
    await settle()
    expect(upsertEntity).toHaveBeenCalledTimes(1)

    // A real browser can fire blur when Escape's cancel removes the
    // input's focus along with the element itself (jsdom does not
    // reproduce this, which is exactly why this is a direct call rather
    // than relying on fireEvent.keyDown to trigger it) -- that trailing
    // blur must be a no-op, not a second save carrying the stale draft.
    // Reopened by selector, not by its (still-mocked, unrefreshed) label
    // text -- there is only one row in this fixture.
    await fireEvent.click(container.querySelector('.rename-btn') as HTMLElement)
    await settle()
    input = container.querySelector('.rename-input') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'oops' } })
    await fireEvent.keyDown(input, { key: 'Escape' })
    await fireEvent.blur(input)
    await settle()
    expect(upsertEntity).toHaveBeenCalledTimes(1)
  })

  // v0.6.0 audit Lows, R8: saveRename cleared renamingKey before its
  // await and put it straight back on a refusal, with nothing checking
  // whether the operator had, by the time the refusal came back, already
  // started renaming a different row. A slow refusal for router A must
  // not reopen A's editor over whatever the operator is doing to router
  // B by then.
  it('a refused rename does not overwrite a rename already in progress on a different row', async () => {
    fetchEntities.mockResolvedValue([
      { type: 'host', key: '10.0.10.2', label: 'router-a', tags: [] },
      { type: 'host', key: '10.0.10.3', label: 'router-b', tags: [] },
    ])
    let settleFirst: (v: string | null) => void = () => {}
    vi.mocked(upsertEntity).mockReturnValueOnce(
      new Promise((resolve) => {
        settleFirst = resolve
      }),
    )
    const { container, getByText } = render(Entities)
    await settle()

    await fireEvent.click(getByText('router-a'))
    await settle()
    const inputA = container.querySelector('.rename-input') as HTMLInputElement
    await fireEvent.input(inputA, { target: { value: 'router-a-renamed' } })
    await fireEvent.keyDown(inputA, { key: 'Enter' })
    await settle()

    // A's save is still in flight. The operator moves on and starts
    // renaming a different row before it comes back.
    const rowB = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('router-b'))
    await fireEvent.click(rowB!.querySelector('.rename-btn') as HTMLElement)
    await settle()

    settleFirst('a name is already taken')
    await settle()

    // B's own editor is still the one open, and A's refusal never
    // resurfaced over it.
    expect(container.querySelectorAll('.rename-input')).toHaveLength(1)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(getByText('router-a')).toBeTruthy()
  })

  it('marks a host with an active new_device flag as a new talker, in the family ink', async () => {
    const { fetchDeviceMACs } = await import('../lib/api')
    vi.mocked(fetchDeviceMACs).mockResolvedValue([
      { mac: 'aa:bb:cc:dd:ee:ff', firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), lastIp: '10.0.10.7' },
    ])
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.7', label: 'laptop-anna', tags: [] }])
    flagsState.list = [
      {
        id: 'f1',
        type: 'new_device',
        target: 'aa:bb:cc:dd:ee:ff',
        detail: '',
        count: 1,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        cleared: false,
      },
    ]
    const { container } = render(Entities)
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('laptop-anna'))
    expect(row?.textContent).toContain('▲ new talker')
  })

  it('marks a watched host, and appends ring broken when its coverage has none', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.40.2', label: 'nas', tags: [] }])
    watchlistState.entries = [
      { id: 'w1', enabled: true, destIp: '10.0.40.2', createdAt: new Date().toISOString() },
    ]
    watchlistState.coverage = { w1: 'no-logging' }
    const { container } = render(Entities)
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('nas'))
    expect(row?.textContent).toContain('◉ watched')
    expect(row?.textContent).toContain('○ ring broken')
  })

  it('marks a host carrying open alarm-family flags as flagged', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.20.14', label: 'cam-porch', tags: [] }])
    flagsState.list = [
      {
        id: 'f2',
        type: 'critical_port',
        target: '10.0.20.14',
        detail: '',
        count: 1,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        cleared: false,
      },
    ]
    const { container } = render(Entities)
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('cam-porch'))
    expect(row?.textContent).toContain('✱ flagged')
    expect(row?.className).toContain('warn')
  })

  it('marks a host carrying two open alarm-family flags with the same single ✱, not a doubled one (#718)', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.20.14', label: 'cam-porch', tags: [] }])
    flagsState.list = [
      {
        id: 'f2',
        type: 'critical_port',
        target: '10.0.20.14',
        detail: '',
        count: 1,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        cleared: false,
      },
      {
        id: 'f3',
        type: 'known_bad_ip',
        target: '10.0.20.14',
        detail: '',
        count: 1,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        cleared: false,
      },
    ]
    const { container } = render(Entities)
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('cam-porch'))
    expect(row?.querySelector('.mk-flagged')?.textContent).toBe('✱ flagged')
  })

  // The whole marks column at once, over one small fixture. #690
  // replaced the per-row scan over flagsState.list and
  // watchlistState.entries with an index built once per change of that
  // state; this pins every key that index is built on, so a wrong key
  // shows up as a wrong mark rather than as a quiet miss:
  //  - a new_device flag matches on MAC regardless of case
  //  - an alarm-family flag matches after its ' -> port N' suffix
  //  - a cleared flag and a disabled watch mark nothing
  //  - an advisory-family (▲) flag is not an alarm
  //  - a watch matches on source MAC as well as destination/source IP,
  //    and only a no-logging watch says the ring is broken
  it('pins the marks for a mixed fixture of flags and watches (#690)', async () => {
    const { fetchDeviceMACs } = await import('../lib/api')
    const seen = { firstSeen: '2026-01-01T00:00:00Z', lastSeen: new Date().toISOString() }
    vi.mocked(fetchDeviceMACs).mockResolvedValue([
      { mac: 'AA:BB:CC:00:00:01', ...seen, lastIp: '10.0.50.1' },
      { mac: 'DE:AD:BE:EF:00:02', ...seen, lastIp: '10.0.50.2' },
    ])
    fetchEntities.mockResolvedValue([
      { type: 'host', key: '10.0.50.1', label: 'gate', tags: [] },
      { type: 'host', key: '10.0.50.2', label: 'nas-50', tags: [] },
      { type: 'host', key: '10.0.50.3', label: 'printer', tags: [] },
      { type: 'host', key: '10.0.50.4', label: 'desk', tags: [] },
    ])
    const flag = (id: string, type: FlagType, target: string, cleared = false): Flag => (flagFixture({
      id,
      type,
      target,
      detail: '',
      count: 1,
      ...seen,
      cleared,
    }))
    flagsState.list = [
      flag('n1', 'new_device', 'aa:bb:cc:00:00:01'),
      flag('a1', 'port_scan', '10.0.50.2 -> port 22'),
      flag('a2', 'critical_port', '10.0.50.1', true),
      flag('a3', 'activity_spike', '10.0.50.3'),
    ]
    watchlistState.entries = [
      { id: 'w1', enabled: true, source: { mac: 'de:ad:be:ef:00:02' }, createdAt: seen.firstSeen },
      { id: 'w2', enabled: false, destIp: '10.0.50.3', createdAt: seen.firstSeen },
      { id: 'w3', enabled: true, source: { ip: '10.0.50.4' }, createdAt: seen.firstSeen },
    ]
    watchlistState.coverage = { w1: 'no-logging', w2: 'no-logging', w3: 'covered' }
    const { container } = render(Entities)
    await settle()

    const marksOf = (label: string) => {
      const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) =>
        tr.textContent?.includes(label),
      )
      return [...(row?.querySelectorAll('.mk') ?? [])].map((m) => m.textContent)
    }
    expect(marksOf('gate')).toEqual(['▲ new talker'])
    expect(marksOf('nas-50')).toEqual(['◉ watched · ○ ring broken', '✱ flagged'])
    expect(marksOf('printer')).toEqual([])
    expect(marksOf('desk')).toEqual(['◉ watched'])
  })

  // Round 38 removed the hint under every view on the owner's word
  // ("Remove all these little descriptor lines on the entities views, I
  // don't want them"). Asserted as an absence so it cannot creep back.
  it('prints no descriptor line under the table', async () => {
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.table-hint')).toBeNull()
    expect(container.querySelector('.oghint')).toBeNull()
    expect(container.textContent).not.toContain('a name is yours to give')
  })
})

// The one fact the round-30 device-status strip carried that had no
// home once that strip became the router cards: a router that pushes
// without being registered. Rounds 37-38 make it a state of the dashed
// third slot rather than one more card in the fleet.
describe('Entities unregistered router (#804, moved from #802)', () => {
  const unregistered = [
    {
      id: 'disc-10.0.50.1',
      name: '10.0.50.1',
      configured: false,
      status: 'live',
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      sourceIp: '10.0.50.1',
      eventCount: 12,
      routerosVersion: '7.19.4',
    },
  ] as unknown as (typeof appState)['devices']

  it('draws it in the berth\'s slot, saying its lines are kept', async () => {
    appState.devices = unregistered
    const { container } = render(Entities)
    await settle()

    const card = container.querySelector('.fcard.unreg')
    expect(card).not.toBeNull()
    expect(card?.querySelector('.fhead b')?.textContent).toBe('10.0.50.1')
    expect(card?.querySelector('.fstate')?.textContent).toContain('PUSHING · UNDECLARED')
    expect(card?.textContent).toContain('RouterOS 7.19.4')
    expect(card?.textContent).toContain(
      'its lines are kept; it has no name until it is enrolled or declared in config.yaml',
    )
    expect(card?.textContent).not.toContain('UNREGISTERED')
    expect(card?.textContent).not.toContain('until it is registered')
  })

  it('calls a router the wizard enrolled enrolled, not unregistered', async () => {
    appState.devices = [
      {
        ...unregistered[0],
        id: 'enrolled-1',
        acceptedIp: '192.0.2.7',
        enrolledAt: new Date().toISOString(),
        registeredAt: new Date().toISOString(),
      },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    const card = container.querySelector('.fcard.unreg')
    expect(card).not.toBeNull()
    expect(card?.querySelector('.fstate')?.textContent).toContain('PUSHING · ENROLLED')
    expect(card?.textContent).toContain('enrolled by the wizard; not declared in config.yaml')
    expect(card?.textContent).not.toContain('UNREGISTERED')
    expect(card?.textContent).not.toContain('until it is registered')
  })

  // #1241: the setup line Fleet.svelte shows on every card was missing
  // here, on exactly the card most likely to need it -- a router
  // discovered by its own push and never declared in config.yaml is the
  // common case, and it is the one that has only ever been set up by
  // pasting the wizard's step 1.
  it('carries the same setup line Fleet shows, when the router reports one behind (#1241)', async () => {
    appState.devices = [
      { ...unregistered[0], setup: { standing: 'behind', scriptVersion: 1, currentVersion: 2 } },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.unreg')?.textContent).toContain(
      'setup behind · Re-enrol… gives the setup block to paste again',
    )
  })

  // #1846 behaviour 8: the line names Re-enrol…, so every card that
  // carries it has the button, declared or enrolled-only, for an admin
  // (and for a router that has never reported as much as one behind).
  describe('the setup line and Re-enrol… go together (#1846)', () => {
    const declared = (id: string, standing: string) => ({
      id,
      name: id,
      configured: true,
      status: 'live',
      lastSeen: new Date().toISOString(),
      sourceIp: '10.0.0.1',
      eventCount: 3,
      setup: { standing, scriptVersion: 4, currentVersion: 5 },
    })
    const enrolledOnly = (id: string, standing: string) => ({
      ...unregistered[0],
      id,
      name: id,
      acceptedIp: '192.0.2.7',
      enrolledAt: new Date().toISOString(),
      registeredAt: new Date().toISOString(),
      setup: { standing, scriptVersion: 4, currentVersion: 5 },
    })
    const LONG = (fact: string) => `${fact} · Re-enrol… gives the setup block to paste again`

    it('as admin, a declared card with either line also has Re-enrol…', async () => {
      appState.devices = [
        declared('edge-b', 'behind'),
        declared('edge-n', 'never reported'),
        declared('edge-c', 'current'),
      ] as unknown as (typeof appState)['devices']
      const { container, getByLabelText } = render(Entities)
      await settle()

      const text = (id: string) => [...container.querySelectorAll('.fcard')].find((c) => c.textContent?.includes(id))?.textContent ?? ''
      expect(text('edge-b')).toContain(LONG('setup behind'))
      expect(text('edge-n')).toContain(LONG('setup never reported'))
      expect(getByLabelText(/Re-enrol edge-b/)).toBeTruthy()
      expect(getByLabelText(/Re-enrol edge-n/)).toBeTruthy()
      // A current router says nothing about setup being behind.
      expect(text('edge-c')).not.toContain('setup behind')
      expect(text('edge-c')).not.toContain('setup never reported')
      for (const id of ['edge-b', 'edge-n', 'edge-c']) expect(text(id)).not.toMatch(/open setup|Run setup/)
    })

    it('as admin, an enrolled-only card with either line also has Re-enrol…', async () => {
      appState.devices = [
        enrolledOnly('enrolled-b', 'behind'),
        enrolledOnly('enrolled-n', 'never reported'),
      ] as unknown as (typeof appState)['devices']
      const { container, getByLabelText } = render(Entities)
      await settle()

      const cards = [...container.querySelectorAll('.fcard.unreg')]
      const card = (id: string) => cards.find((c) => c.textContent?.includes(id))
      expect(card('enrolled-b')?.textContent).toContain(LONG('setup behind'))
      expect(card('enrolled-n')?.textContent).toContain(LONG('setup never reported'))
      expect(card('enrolled-b')?.textContent).not.toMatch(/open setup|Run setup/)
      expect(getByLabelText(/Re-enrol enrolled-b/)).toBeTruthy()
      expect(getByLabelText(/Re-enrol enrolled-n/)).toBeTruthy()
    })

    // Behaviour 11: a push at the current version arrives as a new device
    // list; the card's line goes with it, no reload.
    it('the line is gone from the card, unreloaded, once the router reports the current version', async () => {
      appState.devices = [declared('edge-b', 'behind'), enrolledOnly('enrolled-b', 'never reported')] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()
      expect(container.textContent).toContain('setup behind')
      expect(container.textContent).toContain('setup never reported')

      appState.devices = [declared('edge-b', 'current'), enrolledOnly('enrolled-b', 'current')] as unknown as (typeof appState)['devices']
      await settle()
      expect(container.textContent).not.toContain('setup behind')
      expect(container.textContent).not.toContain('setup never reported')
    })

    it.each(['user', 'viewer'])('as %s, cards carry the bare fact and no Re-enrol…', async (role) => {
      authState.role = role as typeof authState.role
      appState.devices = [
        declared('edge-b', 'behind'),
        declared('edge-n', 'never reported'),
        enrolledOnly('enrolled-b', 'behind'),
      ] as unknown as (typeof appState)['devices']
      const { container } = render(Entities)
      await settle()

      const text = container.textContent ?? ''
      expect(text).toContain('setup behind')
      expect(text).toContain('setup never reported')
      expect(text).not.toContain('Re-enrol… gives')
      expect(text).not.toMatch(/open setup|Run setup/)
      for (const card of container.querySelectorAll('.fcard')) {
        for (const b of card.querySelectorAll('button')) expect(b.textContent).not.toContain('Re-enrol')
      }
      const dim = [...container.querySelectorAll('.frow.dim')].map((r) => r.textContent?.trim())
      expect(dim).toContain('setup behind')
      expect(dim).toContain('setup never reported')
    })
  })

  it('keeps the berth alongside it, collapsed, rather than giving way (#828)', async () => {
    appState.devices = unregistered
    const { container } = render(Entities)
    await settle()

    const cards = [...container.querySelectorAll('.fcards > .fcard')]
    expect(cards.some((c) => c.className.includes('unreg'))).toBe(true)
    const berth = container.querySelector('.fcard.berth')
    expect(berth).not.toBeNull()
    expect(berth?.className).not.toContain('open')
    // it's the last card in the row, after the unregistered one
    expect(cards.at(-1)?.className).toContain('berth')
  })

  it('still opens the ledger with an unregistered router already pushing (#828)', async () => {
    appState.devices = unregistered
    const { getByRole } = render(Entities)
    await settle()

    await fireEvent.click(getByRole('button', { name: 'Add a router' }))
    await settle()

    expect(wizardState.open).toBe(true)
    expect(wizardState.steps).toEqual(ROUTER_STEPS)
  })

  it('leaves the berth in place when every router is registered', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 3 },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.unreg')).toBeNull()
    expect(container.querySelector('.fcard.berth')).not.toBeNull()
  })

  // It is not one of the fleet's cards: an unregistered router has no
  // name and no zones, so drawing it as a live router card would claim
  // both.
  it('is not drawn as an ordinary router card', async () => {
    appState.devices = unregistered
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.live')).toBeNull()
  })
})

describe('Entities views (#804, rounds 37-38)', () => {
  it('draws three views with their counts, not tabs, with hosts underlined by default', async () => {
    fetchEntities.mockResolvedValue([
      { type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] },
      { type: 'port', key: '443', label: 'HTTPS', tags: [] },
    ])
    const { container, queryByRole } = render(Entities)
    await settle()

    // Not tabs: no tablist, and no tab furniture.
    expect(queryByRole('tablist')).toBeNull()
    expect(container.querySelectorAll('.tab').length).toBe(0)

    const views = [...container.querySelectorAll('#eviews [data-v]')]
    expect(views.map((v) => v.getAttribute('data-v'))).toEqual(['hosts', 'rules', 'ports'])
    expect(views.map((v) => v.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['hosts 1', 'rules 0', 'ports 1'])
    expect(views.filter((v) => v.classList.contains('on')).map((v) => v.getAttribute('data-v'))).toEqual(['hosts'])
  })

  it('switches the table under the views, keeping one table rather than three destinations', async () => {
    const { container } = render(Entities)
    await settle()

    const view = (name: string) => container.querySelector<HTMLButtonElement>(`#eviews [data-v="${name}"]`)!

    await fireEvent.click(view('ports'))
    await settle()
    expect([...container.querySelectorAll('.etable th')].map((th) => th.textContent)).toEqual([
      'name',
      'port',
      'last seen',
    ])
    expect(view('ports').classList.contains('on')).toBe(true)
    expect(view('hosts').classList.contains('on')).toBe(false)

    await fireEvent.click(view('hosts'))
    await settle()
    expect([...container.querySelectorAll('.etable th')].map((th) => th.textContent)).toEqual([
      'name',
      'zone',
      'address',
      'mac',
      'first seen',
      'last seen',
      'marks',
    ])
  })

  it('the views are buttons, so the keyboard reaches them', async () => {
    const { container } = render(Entities)
    await settle()

    for (const v of container.querySelectorAll('#eviews [data-v]')) {
      expect(v.tagName).toBe('BUTTON')
    }
  })
})

describe('Entities read-only viewer (#804)', () => {
  it('gives a viewer no rename affordance -- names are plain text, not buttons', async () => {
    authState.role = 'viewer'
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.rename-btn')).toBeNull()
    const name = container.querySelector('.etable td.k')
    expect(name?.textContent?.trim()).toBe('alex-desktop')
    expect(name?.querySelector('.static-name')).not.toBeNull()
  })

  // The whole point of the ratified grammar: the fact is said once, on
  // the account chip, and this page says nothing about it at all.
  it('says nothing about read-only on the page itself', async () => {
    authState.role = 'viewer'
    const { container } = render(Entities)
    await settle()

    expect(container.textContent?.toLowerCase()).not.toContain('read-only')
    expect(container.textContent?.toLowerCase()).not.toContain('admin')
  })

  it('still lets a user rename -- read-only is the viewer tier only', async () => {
    authState.role = 'user'
    fetchEntities.mockResolvedValue([{ type: 'host', key: '10.0.10.2', label: 'alex-desktop', tags: [] }])
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.rename-btn')).not.toBeNull()
  })
})

describe('Entities rules view (#681, reachable again since #804)', () => {
  it('lists a rule that has been pushed but has never fired as its own row, reading as never-fired rather than blank', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [filterRule({ chain: 'forward', action: 'drop', logPrefix: 'D|guest-block|' })],
    })
    fetchRules.mockResolvedValue([]) // nothing has ever fired

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('guest-block'))
    expect(row).toBeTruthy()
    expect(row?.textContent).toContain('forward')
    expect(row?.textContent).toContain('drop')
    expect(row?.textContent).toContain('has not fired')
  })

  it('shows a fired rule\'s last-fired time and folds in its saved name', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 1 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [filterRule({ chain: 'input', action: 'accept', logPrefix: 'A|lan-wan|' })],
    })
    const lastSeen = new Date(Date.now() - 5 * 60_000).toISOString()
    fetchRules.mockResolvedValue([{ rule: 'lan-wan', firstSeen: lastSeen, lastSeen, count: 12 }])
    fetchEntities.mockResolvedValue([{ type: 'rule', key: 'lan-wan', label: 'LAN to WAN', tags: [] }])

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('LAN to WAN'))
    expect(row).toBeTruthy()
    // Round 38's own idiom: a bare "5 m", no "ago" suffix (lib/format.ts).
    expect(row?.textContent).toMatch(/[45] m/)
    expect(row?.textContent).not.toContain('has not fired')
  })

  it('renames a never-fired rule inline, the same store and behaviour as a host', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({ available: true, rules: [filterRule({ logPrefix: 'A|lan-wan|' })] })

    const { container, getByRole, getByText } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    await fireEvent.click(getByText('lan-wan'))
    await settle()
    const input = container.querySelector('.rename-input') as HTMLInputElement
    expect(input).toBeTruthy()
    await fireEvent.input(input, { target: { value: 'LAN to WAN' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await settle()

    expect(upsertEntity).toHaveBeenCalledWith({ type: 'rule', key: 'lan-wan', label: 'LAN to WAN', tags: [] })
  })

  it('states a true, specific empty state when no router has pushed a rule table yet', async () => {
    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    expect(container.querySelector('.etable tbody')?.textContent).toContain(
      'No router has pushed a rule table yet — once one does, every rule it carries appears here, fired or not.',
    )
  })

  // #681 left an unlogged rule off the table entirely, reasoning that a
  // rule that can never fire under a label would be a dead end to show.
  // Rounds 37-38 overrule that: the rule is on the router and fires on
  // the router, so a rules view that omits it is not the rule table. It
  // appears, and it is simply not nameable.
  it('shows an unlogged rule by its router comment, with no rename affordance', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [filterRule({ log: false, logPrefix: '', comment: 'no logging on this one' })],
    })

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    const row = container.querySelector('.etable tbody tr')
    expect(row?.textContent).toContain('no logging on this one')
    expect(row?.querySelector('.rename-btn')).toBeNull()
    expect(row?.querySelector('.static-name')).not.toBeNull()
  })

  // The drawn case: no comment on the router at all, so the rule has no
  // name to show and states its number instead of going blank.
  it('shows a rule with no comment on the router by its number', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [filterRule({ ordinal: 17, log: false, logPrefix: '', comment: '' })],
    })

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^rules/ }))
    await settle()

    const row = container.querySelector('.etable tbody tr')
    expect(row?.textContent).toContain('#17 — no comment on the router')
    expect(row?.querySelector('.rename-btn')).toBeNull()
  })
})

describe('Entities ports view (#681, reachable again since #804)', () => {
  it('folds a discovered-but-unnamed port into the ports tab', async () => {
    appState.events = [
      { srcIp: '10.0.10.9', dstIp: '10.0.10.1', srcPort: 51413, dstPort: 443, time: new Date().toISOString(), receivedAt: Date.now() },
    ] as unknown as (typeof appState)['events']

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^ports/ }))
    await settle()

    expect(container.textContent).toContain('51413')
    expect(container.textContent).toContain('443')
    // Rounds 37-38: a port nobody has named shows a dash, not an
    // instruction -- the descriptor lines went with the hint lines.
    expect(container.textContent).toContain('— · unnamed')
    expect(container.textContent).not.toContain('click to name')
  })

  it('shows an already-named port by its label', async () => {
    fetchEntities.mockResolvedValue([{ type: 'port', key: '8384', label: 'syncthing', tags: [] }])

    const { container, getByRole } = render(Entities)
    await settle()
    await fireEvent.click(getByRole('button', { name: /^ports/ }))
    await settle()

    const row = [...container.querySelectorAll('.etable tbody tr')].find((tr) => tr.textContent?.includes('syncthing'))
    expect(row).toBeTruthy()
    expect(row?.textContent).toContain('8384')
  })
})

// #1170 (one device registry): a syslog source that matches no
// configured devices[].sourceIp, and that no single router's pushed
// address table claims, is no longer invented as a device row. It
// arrives in GET /api/devices' `unattributed` list and is drawn here as
// what it is -- a source, never a router. These tests are as much about
// what the card is NOT (no .unreg, no router vocabulary, no router
// count) as what it says.
describe('Entities unattributed sources (#1170)', () => {
  function source(over: Partial<UnattributedSource> = {}): UnattributedSource {
    return {
      address: '172.23.0.1',
      lines: 412,
      firstSeen: '2026-09-16T09:00:00Z',
      lastSeen: '2026-09-16T10:00:00Z',
      ...over,
    }
  }

  it('draws one card per unattributed source: what it is, how many lines it sent, and the fix', async () => {
    fetchUnattributedSources.mockResolvedValue([source()])
    const { container } = render(Entities)
    await settle()

    const cards = [...container.querySelectorAll('.fcard.unattr')]
    expect(cards).toHaveLength(1)
    const text = cards[0].textContent ?? ''
    // The card states the label's two halves in its own layout -- the
    // head names the address, the row underneath says what it means.
    expect(unattributedLabel(source())).toBe(
      'unattributed · 172.23.0.1 — syslog from an address no router has claimed',
    )
    expect(cards[0].querySelector('.fhead b')?.textContent).toBe('unattributed · 172.23.0.1')
    expect(text).toContain('syslog from an address no router has claimed')
    expect(text).toContain('412 lines seen')
    expect(text).toContain('first seen')
    expect(text).toContain(UNATTRIBUTED_FIX)
  })

  it('says "1 line seen", never "1 lines seen"', async () => {
    fetchUnattributedSources.mockResolvedValue([source({ lines: 1 })])
    const { container } = render(Entities)
    await settle()

    const text = container.querySelector('.fcard.unattr')?.textContent ?? ''
    expect(text).toContain('1 line seen')
    expect(text).not.toContain('1 lines seen')
  })

  it('is not drawn as a router: no .unreg card, no router card, and the chip says so', async () => {
    fetchUnattributedSources.mockResolvedValue([source()])
    const { container } = render(Entities)
    await settle()

    expect(container.querySelectorAll('.fcard.unreg')).toHaveLength(0)
    expect(container.querySelectorAll('.fcard.live')).toHaveLength(0)
    const card = container.querySelector('.fcard.unattr') as HTMLElement
    expect(card.classList.contains('unreg')).toBe(false)
    expect(card.querySelector('.fstate')?.textContent).toContain('NOT A ROUTER')
    expect(card.querySelector('.fstate')?.className).toContain('quiet')
    // None of the registered/unregistered router vocabulary.
    expect(card.textContent).not.toContain('PUSHING')
    expect(card.textContent).not.toContain('RouterOS')
  })

  it('carries the conflict explanation only when the server sends one', async () => {
    const explanation =
      'border-rb5009 and lab-crs have both pushed this address as their own, so nothing here can tell which of them sent these lines.'
    fetchUnattributedSources.mockResolvedValue([source({ explanation })])
    const { container } = render(Entities)
    await settle()
    expect(container.querySelector('.fcard.unattr')?.textContent).toContain(explanation)

    fetchUnattributedSources.mockResolvedValue([source()])
    const plain = render(Entities)
    await settle()
    expect(plain.container.querySelector('.fcard.unattr')?.textContent).not.toContain('both pushed this address')
  })

  it('leaves the row out entirely when the read fails', async () => {
    fetchUnattributedSources.mockRejectedValue(new Error('nope'))
    const { container } = render(Entities)
    await settle()

    expect(container.querySelectorAll('.fcard.unattr')).toHaveLength(0)
  })

  // #1269: App.svelte's global 5s device/stats poll reassigns
  // appState.devices to a brand-new array every tick regardless of
  // whether anything in it changed (a live router's rate/lastSeen
  // update every cycle). Re-reading the effect straight off that array
  // re-asked GET /api/devices a second time, every 5 seconds, purely to
  // read the `unattributed` field of the very response the poll's own
  // GET /api/devices had just downloaded.
  it('does not re-ask for the unattributed list on a poll tick that changes nothing about the fleet', async () => {
    const device = {
      id: 'rb5009',
      name: 'rb5009',
      configured: true,
      status: 'live',
      lastSeen: new Date().toISOString(),
      sourceIp: '10.0.0.1',
      eventCount: 3,
    }
    fetchUnattributedSources.mockResolvedValue([source()])
    appState.devices = [device] as unknown as (typeof appState)['devices']
    render(Entities)
    await settle()
    expect(fetchUnattributedSources).toHaveBeenCalledTimes(1)

    // A new array, same id/sourceIp/configured -- exactly what the
    // poll's wholesale replacement looks like when nothing about the
    // fleet moved (only eventCount changed here, which cannot turn a
    // source attributed or not).
    appState.devices = [{ ...device, eventCount: 4 }] as unknown as (typeof appState)['devices']
    await settle()
    expect(fetchUnattributedSources).toHaveBeenCalledTimes(1)

    // A real fleet change -- a second router shows up -- still asks
    // again.
    appState.devices = [
      device,
      { ...device, id: 'rb5010', sourceIp: '10.0.0.2' },
    ] as unknown as (typeof appState)['devices']
    await settle()
    expect(fetchUnattributedSources).toHaveBeenCalledTimes(2)
  })
})

// The refused senders (#1281) and Re-enrol… (#1284), both moved here
// from Fleet.svelte: an admin's deck answers the fleet view with the
// Entities card and never draws Fleet at all (deckCards.ts, #785),
// while GET /api/devices/refused is admin-only -- so on Fleet neither
// could be reached by anybody.
describe('Entities refused senders and Re-enrol (#1281, #1284)', () => {
  function refused(over: Partial<RefusedSender> = {}): RefusedSender {
    return {
      ip: '192.168.88.1',
      firstSeen: '2026-09-19T14:03:00Z',
      lastSeen: '2026-09-19T14:09:00Z',
      lines: 12,
      ...over,
    }
  }

  it('draws no refused card when nothing has been refused', async () => {
    fetchRefusedSenders.mockResolvedValue([])
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.refused')).toBeNull()
  })

  it('names each address, its lines and when it was seen -- and offers no way to accept it', async () => {
    fetchRefusedSenders.mockResolvedValue([refused()])
    const { container } = render(Entities)
    await settle()

    const card = container.querySelector('.fcard.refused')
    expect(card).not.toBeNull()
    const text = card?.textContent ?? ''
    expect(card?.querySelector('.fhead b')?.textContent).toBe('refused · 192.168.88.1')
    expect(text).toContain('syslog from an address no router is enrolled at')
    expect(text).toContain('12 lines')
    expect(text).toContain('Refused senders — logs from an address that is not enrolled are dropped.')
    // No accept control, by ruling: an address is accepted only by a
    // router presenting a one-time token.
    expect(card?.querySelector('button')).toBeNull()
    expect(text.toLowerCase()).not.toContain('accept it')
  })

  it('says "1 line", never "1 lines"', async () => {
    fetchRefusedSenders.mockResolvedValue([refused({ lines: 1 })])
    const { container } = render(Entities)
    await settle()

    expect(container.querySelector('.fcard.refused')?.textContent).toContain('1 line ·')
  })

  it('opens the router ledger at Send logs for one router, from its own card', async () => {
    appState.devices = [
      { id: 'edge-1', name: 'edge-1', configured: true, status: 'live', sourceIp: '10.0.0.1', eventCount: 3 },
    ] as unknown as (typeof appState)['devices']
    const { getByLabelText } = render(Entities)
    await settle()

    getByLabelText(/Re-enrol edge-1/).click()
    flushSync()

    expect(wizardState.open).toBe(true)
    expect(wizardState.steps).toEqual(ROUTER_STEPS)
    // Send logs is the second step of the router ledger.
    expect(wizardState.pane).toBe(2)
    expect(wizardState.ledgerDevice).toBe('edge-1')
  })

  // The unregistered-router card (a router the wizard itself added,
  // #1291) carries its own copy of the same Re-enrol control -- until
  // the #1291 audit's stage 5 finding, a second hand-pasted button
  // rather than one shared piece of markup, so nothing forced the two
  // to agree. This pins the previously-untested copy's behaviour and
  // its name-missing fallback (`d.name || d.sourceIp`), the one place
  // the two copies' aria-labels actually differ.
  it('opens the router ledger from the unregistered card too, falling back to sourceIp when unnamed', async () => {
    appState.devices = [
      {
        id: 'undeclared-1',
        name: '',
        configured: false,
        status: 'live',
        sourceIp: '10.0.0.9',
        firstSeen: new Date().toISOString(),
        eventCount: 1,
      },
    ] as unknown as (typeof appState)['devices']
    const { getByLabelText } = render(Entities)
    await settle()

    getByLabelText(/Re-enrol 10\.0\.0\.9/).click()
    flushSync()

    expect(wizardState.open).toBe(true)
    expect(wizardState.pane).toBe(2)
    expect(wizardState.ledgerDevice).toBe('undeclared-1')
  })

  // A user tier reaches this screen but not the endpoint (admin-only),
  // so it must not ask -- and #657's grammar is absent, not disabled.
  // The berth goes with them: POST /api/devices is admin-only too, so a
  // user who could open it would name a router, press Next and meet a
  // 403 with nothing to do about it.
  it('asks for nothing and draws no add-or-enrol affordance below admin', async () => {
    authState.role = 'user'
    fetchRefusedSenders.mockClear()
    appState.devices = [
      { id: 'edge-1', name: 'edge-1', configured: true, status: 'live', sourceIp: '10.0.0.1', eventCount: 3 },
    ] as unknown as (typeof appState)['devices']
    const { container } = render(Entities)
    await settle()

    expect(fetchRefusedSenders).not.toHaveBeenCalled()
    expect(container.querySelector('.fcard.refused')).toBeNull()
    expect(container.querySelector('.row-action')).toBeNull()
    expect(container.querySelector('.berth-trigger')).toBeNull()
  })

  // #1630 part 2: App.svelte's 5s poll replaces appState.devices with a
  // new array every tick, equal or not. The refused cards must follow
  // the server's list across those polls without a remount.
  describe('across the 5-second poll (#1630)', () => {
    const device = {
      id: 'edge-1',
      name: 'edge-1',
      configured: true,
      status: 'live',
      sourceIp: '10.0.0.1',
      eventCount: 3,
    }
    const poll = () => {
      // An equal copy: nothing about the fleet changed.
      appState.devices = [{ ...device }] as unknown as (typeof appState)['devices']
    }
    const cards = (c: HTMLElement) =>
      Array.from(c.querySelectorAll('.fcard.refused .fhead b')).map((b) => b.textContent)
    const deferred = <T,>() => {
      let resolve!: (v: T) => void
      let reject!: (e: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }

    beforeEach(() => {
      appState.devices = [{ ...device }] as unknown as (typeof appState)['devices']
    })

    it('shows a newly refused address at the next poll, without a remount', async () => {
      fetchRefusedSenders.mockResolvedValue([])
      const { container } = render(Entities)
      await settle()
      expect(cards(container)).toEqual([])

      fetchRefusedSenders.mockResolvedValue([refused({ ip: '192.0.2.7' })])
      poll()
      await settle()

      expect(cards(container)).toEqual(['refused · 192.0.2.7'])
    })

    it('takes a card away at the next poll once the server stops listing it', async () => {
      fetchRefusedSenders.mockResolvedValue([refused({ ip: '192.0.2.7' })])
      const { container } = render(Entities)
      await settle()
      expect(cards(container)).toEqual(['refused · 192.0.2.7'])

      fetchRefusedSenders.mockResolvedValue([])
      poll()
      await settle()

      expect(cards(container)).toEqual([])
    })

    it('keeps the newer answer when an older read answers after it', async () => {
      const older = deferred<RefusedSender[]>()
      fetchRefusedSenders.mockReturnValueOnce(older.promise)
      fetchRefusedSenders.mockResolvedValue([refused({ ip: '192.0.2.8' })])
      const { container } = render(Entities)
      await settle()

      poll()
      await settle()
      expect(cards(container)).toEqual(['refused · 192.0.2.8'])

      older.resolve([refused({ ip: '192.0.2.9' })])
      await settle()

      expect(cards(container)).toEqual(['refused · 192.0.2.8'])
    })

    it('keeps the newer answer when an older read fails after it succeeded', async () => {
      const older = deferred<RefusedSender[]>()
      fetchRefusedSenders.mockReturnValueOnce(older.promise)
      fetchRefusedSenders.mockResolvedValue([refused({ ip: '192.0.2.8' })])
      const { container } = render(Entities)
      await settle()

      poll()
      await settle()
      expect(cards(container)).toEqual(['refused · 192.0.2.8'])

      older.reject(new Error('network down'))
      await settle()

      expect(cards(container)).toEqual(['refused · 192.0.2.8'])
    })

    it('leaves the cards in place when a read during a poll fails', async () => {
      fetchRefusedSenders.mockResolvedValue([refused({ ip: '192.0.2.7' })])
      const { container } = render(Entities)
      await settle()
      expect(cards(container)).toEqual(['refused · 192.0.2.7'])

      fetchRefusedSenders.mockRejectedValue(new Error('network down'))
      poll()
      await settle()

      // The poll did ask, and its failure took nothing away.
      expect(fetchRefusedSenders).toHaveBeenCalledTimes(2)
      expect(cards(container)).toEqual(['refused · 192.0.2.7'])
    })

    it('never asks below admin, not even after a poll', async () => {
      authState.role = 'user'
      fetchRefusedSenders.mockClear()
      const { container } = render(Entities)
      await settle()
      poll()
      await settle()

      expect(fetchRefusedSenders).not.toHaveBeenCalled()
      expect(cards(container)).toEqual([])
    })
  })
})

// #1540 (C4): a refused rename and a refused router removal go through the
// shared failure line, with a "Could not <verb> <thing>:" lead-in.
describe('rename and delete failures use the shared failure line (#1540 C4)', () => {
  it('a refused rename', async () => {
    fetchEntities.mockResolvedValue([{ type: 'host', key: '192.0.2.2', label: 'router-a', tags: [] }])
    vi.mocked(upsertEntity).mockResolvedValue('a name is already taken')
    const { container, getByText, getByRole } = render(Entities)
    await settle()

    await fireEvent.click(getByText('router-a'))
    await settle()
    const input = container.querySelector('.rename-input') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'router-b' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await settle()

    const line = getByRole('alert')
    expect(line.textContent?.trim()).toMatch(/^Could not [a-z]+ .+: a name is already taken$/)
    expect(line.classList.contains('failure-line')).toBe(true)
  })

  it('a refused router removal', async () => {
    deleteDevice.mockResolvedValue('device: this device is declared in config.yaml; remove it there instead')
    appState.devices = [
      {
        id: 'rb5009',
        name: 'rb5009',
        configured: false,
        status: 'live',
        lastSeen: new Date().toISOString(),
        firstSeen: new Date().toISOString(),
        sourceIp: '192.0.2.1',
        eventCount: 3,
      } as Device,
    ]
    const { getByLabelText, getByText, getByRole } = render(Entities)
    await settle()
    getByLabelText(/Remove rb5009/).click()
    flushSync()
    getByText('Remove it').click()
    await settle()

    const line = getByRole('alert')
    expect(line.textContent?.trim()).toMatch(
      /^Could not [a-z]+ .+: device: this device is declared in config.yaml; remove it there instead$/,
    )
    expect(line.classList.contains('failure-line')).toBe(true)
  })
})

describe('Entities router rule count skips the fasttrack dummy rule (#1590)', () => {
  it('counts the operator rules only, with the dummy row first in the table', async () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [
        filterRule({ ordinal: 0, action: 'passthrough', comment: 'special dummy rule to show fasttrack counters', logPrefix: '', log: false, dynamic: true }),
        filterRule({ ordinal: 1, logPrefix: 'A|lan-wan|' }),
      ],
    })
    const { container } = render(Entities)
    await settle()
    const card = container.querySelector('.fcard')
    expect(card?.textContent).toMatch(/· 1 rule(?!s)/)
    expect(card?.textContent).not.toContain('2 rules')
  })
})

describe('Entities rules tab leaves out the fasttrack dummy rule (#1606 A5-F1)', () => {
  const live = () => {
    appState.devices = [
      { id: 'rb5009', name: 'rb5009', configured: true, status: 'live', lastSeen: new Date().toISOString(), sourceIp: '10.0.0.1', eventCount: 0 },
    ] as unknown as (typeof appState)['devices']
  }
  const rulesTab = async () => {
    const view = render(Entities)
    await settle()
    await fireEvent.click(view.getByRole('button', { name: /^rules/ }))
    await settle()
    return view
  }

  it("does not list RouterOS's own dummy row, and still lists the operator's rule beside it", async () => {
    live()
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [
        filterRule({ ordinal: 0, action: 'passthrough', comment: 'special dummy rule to show fasttrack counters', logPrefix: '', log: false, dynamic: true }),
        filterRule({ ordinal: 1, comment: 'allow lan out', logPrefix: '', log: false }),
      ],
    })
    const { container } = await rulesTab()
    const rows = [...container.querySelectorAll('.etable tbody tr')]
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('allow lan out')
    expect(container.textContent).not.toContain('special dummy rule')
  })

  it("still lists a user's own fasttrack rule", async () => {
    live()
    fetchRouterRules.mockResolvedValue({
      available: true,
      rules: [
        filterRule({ ordinal: 1, action: 'fasttrack-connection', comment: 'my fasttrack', logPrefix: '', log: false, dynamic: false }),
      ],
    })
    const { container } = await rulesTab()
    const rows = [...container.querySelectorAll('.etable tbody tr')]
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('my fasttrack')
  })
})
