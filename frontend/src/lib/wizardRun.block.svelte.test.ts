// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load somewhere down the import chain.
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

import { wizardState } from './wizard.svelte'
import { wizardRun } from './wizardRun.svelte'
import type { SetupCommandsResponse } from './types'

// #1589: the paste-once block is wrapped whole in { ... } so the router
// reads all of it before running any of it, and the logging section (with
// its enrol line) now comes before push and backup.

const ENROL = '/log info "mikroview-enrol demo0000demo0000demo"'

function commands(): SetupCommandsResponse {
  const step = (c: string) => ({ commands: c, note: '', blocked: [] })
  return {
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [], upgrades: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: step('CA-LINE'),
      syslog: step(`SYSLOG-LINE\n${ENROL}`),
      ruleTagging: step(''),
      push: step(''),
      schedule: step('PUSH-LINE'),
      backup: step('BACKUP-LINE'),
      backupSchedule: step('BACKUP-SCHEDULE-LINE'),
      undo: { caTrust: '', syslog: '', schedule: '', backup: '' },
    },
  } as SetupCommandsResponse
}

describe('wizardRun.blockText', () => {
  beforeEach(() => {
    wizardState.reset()
    wizardRun.reset()
    wizardState.commands = commands()
  })

  it('is wrapped in { and }, sections in the order certificate, logging, push, backup', () => {
    wizardRun.push = true
    wizardRun.backup = true
    const lines = wizardRun.blockText.split('\n')
    expect(lines[0]).toBe('{')
    expect(lines.at(-1)).toBe('}')
    const at = (s: string) => lines.findIndex((l) => l.includes(s))
    expect(at('CA-LINE')).toBeGreaterThan(0)
    expect(at('CA-LINE')).toBeLessThan(at('SYSLOG-LINE'))
    expect(at('SYSLOG-LINE')).toBeLessThan(at(ENROL))
    expect(at(ENROL)).toBeLessThan(at('PUSH-LINE'))
    expect(at('PUSH-LINE')).toBeLessThan(at('BACKUP-LINE'))
    expect(lines.filter((l) => l.startsWith('# ')).map((l) => l.replace(/ ·.*/, ''))).toEqual(['# 1', '# 2', '# 3', '# 4'])
  })

  it('omits push and backup when not chosen, still wrapped, logging last', () => {
    wizardRun.push = false
    wizardRun.backup = false
    const lines = wizardRun.blockText.split('\n')
    expect(lines[0]).toBe('{')
    expect(lines.at(-1)).toBe('}')
    expect(lines.at(-2)).toBe(ENROL)
    expect(wizardRun.blockText).not.toContain('PUSH-LINE')
    expect(wizardRun.blockText).not.toContain('BACKUP-LINE')
  })

  it('orders the sections ca, syslog, push, backup', () => {
    wizardRun.push = true
    wizardRun.backup = true
    expect(wizardRun.blockSections.map((s) => s.id)).toEqual(['ca', 'syslog', 'push', 'backup'])
  })
})
