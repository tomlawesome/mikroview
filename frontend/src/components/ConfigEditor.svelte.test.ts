// SPDX-License-Identifier: AGPL-3.0-only
//
// #1347: the full-screen config editor over a mocked API -- checking
// after a pause in typing, Carry forward, Show/Hide secrets, the
// download's password-again path, snapshots, and the keys.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', () => ({
  openConfigEditor: vi.fn(),
  validateConfig: vi.fn(),
  fetchConfigSnapshots: vi.fn(),
  carryForwardConfig: vi.fn(),
  createConfigSnapshot: vi.fn(),
  deleteConfigSnapshot: vi.fn(),
  downloadConfig: vi.fn(),
  fetchConfigSnapshot: vi.fn(),
  revealConfigSecrets: vi.fn(),
}))
vi.mock('../lib/export', () => ({ saveBlob: vi.fn() }))

import {
  carryForwardConfig,
  createConfigSnapshot,
  deleteConfigSnapshot,
  downloadConfig,
  fetchConfigSnapshot,
  fetchConfigSnapshots,
  openConfigEditor,
  revealConfigSecrets,
  validateConfig,
} from '../lib/api'
import { saveBlob } from '../lib/export'
import { authState } from '../lib/auth.svelte'
import { configEditorState, VALIDATE_PAUSE_MS } from '../lib/configEditor.svelte'
import type { ConfigEditorOpen, ConfigSnapshotSummary } from '../lib/types'
import ConfigEditor from './ConfigEditor.svelte'

const TEXT = [
  '# MikroView configuration -- keep these four lines; MikroView reads them.',
  '# schema: 7',
  '# written-by: mikroview v0.6.1',
  '# layout: 1',
  'listen:',
  '  http: ":8080"',
  'oidc:',
  '  clientSecret: <<secret:oidc.clientSecret>>',
  '  cookieSecret: <<secret:oidc.cookieSecret>>',
].join('\n')

function opened(overrides: Partial<ConfigEditorOpen> = {}): ConfigEditorOpen {
  return {
    text: TEXT,
    path: '/etc/mikroview/config.yaml',
    changedSinceStart: false,
    header: { schema: 7, writtenBy: 'mikroview v0.6.1', layout: 1 },
    schemaGuess: 7,
    runningVersion: 'v0.7.0',
    runningSchema: 8,
    ...overrides,
  }
}

const SNAPS: ConfigSnapshotSummary[] = [
  { id: 's1', when: '2026-09-27T10:00:00Z', by: 'alex', schema: 7, version: 'mikroview v0.6.1', why: 'manual', note: 'before the move' },
  { id: 's2', when: '2026-09-26T10:00:00Z', by: 'alex', schema: 7, version: '', why: 'before-carry-forward', note: null },
]

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  flushSync()
}

async function openEditor(overrides: Partial<ConfigEditorOpen> = {}) {
  vi.mocked(openConfigEditor).mockResolvedValue(opened(overrides))
  await configEditorState.open('pw')
  render(ConfigEditor)
  await settle()
}

function textarea(): HTMLTextAreaElement {
  return screen.getByLabelText('config.yaml') as HTMLTextAreaElement
}

async function type(value: string) {
  await fireEvent.input(textarea(), { target: { value } })
}

