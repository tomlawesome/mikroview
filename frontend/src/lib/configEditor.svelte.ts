// SPDX-License-Identifier: AGPL-3.0-only

import {
  carryForwardConfig,
  configEditorSummary,
  createConfigSnapshot,
  deleteConfigSnapshot,
  downloadConfig,
  fetchConfigSnapshot,
  fetchConfigSnapshots,
  openConfigEditor,
  revealConfigSecrets,
  validateConfig,
} from './api'
import { saveBlob } from './export'
import type {
  ConfigChange,
  ConfigEditorOpen,
  ConfigEditorProblem,
  ConfigEditorSummary,
  ConfigSnapshotSummary,
} from './types'

// The config editor (#1347): one module-lifetime store behind both the
// Engine Room's Config card and the full-screen editor App.svelte mounts
// over the shell, the way wizardState sits behind the setup wizard.
//
// MikroView never writes the config file. Everything here ends in a
// download the operator puts in place themselves.

/** How long typing has to pause before the text is checked. */
export const VALIDATE_PAUSE_MS = 600

const PLACEHOLDER = /<<secret:([^>\s]+)>>/g
/** The whole text, when the server hid the file rather than its secrets. */
const FILE_PLACEHOLDER = /^\s*<<secret:(file@[0-9a-f]{8})>>\s*$/

/** Line breaks as a textarea gives them back once something is typed. */
function plainBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** What the inline password field is asking for. */
type PasswordReason = 'open' | 'download' | 'reveal' | 'load'

/** What the card shows about the running file, kept after the editor closes. */
interface ConfigFileSummary {
  path: string
  header: ConfigEditorOpen['header']
  schemaGuess: number
  runningVersion: string
  runningSchema: number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

class ConfigEditorState {
  /** The full-screen editor is showing. */
  visible = $state(false)
  /** The last open's answer, less the text: null until the editor has been opened. */
  file = $state<ConfigFileSummary | null>(null)
  changedSinceStart = $state(false)

  /** The file facts from the ungated summary route, for the Config card
   *  before the editor has ever been opened. Superseded by `file` once
   *  it has. */
  summary = $state<ConfigEditorSummary | null>(null)
  summaryError = $state<string | null>(null)
  summaryLoaded = $state(false)

  text = $state('')
  /** The text as it was last opened, loaded, downloaded or snapshotted --
   *  anything else counts as edits that closing would lose. */
  saved = $state('')
  edited = $derived(this.text !== this.saved)

  problems = $state<ConfigEditorProblem[]>([])
  checking = $state(false)
  checkError = $state<string | null>(null)

  changes = $state<ConfigChange[]>([])
  carrying = $state(false)
  /** A headerless file's guessed schema has been confirmed for Carry forward. */
  guessConfirmed = $state(false)

  revealed = $state(false)
  revealing = $state(false)
  downloading = $state(false)

  /** The last action's failure, shown in the top bar. */
  error = $state<string | null>(null)
  /** The last action's plain success line ("Snapshot kept."). */
  notice = $state<string | null>(null)

  /** Set while the editor's inline password field is showing. */
  passwordFor = $state<PasswordReason | null>(null)
  passwordError = $state<string | null>(null)
  unlocking = $state(false)

  snapshots = $state<ConfigSnapshotSummary[]>([])
  /** How many snapshots MikroView keeps, from the list route's own answer. */
  snapshotsKeep = $state(0)
  snapshotsLoaded = $state(false)
  /** Why snapshots cannot be kept here, when the server says so. */
  snapshotsUnavailable = $state<string | null>(null)
  snapshotsError = $state<string | null>(null)
  snapshotting = $state(false)

  // The revealed secret values. Deliberately not $state and never
  // logged: nothing renders the map itself, only the text it is
  // substituted into, and it is dropped on close and on sign-out.
  #secrets: Record<string, string> = {}
  // What Show changed, in file order: the lines as shown (a value may be
  // several) and the one line with its placeholder that they replaced.
  // Hide puts back only lines still reading exactly as shown, so a secret
  // the operator has edited stays as they typed it.
  #shown: { lines: string[]; masked: string }[] = []
  // The whole text as Show made it and as it was before, and whether that
  // was one placeholder for a whole hidden file.
  #showing: { text: string; masked: string; file: boolean } | null = null
  #afterUnlock: (() => Promise<void>) | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #checkSeq = 0

