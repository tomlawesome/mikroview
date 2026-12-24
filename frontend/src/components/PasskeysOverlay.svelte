<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Passkeys, the second factor #1250 adds alongside #1249's authenticator
  // app -- cut to AuthenticatorOverlay's pattern (docs/plans/passkeys-
  // second-factor.md's own instruction): same modal chrome, same
  // password-gated removal beat, same shared recovery codes.
  //
  // Six states: list (every registered passkey, with rename/remove),
  // adding (name it and confirm the password -- #1418/#1422 -- then the
  // browser's own prompt), codes (the ten
  // recovery codes, shown once, the same as the authenticator app's),
  // added-done (a passkey added when a factor had already minted
  // recovery codes: a one-line note that the existing ones still stand
  // rather than a blank grid), removing (password confirm, the same
  // beat as turning the authenticator app off), and unavailable --
  // shown instead of all of the above whenever this deployment can't
  // offer a passkey right now, or this browser is not at the address
  // they were made for. The row that opens this overlay is never
  // hidden (AccountMenu.svelte); this is where it says why.
  import FailureLine from './FailureLine.svelte'
  import { couldNot, NO_ANSWER } from '../lib/plainWords'
  import { tick } from 'svelte'
  import { authState } from '../lib/auth.svelte'
  import { trapFocus } from '../lib/focusTrap'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import { registerPasskey } from '../lib/passkeys.svelte'
  import { ApiError, STEP_EXPIRED, confirmRecoveryCodes, fetchPasskeys, renamePasskey, disablePasskey } from '../lib/api'
  import { appState } from '../lib/state.svelte'
  import { formatDayMonth, formatRelative } from '../lib/format'
  import type { PasskeySummary } from '../lib/types'

  let { open = $bindable(false) }: { open?: boolean } = $props()

  type Step = 'list' | 'adding' | 'codes' | 'added-done' | 'removing'

  let step = $state<Step>('list')
  let passkeys = $state<PasskeySummary[]>([])
  let listError = $state<string | null>(null)
  let loadingList = $state(false)

  let newName = $state('')
  // #1418: checked server-side by beginPasskeyRegistration before the
  // browser is ever asked for anything -- collected in the same 'adding'
  // step as the name, same fold as the 'removing' step's own warning +
  // password below.
  let addPassword = $state('')
  let addError = $state<string | null>(null)
  // #1202 U13: after the codes screen's call fails or sends the person
  // back to the list, focus is put inside the dialog again (a disabled or
  // removed button drops it to the page body).
  let modalEl = $state<HTMLElement | undefined>(undefined)
  let saveButton = $state<HTMLButtonElement | undefined>(undefined)
  async function focusWhenReady(find: () => HTMLElement | null | undefined) {
    await tick()
    find()?.focus()
  }
  const firstControl = () =>
    modalEl?.querySelector<HTMLElement>('.body button:not(:disabled), .actions button:not(:disabled)') ?? modalEl
  let addBusy = $state(false)
  let recoveryCodes = $state<string[]>([])
  const flash = new CopyFlash()
  // #1202: a first passkey is held, with its codes, until
  // confirmRecoveryCodes says they were saved -- not listed or counted
  // until then. Null when the registration was not held (the account
  // already had a second factor), where "I have saved these" only closes.
  let heldPasskey = $state<PasskeySummary | null>(null)
  let codesError = $state<string | null>(null)

  let renamingId = $state<string | null>(null)
  let renameValue = $state('')
  let renameError = $state<string | null>(null)

  let removingId = $state<string | null>(null)
  let removePassword = $state('')
  let removeError = $state<string | null>(null)
  let removeBusy = $state(false)

  // Whichever server status makes passkeys unusable here -- absent
  // (null) is "carry on to the list". Computed from authState alone: the
  // copy blocks below key off the server's own `status` plus a
  // client-side origin comparison, never a guess.
  const unavailableReason = $derived.by((): 'unset' | 'ip' | 'insecure' | 'host-refused' | 'wrong-address' | null => {
    if (authState.passkeyStatus !== 'ready') return authState.passkeyStatus
    if (location.origin !== authState.passkeyOrigin) return 'wrong-address'
    return null
  })

  async function loadList() {
    listError = null
    loadingList = true
    // Q5-F2: fetchPasskeys now throws ApiError like every other list call
    // in lib/api.ts -- a 401 here means this session is already gone
    // (same reasoning as submitAdd/confirmRemove below), routed the same
    // way rather than shown as plain error text; anything else is a
    // genuine failure to read the list.
    try {
      passkeys = await fetchPasskeys()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      listError = err instanceof Error ? err.message : String(err)
    } finally {
      loadingList = false
    }
  }

  // Fetched fresh every time this opens, the same reasoning as
  // AboutOverlay's version fetch: this is the one place anyone looks to
  // see the current list, and a passkey added or removed from a
  // different session must not be shown stale here.
  $effect(() => {
    if (open && !unavailableReason) void loadList()
  })

  // X4-F1: the ten codes exist in clear nowhere else, and a reload before
  // "I have saved these" loses them for good -- held the same way
  // LogEveryRule's own guard is, on while this screen is the one
  // showing them, off the instant it isn't. leaveGuard (#1363) is what
  // actually prompts on beforeunload now; this just says whether that
  // prompt should fire.
  $effect(() => {
    if (step !== 'codes') return
    leaveGuard.hold('passkeys-codes')
    return () => leaveGuard.release('passkeys-codes')
  })

  function resetFields() {
    step = 'list'
    newName = ''
    addPassword = ''
    addError = null
    addBusy = false
    recoveryCodes = []
    flash.key = null
    heldPasskey = null
    codesError = null
    renamingId = null
    renameValue = ''
    renameError = null
    removingId = null
    removePassword = ''
    removeError = null
    removeBusy = false
  }

  // Reachable everywhere except the 'codes' step, matching
  // AuthenticatorOverlay: the ten codes exist in clear nowhere else, so
  // leaving is only ever the explicit acknowledgement. Also blocked
  // while a request is in flight (addBusy/removeBusy), for the same
  // reason: closing mid-request only unmounts the view, it doesn't
  // cancel it -- an add that turns out to mint fresh recovery codes
  // would land on a step nothing is left open to show, lost for good on
  // the next reload.
  const busy = $derived(addBusy || removeBusy)

  function close() {
    open = false
    resetFields()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && step !== 'codes' && !busy) close()
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget && step !== 'codes' && !busy) close()
  }

  function startAdding() {
    addError = null
    newName = ''
    addPassword = ''
    step = 'adding'
  }

  async function submitAdd() {
    addError = null
    addBusy = true
    // registerPasskey forwards beginPasskeyRegistration/
    // finishPasskeyRegistration's own 401 throw unchanged -- the same
    // session-death case AuthEnrolFactor's own forced-enrolment door
    // guards against (see beginPasskeyRegistration's comment in
    // lib/api.ts). Routed the same way here: this overlay's own header
    // X/Escape/backdrop would otherwise offer a way out that doesn't
    // actually work, since the session behind it is already gone.
    //
    // #1418: a wrong password (or a spent re-check budget) comes back as
    // a plain string too, before the browser is ever asked for anything
    // -- addError below shows it and the caller stays on this same
    // step to retry.
    try {
      const result = await registerPasskey(newName.trim(), addPassword)
      // #1202: STEP_EXPIRED is the ceremony running out, not a dead
      // session -- its words say to start again, and this step is where.
      if (typeof result === 'string') {
        addError = couldNot('add', 'this passkey', result)
        return
      }
      addPassword = ''
      if (result.pendingConfirmation) {
        heldPasskey = result.passkey
      } else {
        passkeys = [...passkeys, result.passkey]
        authState.passkeyCount += 1
      }
      if (result.recoveryCodes) {
        recoveryCodes = result.recoveryCodes
        step = 'codes'
      } else {
        step = 'added-done'
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      addBusy = false
    }
  }

  async function copyCodes() {
    await flash.run('codes', () => copyToClipboard(recoveryCodes.join('\n')))
  }

  // #1202: a held passkey that gauntlet no longer holds (the ten minutes
  // ran out, or nothing is waiting to be confirmed) leaves nothing to
  // finish. Back to the list, which carries the way to add one again, with
  // the words saying so -- never a screen with no exit.
  function startAgain(message: string) {
    resetFields()
    addError = message
  }

  // A 409 carries gauntlet's own words (nothing is waiting to be
  // confirmed); the step-expired answer is already a full sentence.
  function startAgainText(refusal: string): string {
    if (refusal === STEP_EXPIRED) return refusal
    return `${refusal.trim().replace(/[.\s]+$/, '')}. Please start again.`
  }

  async function finishCodes() {
    // A held passkey (#1202) goes live only when the server is told the
    // codes were saved: that call comes first, and the session is read
    // again so the count is the server's. If the hold is gone the person
    // goes back to the list with "start again", unless the list read again
    // has the passkey on it (#1547: an earlier confirm whose answer was
    // lost); if the session is gone
    // they are signed out; any other failure stays on this screen with the
    // button usable, so pressing it again is the retry.
    if (heldPasskey) {
      codesError = null
      addBusy = true
      try {
        const gone = await confirmRecoveryCodes()
        if (gone) {
          let live = false
          if (gone !== STEP_EXPIRED) {
            const heldId = heldPasskey.id
            passkeys = await fetchPasskeys()
            authState.passkeyCount = passkeys.length
            live = passkeys.some((p) => p.id === heldId)
          }
          startAgain(live ? 'Your passkey is already set up, so there is no need to add it again.' : startAgainText(gone))
          void focusWhenReady(firstControl)
          return
        }
        // #1547: the passkey is on whatever becomes of this read, so only a
        // dead session changes the way out.
        try {
          await authState.reread()
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) authState.handleUnauthorized()
          else authState.passkeyCount += 1
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          authState.handleUnauthorized()
          return
        }
        codesError = couldNot('confirm', 'the codes', err instanceof ApiError ? err.message : NO_ANSWER)
        void focusWhenReady(() => saveButton)
        return
      } finally {
        addBusy = false
      }
    }
    close()
  }

  function beginRename(row: PasskeySummary) {
    renamingId = row.id
    renameValue = row.name
    renameError = null
  }

  function cancelRename() {
    renamingId = null
    renameValue = ''
    renameError = null
  }

  async function submitRename() {
    if (!renamingId) return
    const id = renamingId
    const name = renameValue.trim()
    renameError = null
    const err = await renamePasskey(id, name)
    if (err) {
      renameError = couldNot('rename', 'this passkey', err)
      return
    }
    passkeys = passkeys.map((p) => (p.id === id ? { ...p, name } : p))
    renamingId = null
    renameValue = ''
  }

  function beginRemove(row: PasskeySummary) {
    removingId = row.id
    removePassword = ''
    removeError = null
    step = 'removing'
  }

  function cancelRemove() {
    removingId = null
    removePassword = ''
    removeError = null
    step = 'list'
  }

  async function confirmRemove() {
    if (!removingId) return
    removeError = null
    removeBusy = true
    try {
      const result = await disablePasskey(removingId, removePassword)
      if (typeof result === 'string') {
        removeError = couldNot('remove', 'this passkey', result)
        return
      }
      // #1253: this was the account's last second factor -- the server
      // already ended every session on it, this browser's included.
      // signOutAfterFactorRemoved() is logout()'s own local half, not a
      // repeat of a server call that would only 401 against a session
      // already gone; the ordinary return-to-list below never runs for
      // this case, since there is no session left to show that list in.
      if (result.signedOut) {
        await authState.signOutAfterFactorRemoved()
        return
      }
      passkeys = passkeys.filter((p) => p.id !== removingId)
      authState.passkeyCount = Math.max(0, authState.passkeyCount - 1)
      removingId = null
      removePassword = ''
      step = 'list'
    } finally {
      removeBusy = false
    }
  }

  const removingRow = $derived(passkeys.find((p) => p.id === removingId))
  // #1253: removing this passkey leaves the account with no second
  // factor at all iff it is the only passkey left and there is no
  // authenticator app either. Drives the 'removing' step's wording --
  // the three true outcomes (still another passkey, still the
  // authenticator app, or signed out now) rather than the previous
  // "if it was the only one" hedge that never said what actually happens.
  const otherPasskeysRemain = $derived(passkeys.length > 1)
  const isLastFactor = $derived(passkeys.length <= 1 && !authState.hasTOTP)
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class="backdrop" onclick={onBackdropClick} role="presentation">
    <div class="modal" role="dialog" aria-modal="true" aria-label="Passkeys" tabindex="-1" bind:this={modalEl} use:trapFocus>
      <div class="modal-header">
        <span class="title">Passkeys</span>
        {#if step !== 'codes'}
          <button type="button" class="close" onclick={close} disabled={busy} aria-label="Close">✕</button>
        {/if}
      </div>

      <!-- #1202 U13: one live region for the list and codes screens,
           outside the step blocks so it is in the page before any message
           and survives the move from the codes screen back to the list. -->
      <p class="error live" role="status" aria-live="polite">{step === 'list' ? (addError ?? '') : step === 'codes' ? (codesError ?? '') : ''}</p>

      {#if unavailableReason}
        <div class="body">
          {#if unavailableReason === 'unset'}
            <p>
              Passkeys need MikroView to have a web address. A passkey is tied to a domain name --
              that is how WebAuthn works, so a bare IP address can never hold one. Set
              <code>publicUrl</code> in your config (or <code>MIKROVIEW_PUBLIC_URL</code>) to the
              https address you reach MikroView on and restart. Your authenticator app works
              everywhere, IP addresses included.
            </p>
          {:else if unavailableReason === 'ip'}
            <p>
              <code>publicUrl</code> is set to an IP address, and browsers refuse to create a passkey
              for an IP. Set <code>publicUrl</code> in your config (or
              <code>MIKROVIEW_PUBLIC_URL</code>) to the https address you reach MikroView on and
              restart. Your authenticator app works everywhere, IP addresses included.
            </p>
          {:else if unavailableReason === 'insecure'}
            <p>
              <code>publicUrl</code> is set to an http address. Browsers only offer passkeys over
              https. Set <code>publicUrl</code> in your config (or <code>MIKROVIEW_PUBLIC_URL</code>)
              to the https address you reach MikroView on and restart. Your authenticator app works
              everywhere, IP addresses included.
            </p>
          {:else if unavailableReason === 'host-refused'}
            <p>
              The host name in <code>publicUrl</code> cannot be used for passkeys. Browsers need a
              full domain name, such as <code>mikroview.example.com</code>: not a single word like
              <code>nas</code>, no dot at the end, and any accented or non-Latin letters in their
              <code>xn--</code> form. Set it in your config (or <code>MIKROVIEW_PUBLIC_URL</code>)
              to an https address with one and restart. Your authenticator app works everywhere, IP
              addresses included.
            </p>
          {:else}
            <p>
              You're viewing MikroView at {location.origin}, but passkeys live at
              <a href={authState.passkeyOrigin}>{authState.passkeyOrigin}</a>. Open MikroView there
              to add or use one. Your authenticator app works from either address.
            </p>
          {/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={close}>Close</button>
        </div>
      {:else if step === 'list'}
        <div class="body">
          {#if loadingList}
            <p class="muted">Loading…</p>
          {:else if listError}
            <FailureLine verb="load" thing="the passkeys" said={listError} />
          {:else if passkeys.length === 0}
            <p>
              Add a passkey -- a fingerprint, face or device PIN -- as a second step at sign-in,
              alongside your password.
            </p>
          {:else}
            <div class="pk-list">
              {#each passkeys as row (row.id)}
                <div class="pk-row">
                  {#if renamingId === row.id}
                    <div class="pk-rename">
                      <input
                        type="text"
                        aria-label={`rename ${row.name}`}
                        bind:value={renameValue}
                        onkeydown={(e) => {
                          if (e.key === 'Enter') submitRename()
                          if (e.key === 'Escape') cancelRename()
                        }}
                      />
                      <button type="button" class="pk-icon" onclick={submitRename} aria-label="Save name">✓</button>
                      <button type="button" class="pk-icon" onclick={cancelRename} aria-label="Cancel rename">✕</button>
                    </div>
                    {#if renameError}<FailureLine text={renameError} />{/if}
                  {:else}
                    <div class="pk-main">
                      <span class="pk-name">{row.name}</span>
                      {#if row.stale}
                        <span class="pk-stale">made for {row.rpId} — won't work here</span>
                      {/if}
                    </div>
                    <span class="pk-meta">
                      added {formatDayMonth(row.createdAt)}
                      {#if row.lastUsedAt}· last used {formatRelative(row.lastUsedAt, appState.now)}{/if}
                    </span>
                    <span class="pk-actions">
                      {#if !row.stale}
                        <button type="button" class="pk-icon" onclick={() => beginRename(row)} aria-label={`Rename ${row.name}`}>
                          ✎
                        </button>
                      {/if}
                      <button type="button" class="pk-remove" onclick={() => beginRemove(row)}>Remove</button>
                    </span>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={close}>Close</button>
          <button type="button" class="confirm" onclick={startAdding}>Add passkey</button>
        </div>
      {:else if step === 'adding'}
        <div class="body">
          {#if addBusy}
            <p>Waiting for your browser…</p>
          {:else}
            <p>Give it a name -- something that will remind you which device it's on.</p>
            <label>
              Name
              <input type="text" placeholder="this laptop" bind:value={newName} />
            </label>
            <!-- #1418: checked before the browser is ever asked for
                 anything -- same label/autocomplete as the 'removing'
                 step's own password field below. -->
            <label>
              Password
              <input type="password" bind:value={addPassword} autocomplete="current-password" />
            </label>
          {/if}
          {#if addError}<FailureLine text={addError} />{/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={() => (step = 'list')} disabled={addBusy}>Cancel</button>
          <button type="button" class="confirm" disabled={addBusy || !addPassword} onclick={submitAdd}>
            {addBusy ? 'Waiting…' : 'Continue'}
          </button>
        </div>
      {:else if step === 'codes'}
        <div class="body">
          <p>
            Ten recovery codes -- each works once, in place of a passkey or an authenticator app
            code, if you lose access to both. Save them somewhere safe now: this is the only time
            they are shown.
          </p>
          <div class="codes" data-testid="recovery-codes">
            {#each recoveryCodes as rc (rc)}
              <span class="rc">{rc}</span>
            {/each}
          </div>
          <div class="copyrow">
            <button type="button" class="copy" onclick={copyCodes}>{flash.label('codes', 'Copy all', { copied: 'Copied', failed: 'Copy failed' })}</button>
          </div>
          <!-- #1202: sessions end when the passkey is confirmed, not before. -->
          {#if heldPasskey}
            <p class="muted">
              Nothing is switched on until you press the button below. Then this account is
              signed out everywhere else.
            </p>
          {:else}
            <p class="muted">
              Every other session this account was signed in on has been ended.
            </p>
          {/if}
          <p class="muted">Your ten recovery codes cover your authenticator app and your passkeys alike.</p>
        </div>
        <div class="actions">
          <button type="button" class="confirm" bind:this={saveButton} onclick={finishCodes} disabled={addBusy}>I have saved these</button>
        </div>
      {:else if step === 'added-done'}
        <div class="body">
          <p>Passkey added.</p>
          <p class="muted">Your recovery codes were already issued, and still cover this too.</p>
        </div>
        <div class="actions">
          <button type="button" class="confirm" onclick={() => (step = 'list')}>Close</button>
        </div>
      {:else if step === 'removing'}
        <div class="body">
          <div class="warning">
            <strong>This removes "{removingRow?.name ?? 'this passkey'}".</strong>
            {#if isLastFactor}
              <p>This is the only second step this account has -- removing it signs you out
                now, and you'll set up a second step again the next time you sign in.</p>
            {:else if otherPasskeysRemain}
              <p>Your other passkeys will still be asked for at sign-in.</p>
            {:else}
              <p>Your authenticator app will still be asked for at sign-in.</p>
            {/if}
          </div>
          <label>
            Password
            <input type="password" bind:value={removePassword} autocomplete="current-password" />
          </label>
          {#if removeError}<FailureLine text={removeError} />{/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={cancelRemove} disabled={removeBusy}>Cancel</button>
          <button type="button" class="danger" disabled={removeBusy || !removePassword} onclick={confirmRemove}>
            {removeBusy ? 'Removing…' : 'Remove passkey'}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: var(--scrim-dialog);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 5vh 4vw;
    z-index: 50;
  }

  .modal {
    width: 100%;
    max-width: 460px;
    background: var(--bg);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-10);
    display: flex;
    flex-direction: column;
    box-shadow: 0 24px 60px -12px var(--shadow-card);
    overflow: hidden;
  }

  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-12) var(--space-16);
    border-bottom: var(--stroke-1) solid var(--border);
    background: var(--bg-elevated);
  }

  .title {
    font-size: var(--text-140);
    font-weight: 600;
    color: var(--fg);
  }

  .close {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    width: 28px;
    height: 28px;
    font-size: var(--text-130);
    line-height: 1;
  }

  .close:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .body {
    padding: var(--space-16);
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
    font-size: var(--text-130);
    line-height: 1.55;
    color: var(--fg);
  }

  .body p {
    margin: 0;
  }

  .body code {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-4);
    padding: var(--space-1) var(--space-4);
  }

  .muted {
    color: var(--fg-muted);
    font-size: var(--text-120);
  }

  .error {
    color: var(--reject);
    font-size: var(--text-120);
  }

  .error.live {
    margin: 0;
    padding: var(--space-10) var(--space-16) 0;
  }

  .error.live:empty {
    display: none;
  }

  .warning {
    border: var(--stroke-1) solid var(--reject);
    border-radius: var(--radius-6);
    padding: var(--space-10) var(--space-12);
    background: var(--row-reject-bg);
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .warning strong {
    color: var(--reject);
  }

  .warning p {
    margin: 0;
  }

  .modal label {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .modal input {
    background: var(--bg);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-9);
    color: var(--fg);
    font-size: var(--text-130);
    font-family: inherit;
  }

  .modal input:focus {
    outline: none;
    border-color: var(--accent);
  }

  /* Two columns of five, matching AuthenticatorOverlay's own recovery
     codes grid -- reads as one block of ten rather than a long
     single-file list. */
  .codes {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-6) var(--space-14);
    padding: var(--space-10) var(--space-12);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    background: var(--bg-elevated);
  }

  .rc {
    font-family: var(--font-mono);
    font-size: var(--text-130);
    letter-spacing: var(--tracking-03);
    color: var(--fg);
    user-select: all;
  }

  .copyrow {
    display: flex;
    justify-content: center;
  }

  .copy {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    padding: var(--space-6) var(--space-12);
    font-size: var(--text-120);
  }

  .copy:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .pk-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }

  .pk-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-4) var(--space-10);
    padding: var(--space-8) var(--space-10);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    background: var(--bg-elevated);
  }

  .pk-main {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    flex: 1 1 auto;
    min-width: 0;
  }

  .pk-name {
    font-size: var(--text-130);
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .pk-stale {
    font-size: var(--text-110);
    color: var(--fg-dim);
  }

  .pk-meta {
    font-size: var(--text-110);
    color: var(--fg-dim);
    flex: none;
  }

  .pk-actions {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    flex: none;
  }

  .pk-rename {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    flex: 1;
  }

  .pk-rename input {
    flex: 1;
  }

  .pk-icon {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    width: 24px;
    height: 24px;
    font-size: var(--text-120);
    line-height: 1;
  }

  .pk-icon:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .pk-remove {
    background: transparent;
    border: 0;
    color: var(--reject);
    font-size: var(--text-120);
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: var(--space-2);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-8);
    padding: var(--space-12) var(--space-16);
    border-top: var(--stroke-1) solid var(--border);
    background: var(--bg-elevated);
  }

  .cancel {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
  }

  .cancel:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .confirm {
    background: var(--accent);
    border: var(--stroke-1) solid var(--accent);
    color: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
    font-weight: 600;
  }

  .danger {
    background: var(--reject);
    border: var(--stroke-1) solid var(--reject);
    color: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
    font-weight: 600;
  }

  .confirm:disabled,
  .danger:disabled,
  .cancel:disabled {
    opacity: 0.6;
  }
</style>