beforeEach(() => {
  vi.clearAllMocks()
  configEditorState.reset()
  vi.mocked(validateConfig).mockResolvedValue({ problems: [] })
  vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: [], keep: 5 })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the text and the Problems rail', () => {
  it('shows the running config with a line-number gutter and the file facts', async () => {
    await openEditor()
    expect(textarea().value).toBe(TEXT)
    expect(document.querySelectorAll('.gutter .ln').length).toBe(9)
    expect(screen.getByText('/etc/mikroview/config.yaml')).toBeTruthy()
    expect(document.querySelector('.facts')?.textContent).toMatch(/schema 7, written by mikroview v0\.6\.1/)
    expect(document.querySelector('.facts')?.textContent).toMatch(/this MikroView is v0\.7\.0, schema 8/)
    expect(screen.queryByText(/changed on disk/)).toBeNull()
  })

  it('says so when the file changed on disk since start', async () => {
    await openEditor({ changedSinceStart: true })
    expect(screen.getByText(/has changed on disk since MikroView started/)).toBeTruthy()
  })

  it('checks the text only once typing pauses, and lists what comes back', async () => {
    await openEditor()
    vi.useFakeTimers()
    vi.mocked(validateConfig).mockClear()
    vi.mocked(validateConfig).mockResolvedValue({
      problems: [
        { line: 6, key: 'listen.htp', severity: 'fatal', message: 'listen.htp is not a setting MikroView knows' },
        { line: 2, key: '', severity: 'warning', message: 'schema 7 is older than this version' },
      ],
    })

    await type(TEXT + '\nx')
    await vi.advanceTimersByTimeAsync(300)
    await type(TEXT + '\nxy')
    await vi.advanceTimersByTimeAsync(VALIDATE_PAUSE_MS - 1)
    expect(validateConfig).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(validateConfig).toHaveBeenCalledTimes(1)
    expect(validateConfig).toHaveBeenCalledWith(TEXT + '\nxy')
    await settle()

    const rows = Array.from(document.querySelectorAll('.plist button.row')).map((b) => b.textContent?.replace(/\s+/g, ' ').trim())
    expect(rows).toEqual([
      'line 6 must fix listen.htp is not a setting MikroView knows',
      'line 2 warning schema 7 is older than this version',
    ])
    expect(document.querySelector('.gutter .ln.error')?.textContent).toBe('6')
    expect(document.querySelector('.gutter .ln.warning')?.textContent).toBe('2')
    // The fatal problem is counted as "must be fixed"; the warning is not.
    expect(document.querySelector('h3 .count')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('2 · 1 must be fixed')
  })

  it('moves the caret to a problem\'s line when it is clicked', async () => {
    vi.mocked(validateConfig).mockResolvedValue({
      problems: [{ line: 6, key: 'listen.http', severity: 'fatal', message: 'bad port' }],
    })
    await openEditor()
    await fireEvent.click(screen.getByText('bad port'))
    const offset = TEXT.split('\n').slice(0, 5).join('\n').length + 1
    expect(textarea().selectionStart).toBe(offset)
    expect(document.activeElement).toBe(textarea())
  })

  it('says plainly when there is nothing wrong, and when the check itself failed', async () => {
    await openEditor()
    expect(screen.getByText(/No problems found/)).toBeTruthy()
    vi.mocked(validateConfig).mockRejectedValue(new Error('the server could not do that (500)'))
    await configEditorState.validateNow()
    flushSync()
    expect(screen.getByText('Could not check the text: the server could not do that (500)')).toBeTruthy()
  })
})

