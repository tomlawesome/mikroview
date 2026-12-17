// SPDX-License-Identifier: AGPL-3.0-only
//
// #1599: the country flag in the Source and Destination cells sits at the
// right edge of the address column, not straight after the address text.
//
// Spec (owner, 54a, 2026-11-29): flags line up in one column whatever the
// address length; clear gap between address and flag; addresses stay
// left-aligned; a long name or address is cut short with an ellipsis
// before it reaches the flag; a row with no flag keeps its address where
// it would be with one; same in Source and Destination, in every layout
// EventRow draws (all columns showing, and the gated path once any column
// is hidden).
//
// jsdom applies no stylesheet and does no layout, so the pixel claims
// (left edges within 1px, 6px gap, flag inside its cell) cannot be checked
// here, and the live gate has no flagged rows (a country needs a GeoIP
// database, which the gate does not have and must not download). What can
// be proved is the markup and the CSS rules that place the flag: it must
// be its own flex item of the cell, outside the element that truncates the
// address, with a fixed-size slot.
import { beforeEach, describe, expect, it } from 'vitest'
import { render } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { emptyFilters } from '../lib/types'
import type { ClientEvent } from '../lib/types'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { groupModeState } from '../lib/groupMode.svelte'
import { flagsState } from '../lib/flags.svelte'
import { COLUMNS, columnState } from '../lib/columns.svelte'
import { countryFlag } from '../lib/format'
import { clientEvent } from '../lib/testing/fixtures'
import eventRowSource from './EventRow.svelte?raw'

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

const { default: LiveTable } = await import('./LiveTable.svelte')

function ev(raw: string, over: Partial<ClientEvent>): ClientEvent {
  return clientEvent({
    id: Math.random(),
    time: '2026-08-08T12:00:00Z',
    deviceId: 'router1',
    action: 'accept',
    ruleLabel: 'test-rule',
    chain: 'input',
    raw,
    receivedAt: Date.now(),
    ...over,
  })
}

beforeEach(() => {
  appState.autoscroll = true
  appState.paused = false
  appState.events = []
  appState.filters = emptyFilters()
  appState.frozenPool = null
  appState.fetchFailed = false
  appState.initialLoadDone = true
  appState.devices = []
  appState.wipedAt = null
  authState.role = ''
  groupModeState.enabled = false
  flagsState.list = []
  columnState.visible = Object.fromEntries(COLUMNS.map((c) => [c.key, true]))
})

// Two rows, flags on both ends, addresses of very different lengths.
function flaggedRows(): ClientEvent[] {
  return [
    ev('short', {
      srcIp: '192.0.2.4',
      srcCountry: 'DE',
      dstIp: '198.51.100.7',
      dstCountry: 'FR',
    }),
    ev('long', {
      srcIp: '203.0.113.200',
      srcHostName: 'a-rather-long-host-name.example.net',
      srcCountry: 'DE',
      dstIp: '198.51.100.123',
      dstHostName: 'another-quite-long-name.example.org',
      dstCountry: 'FR',
    }),
  ]
}

const LAYOUTS: Array<[string, () => void]> = [
  ['all columns showing', () => {}],
  [
    'gated path (a column hidden)',
    () => {
      columnState.visible = { ...columnState.visible, mac: false }
    },
  ],
]

/** The body of the first CSS rule in EventRow's stylesheet whose selector is exactly `sel`. */
function rule(sel: string): string {
  const style = eventRowSource.slice(eventRowSource.indexOf('<style'))
  const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(style)
  return m?.[1] ?? ''
}

describe('flag column markup (#1599)', () => {
  for (const [name, setup] of LAYOUTS) {
    it(`${name}: every flag is its own item of the address cell, outside the truncating address text`, () => {
      setup()
      appState.events = flaggedRows()
      const { container } = render(LiveTable)
      flushSync()

      const cells = container.querySelectorAll('.cell.addr')
      const flagged = [...cells].filter((c) => c.querySelector('.geo'))
      // two rows x Source and Destination
      expect(flagged.length).toBe(4)
      for (const cell of flagged) {
        const geo = cell.querySelector('.geo')!
        const addr = cell.querySelector('.addr-btn')!
        expect(geo.textContent).toMatch(new RegExp(`${countryFlag('DE')}|${countryFlag('FR')}`))
        // not inside the element that carries the ellipsis, or it moves
        // with the text and is cut with it
        expect(geo.closest('.addr-btn')).toBeNull()
        // a direct child of the cell, so it is a flex item the CSS can pin
        expect(geo.parentElement).toBe(cell)
        // the address text comes first, the flag after it
        expect(addr.compareDocumentPosition(geo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        // hover/title behaviour kept
        expect(geo.getAttribute('title')).toBeTruthy()
      }
    })

    it(`${name}: a row with no flag still has the same slot, empty, so the address stays put`, () => {
      setup()
      appState.events = [...flaggedRows(), ev('nocountry', { srcIp: '192.0.2.99', dstIp: '198.51.100.99' })]
      const { container } = render(LiveTable)
      flushSync()

      // the no-country row's Source and Destination cells (row order is not assumed)
      const bare = [...container.querySelectorAll('.cell.addr')].filter((c) =>
        /192\.0\.2\.99|198\.51\.100\.99/.test(c.textContent ?? ''),
      )
      expect(bare.length).toBe(2)
      for (const cell of bare) {
        const slot = cell.querySelector('.geo')
        // Either an empty reserved slot in the cell, or (when the slot is
        // reserved in CSS instead) no flag text at all. An empty slot is
        // what keeps the address where it would be with a flag.
        expect(slot, 'an empty .geo slot is rendered in a row with no flag').not.toBeNull()
        expect(slot!.textContent?.trim()).toBe('')
        expect(slot!.getAttribute('title') ?? '').toBe('')
      }
    })
  }
})

describe('flag column CSS (#1599)', () => {
  it('the flag has a fixed-size slot that never shrinks, so every row reserves the same width', () => {
    const geo = rule('.geo')
    expect(geo).toMatch(/flex\s*:\s*none|flex-shrink\s*:\s*0/)
    expect(geo).toMatch(/(?:^|[\s;])(?:width|min-width|flex-basis)\s*:\s*[\d.]+(?:px|em|rem|ch)/)
  })

  it('the address text takes the free space and is cut with an ellipsis before the flag', () => {
    const btn = rule('.addr-btn')
    expect(btn).toMatch(/flex\s*:\s*1/)
    expect(btn).toMatch(/min-width\s*:\s*0/)
    expect(btn).toMatch(/overflow\s*:\s*hidden/)
    expect(btn).toMatch(/text-overflow\s*:\s*ellipsis/)
    expect(btn).toMatch(/white-space\s*:\s*nowrap/)
  })

  it('the address stays left-aligned', () => {
    expect(rule('.addr-btn') + rule('.cell.addr')).not.toMatch(/text-align\s*:\s*(?:right|center)/)
  })

  it('there is a gap of at least 6px between the address and the flag', () => {
    const gaps = [
      rule('.cell.addr').match(/(?:^|[\s;])gap\s*:\s*(\d+(?:\.\d+)?)px/)?.[1],
      rule('.geo').match(/margin-left\s*:\s*(\d+(?:\.\d+)?)px/)?.[1],
    ]
    const best = Math.max(...gaps.map((g) => Number(g ?? 0)))
    expect(best).toBeGreaterThanOrEqual(6)
  })
})
