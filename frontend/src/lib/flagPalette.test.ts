// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { ADVISORY_INK, FAMILY_NAMES, NAMED_FAMILIES, familyOf, worstFamilyOf } from './flagPalette'

// #1661: every family's ink is a reference to its --flag-* token, never a
// hex; the marks are unchanged.

const MARKS: Record<string, string> = {
  hostile: '✱',
  scan: '✱',
  outbound: '✱',
  repeat: '✱',
  surge: '▲',
  presence: '▲',
  custom: '▲',
}

describe('flag family inks are tokens (#1661)', () => {
  it('every named family wears var(--flag-<name>) and keeps its mark', () => {
    expect(FAMILY_NAMES.length).toBe(7)
    for (const name of FAMILY_NAMES) {
      expect(NAMED_FAMILIES[name].ink).toBe(`var(--flag-${name})`)
      expect(NAMED_FAMILIES[name].mark).toBe(MARKS[name])
    }
  })

  it('familyOf hands out the token for built-in detectors', () => {
    expect(familyOf('critical_port').ink).toBe('var(--flag-hostile)')
    expect(familyOf('port_scan').ink).toBe('var(--flag-scan)')
    expect(familyOf('outbound_anomaly').ink).toBe('var(--flag-outbound)')
    expect(familyOf('repeated_drops').ink).toBe('var(--flag-repeat)')
    expect(familyOf('activity_spike').ink).toBe('var(--flag-surge)')
    expect(familyOf('new_device').ink).toBe('var(--flag-presence)')
  })

  it('familyOf gives an unknown (custom) type the custom token', () => {
    expect(familyOf('some-custom-detector-id').ink).toBe('var(--flag-custom)')
    expect(familyOf('some-custom-detector-id').mark).toBe('▲')
  })

  it('worstFamilyOf hands out a token, the worst one', () => {
    expect(worstFamilyOf(['repeated_drops', 'port_scan']).ink).toBe('var(--flag-scan)')
    expect(worstFamilyOf([]).ink).toBe('var(--flag-custom)')
  })

  it('no family ink is a hex', () => {
    for (const fam of Object.values(NAMED_FAMILIES)) expect(fam.ink.startsWith('#')).toBe(false)
  })

  it('the advisory ink is surge’s token', () => {
    expect(ADVISORY_INK).toBe('var(--flag-surge)')
  })
})
