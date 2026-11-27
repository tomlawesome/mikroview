// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isIPv4, isIPv6, isMacAddress, matchesAddressQuery, parseAddress, parseCidr } from './addressMatch'

// Table tests for the precedence rules #438 pins down: a full IP is an
// exact match, a CIDR is containment, anything else is a substring
// against the label and/or the raw address -- in that order, with no
// mode switch.
describe('matchesAddressQuery precedence', () => {
  const cases: {
    name: string
    query: string
    candidates: { ip?: string; hostName?: string }[]
    want: boolean
  }[] = [
    {
      name: 'exact IPv4 match',
      query: '203.0.113.5',
      candidates: [{ ip: '203.0.113.5' }],
      want: true,
    },
    {
      name: 'exact IPv4 non-match against a different host',
      query: '203.0.113.5',
      candidates: [{ ip: '203.0.113.50' }],
      want: false,
    },
    {
      name: 'a full IP does not fall back to substring against a similar-looking address',
      query: '203.0.113.5',
      // Would match as a substring, but the exact-IP rule takes over
      // entirely once the query itself parses as a whole address.
      candidates: [{ ip: '203.0.113.50' }, { hostName: '203.0.113.5-ish' }],
      want: false,
    },
    {
      name: 'IPv4 CIDR containment',
      query: '203.0.113.0/24',
      candidates: [{ ip: '203.0.113.200' }],
      want: true,
    },
    {
      name: 'IPv4 CIDR exclusion',
      query: '203.0.113.0/25',
      candidates: [{ ip: '203.0.113.200' }],
      want: false,
    },
    {
      name: '/0 matches every address of that family',
      query: '0.0.0.0/0',
      candidates: [{ ip: '192.0.2.8' }],
      want: true,
    },
    {
      name: 'exact IPv6 match',
      query: '2001:db8::1',
      candidates: [{ ip: '2001:0db8:0000:0000:0000:0000:0000:0001' }],
      want: true,
    },
    {
      name: 'IPv6 CIDR containment',
      query: '2001:db8::/32',
      candidates: [{ ip: '2001:db8:abcd::1' }],
      want: true,
    },
    {
      name: 'IPv6 CIDR exclusion',
      query: '2001:db8::/32',
      candidates: [{ ip: '2001:db9::1' }],
      want: false,
    },
    {
      name: 'an IPv4 query never matches an IPv6 candidate',
      query: '10.0.0.1',
      candidates: [{ ip: '::ffff:a00:1' }],
      want: false,
    },
    {
      name: 'substring match against the displayed label',
      query: 'nas',
      candidates: [{ ip: '203.0.113.5', hostName: 'nas-basement' }],
      want: true,
    },
    {
      name: 'substring match against the raw address (partial IP)',
      query: '203.0',
      candidates: [{ ip: '203.0.113.5', hostName: 'nas-basement' }],
      want: true,
    },
    {
      name: 'substring match is case-insensitive',
      query: 'NAS',
      candidates: [{ ip: '203.0.113.5', hostName: 'nas-basement' }],
      want: true,
    },
    {
      name: 'substring match fails when neither label nor address contains it',
      query: 'printer',
      candidates: [{ ip: '203.0.113.5', hostName: 'nas-basement' }],
      want: false,
    },
    {
      name: 'a malformed CIDR (prefix out of range) falls back to substring',
      query: '203.0.113.5/99',
      candidates: [{ hostName: '203.0.113.5/99 literally' }],
      want: true,
    },
    {
      name: 'a malformed CIDR still fails the substring bucket if it does not appear anywhere',
      query: '203.0.113.5/99',
      candidates: [{ ip: '203.0.113.5' }],
      want: false,
    },
    {
      name: 'an empty query matches everything',
      query: '',
      candidates: [],
      want: true,
    },
    {
      name: 'a whitespace-only query matches everything',
      query: '   ',
      candidates: [{ ip: '203.0.113.5' }],
      want: true,
    },
    {
      name: 'any candidate matching is enough (NAT counterpart alongside the real address)',
      query: '198.51.100.9',
      candidates: [{ ip: '10.0.0.5', hostName: 'workstation' }, { ip: '198.51.100.9' }],
      want: true,
    },
    {
      name: 'the NAT counterpart participates in substring matching too, with no label',
      query: '51.100',
      candidates: [{ ip: '10.0.0.5', hostName: 'workstation' }, { ip: '198.51.100.9' }],
      want: true,
    },
  ]

  for (const c of cases) {
    it(c.name, () => {
      expect(matchesAddressQuery(c.query, c.candidates)).toBe(c.want)
    })
  }
})

