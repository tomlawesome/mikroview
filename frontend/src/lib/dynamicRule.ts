// SPDX-License-Identifier: AGPL-3.0-only

// A row RouterOS made itself, not the operator (#1577): with fasttrack on,
// a "special dummy rule to show fasttrack counters" sits first in the
// pushed filter table. It stays in the push for its position, so every
// reader that counts or groups the operator's rules skips it (#1590).
// An older push script omits the field, which reads as not dynamic.
export function isDynamicRule(r: { dynamic?: boolean }): boolean {
  return r.dynamic === true
}

// The operator's rules out of a pushed table.
export function operatorRules<T extends { dynamic?: boolean }>(rules: T[]): T[] {
  return rules.filter((r) => !isDynamicRule(r))
}
