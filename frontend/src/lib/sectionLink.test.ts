// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #1414: Settings is fetched on demand, so goToSection('engineroom/…')
// must wait for it before looking for the section, and must stay
// quiet if it never comes. EngineRoom is replaced by a module whose
// arrival the test controls.
type Outcome = 'pending' | 'works' | 'fails'
const settings = { outcome: 'pending' as Outcome, release: () => {} }

const scrollIntoView = vi.fn()

async function fresh() {
  vi.resetModules()
  settings.release = () => {}
  vi.doMock('../components/EngineRoom.svelte', async () => {
    if (settings.outcome === 'fails') throw new Error('Failed to fetch dynamically imported module')
    if (settings.outcome === 'pending') {
      await new Promise<void>((resolve) => {
        settings.release = resolve
      })
    }
    return { default: function Stub() {} }
  })
  const { goToSection } = await import('./sectionLink')
  const { appState } = await import('./state.svelte')
  appState.view = 'live'
  return { goToSection, appState }
}

function addAnchor(id: string) {
  const el = document.createElement('section')
  el.id = id
  document.body.appendChild(el)
  return el
}

beforeEach(() => {
  settings.outcome = 'pending'
  scrollIntoView.mockReset()
  Element.prototype.scrollIntoView = scrollIntoView
  vi.useFakeTimers()
})

afterEach(() => {
  settings.release()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('goToSection into Settings (#1414)', () => {
  it('still lands on the section when Settings takes longer than a second to arrive', async () => {
    const { goToSection, appState } = await fresh()
    const result = goToSection('engineroom/ingest')
    let settled: boolean | undefined
    void result.then((v) => (settled = v))

    await vi.advanceTimersByTimeAsync(1500)
    expect(settled).toBeUndefined()

    settings.outcome = 'works'
    settings.release()
    await vi.advanceTimersByTimeAsync(100)
    const anchor = addAnchor('engineroom-ingest')
    await vi.advanceTimersByTimeAsync(100)

    expect(await result).toBe(true)
    expect(appState.view).toBe('engineroom')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(scrollIntoView.mock.contexts[0]).toBe(anchor)
  })

  it('scrolls and answers true when Settings is already loaded', async () => {
    settings.outcome = 'works'
    const { goToSection } = await fresh()
    addAnchor('engineroom-ingest')

    const first = goToSection('engineroom/ingest')
    await vi.advanceTimersByTimeAsync(100)
    expect(await first).toBe(true)

    const second = goToSection('engineroom/ingest')
    await vi.advanceTimersByTimeAsync(100)
    expect(await second).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center' })
  })

  it('answers false about a second after Settings arrives if the section never appears', async () => {
    const { goToSection } = await fresh()
    const result = goToSection('engineroom/ingest')
    let settled: boolean | undefined
    void result.then((v) => (settled = v))

    await vi.advanceTimersByTimeAsync(3000)
    expect(settled).toBeUndefined()

    settings.outcome = 'works'
    settings.release()
    await vi.advanceTimersByTimeAsync(500)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(700)

    expect(settled).toBe(false)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('answers false without raising an error when Settings cannot be loaded', async () => {
    settings.outcome = 'fails'
    const { goToSection } = await fresh()

    const result = goToSection('engineroom/ingest')
    const settled = result.then(
      (v) => ({ v }),
      (e) => ({ e }),
    )
    await vi.advanceTimersByTimeAsync(3000)

    expect(await settled).toEqual({ v: false })
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not scroll if the operator moved to another view before Settings arrived', async () => {
    const { goToSection, appState } = await fresh()
    const result = goToSection('engineroom/ingest')
    void result.catch(() => {})
    await vi.advanceTimersByTimeAsync(200)

    appState.view = 'live'
    settings.outcome = 'works'
    settings.release()
    addAnchor('engineroom-ingest')
    await vi.advanceTimersByTimeAsync(2000)
    await result

    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
