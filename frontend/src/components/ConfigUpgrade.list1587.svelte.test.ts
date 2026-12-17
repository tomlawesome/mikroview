// SPDX-License-Identifier: AGPL-3.0-only
//
// #1587: Settings > Upgrade lists the new settings (AR, "the list, then the
// block"; docs/design/screens/settings/round-9/README.md). Contract pinned:
//  - each setting is a row: a checkbox labelled "include <key>", the key,
//    its one-line description, its default, and a "reference" link to
//    docs/configuration.md#<reference> (no link when reference is empty).
//    The server fields are description, default, group, reference.
//  - groups in the fixed order Access and sign-in, Lookups and names,
//    Detection, Keeping and recovery, Where files are kept; with five
//    settings or fewer there are no groups.
//  - ticking builds ONE block (pre.script) of only the ticked settings;
//    nothing ticked means no block and no copy button.
//  - tally: "none ticked" or "N of M ticked · L lines", with "clear".
//  - "tick all M": only while nothing is ticked and M > 5.
//  - "Where files are kept" folds behind a show/hide button
//    (aria-expanded) per the design rulings.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({ fetchConfigUpgrade: vi.fn() }))
vi.mock('../lib/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }))

import { fetchConfigUpgrade } from '../lib/api'
import { copyToClipboard } from '../lib/clipboard'
import { configUpgradeState } from '../lib/configUpgrade.svelte'
import ConfigUpgrade from './ConfigUpgrade.svelte'

const FILES = 'Where files are kept'

function s(key: string, group: string, reference = key + '-section') {
  return {
    key,
    name: key,
    block: `# about ${key}\n# ${key}: on`,
    description: `Does ${key} things.`,
    default: `${key} default`,
    group,
    reference,
  }
}

const SEVEN = [
  s('ui', 'Access and sign-in'),
  s('reputation', 'Lookups and names'),
  s('flags', 'Detection'),
  s('log', 'Keeping and recovery'),
  s('deviceMac', FILES),
  s('deviceRegistry', FILES, ''),
  s('prefs', FILES),
]

async function mount(settings: ReturnType<typeof s>[]) {
  vi.mocked(fetchConfigUpgrade).mockResolvedValue({ version: 'v1', settings })
  render(ConfigUpgrade)
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}

async function tick(key: string) {
  await fireEvent.click(screen.getByLabelText(`include ${key}`))
  flushSync()
}

const block = () => document.querySelector('pre.script')?.textContent ?? null

describe('ConfigUpgrade list (#1587)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    configUpgradeState.reset()
  })

  it('shows each setting as a row: name, description, default, reference link', async () => {
    await mount(SEVEN)
    expect(screen.getByLabelText('include ui')).toBeTruthy()
    expect(screen.getByText('Does ui things.')).toBeTruthy()
    expect(screen.getByText(/ui default/)).toBeTruthy()
    const links = screen.getAllByRole('link', { name: 'reference' }) as HTMLAnchorElement[]
    expect(links.some((a) => a.href.endsWith('docs/configuration.md#ui-section'))).toBe(true)
  })

  it('has no reference link for a setting with no entry of its own', async () => {
    await mount(SEVEN)
    await fireEvent.click(screen.getByRole('button', { name: /show/ }))
    flushSync()
    const row = screen.getByLabelText('include deviceRegistry').closest('label, li, div')!
    expect(row.querySelector('a')).toBeNull()
  })

  it('draws groups in the fixed order with their names', async () => {
    await mount(SEVEN)
    const text = document.body.textContent ?? ''
    const at = ['Access and sign-in', 'Lookups and names', 'Detection', 'Keeping and recovery', FILES].map((g) =>
      text.indexOf(g),
    )
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('draws no group names with five settings or fewer', async () => {
    await mount(SEVEN.slice(0, 5))
    expect(document.body.textContent).not.toMatch(/Access and sign-in/)
    expect(document.body.textContent).not.toMatch(/Keeping and recovery/)
  })

  it('says the block arrives commented out', async () => {
    await mount(SEVEN)
    expect(document.body.textContent).toMatch(/commented out/)
  })

  it('with nothing ticked shows no block and no copy button, and "none ticked"', async () => {
    await mount(SEVEN)
    expect(block()).toBeNull()
    expect(screen.queryByRole('button', { name: /^copy/ })).toBeNull()
    expect(screen.getByText(/none ticked/)).toBeTruthy()
  })

  it('ticking builds one block of only the ticked settings, in the file order', async () => {
    await mount(SEVEN)
    await tick('log')
    await tick('ui')
    expect(document.querySelectorAll('pre.script')).toHaveLength(1)
    expect(block()).toBe('# about ui\n# ui: on\n\n# about log\n# log: on')
    expect(document.body.textContent).toMatch(/2 of 7 ticked/)
    expect(document.body.textContent).toMatch(/5 lines/)
  })

  it('unticking the last one removes the block again', async () => {
    await mount(SEVEN)
    await tick('ui')
    await tick('ui')
    expect(block()).toBeNull()
    expect(screen.queryByRole('button', { name: /^copy/ })).toBeNull()
  })

  it('Copy copies exactly the block', async () => {
    await mount(SEVEN)
    await tick('flags')
    await tick('ui')
    const copies = screen.getAllByRole('button', { name: /^copy/ })
    await fireEvent.click(copies[copies.length - 1])
    flushSync()
    expect(copyToClipboard).toHaveBeenCalledWith('# about ui\n# ui: on\n\n# about flags\n# flags: on')
  })

  it('clear unticks everything and removes the block', async () => {
    await mount(SEVEN)
    await tick('ui')
    await fireEvent.click(screen.getByRole('button', { name: 'clear' }))
    flushSync()
    expect(block()).toBeNull()
    expect(screen.getByText(/none ticked/)).toBeTruthy()
  })

  it('offers "tick all 7" only while nothing is ticked, and it builds every block, folded rows too', async () => {
    await mount(SEVEN)
    await fireEvent.click(screen.getByRole('button', { name: 'tick all 7' }))
    flushSync()
    expect(block()).toBe(SEVEN.map((x) => x.block).join('\n\n'))
    expect(screen.queryByRole('button', { name: 'tick all 7' })).toBeNull()
    expect(screen.getByLabelText('include deviceMac')).toBeTruthy() // group opened
  })

  it('does not offer "tick all" at five settings or fewer, nor once something is ticked', async () => {
    await mount(SEVEN.slice(0, 5))
    expect(screen.queryByRole('button', { name: /tick all/ })).toBeNull()
  })

  it('does not offer "tick all" once one is ticked', async () => {
    await mount(SEVEN)
    await tick('ui')
    expect(screen.queryByRole('button', { name: /tick all/ })).toBeNull()
  })
})

