// SPDX-License-Identifier: AGPL-3.0-only
//
// #1748 ruling 1: a pure function fits ground bounds into a box with insets. Chosen name and signature (the builder
// adds it to src/lib/city/project.ts):
//   fitIntoBox(bounds: GroundRect, w: number, h: number, insets: { top, right, bottom, left }): Cam
// It returns the flat camera (S, ox, oy) used with FX/FY: the largest even scale at which the bounds fit inside
// [left, w-right] x [top, h-bottom], centred in the free area.
import { describe, expect, it } from 'vitest'
import * as project from './project'
import { FX, FY } from './project'

const fit = (project as unknown as Record<string, (...a: unknown[]) => { S: number; ox: number; oy: number }>).fitIntoBox
const insets = { top: 48, right: 24, bottom: 52, left: 24 }

describe('fitIntoBox (#1748)', () => {
  it('exists', () => {
    expect(typeof fit).toBe('function')
  })

  it('puts every corner of the bounds inside the inset box, touching it on the binding axis', () => {
    const b = { u0: -100, u1: 300, v0: -50, v1: 150 } // wide: width binds
    const c = fit(b, 800, 600, insets)
    expect(FX(c, b.u0)).toBeGreaterThanOrEqual(24 - 1e-6)
    expect(FX(c, b.u1)).toBeLessThanOrEqual(800 - 24 + 1e-6)
    expect(FY(c, b.v0)).toBeGreaterThanOrEqual(48 - 1e-6)
    expect(FY(c, b.v1)).toBeLessThanOrEqual(600 - 52 + 1e-6)
    expect(FX(c, b.u1) - FX(c, b.u0)).toBeCloseTo(800 - 48, 5)
  })

  it('a tall shape is bound by height and centred horizontally in the free width', () => {
    const b = { u0: 0, u1: 100, v0: 0, v1: 400 }
    const c = fit(b, 800, 600, insets)
    expect(FY(c, b.v1) - FY(c, b.v0)).toBeCloseTo(600 - 48 - 52, 5)
    expect(FY(c, b.v0)).toBeCloseTo(48, 5)
    expect((FX(c, b.u0) + FX(c, b.u1)) / 2).toBeCloseTo(24 + (800 - 48) / 2, 5)
  })

  it('scales evenly (no skew) and survives a degenerate zero-size bound', () => {
    const c = fit({ u0: 5, u1: 5, v0: 5, v1: 5 }, 800, 600, insets)
    expect(Number.isFinite(c.S)).toBe(true)
    expect(Number.isFinite(c.ox)).toBe(true)
    expect(Number.isFinite(c.oy)).toBe(true)
  })

  it('a zero inset reproduces the full box', () => {
    const z = { top: 0, right: 0, bottom: 0, left: 0 }
    const b = { u0: 0, u1: 200, v0: 0, v1: 100 }
    const c = fit(b, 400, 300, z)
    expect(FX(c, 0)).toBeCloseTo(0, 5)
    expect(FX(c, 200)).toBeCloseTo(400, 5)
  })
})
