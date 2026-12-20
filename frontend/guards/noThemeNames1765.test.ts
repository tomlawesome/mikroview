// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
//
// #1765 (ADR-0008 M4, spec 1763 section 11 rules 7 to 10 and 11a): no Glass code is left in mikroview. No tracked
// file's name, and no tracked file's text outside comments, names the theme pack (`glass`, `data-glass`, `--gx-`, any
// case), outside a short allowlist. Excepted words, anywhere: `break-glass`, `GLASS_REQUIRED`, a package under the
// scope (`@glass/<name>`, `@glass:registry`) -- the package name is allowed by word, not by file. Allowlisted files,
// all of them named here: the two the scope-policy list names (owner decision 69a), the README's one note, the
// theme record's note (ADR-0008, "the package name, themePacks.ts, the licence list, one docs note"), and the gate's
// skip list, which must spell the pack's own scenario filenames to skip them. Skipped: `.agents/`
// (the specs and inventory), this file, and the files design-history.txt names (history that stays as written, spec
// 1763 section 11a rule 1; a mock-up not on it is a pack's drawing and moves). Nothing else: until-m4.txt is gone at M4
// ("M4 deletes the list") and the inventory's whole-file MOVES entries are gone with their files, so none is exempt.
// The word is assembled so this file does not trip itself.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repo = resolve(import.meta.dirname, '..', '..')
const SELF = 'frontend/guards/noThemeNames1765.test.ts'
const SCOPE_POLICY = 'frontend/guards/fixtures/scope-policy.txt'
const HISTORY = 'frontend/guards/fixtures/design-history.txt'
const WORD = 'gl' + 'ass'
const PATTERN = new RegExp(`(?<!break-)${WORD}|--gx-`, 'i')
const EXCEPTED = new RegExp(`break-${WORD}|${WORD.toUpperCase()}_REQUIRED|@${WORD}[/:][\\w.-]*`, 'gi')
// CHANGELOG.md for the same reason as README.md: a release has to be able to
// tell a reader the theme exists and how to choose it. Naming it is the point
// of the entry, and the name is already public in the README. Still no Glass
// code -- prose about the pack was never what this guard is for.
const ALLOWED_DOCS = ['README.md', 'CHANGELOG.md', 'docs/decisions/themes.md']
// The blocking gate's skip list. It has to spell the scenario file names it
// skips, and those files belong to the pack, so the names come with them:
// scripts/run-scenarios.sh matches a line against the scenario's own filename,
// and there is nothing for mikroview to rename. Prose about the pack is
// already allowed in a comment, and this file's `#` lines are read as comments
// by both readers -- it is the two bare name lines that need the exemption.
// Carries no Glass code, only names, so the rule this guard exists for
// ("no Glass code is left in mikroview") still holds.
const ALLOWED_SKIP_LIST = ['scripts/quarantine.txt']
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz|wasm|mp4|webm|avif|bmp)$/i

const named = (s: string) => PATTERN.test(s.replace(EXCEPTED, ''))

/** the text with comments taken out; a sentence about the pack in a comment is not a use of it (spec 11 rule 7) */
function code(path: string, src: string): string {
  const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : path.split('/').pop()!.toLowerCase()
  if (['ts', 'js', 'mjs', 'cjs', 'svelte', 'css', 'go', 'html'].includes(ext))
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  if (['sh', 'yml', 'yaml', 'py', 'makefile', 'toml', 'dockerfile'].includes(ext)) return src.replace(/(^|\s)#.*$/gm, '$1')
  return src // markdown, json, plain text: every word counts
}

const tracked = (): string[] =>
  execFileSync('/usr/bin/git', ['-C', repo, 'ls-files', '-z'], { maxBuffer: 1 << 28 }).toString().split('\0').filter(Boolean)

/** a fixture list: one path a line (the first word), `#` lines ignored; empty if absent */
function list(path: string): string[] {
  if (!existsSync(resolve(repo, path))) return []
  return readFileSync(resolve(repo, path), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)[0])
}

