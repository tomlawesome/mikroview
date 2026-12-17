// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/config/upgrade's types (#1218) and the pure half of the
// pick-from-a-list panel (#1587).

import type { ConfigUpgradeSetting } from './api.gen'

// The wire shapes are generated from internal/api's configUpgradeSetting
// and configUpgradeResponse (#1530).
export type { ConfigUpgradeResponse, ConfigUpgradeSetting } from './api.gen'

/** The two fields the block helpers read. */
type SettingBlock = Pick<ConfigUpgradeSetting, 'key' | 'block'>

/** The groups in the order the panel draws them (round 9, AR). */
export const UPGRADE_GROUPS = [
  'Access and sign-in',
  'Lookups and names',
  'Detection',
  'Keeping and recovery',
  'Where files are kept',
] as const

/** The one group that folds: settings that only move one file. */
export const FILES_GROUP = 'Where files are kept'

export const CONFIG_REFERENCE_URL =
  'https://github.com/tomlawesome/mikroview/blob/main/docs/configuration.md'

/**
 * The one block to paste: the ticked settings' own blocks, comments and
 * all, in the server's (the file's) order whatever order they were ticked
 * in, joined by one blank line. Nothing ticked is ''.
 */
export function buildBlock(settings: readonly SettingBlock[], ticked: ReadonlySet<string>): string {
  return settings
    .filter((s) => ticked.has(s.key))
    .map((s) => s.block)
    .join('\n\n')
}

/** One line of a setting's block: 'c' explains, 'y' is a line an operator would edit. */
export interface BlockLine {
  kind: 'c' | 'y'
  text: string
}

/**
 * Splits a setting's block into explanation and the lines an operator
 * would edit: everything above the key's own line explains, and below it
 * an empty or doubly-commented line explains too.
 */
export function blockLines(setting: SettingBlock): BlockLine[] {
  const lines = setting.block.split('\n')
  const keyLine = new RegExp(`^#? ?${setting.key}:`)
  const at = lines.findIndex((l) => keyLine.test(l))
  return lines.map((text, i) => {
    const body = text.replace(/^#/, '').trim()
    const explains = at < 0 || i < at || body === '' || body.startsWith('#')
    return { kind: explains ? 'c' : 'y', text }
  })
}
