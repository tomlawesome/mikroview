// SPDX-License-Identifier: AGPL-3.0-only
//
// #1517 (boundary 8): paramsFromFields sends every stored param, but a
// field the operator did not change goes back as the exact wire value it
// arrived with, and a param that was not stored and was not changed is
// left out. Only paramFields and paramsFromFields are used; a field is
// changed by assigning its value.

import { describe, expect, it } from 'vitest'
import { paramFields, paramsFromFields, type ParamField } from './definitionEditor'
import type { DefinitionParamSchema } from './types'

const SCHEMA = [
  { name: 'threshold', type: 'int', description: 'count', min: 2, max: 1000 },
  { name: 'window', type: 'duration', description: 'how long', min: 1e9, max: 3600e9 },
  { name: 'strict', type: 'bool', description: 'strict' },
  { name: 'mode', type: 'enum', description: 'mode', enumValues: ['alpha', 'beta', 'gamma'] },
  { name: 'ports', type: 'portList', description: 'ports' },
  { name: 'names', type: 'stringList', description: 'names' },
  { name: 'hosts', type: 'hostList', description: 'hosts' },
] as unknown as DefinitionParamSchema[]

function field(fields: ParamField[], name: string): ParamField {
  const f = fields.find((x) => x.schema.name === name)
  if (!f) throw new Error(`no field ${name}`)
  return f
}

describe('paramsFromFields keeps what the operator did not touch', () => {
  it('sends a 1m30.5s window back as it came when only the number changed', () => {
    const fields = paramFields(SCHEMA, { threshold: 15, window: '1m30.5s' })
    field(fields, 'threshold').value = 20
    const out = paramsFromFields(fields)
    expect(out.window).toBe('1m30.5s')
    expect(out.threshold).toBe(20)
  })

  it('still sends every stored param, changed or not', () => {
    const fields = paramFields(SCHEMA, { threshold: 15, window: '1m30.5s', strict: true })
    field(fields, 'threshold').value = 20
    expect(paramsFromFields(fields)).toEqual({ threshold: 20, window: '1m30.5s', strict: true })
  })

  it('writes a changed window as a whole-second Go duration, as before', () => {
    const fields = paramFields(SCHEMA, { threshold: 15, window: '1m30.5s' })
    field(fields, 'window').value = 120
    const out = paramsFromFields(fields)
    expect(out.window).toBe('120s')
    expect(out.threshold).toBe(15)
  })

  it('sends the original text again when the window is changed and put back', () => {
    const fields = paramFields(SCHEMA, { threshold: 15, window: '1m30.5s' })
    const shown = field(fields, 'window').value
    field(fields, 'window').value = 120
    field(fields, 'window').value = shown
    expect(paramsFromFields(fields).window).toBe('1m30.5s')
  })

  it('returns untouched bool, enum, port, string and host lists as the wire had them', () => {
    const wire = {
      strict: true,
      mode: 'beta',
      ports: [443, 22, 8080],
      names: ['zeta', 'alpha'],
      hosts: ['203.0.113.7', '198.51.100.0/24'],
      threshold: 15,
    }
    // No duration among them: a stored duration is the other test's.
    const fields = paramFields(
      SCHEMA.filter((s) => s.name !== 'window'),
      wire,
    )
    expect(paramsFromFields(fields)).toEqual(wire)
  })

  it('keeps ports as numbers, in order, when another field is the one that changed', () => {
    const fields = paramFields(SCHEMA, { ports: [443, 22, 8080], threshold: 15 })
    field(fields, 'threshold').value = 16
    const out = paramsFromFields(fields)
    expect(out.ports).toEqual([443, 22, 8080])
    expect(out.threshold).toBe(16)
  })

  it('writes a changed port list as numbers', () => {
    const fields = paramFields(SCHEMA, { ports: [443, 22] })
    field(fields, 'ports').value = ['443', '22', '8080']
    expect(paramsFromFields(fields).ports).toEqual([443, 22, 8080])
  })
})

describe('paramsFromFields and a param that was never stored', () => {
  it('leaves the key out when the field was not changed', () => {
    const fields = paramFields(SCHEMA, { threshold: 15 })
    const out = paramsFromFields(fields)
    expect(out).toEqual({ threshold: 15 })
    for (const absent of ['window', 'strict', 'mode', 'ports', 'names', 'hosts']) {
      expect(Object.prototype.hasOwnProperty.call(out, absent)).toBe(false)
    }
  })

  it('leaves everything out when nothing is stored and nothing is changed', () => {
    expect(paramsFromFields(paramFields(SCHEMA, undefined))).toEqual({})
    expect(paramsFromFields(paramFields(SCHEMA, {}))).toEqual({})
  })

  it('includes it once the operator changes it', () => {
    const fields = paramFields(SCHEMA, { threshold: 15 })
    field(fields, 'window').value = 30
    field(fields, 'strict').value = true
    field(fields, 'names').value = ['x']
    field(fields, 'ports').value = ['22']
    const out = paramsFromFields(fields)
    expect(out).toEqual({ threshold: 15, window: '30s', strict: true, names: ['x'], ports: [22] })
  })
})
