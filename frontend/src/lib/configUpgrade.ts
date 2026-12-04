// SPDX-License-Identifier: AGPL-3.0-only

// Types for GET/POST /api/config/upgrade (#1218) -- kept in their own
// module rather than lib/types.ts, which another change in flight also
// touches -- and the pure half of the pick-from-a-list panel (#1587).

/** One optional setting this build understands that config.yaml does not set. */
export interface ConfigUpgradeSetting {
  key: string
  /** Ready-to-paste YAML, comment lines and all, already "#"-commented. */
  block: string
  /** Every key the block introduces ("ruleNames · hostNames"); key when absent. */
  name?: string
  /** One plain line saying what the setting does (#1587). */
  description?: string
  /** What MikroView does while the setting is left out. */
  default?: string
  /** Which group of the list it belongs to; see UPGRADE_GROUPS. */
  group?: string
  /** Heading anchor in docs/configuration.md; '' when it has no entry of its own. */
  reference?: string
}

export interface ConfigUpgradeResponse {
  /** This build's own version string. */
  version: string
  settings: ConfigUpgradeSetting[]
}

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
export function buildBlock(settings: readonly ConfigUpgradeSetting[], ticked: ReadonlySet<string>): string {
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
export function blockLines(setting: ConfigUpgradeSetting): BlockLine[] {
  const lines = setting.block.split('\n')
  const keyLine = new RegExp(`^#? ?${setting.key}:`)
  const at = lines.findIndex((l) => keyLine.test(l))
  return lines.map((text, i) => {
    const body = text.replace(/^#/, '').trim()
    const explains = at < 0 || i < at || body === '' || body.startsWith('#')
    return { kind: explains ? 'c' : 'y', text }
  })
}
