<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Tells an admin that mikroview is running with a value different from
  // the one they configured.
  //
  // Deliberately dismissable only for the current page view, not
  // persisted: the condition is still true after a reload, and a
  // permanently dismissable warning is a permanently dismissed one. The
  // measured clickthrough on browser security warnings is around 70%,
  // so a banner people can make go away forever is a banner that does
  // nothing.
  import { authState } from '../lib/auth.svelte'
  import { HISTORY_HELD_WHILE_OFF_CODE } from '../lib/api.gen'
  import { configProblemsState } from '../lib/configProblems.svelte'
  import { goToSection } from '../lib/sectionLink'

  // #1188: GET /api/config/problems is admin-gated server-side, so every
  // non-admin session used to request it on load purely to be refused,
  // and both ends logged the 403. Asking is the admin session's to do.
  // The gate is here rather than in configProblems.svelte.ts, which says
  // in its own words that the filtering is not that file's job. An
  // effect, not a bare call, because the role is not known yet on the
  // first paint after a reload.
  $effect(() => {
    if (authState.role === 'admin') configProblemsState.ensureLoaded()
  })
</script>

{#if configProblemsState.hasProblems && !configProblemsState.dismissed}
  <div class="banner" role="status">
    <div class="content">
      {#if configProblemsState.ignored.length > 0}
        <strong>
          {configProblemsState.ignored.length === 1
            ? 'A setting in your configuration is being ignored'
            : `${configProblemsState.ignored.length} settings in your configuration are being ignored`}
        </strong>
        <ul>
          {#each configProblemsState.ignored as p (p.code + p.key)}
            <li>
              <code>{p.key}</code> — {p.message}
              {#if p.applied}
                <span class="applied">Using <code>{p.applied}</code> instead.</span>
              {/if}
              {#if p.remediation}
                <span class="fix">{p.remediation}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      <!-- Live findings (#1354): not a setting being ignored, so not
           under that heading. Each stays until what it reports stops
           being true -- the server works it out on every request. -->
      {#each configProblemsState.warnings as p (p.code + p.key)}
        <p class="warn">
          {p.message}
          {#if p.remediation}
            <span class="fix">{p.remediation}</span>
          {/if}
          {#if p.code === HISTORY_HELD_WHILE_OFF_CODE}
            <button type="button" class="go" onclick={() => goToSection('engineroom/disk')}>Go to the disk card</button>
          {/if}
        </p>
      {/each}
    </div>
    <button
      type="button"
      class="dismiss"
      onclick={() => (configProblemsState.dismissed = true)}
      aria-label="Hide until reload"
      title="Hide until reload -- the problem is still there"
    >
      ✕
    </button>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 0.6rem 0.9rem;
    /* --row-reject-bg / --reject, matching ConnectionBanner's severity
       styling. These are colourway-aware, so the banner re-tints with
       the rest of the UI; a hardcoded hex would not. */
    background: var(--row-reject-bg);
    color: var(--reject);
    border-bottom: var(--stroke-1) solid var(--border);
    font-size: 0.8rem;
    line-height: 1.45;
  }

  .content {
    flex: 1;
    min-width: 0;
  }

  ul {
    margin: 0.35rem 0 0;
    padding-left: 1.1rem;
  }

  li {
    margin-bottom: 0.2rem;
  }

  code {
    font-family: var(--font-mono, monospace);
    font-size: 0.95em;
  }

  .applied,
  .fix {
    color: var(--fg-muted);
    margin-left: 0.35rem;
  }

  .warn {
    margin: 0;
  }

  .warn + .warn,
  ul + .warn {
    margin-top: 0.35rem;
  }

  .go {
    background: none;
    border: none;
    padding: 0;
    margin-left: 0.35rem;
    font: inherit;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  .dismiss {
    background: none;
    border: none;
    color: var(--fg-muted);
    cursor: pointer;
    font-size: 0.9rem;
    padding: 0.1rem 0.25rem;
    flex-shrink: 0;
  }

  .dismiss:hover {
    color: var(--fg);
  }
</style>
