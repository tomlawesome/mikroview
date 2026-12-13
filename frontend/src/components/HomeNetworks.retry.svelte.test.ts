// SPDX-License-Identifier: AGPL-3.0-only
//
// A5-R1: when the networks.home fetch fails, the panel says so and offers
// "Try again"; pressing it asks the server again and shows the answer. A
// failed fetch is not kept for the life of the panel.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'

import { appState } from '../lib/state.svelte'
import HomeNetworks from './HomeNetworks.svelte'

let networksStatus = 500
let networksCalls = 0

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url === '/api/networks') {
        networksCalls++
        if (networksStatus !== 200) return new Response('{}', { status: networksStatus })
        return new Response(JSON.stringify({ home: ['198.51.100.0/24'] }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }),
  )
}

async function settle() {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  flushSync()
}

let savedDevices: typeof appState.devices

beforeEach(() => {
  savedDevices = appState.devices
  appState.devices = []
  networksStatus = 500
  networksCalls = 0
  stubFetch()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  appState.devices = savedDevices
})

describe('HomeNetworks failed fetch (A5-R1)', () => {
  it('offers Try again after a failure, and pressing it fetches again and shows the result', async () => {
    render(HomeNetworks, { props: { isAdmin: false } })
    await settle()

    expect(networksCalls).toBe(1)
    expect(document.body.textContent).toContain('unknown — the server did not answer')
    const retry = screen.getByRole('button', { name: /try again/i })
    expect(document.body.textContent).not.toContain('198.51.100.0/24')

    networksStatus = 200
    await fireEvent.click(retry)
    await settle()

    expect(networksCalls).toBe(2)
    expect(document.body.textContent).toContain('198.51.100.0/24')
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()
  })

  it('offers no Try again when the fetch worked', async () => {
    networksStatus = 200
    render(HomeNetworks, { props: { isAdmin: false } })
    await settle()

    expect(document.body.textContent).toContain('198.51.100.0/24')
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()
  })
})
