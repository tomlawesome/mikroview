// SPDX-License-Identifier: AGPL-3.0-only

import { lookupPort } from './commonPorts'

export interface PortCandidate {
  port?: number
  portName?: string
}

// Every label a port might be shown under, for the same "type what you
// see" contract the Source/Destination boxes use (lib/addressMatch.ts):
// the raw number, the operator's own name (#413), and any well-known
// service name(s) lib/commonPorts.ts knows for it.
function portLabels(c: PortCandidate): string[] {
  if (!c.port) return []
  const labels = [String(c.port)]
  if (c.portName) labels.push(c.portName)
  for (const info of lookupPort(c.port) ?? []) labels.push(info.name)
  return labels
}

// matchesPortQuery is the Port box's dual contract (#438): a bare
// integer is an exact port-number match on either side, unchanged from
// before this issue; anything else is a case-insensitive substring
// match against the displayed label on either side.
export function matchesPortQuery(query: string, candidates: PortCandidate[]): boolean {
  const q = query.trim()
  if (!q) return true

  if (/^\d+$/.test(q)) {
    const n = Number(q)
    return candidates.some((c) => c.port === n)
  }

  const needle = q.toLowerCase()
  return candidates.some((c) => portLabels(c).some((label) => label.toLowerCase().includes(needle)))
}

/**
 * isPort is the browser's port check (#1509): a whole number from 1 to
 * 65535. Every port the browser reads is typed by a person, so 0 --
 * valid in RouterOS's grammar, internal/portspec's -- is not one. A
 * string is never a port, even one that reads as a number.
 */
export function isPort(n: number): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535
}

// portNumber reads one end of a part: decimal digits only, as Go's
// portspec does -- Number() alone would take `1e2`, `0x50` and `+80`.
function portNumber(text: string): number | null {
  const t = text.trim()
  if (!/^\d+$/.test(t)) return null
  const n = Number(t)
  return isPort(n) ? n : null
}

/**
 * expandPortList reads RouterOS's dst-port grammar -- a port, a comma
 * list, `lo-hi` ranges, whitespace allowed around a part and around a
 * range's dash -- into its distinct ports, ascending. It is the browser
 * copy of internal/portspec.Parse, narrowed to 1..65535.
 *
 * Null for anything it cannot read whole (an empty part, a sign, a name,
 * a backwards range, a port out of range) and for a list of more than
 * `cap` ports: refusing rather than taking the readable half, because a
 * different set from the one typed is a wrong answer in the operator's
 * own words. An empty text is null too; a caller for whom empty means
 * "nothing" says so itself.
 */
export function expandPortList(text: string, cap: number): number[] | null {
  if (text.trim() === '') return null
  const seen = new Set<number>()
  for (const raw of text.split(',')) {
    const part = raw.trim()
    if (part === '') return null
    const dash = part.indexOf('-')
    if (dash >= 0) {
      const lo = portNumber(part.slice(0, dash))
      const hi = portNumber(part.slice(dash + 1))
      if (lo === null || hi === null || hi < lo || hi - lo + 1 > cap) return null
      for (let p = lo; p <= hi; p++) seen.add(p)
    } else {
      const n = portNumber(part)
      if (n === null) return null
      seen.add(n)
    }
    if (seen.size > cap) return null
  }
  return [...seen].sort((a, b) => a - b)
}