describe('parseAddress', () => {
  it('rejects an octet over 255', () => {
    expect(parseAddress('203.0.113.256')).toBeNull()
  })

  it('rejects a bare hostname', () => {
    expect(parseAddress('nas-basement')).toBeNull()
  })

  it('parses an IPv6 address with embedded IPv4', () => {
    const parsed = parseAddress('::ffff:192.0.2.1')
    expect(parsed).not.toBeNull()
    expect(parsed?.family).toBe(6)
  })
})

describe('parseCidr', () => {
  it('rejects a prefix longer than the family allows', () => {
    expect(parseCidr('203.0.113.0/33')).toBeNull()
    expect(parseCidr('2001:db8::/129')).toBeNull()
  })

  it('rejects an address with no slash', () => {
    expect(parseCidr('203.0.113.0')).toBeNull()
  })
})

// #1518: one address grammar. The rows are what Go's netip.ParseAddr
// says, except where compose.ts's grammar (canonical: the value is
// pasted into a router command) is stricter -- there compose.ts wins and
// the row says so. Only null / not null is pinned for parseAddress, and
// which family isIPv4/isIPv6 report.
describe('one address grammar (#1518)', () => {
  const cases: { name: string; input: string; family: 4 | 6 | null }[] = [
    { name: 'plain IPv4', input: '192.0.2.1', family: 4 },
    { name: 'all-zero IPv4', input: '0.0.0.0', family: 4 },
    { name: 'a lone zero octet is not a leading zero', input: '192.0.2.0', family: 4 },
    { name: 'highest octet', input: '255.255.255.255', family: 4 },
    { name: 'leading zero (netip refuses; 010 must not read as 10)', input: '192.0.2.010', family: null },
    { name: 'leading zero in the first octet', input: '010.0.0.1', family: null },
    { name: 'a double zero is a leading zero', input: '192.0.2.00', family: null },
    { name: 'octet over 255', input: '192.0.2.256', family: null },
    { name: 'octet far over 255', input: '999.1.1.1', family: null },
    { name: 'three octets', input: '192.0.2', family: null },
    { name: 'five octets', input: '192.0.2.1.5', family: null },
    { name: 'empty string', input: '', family: null },
    { name: 'leading whitespace', input: ' 192.0.2.1', family: null },
    { name: 'trailing whitespace', input: '192.0.2.1 ', family: null },
    { name: 'hex octets', input: '0xc0.0.2.1', family: null },
    { name: 'a prefix length is not an address', input: '192.0.2.0/24', family: null },
    { name: 'an IPv4 port is not an address', input: '192.0.2.1:514', family: null },
    { name: 'full IPv6, eight groups', input: '2001:db8:0:0:0:0:0:1', family: 6 },
    { name: 'full IPv6, four-digit groups, upper case', input: '2001:0DB8:0000:0000:0000:0000:0000:0001', family: 6 },
    { name: 'the unspecified address', input: '::', family: 6 },
    { name: 'loopback', input: '::1', family: 6 },
    { name: 'compressed in the middle', input: '2001:db8::1', family: 6 },
    { name: 'compressed at the end', input: 'fd00:13::', family: 6 },
    { name: 'compressed at the start', input: '::db8:1', family: 6 },
    { name: 'two :: runs', input: 'fd00::13::1', family: null },
    { name: ':: standing for no group at all (eight groups plus ::)', input: '1:2:3:4:5:6:7::8', family: null },
    { name: 'a group of more than four hex digits', input: '12345::1', family: null },
    { name: 'a non-hex digit', input: 'g::1', family: null },
    { name: 'too few groups and no ::', input: '1:2:3:4:5:6:7', family: null },
    { name: 'too many groups', input: '1:2:3:4:5:6:7:8:9', family: null },
    { name: 'three colons', input: ':::', family: null },
    { name: 'a single leading colon', input: ':1:2:3:4:5:6:7', family: null },
    { name: 'a trailing single colon', input: 'fd00:13::1:', family: null },
    { name: 'dead:beef is two groups, not a full address', input: 'dead:beef', family: null },
    { name: 'an IPv6 prefix length is not an address', input: '2001:db8::/32', family: null },
    // netip.ParseAddr accepts a zone ("fe80::1%eth0"); compose.ts's
    // grammar does not, and compose.ts is canonical, so it is refused.
    { name: 'a zone (netip accepts; compose.ts refuses, so refused)', input: 'fe80::1%eth0', family: null },
    // netip and the existing parseAddress accept an embedded IPv4 tail.
    // compose.ts's IPV6 pattern has no such form, so this row follows
    // netip and the spec; the existing parseAddress test above pins it too.
    { name: 'IPv4-mapped address', input: '::ffff:192.0.2.1', family: 6 },
    { name: 'IPv4-mapped with a leading zero in the tail', input: '::ffff:192.0.2.010', family: null },
    { name: 'IPv4-mapped with an octet over 255 in the tail', input: '::ffff:192.0.2.256', family: null },
  ]

  for (const c of cases) {
    it(`${c.name}: ${JSON.stringify(c.input)}`, () => {
      expect(parseAddress(c.input) === null).toBe(c.family === null)
      expect(isIPv4(c.input)).toBe(c.family === 4)
      expect(isIPv6(c.input)).toBe(c.family === 6)
    })
  }

  it('parseAddress reports the family it parsed', () => {
    expect(parseAddress('192.0.2.1')?.family).toBe(4)
    expect(parseAddress('2001:db8::1')?.family).toBe(6)
  })
})

