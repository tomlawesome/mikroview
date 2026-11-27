// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { expandPortList, isPort, matchesPortQuery } from './portMatch'

describe('matchesPortQuery', () => {
  it('matches an exact port number on either side', () => {
    expect(matchesPortQuery('443', [{ port: 443 }])).toBe(true)
    expect(matchesPortQuery('443', [{ port: 8443 }])).toBe(false)
  })

  it('an empty query matches everything', () => {
    expect(matchesPortQuery('', [{ port: 443 }])).toBe(true)
    expect(matchesPortQuery('  ', [])).toBe(true)
  })

  it('matches a well-known service name (lib/commonPorts.ts)', () => {
    expect(matchesPortQuery('https', [{ port: 443 }])).toBe(true)
    expect(matchesPortQuery('HTTPS', [{ port: 443 }])).toBe(true)
    expect(matchesPortQuery('ssh', [{ port: 443 }])).toBe(false)
  })

  it('matches the operator-configured label (#413) even where it differs from the well-known name', () => {
    expect(matchesPortQuery('nas-share', [{ port: 445, portName: 'nas-share' }])).toBe(true)
    // The well-known name for 445 (SMB) still matches too -- the box
    // matches every label a port might be shown under, not just the one
    // in use for this particular event.
    expect(matchesPortQuery('smb', [{ port: 445, portName: 'nas-share' }])).toBe(true)
  })

  it('a text query with no port label anywhere matches nothing, rather than being ignored', () => {
    // Deliberately unlike the pre-#438 numeric-only box, where a
    // non-numeric value was silently treated as "no filter" -- see
    // state.svelte.test.ts's updated port coverage for why that changed.
    expect(matchesPortQuery('nonesuch', [{ port: 443 }, { port: 22 }])).toBe(false)
  })

  it('a candidate with no port at all (e.g. an ICMP event) never matches, numeric or text', () => {
    expect(matchesPortQuery('443', [{}])).toBe(false)
    expect(matchesPortQuery('http', [{}])).toBe(false)
  })

  it('any candidate matching is enough (source or destination)', () => {
    expect(matchesPortQuery('443', [{ port: 51512 }, { port: 443 }])).toBe(true)
    expect(matchesPortQuery('https', [{ port: 51512 }, { port: 443 }])).toBe(true)
  })
})

// The one browser port grammar (#1509): the same rows as the Go table in
// internal/portspec/portspec_test.go, narrowed to 1..65535 because every
// browser input is user-typed (0 is valid RouterOS but not typeable here).
// expandPortList returns the sorted ports, or null for anything it cannot
// read whole, as parsePortList always has.
describe('isPort', () => {
  const cases: [string, unknown, boolean][] = [
    ['0', 0, false],
    ['-1', -1, false],
    ['1', 1, true],
    ['80', 80, true],
    ['65535', 65535, true],
    ['65536', 65536, false],
    ['a fraction', 1.5, false],
    ['NaN', NaN, false],
    ['Infinity', Infinity, false],
    ['a numeric string', '80', false],
    ['an empty string', '', false],
    ['undefined', undefined, false],
  ]
  for (const [name, input, want] of cases) {
    it(`${name} -> ${want}`, () => {
      expect(isPort(input as number)).toBe(want)
    })
  }
})

describe('expandPortList', () => {
  const cap = 64
  const ok: [string, string, number[]][] = [
    ['single', '80', [80]],
    ['list', '22,80,443', [22, 80, 443]],
    ['range', '1000-1003', [1000, 1001, 1002, 1003]],
    ['mixed list and range', '22,1000-1002', [22, 1000, 1001, 1002]],
    ['range of one', '80-80', [80]],
    ['top of the range', '65535', [65535]],
    ['spaces around a single', ' 80 ', [80]],
    ['spaces around list parts', '80 , 443', [80, 443]],
    ['spaces around a range dash', '1000 - 1002', [1000, 1001, 1002]],
  ]
  for (const [name, text, want] of ok) {
    it(`${name}: ${JSON.stringify(text)}`, () => {
      expect(expandPortList(text, cap)).toEqual(want)
    })
  }

  const bad: [string, string][] = [
    ['lo above hi', '2000-1000'],
    ['zero', '0'],
    ['range from zero', '0-10'],
    ['one past the top', '65536'],
    ['range hi one past the top', '65535-65536'],
    ['far past the top', '99999'],
    ['negative', '-5'],
    ['open range', '80-'],
    ['three-part range', '1-2-3'],
    ['empty', ''],
    ['blank', '   '],
    ['empty part in the middle', '80,,443'],
    ['trailing comma', '80,'],
    ['leading comma', ',80'],
    ['exponent form', '1e2'],
    ['hex form', '0x50'],
    ['plus sign', '+80'],
    ['plus sign on a range end', '80-+90'],
    ['decimal point', '22.0'],
    ['octal form', '0o17'],
    ['binary form', '0b11'],
    ['name', 'ssh'],
    ['one bad part poisons the list', '80,ssh,443'],
    ['space inside a number', '8 0'],
  ]
  for (const [name, text] of bad) {
    it(`${name} is refused: ${JSON.stringify(text)}`, () => {
      expect(expandPortList(text, cap)).toBeNull()
    })
  }

  it('honours the cap: exactly at it is read, one over is refused', () => {
    expect(expandPortList('1-3', 3)).toEqual([1, 2, 3])
    expect(expandPortList('1-4', 3)).toBeNull()
    expect(expandPortList('1,2,3,4', 3)).toBeNull()
    expect(expandPortList('1-65535', cap)).toBeNull()
  })
})
