// SPDX-License-Identifier: AGPL-3.0-only
//
// #1640: signing out cancels an events request that is still in flight,
// before the logout call goes to the server, and a cancelled request is
// not an error. Real api.ts, state.svelte.ts and auth.svelte.ts; only the
// network (global fetch), the exit animation and the page reload are
// replaced, so the order of events is observed where the browser would
// see it.
//
// The #1610 guard (nothing is started once the session is marked ended;
// the mark is set only after the server accepted the sign-out) is covered
// by auth.svelte.test.ts, 'marks the session ended only once the sign-out
// request has succeeded', and by the sessionEnded checks in Fall,
// Metrics and EngineRoom; it is not repeated here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./signOutFx', () => ({ playSignOut: () => ({ done: Promise.resolve(), cancel: () => {} }), EXIT_MS: 4000 }))

import { fetchEvents } from './api'
import { authState, pageReload } from './auth.svelte'
import { appState } from './state.svelte'
import { preferencesState } from './preferences.svelte'
import { firewallEvent } from './testing/fixtures'

const settle = () => new Promise<void>((r) => setTimeout(r, 25))

const jsonRes = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body, text: async () => '' }) as unknown as Response

// One shared record of what the browser would see, in order.
let order: string[]
let eventsSignals: (AbortSignal | undefined)[]
let finishEvents: () => void
let unhandled: unknown[]
let eventsAnswer: () => Response
const onUnhandled = (e: unknown) => unhandled.push(e)

beforeEach(() => {
  order = []
  eventsSignals = []
  unhandled = []
  eventsAnswer = () => jsonRes(401)
  process.on('unhandledRejection', onUnhandled)
  authState.state = 'authenticated'
  authState.username = 'alex'
  authState.role = 'admin'
  authState.sessionEnded = false
  sessionStorage.clear()
  vi.spyOn(pageReload, 'now').mockImplementation(() => {})
  preferencesState.reset()
  appState.fetchFailed = false

  // The events request hangs until its signal fires (rejecting as a
  // browser does) or until finishEvents(), which answers it 401 as the
  // server does once the session is gone.
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/events')) {
        const signal = init?.signal ?? undefined
        eventsSignals.push(signal)
        return new Promise<Response>((resolve, reject) => {
          finishEvents = () => resolve(eventsAnswer())
          signal?.addEventListener('abort', () => {
            order.push('abort')
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      }
      if (url === '/api/auth/logout') {
        order.push('logout')
        finishEvents?.()
        return Promise.resolve(jsonRes(200))
      }
      return Promise.resolve(jsonRes(200))
    }),
  )
})

afterEach(() => {
  process.off('unhandledRejection', onUnhandled)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fetchEvents passes an abort signal to fetch (#1640)', () => {
  it('hands the given signal to fetch', async () => {
    const ctrl = new AbortController()
    // Second positional argument is the spec's "when given one"; cast
    // because the parameter does not exist yet.
    const p = (fetchEvents as unknown as (f: object, s: AbortSignal) => Promise<unknown>)({}, ctrl.signal)
    p.catch(() => {})
    expect(eventsSignals).toHaveLength(1)
    expect(eventsSignals[0]).toBe(ctrl.signal)
    finishEvents()
    await settle()
  })
})

describe('sign-out cancels an events request in flight (#1640)', () => {
  it('aborts the events request before the logout request is sent', async () => {
    const refetch = appState.refetchWithFilters().catch(() => {})
    await settle()
    const out = authState.logout()
    await settle()
    expect(order).toEqual(['abort', 'logout'])
    expect(eventsSignals[0]?.aborted).toBe(true)
    await out
    await refetch
  })

  it('treats the aborted request as no error at all', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const unauthorised = vi.spyOn(authState, 'handleUnauthorized')
    const refetch = appState.refetchWithFilters()
    await settle()
    const out = authState.logout()
    await settle()
    await out
    await expect(refetch).resolves.toBeUndefined()
    await settle()
    expect(appState.fetchFailed).toBe(false)
    expect(unauthorised).not.toHaveBeenCalled()
    expect(errSpy).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })
})

describe('without a sign-out an events request is unchanged (#1640 guard)', () => {
  it('sends the request and uses the answer', async () => {
    const refetch = appState.refetchWithFilters()
    await settle()
    expect(order).toEqual([])
    expect(eventsSignals[0]?.aborted ?? false).toBe(false)
    eventsAnswer = () => jsonRes(200, { events: [firewallEvent()] })
    finishEvents()
    await expect(refetch).resolves.toBeUndefined()
    expect(appState.fetchFailed).toBe(false)
    expect(appState.events.length).toBe(1)
  })

  it('a real 401 is still an error', async () => {
    const refetch = appState.refetchWithFilters()
    await settle()
    finishEvents()
    await expect(refetch).rejects.toMatchObject({ status: 401 })
    expect(appState.fetchFailed).toBe(true)
  })
})
