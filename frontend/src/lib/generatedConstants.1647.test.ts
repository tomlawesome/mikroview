// SPDX-License-Identifier: AGPL-3.0-only
//
// #1647: constants the front end used to copy by hand from Go come from the
// generated frontend/src/lib/api.gen.ts, which is the only place they are
// written on this side. This test fails, naming file and line, for every
// front-end source file that still defines its own copy of one.
//
// What counts as "its own copy":
//   - MAX_GENERATIONS (Go: backupvault.MaxGenerations): a declaration of that
//     name whose value is a bare number. `export const MAX_GENERATIONS = 10`
//     is a copy; a re-export or an import from api.gen is not.
//   - the quiet window (Go: config.DefaultHostQuietAfter): a declaration whose
//     name contains QUIET_AFTER and whose value is a bare number
//     (`24 * 60 * 60_000`). A value computed from a generated constant is not
//     a copy. The name filter keeps unrelated "quiet" numbers (the QR quiet
//     zone, say) out of it.
//   - the NAT chains (Go: routeros.isNATChain): the string 'srcnat' or
//     'dstnat' written in code, in any quote style.
//
// Comments are stripped first, so a rewritten comment cannot move the verdict.
// Test files, lib/testing/ fixtures and api.gen.ts itself are skipped.
//
// The ingest-loss window is NOT checked here: see the skipped test at the
// bottom. The two sides disagree today and which one is meant is an open
// decision.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest runs from frontend/.
const SRC = resolve(process.cwd(), 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name === 'testing' || name === 'node_modules') continue
      walk(p, out)
    } else if (/\.(ts|svelte)$/.test(name)) {
      if (/\.test\.[a-z.]*$/.test(name) || name.endsWith('.d.ts') || name === 'api.gen.ts') continue
      out.push(p)
    }
  }
  return out
}

// Blank out comments but keep every newline, so line numbers stay true.
function stripComments(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ')
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(^|[\s;,(){}[\]])\/\/[^\n]*/g, (m, lead: string) => lead + blank(m.slice(lead.length)))
}

interface Hit {
  where: string
  text: string
}

function scan(re: RegExp, accept: (m: RegExpExecArray) => boolean = () => true): Hit[] {
  const hits: Hit[] = []
  for (const file of walk(SRC)) {
    const code = stripComments(readFileSync(file, 'utf8'))
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
    let m: RegExpExecArray | null
    while ((m = g.exec(code)) !== null) {
      if (!accept(m)) continue
      const line = code.slice(0, m.index).split('\n').length
      hits.push({ where: `${relative(process.cwd(), file)}:${line}`, text: m[0].trim() })
    }
  }
  return hits
}

const BARE_NUMBER = /^[\d_\s*+\-/().]+$/

function report(hits: Hit[], what: string): string {
  return `${what}; each is a hand copy, import it from api.gen.ts instead:\n${hits.map((h) => `  ${h.where}  ${h.text}`).join('\n')}`
}

describe('no front-end copy of a generated Go constant (#1647)', () => {
  it('MAX_GENERATIONS is not defined outside api.gen.ts', () => {
    const hits = scan(/\b(?:const|let|var)\s+MAX_GENERATIONS\b[^=\n]*=\s*([^\n;]+)/, (m) => BARE_NUMBER.test(m[1].trim()))
    expect(hits.length, report(hits, 'MAX_GENERATIONS is defined as a number')).toBe(0)
  })

  it('the host quiet window is not defined outside api.gen.ts', () => {
    const hits = scan(/\b(?:const|let|var)\s+\w*QUIET_AFTER\w*\b[^=\n]*=\s*([^\n;]+)/, (m) => BARE_NUMBER.test(m[1].trim()))
    expect(hits.length, report(hits, 'the quiet window is defined as a number')).toBe(0)
  })

  it('the NAT chain names are not written out outside api.gen.ts', () => {
    const hits = scan(/(['"`])(?:srcnat|dstnat)\1/)
    expect(hits.length, report(hits, 'a NAT chain name is spelled as a string literal')).toBe(0)
  })

  // OPEN DECISION (#1647): the ingest-loss window is 60 s in the browser
  // (lib/ingestLossBanners.ts WS_DROPPED_WINDOW_MS, for the WebSocket
  // dropped counter) and 5 min in Go (internal/syslog/tcp_listener.go
  // lossWindowDropped / lossWindowRejectedConfigured; 60 s for
  // lossWindowRejected / lossWindowOversized). They count different things,
  // so whether they are one constant or two is the owner's call. Enable and
  // fill this in once it is made; until then nothing here may force them
  // equal.
  it.skip('the ingest-loss window comes from api.gen.ts (blocked: open decision, one constant or two, 60 s vs 5 min)', () => {
    const hits = scan(/\b(?:const|let|var)\s+WS_DROPPED_WINDOW_MS\b[^=\n]*=\s*([^\n;]+)/, (m) => BARE_NUMBER.test(m[1].trim()))
    expect(hits.length, report(hits, 'the loss window is defined as a number')).toBe(0)
  })
})
