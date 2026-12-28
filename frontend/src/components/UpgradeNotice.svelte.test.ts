// SPDX-License-Identifier: AGPL-3.0-only
//
// #1240: after an upgrade the operator has to paste the certificate step again on each
// router. These pin the copy, the two controls, who sees the line, and
// the two rules that take it away -- `done`, and (#1241) a fleet that
// has caught up on its own.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load down the appState import chain.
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

import { authState } from '../lib/auth.svelte'
import { appState } from '../lib/state.svelte'
import { upgradeState } from '../lib/upgrade.svelte'
import { wizardState } from '../lib/wizard.svelte'
import type { Device } from '../lib/types'
import UpgradeNotice from './UpgradeNotice.svelte'

const fetchMock = vi.fn()

// dev is one router as the device list carries it: id, name, and where
// its setup stands.
function dev(id: string, standing: 'behind' | 'never reported' | 'current', name = id): Device {
  return {
    id,
    name,
    configured: true,
    status: 'live',
    sourceIp: '192.0.2.10',
    eventCount: 3,
    setup: { standing, scriptVersion: standing === 'current' ? 5 : 4, currentVersion: 5 },
  } as unknown as Device
}

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  flushSync()
}

// upgrade builds one server answer, defaulting to the shape the notice
// shows for: a real crossing, unacknowledged, with no router having
// reported yet.
function upgrade(over: Record<string, unknown> = {}) {
  return {
    previous: 'v0.4.0',
    current: 'v0.5.0',
    noticedAt: '2026-09-15T10:00:00Z',
    acknowledged: false,
    routers: { behind: 0, total: 0, reported: 0 },
    ...over,
  }
}

function serve(body: unknown) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => body })
}

beforeEach(() => {
  cleanup()
  vi.restoreAllMocks()
  fetchMock.mockReset()
  serve(upgrade())
  vi.stubGlobal('fetch', fetchMock)
  authState.role = 'admin'
  appState.devices = []
  appState.view = 'fall'
  wizardState.reset()
  upgradeState.upgrade = null
  // ensureLoaded only ever fetches once per process, so it is reset
  // between tests (#1520: the store's own reset(), not its private latch).
  upgradeState.reset()
})

describe('the upgrade notice', () => {
  it('says what happened and what to do, with both controls', async () => {
    const { container, getByText, queryByText } = render(UpgradeNotice)

    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())
    expect(container.querySelector('.line')?.textContent).toBe(
      'upgraded from v0.4.0 · routers set up before it need the setup block pasted again · Re-enrol… on each gives it',
    )
    // No device list yet: the way on is the routers, not one router.
    expect(getByText('show routers')).toBeTruthy()
    expect(queryByText('open setup')).toBeNull()
    expect(getByText('done')).toBeTruthy()
  })

  it('counts the routers still on the old setup once they report', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    const { container } = render(UpgradeNotice)

    await waitFor(() =>
      expect(container.querySelector('.line')?.textContent).toBe(
        'upgraded from v0.4.0 · 2 of 3 routers still on the old setup · Re-enrol… on each gives the setup block to paste again',
      ),
    )
    // Every router has reported, so the count is the truth and the line
    // will clear itself as they catch up: `done` would dismiss the work
    // rather than finish it, and is not offered.
    expect(container.querySelector('.done')).toBeNull()
  })

  it('still offers done while some router has never reported', async () => {
    serve(upgrade({ routers: { behind: 3, total: 3, reported: 1 } }))
    const { container } = render(UpgradeNotice)

    await waitFor(() => expect(container.querySelector('.done')).toBeTruthy())
  })

  it('done tells the server and takes the line away', async () => {
    const { container, getByText } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    serve(upgrade({ acknowledged: true }))
    getByText('done').click()

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/upgrade/acknowledge', expect.objectContaining({ method: 'POST' })),
    )
    await waitFor(() => expect(container.querySelector('.banner')).toBeNull())
  })

  it('stays away once every router reports the current setup', async () => {
    serve(upgrade({ routers: { behind: 0, total: 3, reported: 3 } }))
    const { container } = render(UpgradeNotice)

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.querySelector('.banner')).toBeNull()
  })

  it('says nothing on a first install', async () => {
    serve(upgrade({ previous: '' }))
    const { container } = render(UpgradeNotice)

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.querySelector('.banner')).toBeNull()
  })

  it('is an admin’s line: a viewer sees nothing and asks for nothing', async () => {
    authState.role = 'viewer'
    const { container } = render(UpgradeNotice)

    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(container.querySelector('.banner')).toBeNull()
  })

  // #1846 behaviour 14: not even when the fleet changes under a viewer.
  it('never shows a viewer the line, nor re-reads it, as routers change', async () => {
    authState.role = 'viewer'
    appState.devices = [dev('edge-1', 'behind')]
    const { container } = render(UpgradeNotice)
    await settle()

    appState.devices = [dev('edge-1', 'current')]
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(container.querySelector('.banner')).toBeNull()
    expect(container.textContent).not.toContain('show routers')
    expect(container.textContent).not.toContain('re-enrol…')
  })
})

