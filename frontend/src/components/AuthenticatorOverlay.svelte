<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Authenticator app (TOTP) second factor, from the account menu (#1249).
  //
  // Five screens, one component: status (on/off, and the way into either
  // direction), a password check before enrolling (#1418/#1422 -- a
  // session alone must not be enough to mint this account's first
  // factor, same re-check budget and same beat as turning it off below),
  // enrol (QR + the same secret as text beside it, always -- the issue is
  // explicit that the text is not a fallback for a broken scanner, it is
  // shown unconditionally -- plus the code box that confirms it), the ten
  // recovery codes (shown once, closed only by the explicit "I have saved
  // these" rather than the header X/Escape/backdrop every other overlay
  // here answers to), and turning it off (password-gated, like
  // changePassword -- there is deliberately no way to do this without
  // one; a lost phone goes through the CLI recovery path instead, not
  // this dialog).
  //
  // Structure and styling deliberately mirror ChangePasswordOverlay,
  // SSOLinkOverlay and ResetCodeOverlay: the account actions look like
  // siblings.
  import { couldNot, NO_ANSWER } from '../lib/plainWords'
  import { tick } from 'svelte'
  import { authState } from '../lib/auth.svelte'
  import { ApiError, STEP_EXPIRED, confirmRecoveryCodes, confirmTOTP, disableTOTP, enrolTOTP } from '../lib/api'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import { trapFocus } from '../lib/focusTrap'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import QrCode from './QrCode.svelte'

  // Bound to the caller's local state (#1332): AccountMenu mounts one
  // copy of this per card on the deck, and reading a shared auth flag
  // here opened every copy at once. AboutOverlay, one line above this
  // in AccountMenu, already took its open state as a bound prop -- this
  // now matches it rather than being the one overlay that didn't.
  let { open = $bindable(false) }: { open?: boolean } = $props()

  // 'on-done' is #1250's addition: reached instead of 'codes' when this
  // account's recovery codes were already minted by an earlier passkey
  // -- confirming still turns the factor on, it just has no fresh codes
  // to show (see confirm() below).
  type Step = 'status' | 'enrol-password' | 'enrolling' | 'codes' | 'on-done' | 'turning-off' | 'off-done'

  let step = $state<Step>('status')
  let qr = $state<unknown>(undefined)
  let secret = $state('')
  let code = $state('')
  let recoveryCodes = $state<string[]>([])
  let password = $state('')
  let error = $state<string | null>(null)
  let busy = $state(false)
  // #1202 U13: after the codes screen's call fails or sends the person
  // back to the status screen, focus is put inside the dialog again (a
  // disabled or removed button drops it to the page body).
  let modalEl = $state<HTMLElement | undefined>(undefined)
  let saveButton = $state<HTMLButtonElement | undefined>(undefined)
  async function focusWhenReady(find: () => HTMLElement | null | undefined) {
    await tick()
    find()?.focus()
  }
  const firstControl = () =>
    modalEl?.querySelector<HTMLElement>('.body button:not(:disabled), .actions button:not(:disabled)') ?? modalEl
  const flash = new CopyFlash()
  // #1202: gauntlet holds a first factor, with its codes, until
  // confirmRecoveryCodes says they were saved. False when the app went live at once,
  // where "I have saved these" only closes.
  let pendingConfirmation = $state(false)

  // #1253: turning the authenticator app off leaves this account with no
  // second factor at all iff it has no passkeys either -- the only other
  // kind there is. Drives the 'turning-off' warning's wording: signing
  // out is the true, owner-ruled consequence of that case, not "password
  // alone", and the ordinary case (a passkey still stands) must not
  // claim the opposite either.
  const totpIsLastFactor = $derived(authState.passkeyCount === 0)

  // The secret lives in the URI's own query string -- extracted here
  // rather than asked for separately, so there is exactly one value the
  // server hands over and one place a mistake in reading it could hide.
  function secretFromUri(u: string): string {
    try {
      return new URL(u).searchParams.get('secret') ?? ''
    } catch {
      return ''
    }
  }

  function resetFields() {
    step = 'status'
    qr = undefined
    secret = ''
    code = ''
    recoveryCodes = []
    password = ''
    error = null
    busy = false
    flash.key = null
    pendingConfirmation = false
  }

  // Reachable from the header X, Escape and the backdrop -- everywhere
  // except the 'codes' step, which those three are not wired to at all
  // (see the markup below): the ten codes exist in clear nowhere else,
  // so leaving is only ever the explicit "I have saved these". Also
  // blocked while busy: closing mid-confirm doesn't cancel the request,
  // it only unmounts the view -- so a confirm that turns out to have
  // minted fresh recovery codes would land on a step nothing is left
  // open to show, and a reload after that loses them for good.
  function close() {
    open = false
    resetFields()
  }

  // #1202: a setup that gauntlet no longer holds (the secret or the held
  // factor ran out, or nothing is waiting to be confirmed) leaves nothing
  // to finish. Back to the status screen, which carries the way to begin
  // again, with the words saying so -- never a screen with no exit.
  function startAgain(message: string) {
    resetFields()
    error = message
  }

  // A 409 carries gauntlet's own words (nothing is waiting to be
  // confirmed); the step-expired answer is already a full sentence.
  function startAgainText(refusal: string): string {
    if (refusal === STEP_EXPIRED) return refusal
    return `${refusal.trim().replace(/[.\s]+$/, '')}. Please start again.`
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && step !== 'codes' && !busy) close()
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget && step !== 'codes' && !busy) close()
  }

  // Reached from the status screen's "Set up authenticator app" --
  // #1418/#1422 needs the password checked before the secret is ever
  // minted, so this just opens the password step rather than calling
  // startEnrol() itself.
  function beginEnrol() {
    error = null
    password = ''
    step = 'enrol-password'
  }

  async function startEnrol() {
    error = null
    busy = true
    // enrolTOTP throws rather than returning text on a 401 -- the same
    // session-death case AuthEnrolFactor's own forced-enrolment door
    // guards against (see enrolTOTP's comment in lib/api.ts). A wrong
    // password (or a spent re-check budget) comes back as text instead,
    // the one exception to that -- shown here and the caller stays on
    // this password step to retry, same as turnOff below.
    try {
      const result = await enrolTOTP(password)
      if (typeof result === 'string') {
        error = result
        return
      }
      qr = result.qr
      secret = secretFromUri(result.uri)
      code = ''
      password = ''
      step = 'enrolling'
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      busy = false
    }
  }

  async function confirm() {
    error = null
    busy = true
    // Same reasoning as startEnrol above.
    try {
      const result = await confirmTOTP(code)
      if (result === STEP_EXPIRED) {
        // #1202: the scanned secret ran out -- not a dead session.
        startAgain(result)
        return
      }
      if (typeof result === 'string') {
        error = result
        return
      }
      // A held factor is not on yet: finish() below turns it on by
      // confirming, then re-reads the session.
      pendingConfirmation = result.pendingConfirmation === true
      if (!pendingConfirmation) authState.hasTOTP = true
      // #1250: recovery codes are shared with passkeys and minted once, by
      // whichever factor activates first. A passkey already on this
      // account means confirmTOTP just turned the factor on with nothing
      // new to show -- the codes step exists nowhere to skip to, only the
      // one-line note that the ones already issued still cover this too.
      if (result.alreadyIssued) {
        step = 'on-done'
        return
      }
      recoveryCodes = result.recoveryCodes ?? []
      step = 'codes'
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      busy = false
    }
  }

  async function copyCodes() {
    await flash.run('codes', () => copyToClipboard(recoveryCodes.join('\n')))
  }

  async function finish() {
    // The codes have been shown once and acknowledged. A held factor
    // (#1202) goes live only when the server is told so: that call comes
    // first, and the session is read again so the menu shows the factor
    // on. If the hold is gone the person goes back to the status screen
    // with "start again", unless the session read again says the app is on
    // (#1547: an earlier confirm whose answer was lost); if the session is gone they are signed out; any
    // other failure stays on this screen with the button usable, so
    // pressing it again is the retry. Otherwise nothing is left to do but
    // the same field reset every other close path takes.
    if (pendingConfirmation) {
      error = null
      busy = true
      try {
        const gone = await confirmRecoveryCodes()
        if (gone) {
          if (gone !== STEP_EXPIRED) await authState.reread()
          startAgain(
            gone !== STEP_EXPIRED && authState.hasTOTP
              ? 'Your authenticator app is already set up, so there is no need to set it up again.'
              : startAgainText(gone),
          )
          void focusWhenReady(firstControl)
          return
        }
        // #1547: the factor is on whatever becomes of this read, so only a
        // dead session changes the way out.
        try {
          await authState.reread()
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) authState.handleUnauthorized()
          else authState.hasTOTP = true
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          authState.handleUnauthorized()
          return
        }
        error = couldNot('confirm', 'the codes', err instanceof ApiError ? err.message : NO_ANSWER)
        void focusWhenReady(() => saveButton)
        return
      } finally {
        busy = false
      }
    }
    close()
  }

  async function turnOff() {
    error = null
    busy = true
    try {
      const result = await disableTOTP(password)
      if (typeof result === 'string') {
        error = result
        return
      }
      // #1253: this was the account's last second factor -- the server
      // already ended every session on it, this browser's included.
      // signOutAfterFactorRemoved() is logout()'s own local half, not a
      // repeat of a server call that would only 401 against a session
      // already gone; the 'off-done' screen below never shows for this
      // case, since there is no session left to show it in.
      if (result.signedOut) {
        await authState.signOutAfterFactorRemoved()
        return
      }
      authState.hasTOTP = false
      password = ''
      step = 'off-done'
    } finally {
      busy = false
    }
  }

  // X4-F1: the ten codes exist in clear nowhere else, and a reload before
  // "I have saved these" loses them for good -- held the same way
  // LogEveryRule's own guard is, on while this screen is the one
  // showing them, off the instant it isn't. leaveGuard (#1363) is what
  // actually prompts on beforeunload now; this just says whether that
  // prompt should fire.
  $effect(() => {
    if (step !== 'codes') return
    leaveGuard.hold('authenticator-codes')
    return () => leaveGuard.release('authenticator-codes')
  })
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class="backdrop" onclick={onBackdropClick} role="presentation">
    <div class="modal" role="dialog" aria-modal="true" aria-label="Authenticator app" tabindex="-1" bind:this={modalEl} use:trapFocus>
      <div class="modal-header">
        <span class="title">Authenticator app</span>
        {#if step !== 'codes'}
          <button type="button" class="close" onclick={close} disabled={busy} aria-label="Close">✕</button>
        {/if}
      </div>

      <!-- #1202 U13: one live region for the status and codes screens,
           outside the step blocks so it is in the page before any message
           and survives the move from the codes screen back to status. -->
      <p class="error live" role="status" aria-live="polite">{step === 'status' || step === 'codes' ? (error ?? '') : ''}</p>

      {#if step === 'status'}
        <div class="body">
          {#if authState.hasTOTP}
            <p>An authenticator app is protecting sign-in on this account.</p>
            <p class="muted">
              Turning it off needs your password -- the same guard as changing it.
            </p>
          {:else}
            <p>
              Add a code from an authenticator app (Google Authenticator, 1Password, Bitwarden,
              or similar) as a second step at sign-in, alongside your password.
            </p>
          {/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={close} disabled={busy}>Close</button>
          {#if authState.hasTOTP}
            <button type="button" class="danger" onclick={() => ((step = 'turning-off'), (error = null))}>
              Turn off
            </button>
          {:else}
            <button type="button" class="confirm" onclick={beginEnrol}>
              Set up authenticator app
            </button>
          {/if}
        </div>
      {/if}

      {#if step === 'enrol-password'}
        <div class="body">
          <p>Confirm your password before setting up an authenticator app.</p>
          <label>
            Password
            <input type="password" bind:value={password} autocomplete="current-password" />
          </label>
          {#if error}<p class="error">{error}</p>{/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={() => ((step = 'status'), (password = ''), (error = null))} disabled={busy}>
            Cancel
          </button>
          <button type="button" class="confirm" disabled={busy || !password} onclick={startEnrol}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </div>
      {/if}

      {#if step === 'enrolling'}
        <div class="body">
          <p>Scan this with your authenticator app, or type the secret in by hand.</p>
          <div class="enrol-row">
            <div class="qrtile"><QrCode qr={qr} /></div>
            <!-- Shown as text unconditionally, not only when the QR fails --
                 #1249 is explicit that this sits beside the code always. -->
            <div class="secretcol">
              <span class="seclabel">Secret</span>
              <p class="secret" data-testid="totp-secret">{secret}</p>
            </div>
          </div>

          <label>
            Code from the app
            <input
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              placeholder="123456"
              bind:value={code}
            />
          </label>

          <p class="muted">
            When the setup is finished, this account is signed out everywhere else. You'll stay
            signed in here.
          </p>

          {#if error}<p class="error">{error}</p>{/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={close} disabled={busy}>Cancel</button>
          <button type="button" class="confirm" disabled={busy || !code} onclick={confirm}>
            {busy ? 'Confirming…' : 'Confirm'}
          </button>
        </div>
      {/if}

      {#if step === 'codes'}
        <div class="body">
          <p>
            Ten recovery codes -- each works once, in place of a code from the app, if you lose
            it. Save them somewhere safe now: this is the only time they are shown.
          </p>
          <div class="codes" data-testid="recovery-codes">
            {#each recoveryCodes as rc (rc)}
              <span class="rc">{rc}</span>
            {/each}
          </div>
          <div class="copyrow">
            <button type="button" class="copy" onclick={copyCodes}>{flash.label('codes', 'Copy all', { copied: 'Copied', failed: 'Copy failed' })}</button>
          </div>
          <!-- #1202: sessions end when the factor is confirmed, not before. -->
          {#if pendingConfirmation}
            <p class="muted">
              Nothing is switched on until you press the button below. Then this account is
              signed out everywhere else.
            </p>
          {:else}
            <p class="muted">
              Every other session this account was signed in on has been ended.
            </p>
          {/if}
          <!-- #1250: the two overlays' one cross-reference line -- codes
               are shared, so whichever second factor is added later
               reuses these rather than minting its own. -->
          <p class="muted">Your ten recovery codes cover your authenticator app and your passkeys alike.</p>
        </div>
        <div class="actions">
          <button type="button" class="confirm" bind:this={saveButton} onclick={finish} disabled={busy}>I have saved these</button>
        </div>
      {/if}

      {#if step === 'on-done'}
        <div class="body">
          <p>Authenticator app turned on.</p>
          <p class="muted">Your recovery codes were already issued, and still cover this too.</p>
        </div>
        <div class="actions">
          <button type="button" class="confirm" onclick={close}>Close</button>
        </div>
      {/if}

      {#if step === 'turning-off'}
        <div class="body">
          <div class="warning">
            <strong>This removes the second step at sign-in.</strong>
            {#if totpIsLastFactor}
              <p>This is the only second step this account has -- turning it off signs you out
                now, and you'll set up a second step again the next time you sign in.</p>
            {:else}
              <p>Your passkey will still be asked for at sign-in.</p>
            {/if}
          </div>
          <label>
            Password
            <input type="password" bind:value={password} autocomplete="current-password" />
          </label>
          {#if error}<p class="error">{error}</p>{/if}
        </div>
        <div class="actions">
          <button type="button" class="cancel" onclick={() => ((step = 'status'), (password = ''), (error = null))} disabled={busy}>
            Cancel
          </button>
          <button type="button" class="danger" disabled={busy || !password} onclick={turnOff}>
            {busy ? 'Turning off…' : 'Turn off authenticator app'}
          </button>
        </div>
      {/if}

      {#if step === 'off-done'}
        <div class="body">
          <p>Authenticator app turned off.</p>
          <!-- Only reachable when disableTOTP answered signedOut: false
               (turnOff() above sends signedOut: true straight to sign-in
               instead) -- so this account always still has a passkey
               here, and it is safe to say so. -->
          <p class="muted">Your passkey still protects sign-in.</p>
        </div>
        <div class="actions">
          <button type="button" class="confirm" onclick={close}>Close</button>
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
    max-width: 440px;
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

  .enrol-row {
    display: flex;
    align-items: center;
    gap: var(--space-14);
  }

  .enrol-row .qrtile {
    flex: none;
    width: 88px;
    height: 88px;
    border-radius: var(--radius-6);
    overflow: hidden; /* clip the QR's white square to the tile's rounded corners */
    background: var(--qr-paper);
    /* A light tile regardless of theme: the QR standard needs real
       contrast against the modules qrcode.js draws in black, which a
       dark theme's own background would not give it. */
  }

  .secretcol {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }

  .seclabel {
    font-size: var(--text-110);
    color: var(--fg-dim);
    text-transform: uppercase;
    letter-spacing: var(--tracking-05);
  }

  .secret {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--text-130);
    letter-spacing: var(--tracking-04);
    word-break: break-all;
    color: var(--fg);
    user-select: all;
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

  /* Two columns of five reads as one block of ten rather than a long
     single-file list the eye has to track down and back up while
     copying by hand. */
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
