// SPDX-License-Identifier: AGPL-3.0-only

// The Source/Destination boxes' "type what you see" matcher (#438): a
// full IP is an exact match, a CIDR is containment, and anything else is
// a case-insensitive substring against whatever the row displays (the
// resolved label) and the raw address text. Order matters and there is
// no mode switch -- the input's own shape decides which rule applies.
//
// Both IPv4 and IPv6 are supported (RouterOS logs either), using BigInt
// for the 128-bit IPv6 arithmetic.
//
// This is the frontend's one address grammar (#1518): format.ts,
// flags.svelte.ts, wizardRun.ts and compose.ts all parse through
// parseAddress rather than holding a pattern of their own. It is strict,
// with no loose mode, because compose.ts pastes what passes into a
// router command: the verdicts are Go's netip.ParseAddr's (the server's
// parser), except that a zone ("2001:db8::1%eth0") is refused. So an IPv4
// octet has no leading zero ("192.0.2.010" is not ".10"), and an IPv6
// literal has at most one "::", groups of one to four hex digits, and
// optionally an embedded IPv4 tail as its last field.

// parseIPv4 is a dotted quad: exactly four decimal octets, each 0..255,
// none with a leading zero (netip refuses one rather than guess whether
// it is octal).
function parseIPv4(s: string): bigint | null {
  const octets = s.split('.')
  if (octets.length !== 4) return null
  let value = 0n
  for (const o of octets) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(o)) return null
    const octet = Number(o)
    if (octet > 255) return null
    value = (value << 8n) | BigInt(octet)
  }
  return value
}

// parseIPv6 expands the "::" zero-run compression (at most one, per
// RFC 4291, standing for at least one group) and accepts an embedded
// IPv4 tail (e.g. "::ffff:192.0.2.1") as the last field only, where it
// replaces the last two 16-bit groups.
function parseIPv6(s: string): { value: bigint; dottedTail: boolean } | null {
  if (!s.includes(':')) return null
  const halves = s.split('::')
  if (halves.length > 2) return null
  const fields = (half: string): string[] => (half === '' ? [] : half.split(':'))
  const head = fields(halves[0])
  const tail = halves.length === 2 ? fields(halves[1]) : []

  const last = halves.length === 2 ? tail : head
  let v4: bigint | null = null
  if (last.length > 0 && last[last.length - 1].includes('.')) {
    v4 = parseIPv4(last.pop() as string)
    if (v4 === null) return null
  }

  const groups = head.length + tail.length + (v4 === null ? 0 : 2)
  if (halves.length === 1 ? groups !== 8 : groups > 7) return null

  let value = 0n
  const push = (g: string): boolean => {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return false
    value = (value << 16n) | BigInt(parseInt(g, 16))
    return true
  }
  if (!head.every(push)) return null
  value <<= 16n * BigInt(8 - groups)
  if (!tail.every(push)) return null
  if (v4 !== null) value = (value << 32n) | v4
  return { value, dottedTail: v4 !== null }
}

type AddressFamily = 4 | 6

export interface ParsedAddress {
  family: AddressFamily
  value: bigint
  /** The text ended in an embedded IPv4 tail ("::ffff:192.0.2.1"). A
   *  valid address, but compose.ts will not print that form into a
   *  router command, and wizardRun.ts leaves it to the server. */
  dottedTail: boolean
}

/** parseAddress accepts a whole-string IPv4 or IPv6 literal, nothing else. */
export function parseAddress(s: string): ParsedAddress | null {
  const v4 = parseIPv4(s)
  if (v4 !== null) return { family: 4, value: v4, dottedTail: false }
  const v6 = parseIPv6(s)
  if (v6 !== null) return { family: 6, ...v6 }
  return null
}

export function isIPv4(s: string): boolean {
  return parseAddress(s)?.family === 4
}

export function isIPv6(s: string): boolean {
  return parseAddress(s)?.family === 6
}

// A MAC address as the server writes one: six two-digit hex groups
// joined by colons. Not an IP address (parseAddress refuses it), but a
// new_device flag's target is one and the watchlist takes one, so what
// a MAC looks like is written here once.
const MAC = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i

export function isMacAddress(s: string): boolean {
  return MAC.test(s)
}

export interface ParsedCidr {
  family: AddressFamily
  base: bigint
  prefix: number
}

/** parseCidr accepts a whole-string "address/prefix", nothing else. */
export function parseCidr(s: string): ParsedCidr | null {
  const i = s.lastIndexOf('/')
  if (i < 0) return null
  const prefixText = s.slice(i + 1)
  if (!/^\d{1,3}$/.test(prefixText)) return null
  const addr = parseAddress(s.slice(0, i))
  if (!addr) return null
  const prefix = Number(prefixText)
  const maxPrefix = addr.family === 4 ? 32 : 128
  if (prefix > maxPrefix) return null
  return { family: addr.family, base: addr.value, prefix }
}

function addressEquals(candidate: string, ip: ParsedAddress): boolean {
  const parsed = parseAddress(candidate)
  return !!parsed && parsed.family === ip.family && parsed.value === ip.value
}

// Exported for lib/natMatch.ts, which asks the same containment question
// of a NAT rule's src-address/dst-address that the filter boxes ask of a
// typed CIDR -- same arithmetic, so the same function rather than a
// second copy that could drift.
export function addressInCidr(candidate: string, cidr: ParsedCidr): boolean {
  const parsed = parseAddress(candidate)
  if (!parsed || parsed.family !== cidr.family) return false
  const width = cidr.family === 4 ? 32n : 128n
  const full = (1n << width) - 1n
  const shift = width - BigInt(cidr.prefix)
  const mask = (full << shift) & full
  return (parsed.value & mask) === (cidr.base & mask)
}

export interface AddressCandidate {
  ip?: string
  hostName?: string
}

// matchesAddressQuery is the Source/Destination boxes' whole matching
// contract. Multiple candidates let one side carry more than one address
// worth checking -- the row's own address plus, for a srcnat/dstnat row,
// the NAT-translated counterpart on that side (see state.svelte.ts's
// srcCandidates/dstCandidates and the NAT-parity section of #438).
export function matchesAddressQuery(query: string, candidates: AddressCandidate[]): boolean {
  const q = query.trim()
  if (!q) return true

  const ip = parseAddress(q)
  if (ip) return candidates.some((c) => !!c.ip && addressEquals(c.ip, ip))

  const cidr = parseCidr(q)
  if (cidr) return candidates.some((c) => !!c.ip && addressInCidr(c.ip, cidr))

  const needle = q.toLowerCase()
  return candidates.some(
    (c) =>
      (c.hostName?.toLowerCase().includes(needle) ?? false) ||
      (c.ip?.toLowerCase().includes(needle) ?? false),
  )
}