// #1846: the button goes where the admin can use it. One router that is
// behind (or never reported), and the server agrees: straight to that
// router's Re-enrol…. Anything else: to the routers, where each card
// says so and has its own Re-enrol….
describe('the upgrade notice, its button (#1846)', () => {
  const press = (container: HTMLElement) =>
    (container.querySelector('.actions .link') as HTMLButtonElement).click()

  it('offers re-enrol… for the one router that is behind, and opens its re-enrol on press', async () => {
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 2 } }))
    appState.devices = [dev('edge-1', 'behind', 'Edge One'), dev('edge-2', 'current')]
    const openReEnrol = vi.spyOn(wizardState, 'openReEnrol')
    const { container, getByLabelText } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    const button = container.querySelector('.actions .link') as HTMLButtonElement
    expect(button.textContent?.trim()).toBe('re-enrol…')
    expect(getByLabelText('Re-enrol Edge One — get the setup block to paste again')).toBe(button)
    // The router's name is in the spoken label only, never in the words
    // on screen, so the line cannot crowd on a phone.
    expect(button.textContent).not.toContain('Edge One')

    press(container)
    flushSync()
    expect(openReEnrol).toHaveBeenCalledWith('edge-1')
    expect(wizardState.open).toBe(true)
    expect(wizardState.ledgerDevice).toBe('edge-1')
    expect(wizardState.reEnrolling).toBe(true)
  })

  it('does the same for the one router that has never reported', async () => {
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 1 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'never reported', 'Edge Two')]
    const openReEnrol = vi.spyOn(wizardState, 'openReEnrol')
    const { container, getByLabelText } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('re-enrol…')
    expect(getByLabelText('Re-enrol Edge Two — get the setup block to paste again')).toBeTruthy()

    press(container)
    flushSync()
    expect(openReEnrol).toHaveBeenCalledWith('edge-2')
    expect(wizardState.open).toBe(true)
    expect(wizardState.ledgerDevice).toBe('edge-2')
  })

  it('offers show routers when several are not current, and opens Entities, not the wizard', async () => {
    serve(upgrade({ routers: { behind: 2, total: 4, reported: 3 } }))
    appState.devices = [
      dev('edge-1', 'behind'),
      dev('edge-2', 'never reported'),
      dev('edge-3', 'current'),
      dev('edge-4', 'current'),
    ]
    appState.view = 'fall'
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('show routers')

    press(container)
    flushSync()
    expect(appState.view).toBe('entities')
    expect(wizardState.open).toBe(false)
  })

  it('offers show routers when the server counts behind but no router in the list is', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'current')]
    appState.view = 'fall'
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('show routers')
    press(container)
    flushSync()
    expect(appState.view).toBe('entities')
    expect(wizardState.open).toBe(false)
  })

  it('offers show routers when the device list is empty', async () => {
    serve(upgrade({ routers: { behind: 1, total: 1, reported: 1 } }))
    appState.devices = []
    appState.view = 'fall'
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('show routers')
    press(container)
    flushSync()
    expect(appState.view).toBe('entities')
    expect(wizardState.open).toBe(false)
  })

  it('offers show routers when the server count disagrees with the one router behind', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('show routers')
  })

  it('offers show routers when the server counts no routers at all', async () => {
    serve(upgrade({ routers: { behind: 0, total: 0, reported: 0 } }))
    appState.devices = [dev('edge-1', 'behind')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('show routers')
  })

  // Behaviour 12: `done` exactly as before.
  it('offers done when some router has never reported, and not when all have and one is behind', async () => {
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 1 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'never reported')]
    const first = render(UpgradeNotice)
    await waitFor(() => expect(first.container.querySelector('.done')).toBeTruthy())
    cleanup()

    upgradeState.reset()
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 2 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'behind')]
    const second = render(UpgradeNotice)
    await waitFor(() => expect(second.container.querySelector('.banner')).toBeTruthy())
    expect(second.container.querySelector('.done')).toBeNull()
  })
})

