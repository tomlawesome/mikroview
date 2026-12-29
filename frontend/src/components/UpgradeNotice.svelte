<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // After an upgrade, the one thing the operator still has to do by hand
  // (#1240, docs/upgrades.md): paste the setup block again on each
  // router, because the wizard's script changes between versions and the
  // router does not update itself. The block comes from Re-enrol… on the
  // router (#1846), so the button goes there: to the one router that is
  // behind, or to the routers when there are several.
  //
  // In the banner stack under ConfigProblemBanner, whose structure this
  // copies: the stack is where the deck already puts something that must
  // be acted on, it pushes the content down rather than covering a
  // scene, and it survives navigation between rolls. Not a toast (it
  // would be gone before it was read) and not a modal (nothing is
  // broken).
  //
  // Calm, not loud: --accent on the raised surface, never --reject.
  // Red means something is wrong; this is an instruction after a
  // successful upgrade, and red here would teach operators to ignore
  // red.
  //
  // Unlike the config-problem banner, there is no ✕ and no per-page-view
  // dismissal: `done` is the dismissal, it says what it claims, and it
  // is recorded server-side for the whole instance, so the line is there
  // on every reload and in every admin session until somebody presses
  // it.
  import { authState } from '../lib/auth.svelte'
  import { appState } from '../lib/state.svelte'
  import { upgradeState } from '../lib/upgrade.svelte'
  import { wizardState } from '../lib/wizard.svelte'

  // Admin sessions only, same gate as ConfigProblemBanner: the action is
  // the admin's, and a viewer can do nothing about it. An effect rather
  // than a bare call, because the role is not known yet on the first
  // paint after a reload.
  $effect(() => {
    if (authState.role === 'admin') upgradeState.ensureLoaded()
  })

  // #1846: the line re-reads itself when the set of router id and
  // standing pairs changes after the first look, so it does not outlive
  // the pastes it asks for. Not a timer and not a new endpoint: the
  // device list already refreshes. A re-read changes no router, so it
  // cannot cause another; only admins ever read.
  let seenStandings: string | null = null
  $effect(() => {
    if (authState.role !== 'admin') return
    const key = appState.devices
      .map((d) => `${d.id}:${d.setup?.standing ?? ''}`)
      .sort()
      .join('|')
    if (seenStandings !== null && key !== seenStandings) void upgradeState.reload()
    seenStandings = key
  })

  // The routers that still need the block: behind, or never reported.
  const notCurrent = $derived(
    appState.devices.filter((d) => d.setup?.standing === 'behind' || d.setup?.standing === 'never reported'),
  )
  // Exactly one such router, and the server counts the same one: go
  // straight to its Re-enrol…. Opening mints nothing, so a wrong press
  // costs nothing. Anything else: show the routers, where each card says
  // so and has its own Re-enrol….
  const only = $derived(
    notCurrent.length === 1 && upgradeState.upgrade?.routers.behind === 1 ? notCurrent[0] : null,
  )

  function go() {
    if (only) wizardState.openReEnrol(only.id)
    else appState.view = 'entities'
  }
</script>

{#if authState.role === 'admin' && upgradeState.show}
  <div class="banner" role="status">
    <span class="line">{upgradeState.line}</span>
    <div class="actions">
      <button
        type="button"
        class="link"
        aria-label={only ? `Re-enrol ${only.name} — get the setup block to paste again` : undefined}
        onclick={go}>{only ? 're-enrol…' : 'show routers'}</button
      >
      {#if upgradeState.offersDone}
        <button type="button" class="done" onclick={() => upgradeState.acknowledge()}>done</button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.55rem 0.9rem;
    /* The raised neutral ground with the accent ink, per the ratified
       placement note: colourway-aware, so this re-tints with the rest of
       the UI, and deliberately not the reject pair ConfigProblemBanner
       uses. */
    background: var(--bg-elevated);
    color: var(--accent);
    border-bottom: var(--stroke-1) solid var(--border);
    font-size: 0.8rem;
    line-height: 1.45;
  }

  .line {
    flex: 1;
    min-width: 0;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  .link {
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }

  .done {
    background: none;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-4);
    padding: 0.15rem 0.6rem;
    color: var(--fg);
    cursor: pointer;
    font: inherit;
  }

  .link:hover {
    color: var(--fg);
  }

  .done:hover {
    color: var(--fg);
    border-color: var(--hair-2);
  }
</style>
