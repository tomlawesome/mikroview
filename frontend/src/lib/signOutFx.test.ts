// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573, contract section 3: the sign-out exit module. The tiles
// themselves are canvas frames, judged by eye and by the live scenario;
// what a jsdom can prove is what the page and the caller see: the canvas,
// the body classes, and when `done` resolves.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXIT_MS, playSignOut } from './signOutFx'

// jsdom has no 2d context. Every method is a no-op; every property can be
// written; gradient-like returns accept addColorStop.
function fakeContext(): CanvasRenderingContext2D {
  const store: Record<string | symbol, unknown> = {}
  const noop = (): unknown => new Proxy(function () {}, handler)
  const handler: ProxyHandler<object> = {
    get(_t, key) {
      if (key in store) return store[key]
      if (key === 'measureText') return () => ({ width: 10 })
      return noop()
    },
    set(_t, key, value) {
      store[key] = value
      return true
    },
    apply: () => noop(),
  }
  return new Proxy({}, handler) as unknown as CanvasRenderingContext2D
}

function stubMatchMedia(reduced: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

function track(done: Promise<void>) {
  const state = { resolved: false }
  void done.then(() => {
    state.resolved = true
  })
  return state
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'Date',
    ],
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeContext()) as never)
  document.body.className = ''
  document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'app' }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.className = ''
  document.body.replaceChildren()
})

describe('playSignOut with reduced motion (#1573)', () => {
  beforeEach(() => stubMatchMedia(true))

  it('draws no canvas and fades the body to dark', () => {
    playSignOut()

    expect(document.querySelector('#signout-fx')).toBeNull()
    expect(document.querySelector('canvas')).toBeNull()
    expect(document.body.classList.contains('signing-out-fade')).toBe(true)
  })

  it('resolves done after 200 ms and not before', async () => {
    const { done } = playSignOut()
    const t = track(done)

    await vi.advanceTimersByTimeAsync(199)
    expect(t.resolved).toBe(false)

    await vi.advanceTimersByTimeAsync(2)
    expect(t.resolved).toBe(true)
  })
})

describe('playSignOut with motion (#1573)', () => {
  beforeEach(() => stubMatchMedia(false))

  it('plays for four seconds', () => {
    expect(EXIT_MS).toBe(4000)
  })

  it('appends a hidden-from-readers canvas and marks the body at once', () => {
    playSignOut()

    const canvas = document.querySelector('canvas#signout-fx')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(document.body.contains(canvas)).toBe(true)
    expect(document.body.classList.contains('signing-out')).toBe(true)
    expect(document.body.classList.contains('signing-out-fade')).toBe(false)
  })

  it('has not finished at 3900 ms and has by 4100 ms', async () => {
    const { done } = playSignOut()
    const t = track(done)

    await vi.advanceTimersByTimeAsync(3900)
    expect(t.resolved).toBe(false)

    await vi.advanceTimersByTimeAsync(200)
    expect(t.resolved).toBe(true)
  })

  it('cancel() removes the canvas and the class and resolves done', async () => {
    const { done, cancel } = playSignOut()
    const t = track(done)
    await vi.advanceTimersByTimeAsync(500)
    expect(t.resolved).toBe(false)

    cancel()
    await vi.advanceTimersByTimeAsync(0)

    expect(document.querySelector('#signout-fx')).toBeNull()
    expect(document.body.classList.contains('signing-out')).toBe(false)
    expect(t.resolved).toBe(true)
  })

  it('leaves no second canvas behind after cancel and a fresh play', async () => {
    playSignOut().cancel()
    playSignOut()

    expect(document.querySelectorAll('#signout-fx').length).toBe(1)
  })
})