describe('Carry forward', () => {
  it('replaces the text with the server\'s and lists each change above the problems', async () => {
    await openEditor()
    vi.mocked(carryForwardConfig).mockResolvedValue({
      text: '# schema: 8\nlisten:\n  syslog: ":5514"\n',
      changes: [
        { kind: 'renamed', key: 'listen.syslogUdp', to: 'listen.syslog', line: 3, lineIn: 'after', note: 'renamed in v0.2.0' },
        { kind: 'removed', key: 'store.maxEvents', to: '', line: 0, lineIn: '', note: 'no longer used' },
      ],
      problems: [{ line: 3, key: 'listen.syslog', severity: 'warning', message: 'check the port' }],
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Carry forward' }))
    await settle()

    expect(carryForwardConfig).toHaveBeenCalledWith(TEXT)
    expect(textarea().value).toBe('# schema: 8\nlisten:\n  syslog: ":5514"\n')
    const changes = Array.from(document.querySelectorAll('.changes button.row')).map((b) =>
      b.textContent?.replace(/\s+/g, ' ').trim(),
    )
    expect(changes).toEqual([
      'renamed listen.syslogUdp → listen.syslog renamed in v0.2.0',
      'removed store.maxEvents no longer used',
    ])
    expect(screen.getByText(/What Carry forward changed \(2\)/)).toBeTruthy()
    expect(screen.getByText('check the port')).toBeTruthy()
    // The server kept a snapshot before changing anything.
    expect(fetchConfigSnapshots).toHaveBeenCalledTimes(2)
  })

  // A6-F6 (#1637): Carry forward's line numbers refer to the text it was
  // given, which is no longer the text in the editor. Each change names the
  // text its line is in with lineIn ('before' | 'after'). A line in the new
  // text is a jump; one that refers only to the old text is labelled and is
  // not a jump into the new text.
  it('jumps only for a line in the new text and labels a line in the old text "before"', async () => {
    await openEditor()
    const newText = Array.from({ length: 12 }, (_, i) => `line${i + 1}`).join('\n')
    vi.mocked(carryForwardConfig).mockResolvedValue({
      text: newText,
      changes: [
        { kind: 'removed', key: 'store.maxEvents', to: '', line: 7, lineIn: 'before', note: 'no longer used' },
        { kind: 'moved', key: 'listen', to: '', line: 3, lineIn: 'after', note: 'moved up' },
      ],
      problems: [],
    } as unknown as Awaited<ReturnType<typeof carryForwardConfig>>)
    await fireEvent.click(screen.getByRole('button', { name: 'Carry forward' }))
    await settle()

    const rows = Array.from(document.querySelectorAll('.changes button.row')) as HTMLButtonElement[]
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toMatch(/line 7 before/)
    expect(rows[1].textContent).not.toMatch(/before/)

    // A line that refers to the old text does not move the caret in the new.
    const ta = textarea()
    ta.setSelectionRange(0, 0)
    await fireEvent.click(rows[0])
    expect(ta.selectionStart).toBe(0)

    // A line in the new text jumps to the start of that line (line 3).
    await fireEvent.click(rows[1])
    expect(ta.selectionStart).toBe('line1\nline2\n'.length)
  })

  it('asks to confirm the guessed schema first for a file with no header', async () => {
    await openEditor({ header: null, schemaGuess: 3 })
    vi.mocked(carryForwardConfig).mockResolvedValue({ text: 'x', changes: [], problems: [] })
    expect(document.querySelector('.facts')?.textContent).toMatch(/no header — written before v0\.7 · looks like schema 3/)

    await fireEvent.click(screen.getByRole('button', { name: 'Carry forward' }))
    expect(carryForwardConfig).not.toHaveBeenCalled()
    expect(screen.getByText(/it looks like schema\s+3/)).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Carry forward from schema 3' }))
    await settle()
    expect(carryForwardConfig).toHaveBeenCalledTimes(1)
  })

  it('shows a refusal in the top bar and leaves the text alone', async () => {
    await openEditor()
    vi.mocked(carryForwardConfig).mockResolvedValue('the text is not YAML')
    await fireEvent.click(screen.getByRole('button', { name: 'Carry forward' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Could not carry this forward: the text is not YAML')
    expect(textarea().value).toBe(TEXT)
  })
})

describe('snapshots that cannot be kept (A5-F4, #1637)', () => {
  it('shows the server\'s reason instead of an empty list when snapshots are not available', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({
      available: false,
      reason: 'No data directory is configured, so snapshots cannot be kept.',
      snapshots: [],
      keep: 0,
    } as unknown as Awaited<ReturnType<typeof fetchConfigSnapshots>>)
    await openEditor()
    await configEditorState.refreshSnapshots()
    await settle()
    expect(document.querySelector('.snaps')?.textContent).toContain('No data directory is configured, so snapshots cannot be kept.')
    expect(document.querySelector('.snaps')?.textContent).not.toContain('None yet')
  })
})

describe('secrets', () => {
  it('shows the values in place of the placeholders and hides them again, keeping an edited one', async () => {
    await openEditor()
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: { 'oidc.clientSecret': 'abc123', 'oidc.cookieSecret': 'cookie-value' },
    })

    await fireEvent.click(screen.getByRole('button', { name: 'Show secrets' }))
    await settle()
    expect(textarea().value).toContain('  clientSecret: abc123')
    expect(textarea().value).toContain('  cookieSecret: cookie-value')
    expect(textarea().value).not.toContain('<<secret:')
    // Showing is not an edit.
    expect(configEditorState.edited).toBe(false)

    await type(textarea().value.replace('cookie-value', 'a-new-cookie'))
    await fireEvent.click(screen.getByRole('button', { name: 'Hide secrets' }))
    flushSync()

    expect(textarea().value).toContain('  clientSecret: <<secret:oidc.clientSecret>>')
    expect(textarea().value).toContain('  cookieSecret: a-new-cookie')
    expect(textarea().value).not.toContain('abc123')
    expect(screen.getByRole('button', { name: 'Show secrets' })).toBeTruthy()
  })

  it('round-trips to the exact original text when nothing was edited', async () => {
    await openEditor()
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: { 'oidc.clientSecret': 'abc123', 'oidc.cookieSecret': 'c' },
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Show secrets' }))
    await settle()
    await fireEvent.click(screen.getByRole('button', { name: 'Hide secrets' }))
    flushSync()
    expect(textarea().value).toBe(TEXT)
  })
})

// #1547: placeholders carry an ID (<<secret:KEY@ID>>), reveal answers are
// keyed by it, and values are often several lines.
describe('secrets with references and several-line values', () => {
  const REF_TEXT = [
    'listen:',
    '  http: ":8080"',
    'oidc:',
    '  clientSecret: <<secret:oidc.clientSecret@1a2b3c4d>>',
    '  cookieSecret: <<secret:oidc.cookieSecret@5e6f7a8b>>',
    'notify:',
    '  smtp:',
    '    host: mail.example.com',
  ].join('\n')
  const MULTI = '|\n    FAKE1\n    FAKE2'

  async function show() {
    await fireEvent.click(screen.getByRole('button', { name: 'Show secrets' }))
    await settle()
  }
  async function hide() {
    await fireEvent.click(screen.getByRole('button', { name: 'Hide secrets' }))
    flushSync()
  }

  it('shows a several-line value and hides it again, exactly', async () => {
    await openEditor({ text: REF_TEXT })
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: { 'oidc.clientSecret@1a2b3c4d': MULTI, 'oidc.cookieSecret@5e6f7a8b': 'FAKE3' },
    })
    await show()
    expect(textarea().value).toContain('  clientSecret: |\n    FAKE1\n    FAKE2\n  cookieSecret: FAKE3')
    expect(configEditorState.edited).toBe(false)

    await hide()
    expect(textarea().value).toBe(REF_TEXT)
    expect(textarea().value).not.toContain('FAKE1')
    expect(screen.getByRole('button', { name: 'Show secrets' })).toBeTruthy()
    expect(configEditorState.edited).toBe(false)
  })

  it('leaves an edited several-line value as typed and hides the others', async () => {
    await openEditor({ text: REF_TEXT })
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: { 'oidc.clientSecret@1a2b3c4d': MULTI, 'oidc.cookieSecret@5e6f7a8b': 'FAKE3' },
    })
    await show()
    await type(textarea().value.replace('FAKE2', 'FAKE2-edited'))
    await hide()

    expect(textarea().value).toContain('  clientSecret: |\n    FAKE1\n    FAKE2-edited\n')
    expect(textarea().value).toContain('  cookieSecret: <<secret:oidc.cookieSecret@5e6f7a8b>>')
    expect(textarea().value).not.toContain('FAKE3')
  })

  it('puts two identical shown values back under their own placeholders, in file order', async () => {
    const text = [
      'oidc:',
      '  clientSecret: <<secret:oidc.clientSecret@1a2b3c4d>>',
      '  cookieSecret: <<secret:oidc.cookieSecret@5e6f7a8b>>',
      'notify:',
      '  webhook:',
      '    headers:',
      '      X-Dup: <<secret:notify.webhook.headers.X-Dup@11111111>>',
      '      X-Dup: <<secret:notify.webhook.headers.X-Dup@22222222>>',
    ].join('\n')
    await openEditor({ text })
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: {
        'oidc.clientSecret@1a2b3c4d': MULTI,
        'oidc.cookieSecret@5e6f7a8b': MULTI,
        'notify.webhook.headers.X-Dup@11111111': 'FAKE-SAME',
        'notify.webhook.headers.X-Dup@22222222': 'FAKE-SAME',
      },
    })
    await show()
    await hide()
    expect(textarea().value).toBe(text)
  })

  it('hides a whole-file placeholder again when nothing was edited, and shows the file editable', async () => {
    const FILE = 'listen:\n  http: ":8080"\nnotify:\n  bad: [\n'
    const PH = '<<secret:file@1a2b3c4d>>'
    await openEditor({ text: PH })
    vi.mocked(revealConfigSecrets).mockResolvedValue({ secrets: { 'file@1a2b3c4d': FILE } })
    await show()
    expect(textarea().value).toBe(FILE)
    expect(configEditorState.edited).toBe(false)
    await hide()
    expect(textarea().value).toBe(PH)
    expect(screen.getByRole('button', { name: 'Show secrets' })).toBeTruthy()

    await show()
    await type(FILE + '# typed\n')
    expect(configEditorState.edited).toBe(true)
    expect(textarea().value).toBe(FILE + '# typed\n')
  })

  it('cannot hide a whole file that was edited: the text stays and the error says why', async () => {
    const FILE = 'listen:\n  http: ":8080"\nnotify:\n  bad: [\n'
    await openEditor({ text: '<<secret:file@1a2b3c4d>>' })
    vi.mocked(revealConfigSecrets).mockResolvedValue({ secrets: { 'file@1a2b3c4d': FILE } })
    await show()
    await type(FILE + '# typed\n')
    await hide()

    expect(textarea().value).toBe(FILE + '# typed\n')
    expect(screen.getByRole('button', { name: 'Hide secrets' })).toBeTruthy()
    expect(
      screen.getByText(
        'Could not hide the secrets: this file was hidden as a whole and you have changed it. Carry forward hides them once the file reads cleanly.',
      ),
    ).toBeTruthy()
  })

  it('still hides the values of a file with CRLF line breaks once something was typed', async () => {
    await openEditor({ text: REF_TEXT.replaceAll('\n', '\r\n') })
    vi.mocked(revealConfigSecrets).mockResolvedValue({
      secrets: { 'oidc.clientSecret@1a2b3c4d': MULTI.replaceAll('\n', '\r\n'), 'oidc.cookieSecret@5e6f7a8b': 'FAKE3' },
    })
    await show()
    // A textarea gives back plain line breaks.
    await type(textarea().value.replaceAll('\r\n', '\n') + '\n# typed')
    await hide()
    expect(configEditorState.text).not.toContain('FAKE')
    expect(configEditorState.text.replaceAll('\r', '')).toBe(REF_TEXT + '\n# typed')
  })

  it('after Carry forward on a shown hidden file, the button says whether its secrets still show', async () => {
    const FILE = 'oidc:\n  clientSecret: FAKE1\nbad: [\n'
    await openEditor({ text: '<<secret:file@1a2b3c4d>>' })
    vi.mocked(revealConfigSecrets).mockResolvedValue({ secrets: { 'file@1a2b3c4d': FILE } })
    await show()

    vi.mocked(carryForwardConfig).mockResolvedValue({ text: FILE, changes: [], problems: [] })
    await configEditorState.carryForward()
    flushSync()
    expect(screen.getByRole('button', { name: 'Hide secrets' })).toBeTruthy()

    const hidden = 'oidc:\n  clientSecret: <<secret:oidc.clientSecret@5e6f7a8b>>\n'
    vi.mocked(carryForwardConfig).mockResolvedValue({ text: hidden, changes: [], problems: [] })
    await configEditorState.carryForward()
    flushSync()
    expect(textarea().value).toBe(hidden)
    expect(screen.getByRole('button', { name: 'Show secrets' })).toBeTruthy()
  })
})

