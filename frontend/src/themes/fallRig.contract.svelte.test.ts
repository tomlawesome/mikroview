// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 12b, spec (c): a contract test for ANY fall.rig. Same buttons,
// labels from the model, same order, same actions called. Run here over the
// app's own rig (the default) and the test theme's minimal rig.
//
// Where the rigs live is not named in the spec; these paths are assumed
// (components/FallRig.svelte, themes/testTheme/TestRig.svelte). They are
// found with import.meta.glob so a file that does not exist yet fails the
// test instead of breaking the type check.
//
// Props are the ones the spec lists, named as in fallRig.layer.svelte.test.ts.

import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { fireEvent } from '@testing-library/dom'
import { flushSync, type Component } from 'svelte'
import { rigCapacity } from '../components/FallRig.svelte'
import { bandHeadSummary, carrierSummary, emptyBucket, portLabel, type BandView, type Carrier } from '../lib/fallModel.svelte'

if (typeof ResizeObserver === 'undefined') {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
}

const ownRig = import.meta.glob('../components/FallRig.svelte', { eager: true, import: 'default' })
const testRig = import.meta.glob('./testTheme/TestRig.svelte', { eager: true, import: 'default' })
// #1697 step 12c, #1764: a pack's rig is held to the same contract by the pack's own half of this file.

function carrier(port: number, total: number, x: number): Carrier {
  const buckets = Array.from({ length: 60 }, emptyBucket)
  buckets[0] = { accept: total, drop: 0, nat: 0, other: 0, total }
  return { port, buckets, total, mostRecentActive: 0, maxBucketTotal: total, activeBuckets: 1, lane: 'accept', x, hitW: 14 }
}
function band(key: string, label: string, carriers: Carrier[], extra: Partial<BandView> = {}): BandView {
  return {
    key,
    chain: 'forward',
    inInterface: key,
    outInterface: 'x',
    srcAddressList: '',
    slugs: [],
    label,
    coverage: 'observed',
    epithet: '',
    carriers,
    quieterCount: 0,
    total: carriers.reduce((n, c) => n + c.total, 0),
    nowMax: 1,
    maxBucket: 1,
    dropShare: 0,
    deepestActive: 0,
    flagMarks: [],
    brokenWatches: [],
    interfaceMiss: false,
    ...extra,
  } as BandView
}

const bands = [
  band('lan', 'lan → wan', [carrier(443, 9, 20), carrier(22, 3, 80)]),
  band('iot', 'iot → wan', [carrier(8080, 4, 50)], { quieterCount: 2 }),
  band('dmz', 'dmz → lan', [], { coverage: 'dark' }),
]

// The quieter button's label, as the scene words it today (Fall.svelte).
const quieterLabel = (b: BandView) =>
  `${b.quieterCount} quieter port${b.quieterCount === 1 ? '' : 's'} on ${b.label}, folded out of the individual carriers above. Activate to open the whole boundary in Stream.`

// Expected buttons, in order: per band, its head, its carriers, then "quieter".
const expected = bands.flatMap((b) => [
  { label: bandHeadSummary(b), call: ['openBand', b] as const },
  ...b.carriers.map((c) => ({ label: carrierSummary(c), call: ['openCarrier', b, c.port] as const })),
  ...(b.quieterCount > 0 ? [{ label: quieterLabel(b), call: ['openQuieter', b] as const }] : []),
])

function props() {
  const actions = {
    openBand: vi.fn(),
    openCarrier: vi.fn(),
    openQuieter: vi.fn(),
    chooseLine: vi.fn(),
  }
  const now = Date.now()
  return {
    actions,
    p: {
      bands,
      span: '15m',
      buckets: 60,
      windowEvents: [],
      windowStart: now - 15 * 60 * 1000,
      windowEnd: now,
      laneColors: new Map(bands.map((b, i) => [b.key, `hsl(${i * 90} 50% 50%)`])),
      flagMarks: {},
      chosenLine: null,
      actions,
    },
  }
}

// Stands in for a rig that is not there, so each test fails by saying so.
const Missing = () => {
  throw new Error('the rig under test does not exist yet')
}

