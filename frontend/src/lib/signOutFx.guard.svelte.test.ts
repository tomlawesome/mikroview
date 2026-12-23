// SPDX-License-Identifier: AGPL-3.0-only
//
// A5-R1 (#1606): playSignOut must never leave the page covered. If any
// setup step throws (the canvas, measuring, reading colours, drawing) or a
// later animation frame throws, the canvas, the sign and every body class
// are gone, nothing is left pending, the returned `done` resolves rather
// than rejects, and sign-out goes on to call logout().

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fault = vi.hoisted(() => ({ measure: false }))

// Only the measuring helpers are wrapped, so one case can make them throw.
vi.mock('./doorPlace', async (orig) => {
  const real = await orig<typeof import('./doorPlace')>()
  return {
    ...real,
    doorBoxCentre: (...a: Parameters<typeof real.doorBoxCentre>) => {
      if (fault.measure) throw new Error('measuring failed')
      return real.doorBoxCentre(...a)
    },
  }
})

import { EXIT_MS, playSignOut } from './signOutFx'
import { authState, pageReload } from './auth.svelte'
import { appState } from './state.svelte'
import { preferencesState } from './preferences.svelte'

function fakeContext(over: Record<string, unknown> = {}): CanvasRenderingContext2D {
  const store: Record<string | symbol, unknown> = {}
  const noop = (): unknown => new Proxy(function () {}, handler)
  const handler: ProxyHandler<object> = {
    get(_t, key) {
      if (typeof key === 'string' && key in over) return over[key]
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

const BODY_CLASSES = ['signing-out', 'signing-out-fade', 'signed-out']

function expectNotCovered() {
  expect(document.querySelector('canvas#signout-fx'), 'canvas left on the page').toBeNull()
  expect(document.querySelector('canvas'), 'a canvas left on the page').toBeNull()
  for (const c of BODY_CLASSES) expect(document.body.classList.contains(c), `body.${c} left on`).toBe(false)
  // Nothing else visible is left: the sign is gone. cssToken.ts's colour
  // probe stays on purpose; it is hidden and paints nothing.
  expect(Array.from(document.body.children).filter((e) => !(e as HTMLElement).hidden).map((e) => e.id)).toEqual(['app'])
}

beforeEach(() => {
  fault.measure = false
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'],
  })
  stubMatchMedia(false)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeContext()) as never)
  document.body.className = ''
  document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'app' }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.className = ''
  document.body.replaceChildren()
})

type Setup = { name: string; arm: () => void }

const SETUP_FAULTS: Setup[] = [
  {
    name: 'before the canvas is added (creating it throws)',
    arm: () => {
      const make = document.createElement.bind(document)
      vi.spyOn(document, 'createElement').mockImplementation(((tag: string, o?: ElementCreationOptions) => {
        if (tag === 'canvas') throw new Error('no canvas')
        return make(tag, o)
      }) as never)
    },
  },
  {
    name: 'after the canvas is added (its 2d context throws)',
    arm: () => {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
        throw new Error('no 2d context')
      }) as never)
    },
  },
  {
    name: 'while reading the colours',
    arm: () => {
      vi.spyOn(window, 'getComputedStyle').mockImplementation((() => {
        throw new Error('no computed style')
      }) as never)
    },
  },
  {
    name: 'while measuring the door',
    arm: () => {
      fault.measure = true
    },
  },
]

describe('playSignOut when a setup step throws (A5-R1)', () => {
  it.each(SETUP_FAULTS)('leaves the page uncovered and resolves done: $name', async ({ arm }) => {
    arm()
    let play: ReturnType<typeof playSignOut> | undefined
    expect(() => {
      play = playSignOut()
    }, 'playSignOut must not throw').not.toThrow()
    // covered or not is judged at once, not after the exit would have ended
    expectNotCovered()

    const outcome = vi.fn()
    void play?.done.then(() => outcome('resolved'), () => outcome('rejected'))
    await vi.advanceTimersByTimeAsync(EXIT_MS + 200)
    expect(outcome).toHaveBeenCalledWith('resolved')
    expect(outcome).toHaveBeenCalledTimes(1)
    expectNotCovered()
    expect(vi.getTimerCount(), 'timers left pending').toBe(0)
  })
})

type FrameFault = { name: string; arm: (hit: () => void) => void }

const FRAME_FAULTS: FrameFault[] = [
  {
    name: 'the clear at the start of a frame throws',
    arm: (hit) => {
      let clears = 0
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
        fakeContext({
          clearRect: () => {
            if (++clears > 2) {
              hit()
              throw new Error('frame failed')
            }
          },
        })) as never)
    },
  },
  {
    name: 'a stamp for the tiles cannot be drawn (a later canvas has no context)',
    arm: (hit) => {
      let n = 0
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
        if (++n > 1) {
          hit()
          throw new Error('no context for a stamp')
        }
        return fakeContext()
      }) as never)
    },
  },
]

describe('playSignOut when a later animation frame throws (A5-R1)', () => {
  it.each(FRAME_FAULTS)('takes everything down at once, resolves done, leaves no timer: $name', async ({ arm }) => {
    let reached = false
    arm(() => {
      reached = true
    })
    const play = playSignOut()
    expect(document.querySelector('canvas#signout-fx')).not.toBeNull()
    const outcome = vi.fn()
    void play.done.then(() => outcome('resolved'), () => outcome('rejected'))

    // Frames run until the fault is reached. The throwing frame may surface
    // from the timer machinery or be swallowed by the fix; either way the
    // page must be clear straight after it, not at the end of the exit.
    for (let ms = 0; ms < 3000 && !reached; ms += 50) {
      try {
        await vi.advanceTimersByTimeAsync(50)
      } catch {
        /* the frame's own error */
      }
    }
    expect(reached, 'the faulting frame was never reached').toBe(true)
    expectNotCovered()
    expect(vi.getTimerCount(), 'timers left pending').toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toHaveBeenCalledWith('resolved')
    expect(outcome).toHaveBeenCalledTimes(1)
  })
})

describe('sign-out goes on to logout() when the exit effect fails (A5-R1)', () => {
  it.each(SETUP_FAULTS)('calls logout and reloads: $name', async ({ arm }) => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        calls.push(String(input))
        return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({}), text: async () => '' } as unknown as Response)
      }),
    )
    const reload = vi.spyOn(pageReload, 'now').mockImplementation(() => {})
    sessionStorage.clear()
    preferencesState.reset()
    appState.fetchFailed = false
    authState.state = 'authenticated'
    authState.username = 'alex'
    authState.role = 'admin'
    authState.sessionEnded = false
    arm()

    const out = authState.logout()
    const settled = vi.fn()
    void out.then(() => settled('ok'), (e) => settled(`rejected: ${String(e)}`))
    await vi.advanceTimersByTimeAsync(EXIT_MS + 500)

    expect(calls).toContain('/api/auth/logout')
    expect(settled).toHaveBeenCalledWith('ok')
    expect(reload).toHaveBeenCalled()
    expectNotCovered()
  })
})
