// SPDX-License-Identifier: AGPL-3.0-only
//
// #1476: the frontend ships no QR library. Guard against it coming back.
// (lib/qrcode.test.ts goes with lib/qrcode.ts.)

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest runs from frontend/.
const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'))

describe('the qrcode library is gone (#1476)', () => {
  it('package.json has no qrcode or @types/qrcode in any dependency group', () => {
    for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = pkg[group] ?? {}
      expect(Object.keys(deps), group).not.toContain('qrcode')
      expect(Object.keys(deps), group).not.toContain('@types/qrcode')
    }
  })

  it('src/lib/qrcode.ts does not exist', () => {
    expect(existsSync(resolve(process.cwd(), 'src/lib/qrcode.ts'))).toBe(false)
  })
})