describe('Download', () => {
  it('saves the server\'s file under the server\'s name', async () => {
    await openEditor()
    const blob = new Blob(['x'])
    vi.mocked(downloadConfig).mockResolvedValue({ filename: 'config.v0.7.0.yaml', blob })
    await fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await settle()
    expect(downloadConfig).toHaveBeenCalledWith(TEXT)
    expect(saveBlob).toHaveBeenCalledWith('config.v0.7.0.yaml', blob)
    expect(screen.getByRole('status').textContent).toMatch(/Downloaded config\.v0\.7\.0\.yaml\. Keep your previous file beside it/)
  })

  it('asks for the password again when the unlock has lapsed, then retries with the same text', async () => {
    await openEditor()
    await type(TEXT + '\n# edited')
    const blob = new Blob(['x'])
    vi.mocked(downloadConfig).mockResolvedValueOnce({ reauth: true }).mockResolvedValueOnce({ filename: null, blob })
    vi.mocked(openConfigEditor).mockClear()
    vi.mocked(openConfigEditor).mockResolvedValue(opened({ text: 'a fresh copy that must not replace the edits' }))

    await fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await settle()
    expect(saveBlob).not.toHaveBeenCalled()
    expect(screen.getByText(/more than 15 minutes .* Enter it again to download/)).toBeTruthy()

    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()

    expect(openConfigEditor).toHaveBeenCalledWith('hunter2')
    expect(downloadConfig).toHaveBeenCalledTimes(2)
    expect(downloadConfig).toHaveBeenLastCalledWith(TEXT + '\n# edited')
    // No filename from the server: named for the running version.
    expect(saveBlob).toHaveBeenCalledWith('config.v0.7.0.yaml', blob)
    expect(textarea().value).toBe(TEXT + '\n# edited')
    expect(screen.queryByLabelText('Password')).toBeNull()
  })

  it('keeps asking when the password is wrong', async () => {
    await openEditor()
    vi.mocked(downloadConfig).mockResolvedValue({ reauth: true })
    vi.mocked(openConfigEditor).mockResolvedValue('wrong password')
    await fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await settle()
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'nope' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(screen.getByText('wrong password')).toBeTruthy()
    expect(downloadConfig).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+S downloads', async () => {
    await openEditor()
    vi.mocked(downloadConfig).mockResolvedValue({ filename: 'c.yaml', blob: new Blob(['x']) })
    await fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await settle()
    expect(downloadConfig).toHaveBeenCalledTimes(1)
  })
})

