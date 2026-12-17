// #1692 gate row G: under Glass a boundary card grew when its pin was
// clicked, was re-placed up into the map's top-right corner and came down
// under the dials (z-index 6 over the card's 3, both in `.topo`'s one
// stacking context). The dial's ring then took every click meant for the
// card's pin, so the card could be neither declared nor let go.
//
// The map's own controls are something a floating card must keep clear of,
// as a hard obstacle, in every surface that places one. jsdom lays nothing
// out, so placement cannot be exercised here (the live scenario
// live-topography-card-placement.mjs does that); this guard holds the
// wiring: every `placeCard` call in the topography passes the controls in
// its hard `avoid` set.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync('src/components/Topography.svelte', 'utf8')

describe('topography floating cards keep clear of the map controls (#1692)', () => {
  it('reads the controls off the drawing: the dials and the overlay pills, direct children of .topo', () => {
    const fn = src.match(/function mapControlRects\(host: Element\): Rect\[\] \{[\s\S]*?\n  \}/)
    expect(fn, 'mapControlRects is defined').not.toBeNull()
    expect(fn![0]).toContain(':scope > .dials')
    expect(fn![0]).toContain(':scope > .pills')
    expect(fn![0]).toContain('drawnRects(')
  })

  it('every placeCard call passes an avoid set that includes mapControlRects(host)', () => {
    const calls = [...src.matchAll(/(\w+) = placeCard\(\{[^}]*\}\)/g)]
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const call of calls) {
      // The avoid set is built in the lines just above the call.
      const before = src.slice(Math.max(0, call.index! - 1600), call.index!)
      const avoidDecl = before.lastIndexOf('const avoid')
      expect(avoidDecl, `${call[1]}: an avoid set precedes the call`).toBeGreaterThanOrEqual(0)
      const avoidStmt = before.slice(avoidDecl).split('\n')[0]
      expect(avoidStmt, `${call[1]}: hard avoid includes the map controls`).toContain('mapControlRects(host)')
    }
  })
})
