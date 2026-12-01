// SPDX-License-Identifier: AGPL-3.0-only
//
// The one browser helper for RouterOS double-quoted strings. Mirrors
// internal/routeros.QuoteScriptString: '\' and '"' are escaped, and '$'
// too, because RouterOS expands `$name` and `$[cmd]` inside any
// double-quoted string -- a comment or name is whatever someone typed on
// the router or a LAN device picked for itself, and it lands in a line the
// admin pastes (#1529).

/** escapeScript escapes s for the inside of a RouterOS double-quoted string; no surrounding quotes. */
export function escapeScript(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')
}

/** quoteScript is escapeScript(s) in double quotes. */
export function quoteScript(s: string): string {
  return '"' + escapeScript(s) + '"'
}