// #1846 decision 6 (behaviour 11, the top line): the line re-reads itself
// when the set of router id and standing pairs changes after the first
// load; no timer, no new endpoint.
describe('the upgrade notice re-reads itself (#1846)', () => {
  const reads = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/upgrade').length

  it('does not re-read on first load, nor when only unrelated fields change', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())
    await settle()
    expect(reads()).toBe(1)

    appState.devices = appState.devices.map((d) => ({ ...d, eventCount: d.eventCount + 5 }))
    await settle()
    expect(reads()).toBe(1)
  })

  it('re-reads when a router goes from behind to current, and the count falls without a reload', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers'))

    serve(upgrade({ routers: { behind: 1, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    await waitFor(() => expect(container.querySelector('.line')?.textContent).toContain('1 of 3 routers'))
    expect(reads()).toBe(2)
    // One router left, and the server agrees: the button goes to it.
    expect(container.querySelector('.actions .link')?.textContent?.trim()).toBe('re-enrol…')
  })

  it('takes the line away when the last router catches up', async () => {
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 2 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    serve(upgrade({ routers: { behind: 0, total: 2, reported: 2 } }))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'current')]
    await waitFor(() => expect(container.querySelector('.banner')).toBeNull())
  })

  it('re-reads when a router appears or disappears from the list', async () => {
    serve(upgrade({ routers: { behind: 1, total: 2, reported: 2 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.banner')).toBeTruthy())

    appState.devices = [dev('edge-1', 'behind')]
    await waitFor(() => expect(reads()).toBe(2))
  })

  it('keeps the old line when the re-read is rejected', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers'))

    fetchMock.mockRejectedValue(new Error('network down'))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    await waitFor(() => expect(reads()).toBe(2))
    await settle()
    expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers')
    expect(container.querySelector('.banner')).toBeTruthy()
  })

  it('keeps the old line while a slow re-read is out, and when it then fails', async () => {
    serve(upgrade({ routers: { behind: 2, total: 3, reported: 3 } }))
    appState.devices = [dev('edge-1', 'behind'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    const { container } = render(UpgradeNotice)
    await waitFor(() => expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers'))

    let fail: (e: unknown) => void = () => {}
    fetchMock.mockReturnValue(new Promise((_, rej) => (fail = rej)))
    appState.devices = [dev('edge-1', 'current'), dev('edge-2', 'behind'), dev('edge-3', 'current')]
    await waitFor(() => expect(reads()).toBe(2))
    expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers')
    fail(new Error('timed out'))
    await settle()
    expect(container.querySelector('.line')?.textContent).toContain('2 of 3 routers')
  })
})
