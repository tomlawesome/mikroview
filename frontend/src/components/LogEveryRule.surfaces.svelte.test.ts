// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (ADR-0008 M3, chunk 3), from .agents/specs/1763-theme-pack-contract.md section 3 alone. LogEveryRule names no
// theme: under `surfaces: 'separate'` in the applied theme's parts the page is two surfaces side by side (`lcols`: the
// export on the left in an `lpane` with its `h2`, what comes back on the right, with the "Nothing yet" note until there
// is a result); the rules sit in one list wrapper (`lrows`); Analyse is `act`; the result heading is an `h3.ldark` with an
// empty `i.hatch`; the render controls are one row (`lrender`) with Copy inside the commands' well. `lpick` is on the
// pick field under every theme. No option set: one card, the `h4`, `.primary`, as today.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/svelte'

vi.mock('../lib/api', () => ({
  fetchRouterRules: vi.fn(),
  fetchCoverageDeclarations: vi.fn(),
  fetchTuneLoggingAnalyse: vi.fn(),
  fetchTuneLoggingRender: vi.fn(),
}))
vi.mock('../lib/clipboard', () => ({
  copyToClipboard: vi.fn().mockResolvedValue(true),
}))
vi.mock('../lib/export', () => ({
  downloadText: vi.fn(),
}))

import { fetchCoverageDeclarations, fetchRouterRules, fetchTuneLoggingAnalyse, fetchTuneLoggingRender } from '../lib/api'
import { copyToClipboard } from '../lib/clipboard'
import { appState } from '../lib/state.svelte'
import { policyState } from '../lib/policy.svelte'
import { coverageState } from '../lib/coverage.svelte'
import { logEveryRuleNavState } from '../lib/logEveryRuleNav.svelte'
import { logEveryRuleWorkState } from '../lib/logEveryRuleWork.svelte'
import { themeState } from '../lib/theme.svelte'
import { themeLoader } from '../themes/loader.svelte'
import { surfaceParts } from '../themes/testTheme/slots'
import type { Device, TuneLoggingAnalyseResponse, TuneLoggingRenderResponse } from '../lib/types'
import LogEveryRule from './LogEveryRule.svelte'

function device(over: Partial<Device> = {}): Device {
  return {
    id: 'edge-1',
    name: 'edge-1',
    sourceIp: '192.0.2.1',
    configured: true,
    firstSeen: '2026-08-01T00:00:00Z',
    lastSeen: '2026-09-03T00:00:00Z',
    eventCount: 100,
    acceptedIp: '',
    nameSource: 'none',
    enrolment: { pending: false },
    status: 'live',
    ...over,
  }
}

// The contract's own §3 sample, plus a second, non-dark rule to exercise
// the collapsed group.
function analyseResponse(over: Partial<TuneLoggingAnalyseResponse> = {}): TuneLoggingAnalyseResponse {
  return {
    ready: true,
    observing: { since: '2026-09-01T10:00:00Z', hours: 51 },
    routeros: { version: '7.24.1', standing: 'reviewed', dialect: 'a' },
    rules: [
      {
        id: 3,
        chain: 'forward',
        action: 'accept',
        comment: 'lan to wan',
        inInterface: 'bridge',
        outInterface: 'ether1',
        inInterfaceList: '',
        outInterfaceList: '',
        boundary: 'bridge|ether1',
        crossesDark: true,
        everyPacket: false,
        log: false,
        logPrefix: '',
        prefix: 'A|lan-to-wan|',
        renames: false,
        packets: 41230,
        bytes: 8817212,
        countersKnown: true,
        line: 41,
      },
      {
        id: 7,
        chain: 'forward',
        action: 'drop',
        comment: 'block guest to lan',
        inInterface: 'guest',
        outInterface: 'bridge',
        inInterfaceList: '',
        outInterfaceList: '',
        boundary: 'guest|bridge',
        crossesDark: false,
        everyPacket: false,
        log: true,
        logPrefix: 'D|drop|',
        prefix: 'D|block-guest|',
        renames: false,
        packets: 0,
        bytes: 0,
        countersKnown: false,
        line: 55,
      },
    ],
    rejected: null,
    ...over,
  }
}