describe('snapshots', () => {
  it('lists them with when, by, why, schema and version', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    await openEditor()
    const rows = Array.from(document.querySelectorAll('.snap .sline .dim')).map((el) => el.textContent?.trim())
    expect(rows).toEqual([
      '· alex · kept by hand · schema 7 · mikroview v0.6.1',
      '· alex · before Carry forward · schema 7',
    ])
    expect(screen.getByText('before the move')).toBeTruthy()
  })

  it('deletes only on the second click, and a click elsewhere disarms', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(deleteConfigSnapshot).mockResolvedValue(null)
    await openEditor()

    const first = () => document.querySelectorAll('.snap .del')[0] as HTMLButtonElement
    await fireEvent.click(first())
    expect(first().textContent?.trim()).toBe('Delete for good?')
    expect(deleteConfigSnapshot).not.toHaveBeenCalled()

    await fireEvent.click(document.body)
    expect(first().textContent?.trim()).toBe('Delete')

    await fireEvent.click(first())
    await fireEvent.click(first())
    await settle()
    expect(deleteConfigSnapshot).toHaveBeenCalledWith('s1')
  })

  it('keeps a snapshot of the current text with an optional note', async () => {
    vi.mocked(createConfigSnapshot).mockResolvedValue(null)
    await openEditor()
    await type(TEXT + '\n# mine')
    await fireEvent.click(screen.getByRole('button', { name: 'Snapshot' }))
    await fireEvent.input(screen.getByLabelText('Note (optional)'), { target: { value: ' trying the move ' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Keep snapshot' }))
    await settle()
    expect(createConfigSnapshot).toHaveBeenCalledWith(TEXT + '\n# mine', 'trying the move')
    expect(screen.getByRole('status').textContent).toBe('Snapshot kept.')
    expect(configEditorState.edited).toBe(false)
  })

  it('loads one into the editor, asking first when there are unsaved edits', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(fetchConfigSnapshot).mockResolvedValue({ ...SNAPS[0], text: 'from the snapshot' })
    await openEditor()
    await type(TEXT + '\n# unsaved')

    await fireEvent.click(screen.getAllByRole('button', { name: 'Load into editor' })[0])
    expect(fetchConfigSnapshot).not.toHaveBeenCalled()
    expect(screen.getByText(/haven't been downloaded or kept as a snapshot/)).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Load snapshot' }))
    await settle()
    expect(fetchConfigSnapshot).toHaveBeenCalledWith('s1')
    expect(textarea().value).toBe('from the snapshot')
  })

  it('downloads one through the download route, so the server fills in the secrets', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(fetchConfigSnapshot).mockResolvedValue({ ...SNAPS[1], text: 'old text' })
    const blob = new Blob(['x'])
    vi.mocked(downloadConfig).mockResolvedValue({ filename: 'config.v0.7.0.yaml', blob })
    await openEditor()
    await fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[1])
    await settle()
    expect(downloadConfig).toHaveBeenCalledWith('old text')
    expect(saveBlob).toHaveBeenCalledWith('config.v0.7.0.yaml', blob)
    expect(textarea().value).toBe(TEXT)
  })

  it('Load into editor asks for the password again when the unlock has lapsed, then loads the snapshot', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(fetchConfigSnapshot)
      .mockResolvedValueOnce({ reauth: true })
      .mockResolvedValueOnce({ ...SNAPS[0], text: 'from the snapshot' })
    await openEditor()
    vi.mocked(openConfigEditor).mockClear()
    vi.mocked(openConfigEditor).mockResolvedValue(opened({ text: 'a fresh copy that must not replace the edits' }))

    await fireEvent.click(screen.getAllByRole('button', { name: 'Load into editor' })[0])
    await settle()
    expect(screen.getByText('It has been more than 15 minutes since you entered your password. Enter it again to load the snapshot.')).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(textarea().value).toBe(TEXT)

    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(openConfigEditor).toHaveBeenCalledWith('hunter2')
    expect(fetchConfigSnapshot).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchConfigSnapshot).mock.calls.map((c) => c[0])).toEqual(['s1', 's1'])
    expect(textarea().value).toBe('from the snapshot')
    expect(screen.queryByLabelText('Password')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Snapshot loaded into the editor.')
  })

  it('snapshot Download asks for the password again when the unlock has lapsed, then downloads through the download route', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(fetchConfigSnapshot)
      .mockResolvedValueOnce({ reauth: true })
      .mockResolvedValueOnce({ ...SNAPS[1], text: 'old text' })
    const blob = new Blob(['x'])
    vi.mocked(downloadConfig).mockResolvedValue({ filename: 'config.v0.7.0.yaml', blob })
    await openEditor()
    vi.mocked(openConfigEditor).mockClear()
    vi.mocked(openConfigEditor).mockResolvedValue(opened())

    await fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[1])
    await settle()
    expect(screen.getByText(/more than 15 minutes .* Enter it again to download/)).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(downloadConfig).not.toHaveBeenCalled()
    expect(saveBlob).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()

    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(openConfigEditor).toHaveBeenCalledWith('hunter2')
    expect(fetchConfigSnapshot).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchConfigSnapshot).mock.calls.map((c) => c[0])).toEqual(['s1', 's1'])
    expect(downloadConfig).toHaveBeenCalledWith('old text')
    expect(saveBlob).toHaveBeenCalledWith('config.v0.7.0.yaml', blob)
    expect(textarea().value).toBe(TEXT)
    expect(screen.queryByLabelText('Password')).toBeNull()
  })

  it('a snapshot that is gone still shows the plain error, with no password field', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    vi.mocked(fetchConfigSnapshot).mockResolvedValue('no such snapshot')
    await openEditor()
    await fireEvent.click(screen.getAllByRole('button', { name: 'Load into editor' })[0])
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Could not load that snapshot: no such snapshot')
    expect(screen.queryByLabelText('Password')).toBeNull()
    expect(textarea().value).toBe(TEXT)
  })
})