  /** A headerless file's guess must be confirmed before Carry forward. */
  get needsGuessConfirm(): boolean {
    return !!this.file && this.file.header === null && !this.guessConfirmed
  }

  // --- opening ----------------------------------------------------------

  /** POST /api/config/editor/open with the password; on success the editor shows. */
  async open(password: string): Promise<string | null> {
    const res = await openConfigEditor(password)
    if (typeof res === 'string') return res
    this.#clearSecrets()
    this.file = {
      path: res.path,
      header: res.header,
      schemaGuess: res.schemaGuess,
      runningVersion: res.runningVersion,
      runningSchema: res.runningSchema,
    }
    this.changedSinceStart = res.changedSinceStart
    this.text = res.text
    this.saved = res.text
    this.problems = []
    this.changes = []
    this.checkError = null
    this.guessConfirmed = false
    this.error = null
    this.notice = null
    this.passwordFor = null
    this.passwordError = null
    this.visible = true
    void this.validateNow()
    void this.refreshSnapshots()
    return null
  }

  // --- typing and checking ----------------------------------------------

  setText(text: string) {
    this.text = text
    this.notice = null
    this.scheduleValidate()
  }

  scheduleValidate() {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#timer = null
      void this.validateNow()
    }, VALIDATE_PAUSE_MS)
  }

  #cancelValidate() {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    // Bumped so an answer already in flight for older text is dropped.
    this.#checkSeq++
  }

  async validateNow() {
    const seq = ++this.#checkSeq
    this.checking = true
    try {
      const res = await validateConfig(this.text)
      if (seq !== this.#checkSeq) return
      this.problems = res.problems
      this.checkError = null
    } catch (err) {
      if (seq !== this.#checkSeq) return
      this.checkError = errorText(err)
    } finally {
      if (seq === this.#checkSeq) this.checking = false
    }
  }

  // --- carry forward ----------------------------------------------------

  async carryForward(): Promise<void> {
    this.error = null
    this.notice = null
    this.carrying = true
    try {
      const res = await carryForwardConfig(this.text)
      if (typeof res === 'string') {
        this.error = `Could not carry this forward: ${res}`
        return
      }
      this.#cancelValidate()
      this.checking = false
      // The server answers with placeholders back in place, so whatever
      // Show had revealed is masked again -- unless a whole hidden file was
      // showing and its secrets still cannot be told apart.
      if (!this.#showing?.file || res.text.includes('<<secret:')) this.#forgetShown()
      this.text = res.text
      this.changes = res.changes
      this.problems = res.problems
      this.checkError = null
      this.guessConfirmed = true
      // The server kept a snapshot of the text as it was before this.
      void this.refreshSnapshots()
    } finally {
      this.carrying = false
    }
  }

  // --- secrets ----------------------------------------------------------

  async showSecrets(): Promise<void> {
    this.error = null
    this.revealing = true
    try {
      const res = await revealConfigSecrets()
      if (typeof res === 'string') {
        this.error = `Could not show the secrets: ${res}`
        return
      }
      if ('reauth' in res) {
        this.#askPassword('reveal', () => this.showSecrets())
        return
      }
      this.#secrets = { ...res.secrets }
      this.#forgetShown()
      const file = this.#secret(FILE_PLACEHOLDER.exec(this.text)?.[1] ?? '')
      const next = file ?? this.#withSecrets(this.text)
      this.#showing = { text: next, masked: this.text, file: file !== undefined }
      // Revealing is not an edit: saved moves with the text when it had
      // not been edited, so closing straight after Show asks nothing.
      if (this.saved === this.text) this.saved = next
      this.text = next
      this.revealed = true
    } finally {
      this.revealing = false
    }
  }

  #secret(ref: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(this.#secrets, ref) ? this.#secrets[ref] : undefined
  }

  /** text with every placeholder that has a value replaced by it. */
  #withSecrets(text: string): string {
    return text
      .split('\n')
      .map((masked) => {
        const shown = masked.replace(PLACEHOLDER, (m, ref: string) => this.#secret(ref) ?? m)
        if (shown !== masked) {
          const [was, now] = [masked, shown].map((l) => plainBreaks(l.replace(/\r$/, '')))
          this.#shown.push({ lines: now.split('\n'), masked: was })
        }
        return shown
      })
      .join('\n')
  }

  /** text with every value still reading as it was shown behind its
   *  placeholder again, equal ones in the order they were shown in. */
  #withoutSecrets(text: string): string {
    const left = [...this.#shown]
    const lines = plainBreaks(text).split('\n')
    const out: string[] = []
    for (let i = 0; i < lines.length; ) {
      const at = left.findIndex((s) => s.lines.every((l, n) => lines[i + n] === l))
      if (at < 0) {
        out.push(lines[i++])
        continue
      }
      out.push(left[at].masked)
      i += left[at].lines.length
      left.splice(at, 1)
    }
    return out.join('\n')
  }

  hideSecrets() {
    this.error = null
    const showing = this.#showing
    const untouched = !!showing && plainBreaks(this.text) === plainBreaks(showing.text)
    if (showing?.file && !untouched) {
      this.error =
        'Could not hide the secrets: this file was hidden as a whole and you have changed it. Carry forward hides them once the file reads cleanly.'
      return
    }
    const wasSaved = this.saved === this.text
    const next = untouched ? showing.masked : this.#withoutSecrets(this.text)
    if (wasSaved) this.saved = next
    this.text = next
    this.#forgetShown()
  }

  #forgetShown() {
    this.#shown = []
    this.#showing = null
    this.revealed = false
  }

  #clearSecrets() {
    this.#secrets = {}
    this.#forgetShown()
  }

  // --- the password, again ------------------------------------------------

  #askPassword(reason: PasswordReason, retry: () => Promise<void>) {
    this.passwordFor = reason
    this.passwordError = null
    this.#afterUnlock = retry
  }

  /** Asks for the password inline, for the setup-only screen's first open. */
  askToOpen() {
    this.passwordFor = 'open'
    this.passwordError = null
    this.#afterUnlock = null
  }

  cancelPassword() {
    this.passwordFor = null
    this.passwordError = null
    this.#afterUnlock = null
  }

  /**
   * Answers the inline password field. For 'open' this is the first
   * open; otherwise the unlock lapsed, so the same open call renews it
   * and the action that asked is tried again -- keeping the editor's
   * text, not the fresh copy the open call sends back.
   */
  async submitPassword(password: string): Promise<void> {
    const reason = this.passwordFor
    if (!reason) return
    this.unlocking = true
    this.passwordError = null
    try {
      if (reason === 'open') {
        const err = await this.open(password)
        if (err) this.passwordError = err
        return
      }
      const res = await openConfigEditor(password)
      if (typeof res === 'string') {
        this.passwordError = res
        return
      }
      this.changedSinceStart = res.changedSinceStart
      const retry = this.#afterUnlock
      this.passwordFor = null
      this.#afterUnlock = null
      if (retry) await retry()
    } finally {
      this.unlocking = false
    }
  }

  // --- download ---------------------------------------------------------

  #fallbackName(): string {
    return this.file ? `config.v${this.file.runningVersion.replace(/^v/, '')}.yaml` : 'config.yaml'
  }

  async download(): Promise<void> {
    await this.#download(this.text, true)
  }

  async #download(text: string, fromEditor: boolean): Promise<void> {
    this.error = null
    this.notice = null
    this.downloading = true
    try {
      const res = await downloadConfig(text)
      if (typeof res === 'string') {
        this.error = `Could not download: ${res}`
        return
      }
      if ('reauth' in res) {
        this.#askPassword('download', () => this.#download(text, fromEditor))
        return
      }
      const name = res.filename ?? this.#fallbackName()
      saveBlob(name, res.blob)
      if (fromEditor && this.text === text) this.saved = text
      this.notice = `Downloaded ${name}. Keep your previous file beside it rather than overwriting it.`
    } finally {
      this.downloading = false
    }
  }

  // --- snapshots --------------------------------------------------------

  async refreshSnapshots(): Promise<void> {
    try {
      const { snapshots, keep, available, reason } = await fetchConfigSnapshots()
      this.snapshotsUnavailable = available === false ? reason || 'Snapshots cannot be kept here.' : null
      this.snapshots = [...snapshots].sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0))
      this.snapshotsKeep = keep
      this.snapshotsError = null
    } catch (err) {
      this.snapshotsError = errorText(err)
    } finally {
      this.snapshotsLoaded = true
    }
  }

  // --- the summary (before the editor is opened) -------------------------

  /** GET /api/config/editor/summary: what the Config card shows before
   *  the password has ever been typed. */
  async refreshSummary(): Promise<void> {
    try {
      const res = await configEditorSummary()
      if (typeof res === 'string') {
        this.summaryError = res
        return
      }
      this.summary = res
      this.summaryError = null
    } catch (err) {
      this.summaryError = errorText(err)
    } finally {
      this.summaryLoaded = true
    }
  }

  async takeSnapshot(note: string): Promise<boolean> {
    this.error = null
    this.notice = null
    this.snapshotting = true
    const text = this.text
    try {
      const err = await createConfigSnapshot(text, note.trim())
      if (err) {
        this.error = `Could not keep a snapshot: ${err}`
        return false
      }
      if (this.text === text) this.saved = text
      this.notice = 'Snapshot kept.'
      await this.refreshSnapshots()
      return true
    } finally {
      this.snapshotting = false
    }
  }

  async loadSnapshot(id: string): Promise<void> {
    this.error = null
    this.notice = null
    const snap = await fetchConfigSnapshot(id)
    if (typeof snap === 'string') {
      this.error = `Could not load that snapshot: ${snap}`
      return
    }
    if ('reauth' in snap) {
      this.#askPassword('load', () => this.loadSnapshot(id))
      return
    }
    this.#cancelValidate()
    this.#forgetShown()
    this.text = snap.text
    this.saved = snap.text
    this.changes = []
    this.notice = 'Snapshot loaded into the editor.'
    void this.validateNow()
  }

  async downloadSnapshot(id: string): Promise<void> {
    this.error = null
    this.notice = null
    const snap = await fetchConfigSnapshot(id)
    if (typeof snap === 'string') {
      this.error = `Could not read that snapshot: ${snap}`
      return
    }
    if ('reauth' in snap) {
      this.#askPassword('download', () => this.downloadSnapshot(id))
      return
    }
    // Through the same download route as the editor's own text, so the
    // server puts the secret values back in place of the placeholders.
    await this.#download(snap.text, false)
  }

  async deleteSnapshot(id: string): Promise<void> {
    this.error = null
    this.notice = null
    const err = await deleteConfigSnapshot(id)
    if (err) {
      this.error = `Could not delete that snapshot: ${err}`
      return
    }
    await this.refreshSnapshots()
  }

  // --- closing ----------------------------------------------------------

  /** Hides the editor and drops its text and any revealed secrets. The
   *  card's summary of the file stays. */
  close() {
    this.#cancelValidate()
    this.#clearSecrets()
    this.visible = false
    this.text = ''
    this.saved = ''
    this.problems = []
    this.changes = []
    this.checking = false
    this.checkError = null
    this.error = null
    this.notice = null
    this.cancelPassword()
  }

  // #1083: every admin-only module-lifetime store is cleared on sign-out.
  reset() {
    this.close()
    this.file = null
    this.changedSinceStart = false
    this.guessConfirmed = false
    this.summary = null
    this.summaryError = null
    this.summaryLoaded = false
    this.snapshots = []
    this.snapshotsKeep = 0
    this.snapshotsLoaded = false
    this.snapshotsError = null
  }
}

export const configEditorState = new ConfigEditorState()
