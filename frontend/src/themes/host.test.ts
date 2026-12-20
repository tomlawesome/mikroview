// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec section 2 (themes/host.test.ts there): buildHost(packId) returns the frozen MikroviewHost. The key
// list is pinned (a new member is a contract change, a skin minor), and `record` reaches only the pack's own
// preferences key, equal to its id.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  fetchMyPreferences: vi.fn(() => new Promise(() => {})),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))

import * as fallModel from '../lib/fallModel.svelte'
import * as format from '../lib/format'
import * as metricsSeries from '../lib/metricsSeries'
import * as provenance from '../lib/provenance'
import * as sectionLink from '../lib/sectionLink'
import { preferencesState } from '../lib/preferences.svelte'
import SceneBar from '../components/SceneBar.svelte'
import { buildHost } from './host'

beforeEach(() => preferencesState.reset())
afterEach(() => vi.restoreAllMocks())

const keys = (o: object) => Object.keys(o).sort()

describe('the host object', () => {
  it('has exactly these members (the key list is pinned)', () => {
    expect(keys(buildHost('zed'))).toEqual(['addresses', 'components', 'fall', 'format', 'goToSection', 'metrics', 'record', 'version'])
  })

  it('is version 1', () => {
    expect(buildHost('zed').version).toBe(1)
  })

  it('is frozen', () => {
    const h = buildHost('zed')
    expect(Object.isFrozen(h)).toBe(true)
    expect(() => {
      ;(h as unknown as Record<string, unknown>).extra = 1
    }).toThrow()
  })

  it('fall: these ten members, the app\'s own', () => {
    const names = ['SPANS', 'UNMATCHED_KEY', 'bandHeadSummary', 'carrierSummary', 'lineKeyFor', 'portLabel', 'quieterSummary', 'ribbonKey', 'windowCoverStart', 'windowLinesByRibbon']
    const h = buildHost('zed')
    expect(keys(h.fall)).toEqual([...names].sort())
    for (const n of names) expect((h.fall as Record<string, unknown>)[n]).toBe((fallModel as Record<string, unknown>)[n])
  })

  it('metrics: beforeCounting, perMinuteTotals, peakOf and countingNote, the app\'s own', () => {
    const h = buildHost('zed')
    expect(keys(h.metrics)).toEqual(['beforeCounting', 'countingNote', 'peakOf', 'perMinuteTotals'])
    expect(h.metrics.beforeCounting).toBe(metricsSeries.beforeCounting)
    expect(h.metrics.perMinuteTotals).toBe(metricsSeries.perMinuteTotals)
    expect(h.metrics.peakOf).toBe(metricsSeries.peakOf)
    expect(h.metrics.countingNote).toBe(provenance.countingNote)
  })

  it('format: formatEps and formatHM, the app\'s own', () => {
    const h = buildHost('zed')
    expect(keys(h.format)).toEqual(['formatEps', 'formatHM'])
    expect(h.format.formatEps).toBe(format.formatEps)
    expect(h.format.formatHM).toBe(format.formatHM)
  })

  it('components: SceneBar only; goToSection is the app\'s; addresses.background is the account picture', () => {
    const h = buildHost('zed')
    expect(keys(h.components)).toEqual(['SceneBar'])
    expect(h.components.SceneBar).toBe(SceneBar)
    expect(h.goToSection).toBe(sectionLink.goToSection)
    expect(keys(h.addresses)).toEqual(['background'])
    expect(h.addresses.background).toBe('/api/me/background')
  })

  it('leaves out what the spec lists as not in it', () => {
    const h = buildHost('zed') as unknown as Record<string, unknown>
    for (const n of ['themeLoader', 'applyTheme', 'api', 'BottomBar', 'ThemeHost', 'dock']) expect(h[n]).toBeUndefined()
  })
})

describe('record: the pack\'s own preferences key, and no other', () => {
  it('has register, set and hasRecord', () => {
    expect(keys(buildHost('zed').record)).toEqual(['hasRecord', 'register', 'set'])
  })

  it('set writes under the pack id, whatever else is passed', () => {
    const set = vi.spyOn(preferencesState, 'set')
    const r = buildHost('zed').record as unknown as { set: (...a: unknown[]) => void }
    r.set({ shade: 3 })
    r.set(7, 'uiTheme')
    r.set('x', 'altitudeStop', 'deckOrder')
    expect(set.mock.calls.map((c) => c[0])).toEqual(['zed', 'zed', 'zed'])
    expect(set.mock.calls.map((c) => c[1])).toEqual([{ shade: 3 }, 7, 'x'])
  })

  it('register hooks the pack id: it hears its own key\'s value and no other', () => {
    preferencesState.seedForTest({ zed: { shade: 3 }, uiTheme: 'atlas', altitudeStop: 'zones' })
    const heard = vi.fn()
    buildHost('zed').record.register(heard)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledWith({ shade: 3 })
  })

  it('two packs each keep to their own key', () => {
    preferencesState.seedForTest({ aaa: 1, bbb: 2 })
    const a = vi.fn()
    const b = vi.fn()
    buildHost('aaa').record.register(a)
    buildHost('bbb').record.register(b)
    expect(a).toHaveBeenCalledWith(1)
    expect(b).toHaveBeenCalledWith(2)
  })

  it('hasRecord follows the preferences store', () => {
    const h = buildHost('zed')
    expect(h.record.hasRecord).toBe(preferencesState.hasRecord)
    const real = vi.spyOn(preferencesState, 'hasRecord', 'get')
    real.mockReturnValue(true)
    expect(h.record.hasRecord).toBe(true)
    real.mockReturnValue(false)
    expect(h.record.hasRecord).toBe(false)
  })
})