function renderResponse(over: Partial<TuneLoggingRenderResponse> = {}): TuneLoggingRenderResponse {
  return {
    annotated: 'ANNOTATED EXPORT TEXT',
    commands: '/ip firewall filter set [find comment="lan to wan"] log=yes log-prefix="A|lan-to-wan|"',
    changed: 1,
    routeros: { version: '7.24.1', standing: 'reviewed', dialect: 'a' },
    ...over,
  }
}

// A miniature export with two `add` lines under /ip firewall filter --
// enough for the zone's own rule count to be a number worth asserting.
const EXPORT_TEXT = [
  '# 2026/09/01 10:00:00 by RouterOS 7.24.1',
  '/ip firewall filter',
  'add action=accept chain=forward comment="lan to wan"',
  'add action=drop chain=forward comment="block guest to lan"',
  '',
].join('\n')

function zoneOf(container: HTMLElement): HTMLElement {
  return container.querySelector('.drop') as HTMLElement
}

async function pasteExport(container: HTMLElement, text = EXPORT_TEXT) {
  const evt = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(evt, 'clipboardData', { value: { getData: () => text } })
  await fireEvent(zoneOf(container), evt)
}

async function typeExport(container: HTMLElement, text = EXPORT_TEXT) {
  await pasteExport(container, text)
  await waitFor(() => expect(zoneOf(container).classList.contains('filled')).toBe(true))
}

async function clickAnalyse() {
  await fireEvent.click(screen.getByRole('button', { name: 'Analyse' }))
}


beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchRouterRules).mockResolvedValue({ available: false, rules: [] })
  vi.mocked(fetchCoverageDeclarations).mockResolvedValue([])
  vi.mocked(copyToClipboard).mockResolvedValue(true)
  appState.devices = [device()]
  policyState.pushed = []
  policyState.byDevice = {}
  policyState.anyPushed = false
  coverageState.declarations = []
  logEveryRuleNavState.pending = null
  logEveryRuleWorkState.reset()
  themeLoader.reset()
})
afterEach(() => {
  cleanup()
  themeLoader.reset()
  themeState.id = 'atlas'
  themeState.chosen = 'atlas'
})

async function analyseFixture() {
  vi.mocked(fetchTuneLoggingAnalyse).mockResolvedValue(analyseResponse())
  const view = render(LogEveryRule)
  await typeExport(view.container)
  await clickAnalyse()
  await waitFor(() => expect(view.container.querySelector('.rules')).not.toBeNull())
  return view
}

