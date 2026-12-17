// SPDX-License-Identifier: AGPL-3.0-only
//
// The one browser slug rule (#1529), the same as Go's slugLabel in
// internal/routeros/prefixrule.go: the two are held to one case table,
// internal/routeros/testdata/slug_label_cases.json. ASCII A-Z lowered,
// a-z and 0-9 kept, every other character (non-ASCII too, with no Unicode
// folding, so both languages agree) a hyphen, runs collapsed, hyphens
// trimmed both ends, cut to the budget, a trailing hyphen trimmed again.
//
// The server owns every per-rule log-prefix of a rule that exists on the
// router; this module is for the one prefix only the browser can name,
// the rule compose.ts drafts.

// docs/routeros-setup.md step 3: the whole log-prefix, trailing bar
// included, stays within 15 characters (internal/routeros/commands.go's
// maxLogPrefixLen). One code letter and two bars leave twelve for the label.
export const MAX_LOG_PREFIX = 15
export const MAX_SLUG = MAX_LOG_PREFIX - 3

export function slugLabel(text: string, budget: number): string {
  let out = ''
  let dash = false
  for (const ch of text) {
    if (ch >= 'A' && ch <= 'Z') {
      out += ch.toLowerCase()
      dash = false
    } else if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      out += ch
      dash = false
    } else if (!dash) {
      out += '-'
      dash = true
    }
  }
  return out
    .replace(/^-+|-+$/g, '')
    .slice(0, Math.max(0, budget))
    .replace(/-+$/, '')
}
