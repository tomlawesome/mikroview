// SPDX-License-Identifier: AGPL-3.0-only
//
// Shared test fixtures (#1522): typed builders and the fetch stub that
// the component tests each used to copy. Pure, no DOM.
import { afterEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { clientEvent, firewallEvent, flag, jsonResponse, stubNetwork } from './fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('firewallEvent', () => {
  it('returns a complete event', () => {
    const e = firewallEvent()
    expect(typeof e.id).toBe('number')
    expect(typeof e.time).toBe('string')
    expect(typeof e.deviceId).toBe('string')
    expect(typeof e.sourceIp).toBe('string')
    expect(typeof e.action).toBe('string')
    expect(typeof e.ruleLabel).toBe('string')
    expect(typeof e.chain).toBe('string')
    expect(typeof e.raw).toBe('string')
  })

  it('lets every passed field override the default', () => {
    const e = firewallEvent({ id: 99, action: 'drop', chain: 'input', srcIp: '203.0.113.9' })
    expect(e.id).toBe(99)
    expect(e.action).toBe('drop')
    expect(e.chain).toBe('input')
    expect(e.srcIp).toBe('203.0.113.9')
  })

  it('rejects a field the type does not have', () => {
    // @ts-expect-error FirewallEvent has `time`, not `timestamp`
    firewallEvent({ timestamp: 1 })
  })
})

describe('clientEvent', () => {
  it('returns a complete event with receivedAt', () => {
    const e = clientEvent()
    expect(typeof e.receivedAt).toBe('number')
    expect(typeof e.id).toBe('number')
    expect(typeof e.time).toBe('string')
    expect(typeof e.deviceId).toBe('string')
    expect(typeof e.sourceIp).toBe('string')
    expect(typeof e.ruleLabel).toBe('string')
    expect(typeof e.raw).toBe('string')
  })

  it('lets overrides win, own and inherited fields alike', () => {
    const e = clientEvent({ receivedAt: 12345, action: 'reject', deviceId: 'r9' })
    expect(e.receivedAt).toBe(12345)
    expect(e.action).toBe('reject')
    expect(e.deviceId).toBe('r9')
  })
})

describe('flag', () => {
  it('returns a complete flag', () => {
    const f = flag()
    expect(typeof f.id).toBe('string')
    expect(typeof f.type).toBe('string')
    expect(typeof f.target).toBe('string')
    expect(typeof f.detail).toBe('string')
    expect(typeof f.count).toBe('number')
    expect(typeof f.firstSeen).toBe('string')
    expect(typeof f.lastSeen).toBe('string')
    expect(f.cleared).toBe(false)
  })

  it('lets overrides win', () => {
    const f = flag({ id: 'f-7', count: 42, cleared: true, detail: 'custom' })
    expect(f.id).toBe('f-7')
    expect(f.count).toBe(42)
    expect(f.cleared).toBe(true)
    expect(f.detail).toBe('custom')
  })
})

describe('jsonResponse', () => {
  it('defaults to 200 with a JSON body', async () => {
    const r = jsonResponse({ a: 1, b: ['x'] })
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('application/json')
    expect(await r.json()).toEqual({ a: 1, b: ['x'] })
  })

  it('uses the given status', async () => {
    const r = jsonResponse({ error: 'nope' }, 403)
    expect(r.status).toBe(403)
    expect(r.headers.get('content-type')).toBe('application/json')
    expect(await r.json()).toEqual({ error: 'nope' })
  })
})

describe('stubNetwork', () => {
  it('answers each route with its response', async () => {
    stubNetwork({
      '/api/a': () => jsonResponse({ n: 1 }),
      '/api/b': async () => jsonResponse({ n: 2 }, 201),
    })
    const a = await fetch('/api/a')
    expect(a.status).toBe(200)
    expect(await a.json()).toEqual({ n: 1 })
    const b = await fetch('/api/b')
    expect(b.status).toBe(201)
    expect(await b.json()).toEqual({ n: 2 })
  })

  it('calls the route function on every fetch', async () => {
    let calls = 0
    stubNetwork({
      '/api/a': () => {
        calls++
        return jsonResponse({})
      },
    })
    await fetch('/api/a')
    await fetch('/api/a')
    expect(calls).toBe(2)
  })

  it('rejects an unknown route naming the url, as the existing copies do', async () => {
    stubNetwork({ '/api/a': () => jsonResponse({}) })
    await expect(fetch('/api/missing')).rejects.toThrow('unexpected fetch /api/missing')
  })
})
