<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Connect the signed-in account to SSO (issue #133 Part 4).
  //
  // This exists because the operation is irreversible from inside
  // mikroview and destroys a credential. The warning comes before the
  // confirm, not after it, and the confirm button says what happens
  // rather than "OK" -- the same reasoning SECURITY.md applies to the
  // "skip auth" choice, which is likewise a permanent decision rather
  // than a default someone falls into.
  //
  // #1252, owner's ruling: none of that applies to the admin, whose
  // password survives linking (auth.Store.LinkOIDCIdentity). mikroview
  // holds exactly one admin and never authenticates to the provider on
  // its own behalf, so that account is the only thing standing between
  // a provider outage and nobody getting in at all -- SSO is added to
  // it rather than swapped for it. So the admin reads a different
  // dialog: what is gained, not what is destroyed. Warning somebody
  // about a deletion that will not happen is how real warnings stop
  // being read.
  import { onDestroy, tick } from 'svelte'
  import { trapFocus } from '../lib/focusTrap'
  import { authState } from '../lib/auth.svelte'
  import { startSSOLink } from '../lib/api'

  let error = $state<string | null>(null)
  let submitting = $state(false)

  // #1202 U10: gauntlet re-checks the caller's own password before the
  // link starts. Typed here, spent on the one call: emptied the moment
  // it is sent, so it is never held longer than the prompt, and never
  // put in a URL.
  let password = $state('')
  let passwordInput = $state<HTMLInputElement | null>(null)

  // The admin is the deployment's way in when the provider is down, and
  // the only account that keeps its password through a link -- and, since
  // #1253, its second factor with it. Every other role loses both, in the
  // same store write (auth.Store.LinkOIDCIdentity).
  //
  // Derived from the role this session already carries rather than asked
  // of the server, because this warning is shown *before* the link
  // starts: handleOIDCLinkStart's response arrives only once the person
  // has already confirmed, which is too late to tell them what they are
  // agreeing to.
  const keepsPassword = $derived(authState.isAdmin)

  // Which request the dialog is waiting for. Closing moves it on, so an
  // answer that comes after that sends nobody anywhere and touches nothing in
  // the dialog opened next. So does being removed, as signing out does. Not
  // reactive: only confirm() reads it.
  let attempt = 0
  onDestroy(() => attempt++)

  function close() {
    attempt++
    authState.showSSOLink = false
    error = null
    submitting = false
    password = ''
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') close()
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) close()
  }

  async function confirm() {
    const typed = password
    if (!typed) {
      passwordInput?.focus()
      return
    }
    password = ''
    error = null
    submitting = true
    const mine = ++attempt
    // startSSOLink answers a refusal as a string, and since api.ts's
    // send() a dropped connection too; a body that is not JSON can
    // still throw outright. Left to propagate, it escapes confirm() with
    // submitting still true: the button stays on "Redirecting…", no
    // error is shown, and there is no way to try again without
    // reloading. AuthSetup.svelte guards its own call to this function
    // for the same reason (#1218 audit finding 7); this caller was
    // missed.
    let result: { url: string } | string
    try {
      result = await startSSOLink(typed)
    } catch (err) {
      result = err instanceof Error ? err.message : String(err)
    }
    if (mine !== attempt) return
    if (typeof result === 'string') {
      error = result
      submitting = false
      // The field was emptied above; put the person back in it to try
      // again, once the button and field are enabled again.
      await tick()
      passwordInput?.focus()
      return
    }
    // Full navigation, not fetch: the provider needs to see the browser
    // so it can show its own sign-in page and set its own cookies.
    // submitting stays true -- the page is on its way out.
    location.href = result.url
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if authState.showSSOLink}
  <div class="backdrop" onclick={onBackdropClick} role="presentation">
    <div class="modal" role="dialog" aria-modal="true" aria-label="Connect SSO" tabindex="-1" use:trapFocus>
      <div class="modal-header">
        <span class="title">Connect SSO to your account</span>
        <button type="button" class="close" onclick={close} aria-label="Close">✕</button>
      </div>

      <div class="body">
        <p>
          You'll be sent to your identity provider to sign in. When you come back,
          this account and that identity are connected for good.
        </p>

        {#if keepsPassword}
          <div class="kept">
            <strong>Your MikroView password and second step stay.</strong>
            <p>
              You're the MikroView admin, so SSO becomes an extra way in rather than
              a replacement: your password and your authenticator app or passkey are
              what still let you in on the day your identity provider can't be
              reached. Everyone else loses both when they connect.
            </p>
          </div>
        {:else}
          <div class="warning">
            <strong>Your MikroView password and second step will be deleted.</strong>
            <p>
              All of it goes: the password, the authenticator app or passkeys you
              use for the second step, and your ten recovery codes. This can't be
              undone from MikroView. After connecting, signing in goes through your
              identity provider only — and if you ever lose access to it, MikroView
              can't recover this account for you.
            </p>
          </div>
        {/if}

        <p class="muted">
          You'll stay signed in here. Anywhere else you're signed in will be
          signed out.
        </p>

        <label class="passlabel" for="sso-link-password">Your password</label>
        <input
          id="sso-link-password"
          type="password"
          class="passfield"
          autocomplete="current-password"
          bind:this={passwordInput}
          bind:value={password}
          disabled={submitting}
          onkeydown={(e) => {
            if (e.key === 'Enter') confirm()
          }}
        />
        <!-- Present before any error so a screen reader announces the
             message when it arrives. -->
        <p class="error" role="status" aria-live="polite">{error ?? ''}</p>
      </div>

      <div class="actions">
        <button type="button" class="cancel" onclick={close}>Cancel</button>
        <!-- The label names the consequence rather than saying "OK", so
             it cannot be clicked through unread -- and the consequence
             is not the same for the admin, so neither is the label. -->
        <button type="button" class:danger={!keepsPassword} class:go={keepsPassword} onclick={confirm} disabled={submitting}>
          {#if submitting}
            Redirecting…
          {:else if keepsPassword}
            Connect SSO and keep my password
          {:else}
            Delete my password and second step, and connect SSO
          {/if}
        </button>
      </div>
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

  .kept {
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    padding: var(--space-10) var(--space-12);
    background: var(--bg-elevated);
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .kept strong {
    color: var(--fg);
  }

  .kept p {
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

  .error:empty {
    display: none;
  }

  .passlabel {
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .passfield {
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    color: var(--fg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-10);
    font-size: var(--text-130);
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

  .danger {
    background: var(--reject);
    border: var(--stroke-1) solid var(--reject);
    color: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
    font-weight: 600;
  }

  .go {
    background: var(--accent);
    border: var(--stroke-1) solid var(--accent);
    color: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
    font-weight: 600;
  }

  .danger:disabled,
  .go:disabled,
  .cancel:disabled {
    opacity: 0.6;
  }
</style>