const history = () => new Set([HISTORY, ...list(HISTORY)])
const allowed = () =>
  new Set([SELF, SCOPE_POLICY, ...list(SCOPE_POLICY), ...ALLOWED_DOCS, ...ALLOWED_SKIP_LIST])

function offenders(): string[] {
  const ok = allowed()
  const past = history()
  const found: string[] = []
  for (const f of tracked()) {
    if (f.startsWith('.agents/') || ok.has(f) || past.has(f) || !existsSync(resolve(repo, f))) continue
    if (named(f)) { found.push(`${f}  (name)`); continue }
    if (BINARY.test(f)) continue
    if (named(code(f, readFileSync(resolve(repo, f), 'utf8')))) found.push(f)
  }
  return found.sort()
}

describe('the no-theme-names guard (#1765)', () => {
  it('names the word, data-glass and --gx- in any case, but not the excepted words', () => {
    expect(named('Glass')).toBe(true)
    expect(named('<html data-' + WORD + '="1">')).toBe(true)
    expect(named('var(--gx-pane)')).toBe(true)
    expect(named('frontend/src/themes/' + WORD + '/pack.ts')).toBe(true)
    expect(named('the break-glass account')).toBe(false)
    expect(named('GLASS_REQUIRED: "1"')).toBe(false)
    expect(named('"@glass/mikroview": "0.1.0"')).toBe(false)
    expect(named('@glass:registry=https://x.example/')).toBe(false)
    expect(named('break-glass and Glass')).toBe(true)
    expect(named('GLASS_REQUIRED and Glass')).toBe(true)
  })

  it('does not count a comment', () => {
    expect(PATTERN.test(code('a.ts', '// Glass does this\nconst x = 1'))).toBe(false)
    expect(PATTERN.test(code('a.css', '/* glass */ a { color: red }'))).toBe(false)
    expect(PATTERN.test(code('a.yml', 'a: 1 # glass leg\n'))).toBe(false)
    expect(PATTERN.test(code('a.ts', "const t = 'glass'"))).toBe(true)
    expect(PATTERN.test(code('a.md', 'Glass'))).toBe(true)
  })

  it('the allowlist is short, every entry exists, and the lists of the switch are gone', () => {
    const ok = [...allowed()].filter((f) => f !== SELF)
    // 6 until 2026-12-18, when cutting v0.9.0 added two: CHANGELOG.md, which
    // has to name the theme to announce it, and scripts/quarantine.txt, which
    // has to name the pack's scenario files to skip them. The second is
    // temporary -- its two lines come out with the pack release carrying
    // ai/glass #32, and then this entry and this allowance go back to 6. The
    // cap is here so the allowlist cannot creep; raise it only with the same
    // kind of reason written down beside the entry.
    expect(ok.length).toBeLessThanOrEqual(7)
    expect(ok.filter((f) => !existsSync(resolve(repo, f))), 'allowlisted files that are gone').toEqual([])
    expect(existsSync(resolve(repo, 'frontend/guards/fixtures/until-m4.txt')), 'until-m4.txt must go at M4').toBe(false)
  })

  it('design-history.txt stays, and every file on it still exists', () => {
    expect(existsSync(resolve(repo, HISTORY)), `${HISTORY} does not exist`).toBe(true)
    expect(list(HISTORY).filter((f) => !existsSync(resolve(repo, f))), 'listed files that are gone').toEqual([])
  })

  it('an allowlisted file still names the pack: a stale entry fails (the scope-policy files, and the two notes)', () => {
    const stale = [...allowed()].filter((f) => f !== SELF && f !== SCOPE_POLICY && existsSync(resolve(repo, f)) && !PATTERN.test(readFileSync(resolve(repo, f), 'utf8')))
    expect(stale, 'entries that no longer name it').toEqual([])
  })

  it('no tracked file outside the allowlist has the pack in its name or in its text outside a comment', () => {
    const found = offenders()
    expect(found, `${found.length} file(s) name the pack:\n${found.slice(0, 60).join('\n')}${found.length > 60 ? '\n...' : ''}`).toEqual([])
  })
})