// #1518: the callers hold no address grammar of their own. Read-the-file
// check, the same style as narrowBreakpoint.test.ts.
describe('callers use lib/addressMatch (#1518)', () => {
  const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
  // Fragments of a hand-written address grammar: a dotted quad of
  // \d{1,3} groups, the 25[0-5] octet alternation, hex-digit classes,
  // {1,4} group lengths, and the no-leading-zero octet.
  const ownGrammar = [/\\d\{1,3\}\)\\\./, /25\[0-5\]/, /\[0-9a-fA-F/, /\{1,4\}/, /\[1-9\]\[0-9\]\{0,2\}/]

  for (const file of ['./format.ts', './flags.svelte.ts', './wizardRun.ts', './compose.ts']) {
    it(`${file} imports from ./addressMatch`, () => {
      expect(read(file)).toMatch(/from '\.\/addressMatch'/)
    })
    it(`${file} has no address regex of its own`, () => {
      const src = read(file)
      for (const re of ownGrammar) expect(src).not.toMatch(re)
    })
  }
})

// #1518 review: a new_device flag's target is a MAC address. It is not an
// IP address (parseAddress refuses it), but the drawer still offers to
// watch it, so the one grammar module also names what a MAC looks like.
describe('isMacAddress (#1518)', () => {
  const rows: [string, boolean][] = [
    ['AA:BB:CC:00:11:22', true],
    ['aa:bb:cc:00:11:22', true],
    ['Aa:bB:cC:0a:1F:22', true],
    ['AA:BB:CC:00:11', false],
    ['AA:BB:CC:00:11:22:33', false],
    ['A:BB:CC:00:11:22', false],
    ['AA:BB:CC:00:11:2', false],
    ['AA-BB-CC-00-11-22', false],
    [' AA:BB:CC:00:11:22', false],
    ['AA:BB:CC:00:11:22 ', false],
    ['198.51.100.7', false],
    ['dead:beef', false],
    ['GG:BB:CC:00:11:22', false],
    ['', false],
  ]
  for (const [input, want] of rows) {
    it(`${JSON.stringify(input)} is ${want ? '' : 'not '}a MAC address`, () => {
      expect(isMacAddress(input)).toBe(want)
    })
  }

  it('a MAC address is not an IP address', () => {
    expect(parseAddress('AA:BB:CC:00:11:22')).toBeNull()
  })
})
