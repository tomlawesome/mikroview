<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Settings' "router backups" group (#394, round 44,
  // docs/design/concepts/round-44/backups.html), third of the three
  // things mikroview holds beside memory and disk. Admin-only, like the
  // disk group's own `key`/`state` rows -- EngineRoom mounts this only
  // for isAdmin, and the server matches (handleRouterBackupsList 403s
  // anyone else), so a viewer sees nothing here at all.
  //
  // Real states, wired to what GET /api/router-backups actually reports:
  // rest (one block per router, amber once a push has been missed),
  // bnone (the drop box is on but nothing has pushed yet), bnokey (no
  // retention key, so the drop box is closed). EngineRoom itself draws
  // the round's `bfail` state (the GET did not answer) the same way it
  // draws the disk group's `dfail`, since that one has no settings
  // object to render from.
  //
  // Not wired: round 44 also draws `brecv` (a push arriving right now)
  // and `brefused`/`bquota` (the last push was rejected). Nothing on the
  // server persists a queryable "receiving now" or "last refusal" fact
  // to poll -- backupvault.Store only logs a refusal (v.log.Warn) -- so
  // there is no live signal these two states could read today. Left for
  // a later issue rather than guessed at; the copy that would need it
  // (round 44's README) is quoted there.
  //
  // #1115 draws the optional vault passphrase #956 built the whole
  // backend for: a `passphrase` row beside the facts above, whose word
  // is one of off/locked/unlocked/unlocked elsewhere, and the controls
  // that follow from it. Every control below replaces what is shown
  // from the VaultLock its own call returned -- never from which call
  // was made -- and downloads gate on it: set and not open for this
  // session, the per-generation links are replaced by one quiet line
  // naming why. Nothing else about a router's block changes while
  // locked; the index is an observation of what arrived, and the
  // passphrase gates opening it, not knowing it arrived.
  import {
    changeRouterBackupPassphrase,
    fetchRouterBackupDiff,
    fetchRouterBackups,
    fetchRouterBackupText,
    keepRouterBackup,
    lockRouterBackupVault,
    releaseRouterBackup,
    removeRouterBackupPassphrase,
    routerBackupDownloadUrl,
    setRouterBackupComment,
    setRouterBackupPassphrase,
    setRouterBackupSwitch,
    unlockRouterBackupVault,
  } from '../lib/api'
  import { authState } from '../lib/auth.svelte'
  import { downloadFromUrl } from '../lib/export'
  import {
    isGone,
    newestGeneration,
    oldestArrival,
    previousGeneration,
    receiptLine,
    vaultGated,
    MAX_GENERATIONS,
  } from '../lib/backups'
  import { formatDayMonth, formatHM } from '../lib/format'
  import { formatSize } from '../lib/memory'
  import { listenPort } from '../lib/format'
  import { saveSetupBackupTransport } from '../lib/api'
  import RouterBackupOpenDialog from './RouterBackupOpenDialog.svelte'
  import FailureLine from './FailureLine.svelte'
  import { couldNot } from '../lib/plainWords'
  import type {
    RouterBackupDiffLine,
    RouterBackupGeneration,
    RouterBackupRouter,
    RouterBackupsResponse,
    RouterBackupSwitchState,
    BackupTransport,
    VaultLock,
  } from '../lib/types'

  let {
    resp,
    fetchedAt,
    onopenlost,
    onswitchchanged,
    ontransportchanged,
  }: {
    resp: RouterBackupsResponse
    /** When the request behind `resp` was issued (EngineRoom's own
     * clock). An optimistic write is held until this passes the moment
     * the write landed -- see the overrides note below. */
    fetchedAt: number
    /** Round 44's "is it gone?" link: opens the wizard's step 6 in its
     * lost-router shape (round 45), reached only from here. */
    onopenlost: (device: string) => void
    /** The drop box's own switch (#1361) answered: EngineRoom folds the
     * new open/port into its own copy of `resp` and refreshes the admin
     * banner (configProblemsState), which this component has no access
     * to on its own. */
    onswitchchanged?: (state: RouterBackupSwitchState) => void
    /** The "deliver by" row (#1494) saved a new transport: EngineRoom
     * folds it into its own copy of `resp`. */
    ontransportchanged?: (transport: BackupTransport) => void
  } = $props()

  // A keep/release/comment control answers with the router's whole
  // block, and the screen shows that straight away rather than waiting
  // up to a minute for the parent's own poll to come round again --
  // but that used to be a straight `routers = resp.routers` mirror plus
  // an effect that reran on every prop change, which fought the
  // optimistic write: a poll already in flight when the mutation landed
  // resolves with pre-mutation data moments later and, since the effect
  // resyncs unconditionally, stomps the fresh row straight back to what
  // it looked like before the click.
  //
  // overrides holds only what this tab wrote and the parent hasn't
  // confirmed back yet, keyed by device, laid over resp.routers for
  // rendering. Each carries the moment it was written; it is dropped
  // once the parent's data comes from a request issued after that,
  // since only such a request can have seen the write.
  //
  // It used to drop an override when the polled row matched it as
  // text. That cannot work: a row carries a missed-backup count and an
  // interval estimate that move on their own, and a newly arrived
  // backup changes it outright. Click keep at 02:50, let the nightly
  // backup land at 03:00, and the polled row never equals the written
  // one again -- so the override was never dropped, and that router's
  // block sat frozen on this tab's copy, hiding the new backup, until
  // the page was reloaded. Freshness is the real question; equality
  // only ever approximated it.
  let overrides = $state<Record<string, { row: RouterBackupRouter; at: number }>>({})
  const routers = $derived(resp.routers.map((r) => overrides[r.device]?.row ?? r))

  $effect(() => {
    const seenAt = fetchedAt
    let next: Record<string, { row: RouterBackupRouter; at: number }> | undefined
    for (const device in overrides) {
      if (seenAt > overrides[device].at) {
        next ??= { ...overrides }
        delete next[device]
      }
    }
    if (next) overrides = next
  })

  function applyRow(row: RouterBackupRouter) {
    overrides = { ...overrides, [row.device]: { row, at: Date.now() } }
  }

  // canKeep is the viewer floor: a viewer reads the kept list and the
  // comments on it, and is offered none of the three controls.
  const canKeep = $derived(authState.role === 'admin')

  /** arrivedAt is whichever half of the pair landed, most recently --
   * the same rule the server orders generations by. */
  function arrivedAt(g: RouterBackupGeneration): string | null {
    if (g.rscArrivedAt && (!g.backupArrivedAt || g.rscArrivedAt > g.backupArrivedAt)) return g.rscArrivedAt
    return g.backupArrivedAt ?? g.rscArrivedAt ?? null
  }

  /** when writes a generation's own line-opening date: "12 Sep 04:00". */
  function when(g: RouterBackupGeneration): string {
    const at = arrivedAt(g)
    return at ? `${formatDayMonth(at)} ${formatHM(at)}` : '—'
  }

  /** sizeOf is the .backup's size, the figure round 44's newest line
   * already shows -- or the .rsc's, for a generation the export alone
   * opened. */
  function sizeOf(g: RouterBackupGeneration): string {
    return formatSize(g.backupBytes ?? g.rscBytes ?? 0)
  }

  /** earlier is a router's cycling generations bar the newest, newest
   * first so the oldest sits last. */
  function earlier(router: RouterBackupRouter): RouterBackupGeneration[] {
    return router.generations.slice(0, -1).reverse()
  }

  /** keptOf is a router's kept pool, newest first. The server sends it
   * oldest first, like the cycling set. */
  function keptOf(router: RouterBackupRouter): RouterBackupGeneration[] {
    return (router.protected ?? []).slice().reverse()
  }

  // Which routers have their earlier generations expanded, and which
  // kept backup is being asked about -- both are this tab's own state,
  // not the vault's.
  let expanded = $state<Record<string, boolean>>({})
  let releasing = $state<{ device: string; generation: string } | null>(null)

  // strip renders round 44's ten-slot generation strip: filled slots for
  // what is kept, the newest at the right, each a touch darker than the
  // last so the eye reads "newer" without needing a label on every one.
  function slotOpacity(index: number, kept: number): number {
    const first = MAX_GENERATIONS - kept
    return 0.1 + 0.017 * (index - first)
  }

  // --- the vault passphrase (#1115, #956) ---------------------------------
  //
  // Same override-over-derived shape as routers/overrides above, and
  // for the same reason: a control's own call updates lockOverride
  // immediately from the VaultLock that call returned, without waiting
  // for the parent's next poll -- and that write has to survive a poll
  // already in flight resolving with the pre-mutation lock a moment
  // later, not lose to it.
  let lockOverride = $state<{ lock: VaultLock; at: number } | null>(null)
  const lock = $derived(lockOverride?.lock ?? resp.lock)

  $effect(() => {
    if (lockOverride && fetchedAt > lockOverride.at) lockOverride = null
  })

  type PassState = 'off' | 'locked' | 'unlocked' | 'unlocked elsewhere'
  function passState(l: VaultLock): PassState {
    if (!l.passphraseSet) return 'off'
    if (l.unlockedForYou) return 'unlocked'
    if (l.locked) return 'locked'
    return 'unlocked elsewhere'
  }
  const passphraseState = $derived(passState(lock))

  const gated = $derived(vaultGated(lock))

  // --- the drop box's own switch (#1361) -----------------------------
  //
  // Independent of the passphrase forms below (openKind/FormKind):
  // resp.enabled there is the vault *key*'s state, gating the whole
  // right-hand column, while the switch row must show and work whether
  // or not a key is mounted -- an admin can open the port with no key
  // yet configured, same as backup.listen already lived in config.yaml
  // whether or not backup.enabled did.
  //
  // open/port read straight off resp.port -- a live read of main's
  // backupRuntime (SetupInstance.BackupPortNow), not a separate fetch --
  // so there is nothing here to poll: EngineRoom's own refresh, and the
  // optimistic onswitchchanged below, are what keep it current.
  //
  // Opening is RouterBackupOpenDialog's -- the password, the caveat and
  // the call live there once, shared with the wizard's Back up nightly
  // choice (StepRouter.svelte) as the ratified design asks.
  const dropBoxOpen = $derived(!!resp.port)

  let switchAsking = $state(false)
  let switchSubmitting = $state(false)
  let switchError = $state<string | null>(null)

  function openSwitchDialog() {
    switchAsking = true
    switchError = null
  }

  function cancelSwitchDialog() {
    switchAsking = false
  }

  function dropBoxOpened(state: RouterBackupSwitchState) {
    switchAsking = false
    onswitchchanged?.(state)
  }

  // Closing is the safe direction (owner's ruling 3a): no password, no
  // dialog -- one click, same as history's own "turn off".
  async function closeDropBox() {
    if (switchSubmitting) return
    switchSubmitting = true
    switchError = null
    const result = await setRouterBackupSwitch(false)
    switchSubmitting = false
    if (typeof result === 'string') {
      switchError = couldNot('close', 'the drop box', result)
      return
    }
    onswitchchanged?.(result)
  }

  // The "deliver by" row (#1494): the transport is a property of the
  // deployment (#955), chosen here in one click -- no password, since
  // switching opens no port and grants nothing; it only changes what the
  // wizard prints from now on.
  const httpsTransport = $derived(resp.transport === 'https')
  let transportSubmitting = $state(false)
  let transportError = $state<string | null>(null)

  async function switchTransport() {
    if (transportSubmitting) return
    transportSubmitting = true
    transportError = null
    const next: BackupTransport = httpsTransport ? 'sftp' : 'https'
    const err = await saveSetupBackupTransport(next)
    transportSubmitting = false
    if (err) {
      transportError = couldNot('switch', 'the backup transport', err)
      return
    }
    ontransportchanged?.(next)
  }

  // 'keep' and 'edit' are the same one-field form (#1126): keeping a
  // backup and rewriting why it is kept are the same sentence, typed
  // in the same place.
  type FormKind = 'set' | 'change' | 'remove' | 'unlock' | 'keep' | 'edit' | null
  let openKind = $state<FormKind>(null)
  let keepTarget = $state<{ device: string; generation: string } | null>(null)
  let keepComment = $state('')
  let newPassphrase = $state('')
  let confirmPassphrase = $state('')
  let currentPassphrase = $state('')
  let removePassphraseText = $state('')
  let unlockPassphraseText = $state('')
  let formError = $state<string | null>(null)
  let submitting = $state(false)

  function openForm(kind: FormKind) {
    openKind = kind
    keepTarget = null
    keepComment = ''
    newPassphrase = ''
    confirmPassphrase = ''
    currentPassphrase = ''
    removePassphraseText = ''
    unlockPassphraseText = ''
    formError = null
  }

  function closeForm() {
    openForm(null)
  }

  // Rune count, not .length: the server's own floor
  // (backupvault.MinPassphraseRunes) is measured the same way, so a
  // passphrase with characters outside the BMP is judged the same on
  // both sides.
  function runeCount(s: string): number {
    return Array.from(s).length
  }

  async function submitSet() {
    formError = null
    if (runeCount(newPassphrase) < lock.minPassphraseLength) {
      formError = `The vault passphrase must be at least ${lock.minPassphraseLength} characters.`
      return
    }
    if (newPassphrase !== confirmPassphrase) {
      formError = "The two do not match."
      return
    }
    submitting = true
    const result = await setRouterBackupPassphrase(newPassphrase)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('set', 'the vault passphrase', result)
      return
    }
    lockOverride = { lock: result, at: Date.now() }
    closeForm()
  }

  async function submitChange() {
    formError = null
    if (!currentPassphrase) {
      formError = "Enter the current vault passphrase."
      return
    }
    if (runeCount(newPassphrase) < lock.minPassphraseLength) {
      formError = `The vault passphrase must be at least ${lock.minPassphraseLength} characters.`
      return
    }
    if (newPassphrase !== confirmPassphrase) {
      formError = "The two do not match."
      return
    }
    submitting = true
    // One call (#1222), not the current passphrase's remove followed by
    // the new one's set: a process that died between those two left the
    // vault with no passphrase at all. changeRouterBackupPassphrase
    // re-wraps the existing key under the new passphrase server-side, so
    // there is nothing an interruption can leave half-done.
    const result = await changeRouterBackupPassphrase(currentPassphrase, newPassphrase)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('change', 'the vault passphrase', result)
      return
    }
    lockOverride = { lock: result, at: Date.now() }
    closeForm()
  }

  async function submitRemove() {
    formError = null
    if (!removePassphraseText) return
    submitting = true
    const result = await removeRouterBackupPassphrase(removePassphraseText)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('remove', 'the vault passphrase', result)
      return
    }
    lockOverride = { lock: result, at: Date.now() }
    closeForm()
  }

  async function submitUnlock() {
    formError = null
    if (!unlockPassphraseText) return
    submitting = true
    const result = await unlockRouterBackupVault(unlockPassphraseText)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('unlock', 'the vault', result)
      return
    }
    lockOverride = { lock: result, at: Date.now() }
    closeForm()
  }

  // openKeepForm opens the keep/edit field against one generation.
  // Releasing is not a form: it is one question asked in place, on the
  // line it is about.
  function openKeepForm(kind: 'keep' | 'edit', device: string, generation: string, comment: string) {
    releasing = null
    openForm(kind)
    keepTarget = { device, generation }
    keepComment = comment
  }

  async function submitKeep() {
    formError = null
    if (!keepTarget) return
    const comment = keepComment.trim()
    if (comment.length === 0) {
      formError = "Say why you are keeping it."
      return
    }
    // The ceiling is the server's (lock.maxCommentLength), counted in
    // runes as the server counts it (#1126). No maxlength on the field:
    // that counts UTF-16 units and would cut a comment short silently
    // (#1510). The server sends the number on every lock.
    const maxComment = lock.maxCommentLength
    if (runeCount(comment) > maxComment) {
      formError = `At most ${maxComment} characters.`
      return
    }
    submitting = true
    const result =
      openKind === 'edit'
        ? await setRouterBackupComment(keepTarget.device, keepTarget.generation, comment)
        : await keepRouterBackup(keepTarget.device, keepTarget.generation, comment)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('keep', 'this backup', result)
      return
    }
    applyRow(result)
    closeForm()
  }

  async function doRelease(device: string, generation: string) {
    formError = null
    submitting = true
    const result = await releaseRouterBackup(device, generation)
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('release', 'this backup', result)
      return
    }
    applyRow(result)
    releasing = null
  }

  async function doLock() {
    formError = null
    submitting = true
    const result = await lockRouterBackupVault()
    submitting = false
    if (typeof result === 'string') {
      formError = couldNot('lock', 'the vault', result)
      return
    }
    lockOverride = { lock: result, at: Date.now() }
  }

  // refreshLock re-reads the lock object alone, off the back of the
  // group's own GET. It is the download gate's answer to a stale
  // unlock -- the idle timeout lapsing between the link being drawn and
  // the click -- rather than a client-side clock guessing at the
  // server's; see download() below.
  //
  // onFailure lets a caller surface this refresh's own failure the same
  // way it already surfaces its primary one, rather than this staying
  // silent (v0.6.0 audit Lows, R1): download() below is the one caller
  // that has somewhere on screen to put it (downloadError, the same
  // per-router slot a failed download itself uses); readExport and
  // compareWithPrevious already show their own failure in the open
  // viewer panel and have nothing to add.
  async function refreshLock(onFailure?: () => void) {
    try {
      const r = await fetchRouterBackups()
      lockOverride = { lock: r.lock, at: Date.now() }
    } catch {
      onFailure?.()
    }
  }

  // downloadError is per-router, not one shared slot: a failed download
  // for one router's generation should never read as if a different
  // router's block is the one that failed.
  let downloadError = $state<{ device: string; message: string } | null>(null)

  async function download(device: string, generation: string, kind: 'backup' | 'rsc') {
    downloadError = null
    const outcome = await downloadFromUrl(routerBackupDownloadUrl(device, generation, kind), `${device}.${kind}`)
    if (outcome === 'forbidden') {
      await refreshLock(() => {
        downloadError = {
          device,
          message: "Could not download this file: it was refused, and mikroview couldn't refresh the lock status. Try again.",
        }
      })
    } else if (outcome === 'failed') {
      // The button used to do nothing and say nothing on anything but a
      // 403 -- a dropped connection or a 5xx looked identical to a
      // click that never happened.
      downloadError = { device, message: 'Could not download this file: the download failed. Try again.' }
    }
  }

  // --- reading one export, and comparing two (#895) -----------------------
  //
  // One panel at a time, under the router it is about. Both answers are
  // pulled rather than navigated to, because what comes back is read
  // here: the stored export is the redacted copy the vault holds, so
  // there is nothing on this screen the file did not already have.
  type Viewer = {
    /** Which request drew this panel -- see openViewer. */
    seq: number
    device: string
    generation: string
    /** What the panel is showing: one export, or the difference between
     * two of them. */
    mode: 'text' | 'diff'
    /** The line above the panel, naming which generation(s) it is. */
    title: string
    loading: boolean
    error: string | null
    text: string
    redacted: boolean
    lines: RouterBackupDiffLine[]
    same: boolean
  }
  let viewer = $state<Viewer | null>(null)

  // openViewer hands back the number of the request it opened, not the
  // object: `viewer` is a $state proxy, so the object read back out of
  // it is never the one that was written in, and identity cannot say
  // whether the panel is still the one that was opened.
  let viewerSeq = 0

  function openViewer(device: string, generation: string, mode: 'text' | 'diff', title: string): number {
    viewerSeq += 1
    viewer = {
      seq: viewerSeq,
      device,
      generation,
      mode,
      title,
      loading: true,
      error: null,
      text: '',
      redacted: false,
      lines: [],
      same: false,
    }
    return viewerSeq
  }

  function closeViewer() {
    viewer = null
  }

  // stillOpen guards against an answer arriving for a panel the reader
  // has already closed or replaced -- the same race the keep controls
  // avoid by replacing the row from their own reply.
  function stillOpen(seq: number): boolean {
    return viewer !== null && viewer.seq === seq
  }

  async function readExport(device: string, g: RouterBackupGeneration) {
    const seq = openViewer(device, g.id, 'text', `the export of ${when(g)}`)
    const result = await fetchRouterBackupText(device, g.id)
    if (!stillOpen(seq) || !viewer) return
    if (typeof result === 'string') {
      viewer = { ...viewer, loading: false, error: couldNot('read', 'this export', result) }
      await refreshLock()
      return
    }
    viewer = { ...viewer, loading: false, text: result.text, redacted: result.redacted }
  }

  async function compareWithPrevious(device: string, g: RouterBackupGeneration, prev: RouterBackupGeneration) {
    const seq = openViewer(device, g.id, 'diff', `${when(prev)} → ${when(g)}`)
    const result = await fetchRouterBackupDiff(device, prev.id, g.id)
    if (!stillOpen(seq) || !viewer) return
    if (typeof result === 'string') {
      viewer = { ...viewer, loading: false, error: couldNot('compare', 'these exports', result) }
      await refreshLock()
      return
    }
    viewer = { ...viewer, loading: false, lines: result.lines, same: result.same }
  }
