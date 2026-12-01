// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 review finding: a duration field the operator changed is written as
// `<n>s` with n exactly as entered -- no rounding to whole seconds, no
// minimum of one. Only paramFields and paramsFromFields are used; a field is
// changed by assigning its value.

import { describe, expect, it } from 'vitest'
import { paramFields, paramsFromFields } from './definitionEditor'
import type { DefinitionParamSchema } from './types'

const SCHEMA = [
  { name: 'window', type: 'duration', description: 'how long', min: 1e9, max: 3600e9 },
] as unknown as DefinitionParamSchema[]

function writeWindow(stored: string, entered: number): unknown {
  const fields = paramFields(SCHEMA, { window: stored })
  fields[0].value = entered
  return paramsFromFields(fields).window
}

describe('a changed duration is written exactly as entered (#1517)', () => {
  it('0.5 gives 0.5s', () => {
    expect(writeWindow('1m0s', 0.5)).toBe('0.5s')
  })

  it('90.5 gives 90.5s', () => {
    expect(writeWindow('1m0s', 90.5)).toBe('90.5s')
  })
})
