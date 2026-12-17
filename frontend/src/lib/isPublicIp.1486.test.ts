// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isPublicIp, setHomeNetworks } from './format'

// #1486: isPublicIp must give the Go classifier's answer for IPv6. The
// rows are shared with internal/ipscope (is_public_fixture_1486_test.go),
// whose (*Scope).IsPublic -- internal/ipscope/ipscope.go:158 -- is the
// source of the expected values: unmap, then not public if private (RFC
// 1918 and fc00::/7), loopback, unspecified, link-local unicast or
// link-local multicast (the 224.0.0.x block, ff02::/16 and ff12::), and
// not public if in networks.home. Documentation ranges, CGNAT, other
// multicast and 64:ff9b::/96 stay public.
const here = dirname(fileURLToPath(import.meta.url))
const fixture: { cases: { addr: string; public: boolean; why: string; home?: string[] }[] } = JSON.parse(
  readFileSync(resolve(here, '../../../internal/ipscope/testdata/is_public_cases.json'), 'utf8'),
)

describe('isPublicIp agrees with the Go classifier (#1486)', () => {
  afterEach(() => setHomeNetworks([]))
  for (const c of fixture.cases) {
    it(`${c.addr}${c.home ? ' with home ' + c.home.join(',') : ''}: ${c.why}`, () => {
      setHomeNetworks(c.home ?? [])
      expect(isPublicIp(c.addr)).toBe(c.public)
    })
  }
})