</script>

{#snippet readActions(router: RouterBackupRouter, g: RouterBackupGeneration)}
  {#if g.rscArrivedAt}
    {@const prev = previousGeneration(router, g.id)}
    · <button type="button" class="olink" onclick={() => readExport(router.device, g)}>read</button>
    {#if prev}
      · <button type="button" class="olink" onclick={() => compareWithPrevious(router.device, g, prev)}>
        compare with previous
      </button>
    {/if}
  {/if}
{/snippet}

{#snippet dropBoxRow()}
  <div class="orow">
    <span>drop box</span>
    <span class="ov">
      {#if dropBoxOpen}
        open on port {listenPort(resp.port ?? '')}
        · <button type="button" class="olink" disabled={switchSubmitting} onclick={closeDropBox}>close</button>
      {:else}
        closed
        · <button type="button" class="olink" onclick={openSwitchDialog}>open…</button>
      {/if}
    </span>
  </div>
  <!-- Only a *close* failure shows here -- an open failure shows inside
       the dialog below instead, which stays open on a refusal so it is
       never shown in both places at once. -->
  {#if switchError && !switchAsking}<div class="oghint"><FailureLine text={switchError} /></div>{/if}
{/snippet}

{#snippet deliverByRow()}
  <div class="orow">
    <span>deliver by</span>
    <span class="ov">
      {#if httpsTransport}
        HTTPS through the ingest channel — no second port
        · <button type="button" class="olink" disabled={transportSubmitting} onclick={switchTransport}>switch to SFTP…</button>
      {:else}
        SFTP to the drop box
        · <button type="button" class="olink" disabled={transportSubmitting} onclick={switchTransport}>switch to HTTPS…</button>
      {/if}
    </span>
  </div>
  {#if transportError}<div class="oghint"><FailureLine text={transportError} /></div>{/if}
  <p class="oghint">
    Changes what the wizard prints from now on; a router already set up keeps its script. Pick HTTPS only when the
    SFTP port cannot be opened — it sends the backup in many pieces.
  </p>
{/snippet}

{#snippet passphraseRow()}
  <div class="orow">
    <span>passphrase</span>
    <span class="ov">
      <span class="pstate">{passphraseState}</span>
      {#if passphraseState === 'off'}
        · <button type="button" class="olink" onclick={() => openForm('set')}>set…</button>
      {:else if passphraseState === 'unlocked'}
        · <button type="button" class="olink" onclick={() => openForm('change')}>change…</button>
        · <button type="button" class="olink" onclick={() => openForm('remove')}>remove…</button>
        · <button type="button" class="olink" disabled={submitting} onclick={doLock}>lock</button>
      {:else}
        · <button type="button" class="olink" onclick={() => openForm('unlock')}>unlock…</button>
      {/if}
    </span>
  </div>
{/snippet}

{#if !resp.enabled}
  <div class="wrows">
    {@render dropBoxRow()}
    {@render deliverByRow()}
    <div class="orow">
      <span>kept</span>
      <span class="ov dim">nothing</span>
    </div>
    <div class="orow">
      <span>key</span>
      <span class="ov">
        {#if resp.keyUnreadable}
          <!-- #1264 finding 5: a configured-but-broken key must never
               read like "none mounted, mint one" -- that action
               overwrites history.keyFile, and every backup already
               encrypted under the old one becomes unreadable for good. -->
          configured but could not be read — check the server logs and fix history.keyFile in place; do not
          mint a new one, or every backup already stored under the old key becomes unrecoverable
        {:else}
          none mounted — a backup that arrives has nowhere safe to go, so the drop box is closed
        {/if}
      </span>
    </div>
  </div>
{:else if resp.routers.length === 0}
  <div class="wrows">
    {@render dropBoxRow()}
    {@render deliverByRow()}
    <div class="orow">
      <span>kept</span>
      <span class="ov dim">nothing — no router has pushed one yet · the wizard's step 6 prints the script</span>
    </div>
    {#if resp.port}
      <div class="orow">
        <span>arrive by</span>
        <span class="ov dim">
          {#if httpsTransport}
            HTTPS to the ingest channel — the drop box's port is not used
          {:else}
            SFTP on port {listenPort(resp.port)} · a drop box the router writes into and nothing reads out of
          {/if}
        </span>
      </div>
    {/if}
    {@render passphraseRow()}
  </div>
{:else}
  <div class="wleft">
    {#if resp.lowSpace}
      <p class="oghint brwarn brlow">
        disk is getting low · the vault is cycling the ten · releasing a kept backup is the one way to free space
        here
      </p>
    {/if}
    {#each routers as router (router.device)}
      {@const receipt = receiptLine(router, oldestArrival(router))}
      {@const newest = newestGeneration(router)}
      {@const kept = router.generations.length}
      <div class="brtr" class:brquiet={receipt.amber}>
        <div class="brhead">
          <b>{router.device}</b>
          <span class:brwarn={receipt.amber}>{receipt.text}</span>
        </div>
        {#if downloadError && downloadError.device === router.device}
          <div class="oghint"><FailureLine text={downloadError.message} /></div>
        {/if}
        <svg
          class="brstrip"
          viewBox="0 0 520 58"
          role="img"
          aria-label="{kept} of {MAX_GENERATIONS} backups kept for {router.device}"
        >
          <rect x="8" y="20" width="500" height="10" rx="5" fill="var(--bg-hover)" />
          {#each { length: kept } as _, i (i)}
            <rect
              x={8 + (MAX_GENERATIONS - kept + i) * 50.6}
              y="20"
              width="46"
              height="10"
              rx="3"
              fill="var(--accent)"
              opacity={slotOpacity(MAX_GENERATIONS - kept + i, kept)}
            />
          {/each}
          <rect x="504" y="15" width="3" height="20" rx="1.5" fill="var(--now)" />
        </svg>
        {#if newest}
          <p class="oghint brnewest">
            {#if gated}
              {#if newest.backupArrivedAt}{formatSize(newest.backupBytes ?? 0)}{/if}
            {:else}
              {#if newest.backupArrivedAt}{formatSize(newest.backupBytes ?? 0)}
                <button type="button" class="olink" onclick={() => download(router.device, newest.id, 'backup')}>
                  download .backup
                </button> ·{/if}
              {#if newest.rscArrivedAt}
                <button type="button" class="olink" onclick={() => download(router.device, newest.id, 'rsc')}>.rsc</button>
              {/if}
              {@render readActions(router, newest)}
            {/if}
            {#if isGone(router)}
              · <button type="button" class="olink" onclick={() => onopenlost(router.device)}>is it gone?</button>
            {/if}
            {#if canKeep}
              · <button type="button" class="olink" onclick={() => openKeepForm('keep', router.device, newest.id, '')}>
                keep…
              </button>
            {/if}
          </p>
          {#if gated}
            <p class="oghint brnewest">
              {lock.locked ? 'locked — the vault passphrase opens downloads' : 'unlocked by another of your sign-ins — unlock here to download'}
            </p>
          {/if}
        {/if}
        {#if router.generations.length > 1}
          <p class="oghint brnewest">
            <button
              type="button"
              class="olink"
              onclick={() => (expanded = { ...expanded, [router.device]: !expanded[router.device] })}
            >
              earlier…
            </button>
          </p>
          {#if expanded[router.device]}
            {#each earlier(router) as g (g.id)}
              <p class="oghint brnewest">
                {when(g)} · {sizeOf(g)}
                {#if !gated}
                  {#if g.backupArrivedAt}
                    · <button type="button" class="olink" onclick={() => download(router.device, g.id, 'backup')}>
                      .backup
                    </button>
                  {/if}
                  {#if g.rscArrivedAt}
                    · <button type="button" class="olink" onclick={() => download(router.device, g.id, 'rsc')}>
                      .rsc
                    </button>
                  {/if}
                  {@render readActions(router, g)}
                {/if}
                {#if canKeep}
                  · <button type="button" class="olink" onclick={() => openKeepForm('keep', router.device, g.id, '')}>
                    keep…
                  </button>
                {/if}
              </p>
            {/each}
          {/if}
        {/if}
        {#if keptOf(router).length > 0}
          <p class="oghint brkept">kept</p>
          {#each keptOf(router) as g (g.id)}
            <p class="oghint brnewest">
              ✱ {when(g)} · {sizeOf(g)} · {g.comment}
              {#if !gated}
                {#if g.backupArrivedAt}
                  · <button type="button" class="olink" onclick={() => download(router.device, g.id, 'backup')}>
                    .backup
                  </button>
                {/if}
                {#if g.rscArrivedAt}
                  · <button type="button" class="olink" onclick={() => download(router.device, g.id, 'rsc')}>
                    .rsc
                  </button>
                {/if}
                {@render readActions(router, g)}
              {/if}
              {#if canKeep}
                ·
                <button
                  type="button"
                  class="olink"
                  onclick={() => openKeepForm('edit', router.device, g.id, g.comment ?? '')}
                >
                  edit…
                </button>
                ·
                <button
                  type="button"
                  class="olink"
                  onclick={() => {
                    formError = null
                    releasing = { device: router.device, generation: g.id }
                  }}
                >
                  release…
                </button>
              {/if}
            </p>
            {#if releasing && releasing.device === router.device && releasing.generation === g.id}
              <p class="oghint brnewest">
                release this one? it goes back into the ten and the oldest may go ·
                <button type="button" class="olink" disabled={submitting} onclick={() => doRelease(router.device, g.id)}>
                  release
                </button>
                /
                <button type="button" class="olink" disabled={submitting} onclick={() => (releasing = null)}>
                  cancel
                </button>
              </p>
              {#if formError}<div class="oghint"><FailureLine text={formError} /></div>{/if}
            {/if}
          {/each}
        {/if}
        {#if viewer && viewer.device === router.device}
          <div class="brview">
            <p class="oghint brvhead">
              {viewer.mode === 'text' ? 'reading' : 'comparing'}
              {viewer.title} ·
              <button type="button" class="olink" onclick={closeViewer}>close</button>
            </p>
            {#if viewer.error}
              <div class="oghint"><FailureLine text={viewer.error} /></div>
            {:else if viewer.loading}
              <p class="oghint">opening the vault…</p>
            {:else if viewer.mode === 'text'}
              {#if viewer.redacted}
                <p class="oghint">
                  this export arrived with secrets still in it — they were removed before anything was stored, and
                  the line at the top says how many
                </p>
              {/if}
              <pre class="brtext">{viewer.text}</pre>
            {:else if viewer.same}
              <p class="oghint">
                nothing changed between these two, bar the date the router stamped on the newer one
              </p>
            {:else}
              <div class="brdiff">
                {#each viewer.lines as l, i (i)}
                  <div class="dline" class:dadd={l.op === '+'} class:ddel={l.op === '-'}>
                    <span class="dnum">{l.line}</span>
                    <span class="dtext">{l.op} {l.text}</span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
    <p class="oghint">
      each push is a pair — the binary .backup that restores the router whole, and the .rsc export it can be read
      from · the eleventh pair lets the oldest go · a download is written to the audit log with your name · a kept
      backup stays out of the ten until you release it
    </p>
    <p class="oghint">
      what you read here is the redacted copy — every secret was taken out as the export arrived, so the readable
      half of a backup never had one in it · reading one, and comparing two, are both written to the audit log
      with your name
    </p>
  </div>

  <div class="wrows">
    {@render dropBoxRow()}
    {@render deliverByRow()}
    <div class="orow">
      <span>kept</span>
      <span class="ov">
        {resp.totalGenerations}
        {resp.totalGenerations === 1 ? 'pair' : 'pairs'} · {resp.totalRouters}
        {resp.totalRouters === 1 ? 'router' : 'routers'} · {formatSize(resp.totalBytes)}
      </span>
    </div>
    {#if resp.port}
      <div class="orow">
        <span>arrive by</span>
        <span class="ov dim">
          {#if httpsTransport}
            HTTPS to the ingest channel — the drop box's port is not used
          {:else}
            SFTP on port {listenPort(resp.port)} · a drop box the router writes into and nothing reads out of
          {/if}
        </span>
      </div>
    {/if}
    <div class="orow">
      <span>allowed</span>
      <span class="ov dim">{MAX_GENERATIONS} pairs a router · 16 MiB a file · the oldest lets go</span>
    </div>
    <div class="orow">
      <span>key</span>
      <span class="ov dim">mounted at start — every pair is encrypted under it; admins read them, and each read is audited</span>
    </div>
    <div class="orow">
      <span>path</span>
      <span class="ov"><span class="brwarn">the router never checks who it is sending to</span> — anyone on the path could read the pair and the token, so only on a network you trust</span>
    </div>
    {@render passphraseRow()}
  </div>
{/if}

{#if resp.enabled && openKind}
  <div class="pform">
    {#if openKind === 'set' || openKind === 'change'}
      {#if openKind === 'change'}
        <label class="lab">
          current passphrase
          <input type="password" autocomplete="current-password" disabled={submitting} bind:value={currentPassphrase} />
        </label>
      {/if}
      <label class="lab">
        {openKind === 'change' ? 'new passphrase' : 'passphrase'}
        <input type="password" autocomplete="new-password" disabled={submitting} bind:value={newPassphrase} />
      </label>
      <p class="oghint pnote">
        If this passphrase is lost, the stored backups are lost with it. There is no reset and no recovery — not
        from mikroview, and not from the router. Keep it wherever you keep your other recovery keys.
      </p>
      <label class="lab">
        confirm {openKind === 'change' ? 'new passphrase' : 'passphrase'}
        <input type="password" autocomplete="new-password" disabled={submitting} bind:value={confirmPassphrase} />
      </label>
    {:else if openKind === 'remove'}
      <p class="oghint pnote">
        Removing the passphrase re-seals every stored backup under the retention key. Any admin can read them again.
      </p>
      <label class="lab">
        current passphrase
        <input type="password" autocomplete="current-password" disabled={submitting} bind:value={removePassphraseText} />
      </label>
    {:else if openKind === 'unlock'}
      <label class="lab">
        vault passphrase
        <input type="password" autocomplete="current-password" disabled={submitting} bind:value={unlockPassphraseText} />
      </label>
    {:else if openKind === 'keep' || openKind === 'edit'}
      <label class="lab">
        <input
          type="text"
          aria-label="why keep this one"
          placeholder="why keep this one"
          disabled={submitting}
          bind:value={keepComment}
        />
      </label>
    {/if}
    {#if formError}<div class="oghint"><FailureLine text={formError} /></div>{/if}
    <span class="acts">
      <button type="button" class="olink" disabled={submitting} onclick={closeForm}>cancel</button>
      {#if openKind === 'set'}
        <button type="button" class="olink" disabled={submitting} onclick={submitSet}>{submitting ? 'setting…' : 'set'}</button>
      {:else if openKind === 'change'}
        <button type="button" class="olink" disabled={submitting} onclick={submitChange}>
          {submitting ? 'changing…' : 'change'}
        </button>
      {:else if openKind === 'remove'}
        <button type="button" class="olink" disabled={submitting} onclick={submitRemove}>
          {submitting ? 'removing…' : 'remove'}
        </button>
      {:else if openKind === 'unlock'}
        <button type="button" class="olink" disabled={submitting} onclick={submitUnlock}>
          {submitting ? 'unlocking…' : 'unlock'}
        </button>
      {:else if openKind === 'keep' || openKind === 'edit'}
        <button type="button" class="olink" disabled={submitting} onclick={submitKeep}>
          {submitting ? 'keeping…' : 'keep'}
        </button>
      {/if}
    </span>
  </div>
{/if}

{#if switchAsking}
  <!-- Opening the drop box (#1361): the shared dialog -- password,
       caveat, HTTPS alternative -- in Settings' own form grammar. Its
       own block, not folded into the pform above: that one is gated on
       resp.enabled (the vault *key*'s state), and this control has to
       work with no key mounted at all. -->
  <RouterBackupOpenDialog look="settings" onopened={dropBoxOpened} oncancel={cancelSwitchDialog} />
{/if}

<style>
  .wleft {
    grid-column: 1;
    min-width: 0;
  }

  .wrows {
    grid-column: 2;
    min-width: 0;
  }

  @media (max-width: 1100px) {
    .wleft,
    .wrows {
      grid-column: 1;
    }
  }

  .brtr {
    padding: var(--space-6) 0 var(--space-2);
  }

  .brtr + .brtr {
    border-top: var(--stroke-1) solid var(--border);
    margin-top: var(--space-6);
  }

  .brhead {
    display: flex;
    justify-content: space-between;
    gap: var(--space-14);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .brhead b {
    font: 600 var(--text-110) var(--font-mono);
    color: var(--fg);
  }

  .brstrip {
    width: 100%;
    height: auto;
    display: block;
  }

  .brnewest {
    color: var(--fg-muted);
    margin-top: var(--space-2);
  }

  .brwarn {
    color: var(--now);
  }

  /* The low-space line sits above the routers, with room under it so it
     reads as a statement about the whole group rather than the first
     router's own receipt. */
  .brlow {
    margin-bottom: var(--space-6);
  }

  /* The `kept` label: the quietest thing on the block, since the lines
     under it carry the ✱ that says what they are. */
  .brkept {
    margin-top: var(--space-4);
    font-style: normal;
    letter-spacing: var(--tracking-04);
  }

  /* The read/compare panel (#895): one at a time, under the router it
     is about, set off by a rule rather than a box so it reads as more
     of that router's block rather than a thing on top of it. */
  .brview {
    margin-top: var(--space-6);
    padding-top: var(--space-6);
    border-top: var(--stroke-1) solid var(--border);
  }

  .brvhead {
    color: var(--fg-muted);
  }

  /* 12px monospace: the size the group's other verbatim text already
     uses, and not a size smaller -- this is a configuration file
     somebody is actually reading. */
  .brtext,
  .brdiff {
    margin: var(--space-4) 0 0;
    max-height: 420px;
    overflow: auto;
    font: var(--text-120)/1.5 var(--font-mono);
    color: var(--fg-muted);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-3);
    padding: var(--space-8) var(--space-10);
  }

  .brtext {
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* Two colours and nothing cleverer: a line the newer export has, and
     a line the older one had. Both tints are the app's existing
     accept/reject tokens, so the diff reads in the same ink as
     everything else here. */
  .dline {
    display: flex;
    gap: var(--space-10);
    padding: 0 var(--space-4);
    border-radius: var(--radius-2);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .dnum {
    flex: none;
    min-width: 3.5ch;
    text-align: right;
    color: var(--fg-dim);
  }

  .dtext {
    min-width: 0;
  }

  .dadd {
    color: var(--accept);
    background: var(--accept-bg);
  }

  .ddel {
    color: var(--reject);
    background: var(--reject-bg);
  }

  .olink {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .olink:hover {
    text-decoration-color: currentColor;
  }

  .olink:disabled {
    cursor: default;
    opacity: 0.6;
  }

  .oghint {
    margin: var(--space-2) 0 0;
    font-size: var(--text-115);
    font-style: italic;
    color: var(--fg-dim);
  }

  .orow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-14);
    padding: var(--space-7) 0;
    font-size: var(--text-120);
  }

  .orow + .orow {
    margin-top: var(--space-3);
  }

  .orow > span:first-child {
    color: var(--fg-dim);
    flex: none;
  }

  .orow .ov {
    color: var(--fg-muted);
    text-align: right;
  }

  .orow .ov.dim {
    color: var(--fg-dim);
  }

  /* The passphrase forms (#1115): full width, under both columns, in
     the same dashed-underline-input grammar EngineRoom's own "let
     someone in"/"mint a key" panels use, so it reads as one family of
     form even though each component draws its own copy of the rules
     (Svelte scopes styles per component). */
  .pform {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
    padding: var(--space-10) 0 var(--space-2);
    margin-top: var(--space-4);
    border-top: var(--stroke-1) solid var(--border);
  }

  .pform .lab {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    font-size: var(--text-110);
    color: var(--fg-dim);
    max-width: 360px;
  }

  .pform input {
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    padding: var(--space-3) 0;
    outline: none;
  }

  .pform input:focus {
    border-bottom-color: var(--accent);
  }

  .pform .pnote {
    margin: 0;
    max-width: 480px;
  }

  .pform .acts {
    display: flex;
    gap: var(--space-8);
    justify-content: flex-end;
  }
</style>