function contract(name: string, found: Record<string, unknown>) {
  describe(`fall.rig contract: ${name}`, () => {
    const Found = Object.values(found)[0] as Component<Record<string, unknown>> | undefined
    const Rig = Found ?? (Missing as unknown as Component<Record<string, unknown>>)
    const buttons = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('button, [role="button"]'))

    it('exists', () => {
      expect(Rig, `${name} is not there yet`).toBeTruthy()
    })

    it('draws the buttons with labels from the model, in the model\'s order', () => {
      const { p } = props()
      const { container } = render(Rig!, { props: p })
      expect(buttons(container).map((b) => b.getAttribute('aria-label'))).toEqual(expected.map((e) => e.label))
    })

    it('every button is a tab stop and every carrier button carries its port', () => {
      const { p } = props()
      const { container } = render(Rig!, { props: p })
      for (const b of buttons(container)) {
        if (b.tagName !== 'BUTTON') expect(b.getAttribute('tabindex')).toBe('0')
      }
      const ports = Array.from(container.querySelectorAll('.carrier-hit')).map((e) => e.getAttribute('data-port'))
      expect(ports).toEqual(['443', '22', '8080'])
      expect(container.querySelectorAll('.band-head').length).toBe(3)
      expect(container.querySelectorAll('.quieter').length).toBe(1)
    })

    it('a click calls the one action the model says, with the band and port', async () => {
      for (let i = 0; i < expected.length; i++) {
        const { p, actions } = props()
        const { container, unmount } = render(Rig!, { props: p })
        await fireEvent.click(buttons(container)[i])
        const [name, ...args] = expected[i].call
        for (const [k, fn] of Object.entries(actions)) {
          if (k === name) expect(fn, `${k} for button ${i}`).toHaveBeenCalledWith(...args)
          else expect(fn, `${k} for button ${i}`).not.toHaveBeenCalled()
        }
        expect(fn1(actions, name)).toHaveBeenCalledTimes(1)
        unmount()
      }
    })

    it('Enter and Space do what a click does', async () => {
      for (const key of ['Enter', ' ']) {
        const { p, actions } = props()
        const { container, unmount } = render(Rig!, { props: p })
        const all = buttons(container)
        await fireEvent.keyDown(all[1], { key })
        expect(actions.openCarrier).toHaveBeenCalledWith(bands[0], 443)
        await fireEvent.keyDown(all[0], { key })
        expect(actions.openBand).toHaveBeenCalledWith(bands[0])
        unmount()
      }
    })

    it('a beaded line is never a tab stop', () => {
      const { p } = props()
      const { container } = render(Rig!, { props: p })
      const stops = Array.from(container.querySelectorAll('[tabindex]')).filter((e) => e.getAttribute('tabindex') !== '-1')
      expect(stops.length).toBe(expected.length)
    })

    // Step 12b's open interface, chosen at build: the scene gives the rig the
    // pane's width and an onCapacity callback; the rig calls it with how many
    // bands it can show, and the scene pages by that.
    it('says how many bands it can show: a whole number, at least one', () => {
      const { p } = props()
      const onCapacity = vi.fn()
      render(Rig!, { props: { ...p, width: 1200, onCapacity } })
      flushSync()
      expect(onCapacity).toHaveBeenCalled()
      const n = onCapacity.mock.calls.at(-1)![0]
      expect(Number.isInteger(n), `${n}`).toBe(true)
      expect(n).toBeGreaterThanOrEqual(1)
    })

    it('draws nothing to click for a dark band but its head', () => {
      const { p } = props()
      const { container } = render(Rig!, { props: p })
      const labels = buttons(container).map((b) => b.getAttribute('aria-label') ?? '')
      expect(labels.filter((l) => l.includes('dmz → lan')).length).toBe(1)
      expect(labels.some((l) => l.startsWith('carrier') && l.includes(portLabel(0)))).toBe(false)
    })
  })
}

const fn1 = (a: Record<string, ReturnType<typeof vi.fn>>, k: string) => a[k]

contract("the app's own rig (the default)", ownRig)
contract("the test theme's minimal rig", testRig)

// 12b review, point (a): a rig's reported capacity depends on its width only, never on how many bands it is given.
describe.each([
  ["the app's own rig", ownRig],
  ["the test theme's rig", testRig],
])('capacity is a function of width alone: %s', (_name, found) => {
  const Rig = Object.values(found)[0] as Component<Record<string, unknown>> | undefined
  it('re-rendered with fewer bands at the same width, reports the same capacity', async () => {
    expect(Rig, 'the rig is not there yet').toBeTruthy()
    const { p } = props()
    const onCapacity = vi.fn()
    const { rerender } = render(Rig!, { props: { ...p, width: 900, onCapacity } })
    flushSync()
    const before = onCapacity.mock.calls.at(-1)![0]
    for (const fewer of [bands.slice(0, 1), []]) {
      await rerender({ ...p, bands: fewer, width: 900, onCapacity })
      flushSync()
      expect(onCapacity.mock.calls.at(-1)![0], `with ${fewer.length} band(s)`).toBe(before)
    }
  })
})

describe("the app's own rig's band capacity", () => {
  it('is as many bands as fit the pane at the shrink floor, as the fall paged before the layer', () => {
    // rail 76 + 4, then MIN_PITCH (150) per band; 1600 before the first layout
    expect(rigCapacity(0)).toBe(10)
    expect(rigCapacity(1600)).toBe(10)
    expect(rigCapacity(500)).toBe(2)
    expect(rigCapacity(100)).toBe(1)
  })

  it('reports that number for the width it is given, and again when the width changes', async () => {
    const { p } = props()
    const onCapacity = vi.fn()
    const Own = Object.values(ownRig)[0] as Component<Record<string, unknown>>
    const { rerender } = render(Own, { props: { ...p, width: 1600, onCapacity } })
    flushSync()
    expect(onCapacity).toHaveBeenLastCalledWith(10)
    await rerender({ ...p, width: 500, onCapacity })
    flushSync()
    expect(onCapacity).toHaveBeenLastCalledWith(2)
  })
})
