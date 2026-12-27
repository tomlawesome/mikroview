<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // The one-time code an admin has just minted for somebody else
  // (#1251), shown once and never again.
  //
  // mikroview sends no mail, so this dialog is the whole delivery
  // mechanism: what is on screen here is what the admin reads out, and
  // closing it is the end of the code's existence in clear. Nothing
  // stores it -- not this component, not usersState, not the server,
  // which kept only its hash. A second reset mints another and kills
  // this one, which is the recovery path for closing the dialog too
  // early.
  //
  // Structure and styling deliberately mirror ChangePasswordOverlay and
  // SSOLinkOverlay: the account actions look like siblings.
  import { copyToClipboard } from '../lib/clipboard'
  import { trapFocus } from '../lib/focusTrap'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import type { PasswordResetCode } from '../lib/types'

  let { reset, onclose }: { reset: PasswordResetCode; onclose: () => void } = $props()

  let copied = $state(false)

  // #1547: no automatic reload for as long as the code is on screen,
  // which is as long as this dialog is mounted.
  $effect(() => {
    leaveGuard.holdReload('reset-code')
    return () => leaveGuard.releaseReload('reset-code')
  })

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') onclose()
  }

  function onBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) onclose()
  }

  async function copy() {
    copied = await copyToClipboard(reset.code)
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="backdrop" onclick={onBackdropClick} role="presentation">
  <div
    class="modal"
    role="dialog"
    aria-modal="true"
    aria-label="One-time password reset code"
    tabindex="-1"
    use:trapFocus
  >
    <div class="modal-header">
      <span class="title">One-time code for {reset.username}</span>
      <button type="button" class="close" onclick={onclose} aria-label="Close">✕</button>
    </div>

    <div class="body">
      <p class="code" data-testid="reset-code">{reset.code}</p>
      <div class="copyrow">
        <button type="button" class="copy" onclick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
      </div>

      <p>
        Give this to them in person or over a call you trust; it stops working in 24
        hours or on first use.
      </p>
      <p class="muted">
        This is the only time it is shown. {reset.username}'s old password has already
        stopped working and they have been signed out everywhere. If you lose the code,
        reset again — that issues a new one and kills this one.
      </p>
    </div>

    <div class="actions">
      <button type="button" class="confirm" onclick={onclose}>Done</button>
    </div>
  </div>
</div>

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

  /* Monospaced and spaced out: this is dictated aloud as often as it is
     copied, and the grouping is what makes that possible. */
  .code {
    font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 20px;
    letter-spacing: var(--tracking-12);
    text-align: center;
    user-select: all;
    padding: var(--space-12) var(--space-8);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    background: var(--bg-elevated);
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

  .muted {
    color: var(--fg-muted);
    font-size: var(--text-120);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-8);
    padding: var(--space-12) var(--space-16);
    border-top: var(--stroke-1) solid var(--border);
    background: var(--bg-elevated);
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
</style>
