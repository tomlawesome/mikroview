// SPDX-License-Identifier: AGPL-3.0-only
//
// A4-R2: after a key save fails, the server may still hold a key (a save
// that timed out may have landed), so the panel reads the status again
// (fetchGeoSettings) and hands what the server really holds up through
// onchanged. The server's refusal stays visible. Both save paths.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'

vi.mock('../lib/api', () => ({
  setGeoIpinfoToken: vi.fn(),
  removeGeoIpinfoToken: vi.fn(),
  setGeoMaxmindKey: vi.fn(),
  removeGeoMaxmindKey: vi.fn(),
  fetchGeoSettings: vi.fn(),
}))

import { fetchGeoSettings, removeGeoIpinfoToken, setGeoIpinfoToken, setGeoMaxmindKey } from '../lib/api'
import { appState } from '../lib/state.svelte'
import GeoSources from './GeoSources.svelte'
import type { GeoKeyedSourceStatus, GeoSettings } from '../lib/types'

const noKey: GeoKeyedSourceStatus = {
  keySet: false,
  setAt: null,
  setBy: null,
  loaded: false,
  fetchedAt: null,
  nextRefresh: null,
  lastError: null,
}

function settings(sources: Partial<GeoSettings['sources']> = {}, source: GeoSettings['source'] = 'dbip'): GeoSettings {
  return {
    source,
    sources: {
      dbip: { loaded: true, fetchedAt: new Date().toISOString(), nextRefresh: null, lastError: null },
      ipinfo: noKey,
      maxmind: noKey,
      ...sources,
    },
  }
}

function row(source: string): HTMLElement {
  return document.querySelector(`[data-source="${source}"]`) as HTMLElement
}

beforeEach(() => {
  vi.resetAllMocks()
  appState.now = Date.now()
})

describe('a failed key save reads the status again (A4-R2)', () => {
  it('IPinfo: fetches the status, hands it up, and keeps the refusal visible', async () => {
    const held = settings({ ipinfo: { ...noKey, keySet: true, setBy: 'alex', setAt: new Date().toISOString() } }, 'ipinfo')
    vi.mocked(setGeoIpinfoToken).mockResolvedValue('could not save the token')
    vi.mocked(fetchGeoSettings).mockResolvedValue(held)
    const onchanged = vi.fn()
    render(GeoSources, { props: { settings: settings(), onchanged } })

    await fireEvent.input(screen.getByLabelText('IPinfo token'), { target: { value: 'fake-token' } })
    await fireEvent.click(row('ipinfo').querySelector('button') as HTMLButtonElement)

    await vi.waitFor(() => expect(fetchGeoSettings).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(onchanged).toHaveBeenCalledWith(held))
    expect(screen.getByRole('alert').textContent).toBe('could not save the token')
  })

  it('MaxMind: fetches the status, hands it up, and keeps the refusal visible', async () => {
    const held = settings({ maxmind: { ...noKey, keySet: true, setBy: 'alex', setAt: new Date().toISOString() } }, 'maxmind')
    vi.mocked(setGeoMaxmindKey).mockResolvedValue('could not save the key')
    vi.mocked(fetchGeoSettings).mockResolvedValue(held)
    const onchanged = vi.fn()
    render(GeoSources, { props: { settings: settings(), onchanged } })

    await fireEvent.input(screen.getByLabelText('MaxMind account ID'), { target: { value: '123456' } })
    await fireEvent.input(screen.getByLabelText('MaxMind licence key'), { target: { value: 'fake-licence' } })
    await fireEvent.click(row('maxmind').querySelector('button') as HTMLButtonElement)

    await vi.waitFor(() => expect(fetchGeoSettings).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(onchanged).toHaveBeenCalledWith(held))
    expect(screen.getByRole('alert').textContent).toBe('could not save the key')
  })

  it('does not read the status again after a save that succeeded', async () => {
    const next = settings({ ipinfo: { ...noKey, keySet: true, setBy: 'alex', setAt: new Date().toISOString() } }, 'ipinfo')
    vi.mocked(setGeoIpinfoToken).mockResolvedValue(next)
    const onchanged = vi.fn()
    render(GeoSources, { props: { settings: settings(), onchanged } })

    await fireEvent.input(screen.getByLabelText('IPinfo token'), { target: { value: 'fake-token' } })
    await fireEvent.click(row('ipinfo').querySelector('button') as HTMLButtonElement)

    expect(onchanged).toHaveBeenCalledWith(next)
    expect(fetchGeoSettings).not.toHaveBeenCalled()
  })

  it('a failed remove reads the status again, and the row stays busy until that finishes', async () => {
    const keyed = settings({ ipinfo: { ...noKey, keySet: true, setBy: 'alex', setAt: new Date().toISOString() } }, 'ipinfo')
    vi.mocked(removeGeoIpinfoToken).mockResolvedValue('could not remove the token')
    let release!: (s: GeoSettings) => void
    vi.mocked(fetchGeoSettings).mockReturnValue(new Promise((r) => (release = r)))
    const onchanged = vi.fn()
    render(GeoSources, { props: { settings: keyed, onchanged } })

    const btn = row('ipinfo').querySelector('button') as HTMLButtonElement
    await fireEvent.click(btn)
    await fireEvent.click(row('ipinfo').querySelector('button') as HTMLButtonElement)

    await vi.waitFor(() => expect(fetchGeoSettings).toHaveBeenCalledTimes(1))
    expect((row('ipinfo').querySelector('button') as HTMLButtonElement).disabled).toBe(true)
    release(keyed)
    await vi.waitFor(() => expect(onchanged).toHaveBeenCalledWith(keyed))
    await vi.waitFor(() => expect((row('ipinfo').querySelector('button') as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByRole('alert').textContent).toBe('could not remove the token')
  })
})
