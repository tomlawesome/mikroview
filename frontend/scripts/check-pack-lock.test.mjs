// SPDX-License-Identifier: AGPL-3.0-only
// #1761, #1764: the lock check CI runs (lint:frontend), and the lock as committed.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packResolved } from './check-pack-lock.mjs'

describe('check-pack-lock', () => {
  it('passes a lock whose @glass/engine entry is a version and an integrity hash', () => {
    const lock = { packages: { 'node_modules/@glass/engine': { version: '0.0.0', integrity: 'sha512-x' } } }
    expect(packResolved(lock)).toEqual([])
  })

  it('names every @glass/engine entry that carries an address, nested ones too', () => {
    const lock = {
      packages: {
        'node_modules/@glass/engine': { version: '0.0.0', resolved: 'https://registry.example/engine.tgz' },
        'node_modules/x/node_modules/@glass/engine': { version: '0.0.0', resolved: 'file:engine.tgz' },
        'node_modules/@glass/engine-other': { version: '1.0.0', resolved: 'https://registry.example/other.tgz' },
        'node_modules/svelte': { version: '5.0.0', resolved: 'https://registry.npmjs.org/svelte.tgz' },
      },
    }
    expect(packResolved(lock)).toEqual([
      'node_modules/@glass/engine -> https://registry.example/engine.tgz',
      'node_modules/x/node_modules/@glass/engine -> file:engine.tgz',
    ])
  })

  it('finds no address in the committed lock', () => {
    const lock = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package-lock.json'), 'utf8'))
    expect(packResolved(lock)).toEqual([])
  })
})