describe("LogEveryRule with surfaces: 'separate' (#1764)", () => {
  beforeEach(() => {
    themeLoader.parts = surfaceParts
  })

  it('two .lpane side by side in .lcols: the export on the left, what comes back on the right', () => {
    const { container } = render(LogEveryRule)
    const cols = container.querySelector('.lcols')
    expect(cols, 'no .lcols').not.toBeNull()
    const panes = cols!.querySelectorAll(':scope > .lpane')
    expect(panes).toHaveLength(2)
    expect(panes[0].querySelector('h2')).not.toBeNull()
    expect(panes[0].querySelector('.drop')).not.toBeNull()
    expect(panes[1].querySelector('.drop')).toBeNull()
  })

  it('the "Nothing yet" note shows in the right pane before a result', () => {
    const { container } = render(LogEveryRule)
    const right = container.querySelectorAll('.lcols > .lpane')[1]
    expect(right.querySelector('.note')?.textContent).toMatch(/^Nothing yet/)
  })

  it('analysing puts the rules in the right pane under an h3.ldark with an empty i.hatch, in one .lrows list', async () => {
    const { container } = await analyseFixture()
    const panes = container.querySelectorAll('.lcols > .lpane')
    expect(panes[0].querySelector('.rules')).toBeNull()
    const rules = panes[1].querySelector('.rules')!
    expect(rules).not.toBeNull()
    const h3 = rules.querySelector('h3.ldark')
    expect(h3, 'no h3.ldark').not.toBeNull()
    expect(h3!.querySelector('i.hatch')).not.toBeNull()
    expect(h3!.querySelector('i.hatch')!.textContent).toBe('')
    expect(rules.querySelector('h4')).toBeNull()
    expect(panes[1].querySelectorAll('.lrows')).toHaveLength(1)
    expect(panes[1].querySelector('.lrows')!.textContent).toContain('lan to wan')
    expect(panes[1].querySelector('.note')?.textContent ?? '').not.toMatch(/^Nothing yet/)
  })

  it('Analyse is .act, not .primary', () => {
    render(LogEveryRule)
    const btn = screen.getByRole('button', { name: 'Analyse' })
    expect(btn.classList.contains('act')).toBe(true)
    expect(btn.classList.contains('primary')).toBe(false)
  })

  it('after rendering, the controls are one .lrender row and Copy sits inside the commands\' well', async () => {
    vi.mocked(fetchTuneLoggingRender).mockResolvedValue(renderResponse())
    const { container } = await analyseFixture()
    await fireEvent.click(screen.getByRole('button', { name: /^Render/ }))
    await waitFor(() => expect(container.querySelector('.lrender .ldone')).not.toBeNull())
    expect(container.querySelectorAll('.lrender')).toHaveLength(1)
    const well = container.querySelector('.lsheet')!
    expect(well, 'no commands well').not.toBeNull()
    expect(well.querySelector('pre')?.textContent).toContain('/ip firewall filter set')
    expect(well.textContent).toContain('Copy')
  })

  it('the pick field carries .lpick', () => {
    appState.devices = [device(), device({ id: 'edge-2', name: 'edge-2' })]
    const { container } = render(LogEveryRule)
    expect(container.querySelector('.field.lpick #ler-device')).not.toBeNull()
  })
})

describe('LogEveryRule with no option set is Atlas II (#1764)', () => {
  it('one card (.opanel), no .lcols or .lpane, the "log every rule" h3, no "Nothing yet" note', () => {
    const { container } = render(LogEveryRule)
    expect(container.querySelector('.lcols')).toBeNull()
    expect(container.querySelector('.lpane')).toBeNull()
    expect(container.querySelectorAll('.opanel')).toHaveLength(1)
    expect(container.querySelector('.og h3')?.textContent).toBe('log every rule')
    expect(container.textContent).not.toContain('Nothing yet')
  })

  it('analysing gives the h4, no .ldark or .hatch, no .lrows, and Analyse is .primary', async () => {
    const { container } = await analyseFixture()
    expect(container.querySelector('.rules h4')).not.toBeNull()
    expect(container.querySelector('.ldark')).toBeNull()
    expect(container.querySelector('.hatch')).toBeNull()
    expect(container.querySelector('.lrows')).toBeNull()
    const btn = screen.getByRole('button', { name: 'Analyse' })
    expect(btn.classList.contains('primary')).toBe(true)
    expect(btn.classList.contains('act')).toBe(false)
  })

  it('.lpick is emitted under every theme: kept markup, no branch', () => {
    appState.devices = [device(), device({ id: 'edge-2', name: 'edge-2' })]
    const { container } = render(LogEveryRule)
    expect(container.querySelector('.field.lpick')).not.toBeNull()
  })

  it('parts that set no option render exactly what no parts render', () => {
    const none = render(LogEveryRule)
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeLoader.parts = {}
    const empty = render(LogEveryRule)
    expect(new XMLSerializer().serializeToString(empty.container)).toBe(a)
  })

  it('a theme id, whatever it is, changes nothing without the option', () => {
    const none = render(LogEveryRule)
    const a = new XMLSerializer().serializeToString(none.container)
    cleanup()
    themeState.id = 'quartz'
    themeState.chosen = 'quartz'
    const named = render(LogEveryRule)
    expect(new XMLSerializer().serializeToString(named.container)).toBe(a)
  })
})