describe('the files group folds (#1587 design rulings)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    configUpgradeState.reset()
  })

  it('starts folded: one line with its count and caption, rows not drawn', async () => {
    await mount(SEVEN)
    expect(screen.queryByLabelText('include deviceMac')).toBeNull()
    expect(screen.getByText(/each only moves one file out of \/var\/lib\/mikroview/)).toBeTruthy()
    const show = screen.getByRole('button', { name: /show/ })
    expect(show.getAttribute('aria-expanded')).toBe('false')
    // the group's own count, in its own element
    const head = Array.from(document.querySelectorAll('.n')).filter((n) =>
      n.parentElement?.textContent?.includes(FILES),
    )
    expect(head).toHaveLength(1)
    expect(head[0].textContent?.replace(/\s+/g, '')).toBe('·3')
  })

  it('show opens it and becomes hide; hide folds it again', async () => {
    await mount(SEVEN)
    await fireEvent.click(screen.getByRole('button', { name: /show/ }))
    flushSync()
    expect(screen.getByLabelText('include deviceMac')).toBeTruthy()
    const hide = screen.getByRole('button', { name: /hide/ })
    expect(hide.getAttribute('aria-expanded')).toBe('true')
    await fireEvent.click(hide)
    flushSync()
    expect(screen.queryByLabelText('include deviceMac')).toBeNull()
  })

  it('names what the fold button shows or hides, keeping aria-expanded', async () => {
    await mount(SEVEN)
    const show = screen.getByRole('button', { name: /show.*where files are kept/i })
    expect(show.getAttribute('aria-expanded')).toBe('false')
    await fireEvent.click(show)
    flushSync()
    const hide = screen.getByRole('button', { name: /hide.*where files are kept/i })
    expect(hide.getAttribute('aria-expanded')).toBe('true')
  })

  it('has no hide while one of its rows is ticked', async () => {
    await mount(SEVEN)
    await fireEvent.click(screen.getByRole('button', { name: /show/ }))
    flushSync()
    await tick('prefs')
    expect(screen.queryByRole('button', { name: /hide/ })).toBeNull()
    expect(screen.getByLabelText('include prefs')).toBeTruthy()
  })

  it('counts folded settings in the tally', async () => {
    await mount(SEVEN)
    await tick('ui')
    expect(document.body.textContent).toMatch(/1 of 7 ticked/)
  })

  it('is drawn open, with no show, when it has fewer than three rows', async () => {
    const six = [
      s('ui', 'Access and sign-in'), s('reputation', 'Lookups and names'), s('flags', 'Detection'),
      s('log', 'Keeping and recovery'), s('deviceMac', FILES), s('prefs', FILES),
    ]
    await mount(six)
    expect(screen.getByLabelText('include deviceMac')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /show|hide/ })).toBeNull()
  })

  it('is drawn open when no other group has rows', async () => {
    const files = ['deviceMac', 'droplist', 'prefs', 'entities', 'coverage', 'hosts'].map((k) => s(k, FILES))
    await mount(files)
    expect(screen.getByLabelText('include deviceMac')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /show|hide/ })).toBeNull()
  })
})
