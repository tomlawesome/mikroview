<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Opening the router-backup drop box (#1361): the one dialog both
  // doors share -- Settings → router backups' "drop box: closed · open…"
  // row (RouterBackups.svelte) and the wizard's Back up nightly choice
  // (wizard/StepRouter.svelte). The ratified design names one dialog
  // and one endpoint for both, so the copy and the call live here once.
  //
  // A password re-check (owner's ruling 3a -- closing needs none, and
  // is not this component's business), the trust caveat every SFTP
  // push already carries, and the HTTPS-only alternative that needs no
  // open port at all (docs/routeros-setup.md, 7c-ii). The server's own
  // words come back on a refusal (wrong password, port already in use)
  // and the dialog stays open; on success the new state goes up to the
  // host, read from the server's answer, never from what was asked for.
  //
  // `look` is which host's form grammar to wear: Settings' dashed
  // underline inputs and link-buttons, or the wizard's boxed inputs and
  // outlined buttons (wizard.css). Same markup, same words, same acts.

  import { setRouterBackupSwitch } from '../lib/api'
  import { couldNot } from '../lib/plainWords'
  import FailureLine from './FailureLine.svelte'
  import type { RouterBackupSwitchState } from '../lib/types'

  let {
    look = 'settings',
    onopened,
    oncancel,
  }: {
    look?: 'settings' | 'wizard'
    onopened: (state: RouterBackupSwitchState) => void
    oncancel: () => void
  } = $props()

  let password = $state('')
  let submitting = $state(false)
  let error = $state<string | null>(null)

  async function submit() {
    if (!password || submitting) return
    submitting = true
    error = null
    const result = await setRouterBackupSwitch(true, password)
    submitting = false
    if (typeof result === 'string') {
      error = couldNot('open', 'the drop box', result)
      return
    }
    password = ''
    onopened(result)
  }

  function cancel() {
    password = ''
    error = null
    oncancel()
  }
</script>

<!-- Escape is cancel (#1539 C2), wherever focus is. -->
<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && !submitting) cancel()
  }}
/>

<div class="dbox {look}">
  <p class="caveat">
    RouterOS never checks who it is sending to — anyone on the path between your router and MikroView could read the
    backup and the ingest token. Only open this on a network you trust, or use the HTTPS-only alternative:
    choose HTTPS under deliver by in Settings → router backups, which needs no open port at all.
  </p>
  <label class="lab">
    your password
    <input
      type="password"
      autocomplete="current-password"
      disabled={submitting}
      bind:value={password}
      onkeydown={(e) => {
        if (e.key === 'Enter') submit()
      }}
    />
  </label>
  {#if error}<div class="err"><FailureLine text={error} /></div>{/if}
  <span class="acts">
    <button type="button" class="act" disabled={submitting} onclick={cancel}>cancel</button>
    <button type="button" class="act go" disabled={submitting || !password} onclick={submit}>
      {submitting ? 'opening…' : 'open'}
    </button>
  </span>
</div>

<style>
  .dbox {
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
  }

  .caveat {
    margin: 0;
  }

  .lab {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .err {
    margin: 0;
  }

  .acts {
    display: flex;
    gap: var(--space-8);
  }

  /* Settings' grammar (RouterBackups.svelte's .pform): full width under
     both columns of the group, dashed-underline mono input, link-style
     acts on the right, the caveat as the group's italic hint. */
  .settings {
    grid-column: 1 / -1;
    padding: var(--space-10) 0 var(--space-2);
    margin-top: var(--space-4);
    border-top: var(--stroke-1) solid var(--border);
  }

  .settings .caveat {
    max-width: 480px;
    font-size: var(--text-115);
    font-style: italic;
    color: var(--fg-dim);
  }

  .settings .lab {
    font-size: var(--text-110);
    color: var(--fg-dim);
    max-width: 360px;
  }

  .settings input {
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    padding: var(--space-3) 0;
    outline: none;
  }

  .settings input:focus {
    border-bottom-color: var(--accent);
  }

  .settings .err {
    font-size: var(--text-115);
  }

  .settings .acts {
    justify-content: flex-end;
  }

  .settings .act {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .settings .act:hover {
    text-decoration-color: currentColor;
  }

  .settings .act:disabled {
    cursor: default;
    opacity: 0.6;
  }

  /* The wizard's grammar (wizard.css): the dialog sits in the step's own
     "The drop box" row (#1584), so the caveat is muted running text with
     no bar of its own, the boxed input the form's other fields wear
     (wizard.css styles the input and the buttons themselves, by tag) and
     the acts beside it. */
  .wizard {
    align-self: stretch;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-10) var(--space-8);
  }

  /* The caveat and a refusal take a line each; the field and its two acts
     share the one beneath, as the design's row has them (#1584). */
  .wizard .caveat,
  .wizard .err {
    flex: 0 0 100%;
  }

  .wizard .err {
    order: 3;
  }

  .wizard .acts {
    order: 2;
  }

  .wizard .caveat {
    color: var(--fg-muted);
    font-size: var(--text-125);
    line-height: 1.55;
  }

  .wizard .lab {
    font-size: var(--text-120);
    color: var(--fg-dim);
  }

  .wizard input {
    width: 320px;
  }

  .wizard .err {
    font-size: var(--text-125);
  }

  .wizard .act.go:not(:disabled) {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--bg);
    font-weight: 600;
  }
</style>