describe('Sign out in setup-only mode', () => {
  async function openSetupOnly() {
    const logout = vi.spyOn(authState, 'logout').mockResolvedValue(null)
    vi.mocked(openConfigEditor).mockResolvedValue(opened())
    await configEditorState.open('pw')
    render(ConfigEditor, { props: { setupOnly: true } })
    await settle()
    return logout
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('asks before signing out when there are edits, and Keep editing keeps them', async () => {
    const logout = await openSetupOnly()
    await type(TEXT + '\n# edit')
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(logout).not.toHaveBeenCalled()
    expect(screen.getByText(/Sign out and lose them\?/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out without saving' })).toBeTruthy()
    expect(textarea().value).toBe(TEXT + '\n# edit')

    await fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(logout).not.toHaveBeenCalled()
    expect(screen.queryByText(/Sign out and lose them\?/)).toBeNull()
    expect(textarea().value).toBe(TEXT + '\n# edit')
    expect(configEditorState.edited).toBe(true)
  })

  it('Sign out without saving signs out', async () => {
    const logout = await openSetupOnly()
    await type(TEXT + '\n# edit')
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out without saving' }))
    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('signs out at once when nothing was edited', async () => {
    const logout = await openSetupOnly()
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(logout).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/lose them\?/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sign out without saving' })).toBeNull()
  })
})

describe('closing', () => {
  it('Escape closes at once when nothing was edited', async () => {
    await openEditor()
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(configEditorState.visible).toBe(false)
  })

  it('Escape asks first when there are edits, and Keep editing keeps them', async () => {
    await openEditor()
    await type(TEXT + '\n# edit')
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(configEditorState.visible).toBe(true)
    expect(screen.getByText(/Close the editor and lose them\?/)).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(configEditorState.visible).toBe(true)
    expect(textarea().value).toBe(TEXT + '\n# edit')

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    expect(configEditorState.visible).toBe(false)
    expect(configEditorState.text).toBe('')
  })
})

// #1539 C2 (decision 18a): Escape disarms an armed control. Escape here
// already has layers (bars, then the password step, then close); an
// armed Delete is the innermost one, so the first Escape only backs out
// of it -- "back out, nothing lost" -- and the editor stays open.
describe('Escape disarms an armed snapshot delete (#1539 C2)', () => {
  it('backs out of the armed Delete on Escape, deletes nothing and leaves the editor open', async () => {
    vi.mocked(fetchConfigSnapshots).mockResolvedValue({ snapshots: SNAPS, keep: 5 })
    await openEditor()

    const first = () => document.querySelectorAll('.snap .del')[0] as HTMLButtonElement
    await fireEvent.click(first())
    expect(first().textContent?.trim()).toBe('Delete for good?')

    await fireEvent.keyDown(window, { key: 'Escape' })
    await settle()

    expect(configEditorState.visible).toBe(true)
    expect(first().textContent?.trim()).toBe('Delete')
    expect(deleteConfigSnapshot).not.toHaveBeenCalled()
  })
})
