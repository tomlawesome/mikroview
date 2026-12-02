// SPDX-License-Identifier: AGPL-3.0-only
//
// #1352: the IP popover's network owner line -- "Network · AS13335
// Cloudflare, Inc." under the country when the local source knows it,
// nothing at all when it does not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  lookupIp: vi.fn(async () => ({ ip: '192.0.2.2', countryCode: 'US', isp: 'Cloudflare' })),
  geoLookup: vi.fn(async () => ({ country: 'US', asn: 13335, asName: 'Cloudflare, Inc.' })),
}))

import { geoLookup, lookupIp } from '../lib/api'
import { ipLookupState } from '../lib/ipLookup.svelte'
import IpLookupPopover from './IpLookupPopover.svelte'

function openFor(ip: string) {
  render(IpLookupPopover)
  ipLookupState.open(ip, new DOMRect(10, 10, 20, 20))
  flushSync()
}

beforeEach(() => {
  vi.mocked(geoLookup).mockClear()
})

afterEach(() => {
  ipLookupState.close()
  cleanup()
})

describe('the network owner line (#1352)', () => {
  it('draws "Network · AS… owner" under the country when it is known', async () => {
    openFor('192.0.2.2')
    await vi.waitFor(() =>
      expect(screen.getByTestId('ip-lookup-owner').textContent?.trim()).toBe('Network · AS13335 Cloudflare, Inc.'),
    )
    expect(geoLookup).toHaveBeenCalledWith('192.0.2.2')
    // Directly under the country row, not somewhere further down.
    const owner = screen.getByTestId('ip-lookup-owner')
    expect(owner.previousElementSibling?.textContent).toContain('Country')
  })

  it('draws nothing when the source does not know the owner', async () => {
    vi.mocked(geoLookup).mockResolvedValueOnce({ country: 'US', asn: null, asName: null })
    openFor('192.0.2.2')
    await vi.waitFor(() => expect(screen.getByText('Country')).toBeTruthy())
    flushSync()
    expect(screen.queryByTestId('ip-lookup-owner')).toBeNull()
  })

  it('still names the owner when the reputation lookup found nothing', async () => {
    vi.mocked(lookupIp).mockResolvedValueOnce({ ip: '192.0.2.2' } as never)
    openFor('192.0.2.2')
    await vi.waitFor(() => expect(screen.getByTestId('ip-lookup-owner')).toBeTruthy())
    expect(screen.queryByText('No intel found for this IP')).toBeNull()
  })
})

// #1600: placement. jsdom has no layout, so these pin the numbers the
// component computes from the anchor rect and the window height: it
// opens below when it fits, flips above when there is more room there,
// and caps its height to the room it has.
describe('placement near the bottom of the screen (#1600)', () => {
  const realHeight = window.innerHeight

  function setViewportHeight(h: number) {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })
  }

  function openAt(top: number, height = 20) {
    render(IpLookupPopover)
    ipLookupState.open('192.0.2.2', new DOMRect(40, top, 20, height))
    flushSync()
    return screen.getByRole('dialog') as HTMLElement
  }

  // The box's bottom edge as the inline style states it: `top` plus the
  // max-height cap, or an explicit `bottom` offset when flipped.
  function edges(box: HTMLElement) {
    const s = box.style
    const maxH = s.maxHeight ? parseFloat(s.maxHeight) : Number.POSITIVE_INFINITY
    const top = s.top ? parseFloat(s.top) : null
    const bottom = s.bottom ? window.innerHeight - parseFloat(s.bottom) : null
    return { top, bottom, maxH }
  }

  afterEach(() => setViewportHeight(realHeight))

  it('opens below its (i) when it fits there', () => {
    setViewportHeight(800)
    const box = openAt(100)
    const { top } = edges(box)
    expect(top).not.toBeNull()
    expect(top!).toBeGreaterThanOrEqual(120)
    expect(top!).toBeLessThanOrEqual(130)
  })

  it('flips above its (i) when the anchor is near the bottom', () => {
    setViewportHeight(600)
    const box = openAt(570)
    const { top, bottom, maxH } = edges(box)
    // Above: its bottom edge sits at or over the (i)'s top, not below it.
    const bottomEdge = bottom ?? (top ?? 0) + maxH
    expect(bottomEdge).toBeLessThanOrEqual(570 + 2)
    expect(bottomEdge).toBeGreaterThan(400)
  })

  it('caps max-height to the room available when it fits in neither direction', () => {
    setViewportHeight(300)
    const box = openAt(140)
    const { maxH } = edges(box)
    // 140px above, 140px below the 20px (i): the cap may not exceed that.
    expect(Number.isFinite(maxH)).toBe(true)
    expect(maxH).toBeGreaterThan(0)
    expect(maxH).toBeLessThanOrEqual(150)
    expect(getComputedStyle(box).overflowY).toMatch(/auto|scroll/)
  })

  it('never lets the box run below the viewport', () => {
    setViewportHeight(600)
    const box = openAt(570)
    const { top, bottom, maxH } = edges(box)
    const bottomEdge = bottom ?? (top ?? 0) + maxH
    expect(bottomEdge).toBeLessThanOrEqual(600)
  })
})

// #1611: a layout shift (no scroll, no resize) moves the (i); the open box
// follows it.
describe('following its (i) through a layout shift (#1611)', () => {
  it('re-places when the trigger moves without a scroll or resize', async () => {
    let top = 300
    const btn = document.createElement('button')
    btn.getBoundingClientRect = () => new DOMRect(40, top, 20, 20)
    document.body.appendChild(btn)
    render(IpLookupPopover)
    ipLookupState.open('192.0.2.2', new DOMRect(40, top, 20, 20), btn)
    flushSync()
    const box = screen.getByRole('dialog') as HTMLElement
    const before = parseFloat(box.style.top)
    top -= 66
    await vi.waitFor(() => expect(parseFloat(box.style.top)).toBe(before - 66))
    btn.remove()
  })
})
