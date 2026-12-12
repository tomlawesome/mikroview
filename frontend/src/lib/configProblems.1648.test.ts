// SPDX-License-Identifier: AGPL-3.0-only
//
// #1648: the config problem wire severity is "warning" (generated union),
// and the front end keeps no hand-written copy of it or of the
// history-held-while-off code.

import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configProblemsState } from './configProblems.svelte'

const fetchMock = vi.fn()

function serve(problems: unknown[]) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ problems }) })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  configProblemsState.reset()
})

const live = (severity: string) => ({
  code: 'history-held-while-off',
  key: 'history.enabled',
  severity,
  message: 'History is off',
})
const startup = { code: 'clamped', key: 'buffer.size', message: 'too large' }

describe('severity word on the wire (#1648)', () => {
  it('a "warning" entry lands in warnings, not in ignored', async () => {
    serve([startup, live('warning')])
    await configProblemsState.ensureLoaded()
    expect(configProblemsState.warnings.map((p) => p.code)).toEqual(['history-held-while-off'])
    expect(configProblemsState.ignored.map((p) => p.code)).toEqual(['clamped'])
  })

  it('an entry with no severity stays in ignored', async () => {
    serve([startup])
    await configProblemsState.ensureLoaded()
    expect(configProblemsState.warnings).toEqual([])
    expect(configProblemsState.ignored).toHaveLength(1)
  })
})

const SRC = resolve(process.cwd(), 'src')

function stripComments(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ')
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(^|[\s;,(){}[\]])\/\/[^\n]*/g, (m, lead: string) => lead + blank(m.slice(lead.length)))
}

function importers(): string[] {
  const out: string[] = [join(SRC, 'lib', 'configProblems.svelte.ts')]
  const walk = (dir: string) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, name.name)
      if (name.isDirectory()) {
        if (name.name !== 'node_modules' && name.name !== 'testing') walk(p)
      } else if (/\.(ts|svelte)$/.test(name.name) && !/\.test\./.test(name.name) && name.name !== 'api.gen.ts') {
        if (/configProblems\.svelte['"]/.test(readFileSync(p, 'utf8')) && !out.includes(p)) out.push(p)
      }
    }
  }
  walk(SRC)
  return out
}

describe('no hand-written copy (#1648)', () => {
  it("no 'warn' severity literal and no history-held-while-off literal", () => {
    const hits: string[] = []
    for (const file of importers()) {
      const code = stripComments(readFileSync(file, 'utf8'))
      code.split('\n').forEach((line, i) => {
        // Single quotes only: class="warn" is a CSS class, not the wire word.
        if (/'warn'/.test(line)) hits.push(`${file}:${i + 1} 'warn'`)
        if (/(['"`])history-held-while-off\1/.test(line)) hits.push(`${file}:${i + 1} history-held-while-off`)
      })
    }
    expect(hits, `hand-written copies:\n${hits.join('\n')}`).toEqual([])
  })
})

// Guard: browser-only ingest-loss banner levels are unchanged (#1648).
describe('ingest-loss banner levels stay as they are (#1648)', () => {
  it('keeps critical | warn | caution | info', () => {
    const src = readFileSync(join(SRC, 'lib', 'ingestLossBanners.ts'), 'utf8')
    expect(src).toContain("export type IngestLossSeverity = 'critical' | 'warn' | 'caution' | 'info'")
    expect(src).toContain("['critical', 'warn', 'caution', 'info']")
  })
})
