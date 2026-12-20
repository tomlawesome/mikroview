<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // #1218: "N new settings are available". #1587 (round 9, direction AR,
  // "the list, then the block"): the new settings are a list the operator
  // ticks -- the key, one plain line, what MikroView does while it is left
  // out, and a link to its entry in docs/configuration.md -- and ONE paste
  // block is built from the ticked ones, in the file's order, under the
  // list. Nothing ticked: no block and no Copy (absent, never disabled).
  // Self-contained and admin-gated by whoever mounts it, matching
  // AuditLog.svelte's pattern: it fetches its own data on mount rather
  // than taking it as a prop.
  import { onMount } from 'svelte'
  import { configUpgradeState } from '../lib/configUpgrade.svelte'
  import {
    CONFIG_REFERENCE_URL,
    FILES_GROUP,
    UPGRADE_GROUPS,
    blockLines,
    buildBlock,
    type ConfigUpgradeSetting,
  } from '../lib/configUpgrade'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import FailureLine from './FailureLine.svelte'
  import { plainWords } from '../lib/plainWords'

  onMount(() => {
    configUpgradeState.refresh()
  })

  // Two Copy controls carry the same block: the tally's (in view at the
  // head while a long list is open) and the block's own.
  const flash = new CopyFlash()

  // Plain per-visit close, not a remembered dismissal (owner ruling,
  // #1218 follow-up: "Just have a close button. It's simple.") -- local
  // state rather than configUpgradeState's, so it resets whenever this
  // component remounts, which is every time Settings is scrolled back
  // to (Deck.svelte unmounts an off-screen card's scene, deckMount.ts).
  let closed = $state(false)

  // Ticks and the fold are per visit too: the files group starts folded
  // on every visit and nothing here is remembered (round 9 rulings).
  let ticked = $state<Set<string>>(new Set())
  let filesOpen = $state(false)

  const settings = $derived(configUpgradeState.settings)
  const total = $derived(settings.length)
  // Five settings or fewer: no groups, so nothing folds and no tick-all.
  const flat = $derived(total <= 5)
  const picked = $derived(settings.filter((s) => ticked.has(s.key)))
  const block = $derived(buildBlock(settings, ticked))
  const lineCount = $derived(block === '' ? 0 : block.split('\n').length)

  interface Group {
    name: string
    rows: ConfigUpgradeSetting[]
  }

  const groups = $derived.by((): Group[] => {
    if (flat) return [{ name: '', rows: settings }]
    const known: readonly string[] = UPGRADE_GROUPS
    const names = [...UPGRADE_GROUPS, ...new Set(settings.map((s) => s.group).filter((g) => !known.includes(g)))]
    return names
      .map((name) => ({ name, rows: settings.filter((s) => s.group === name) }))
      .filter((g) => g.rows.length > 0)
  })

  // The files group folds only where folding saves something: at least
  // three rows in it and at least one row elsewhere.
  const filesRows = $derived(flat ? 0 : settings.filter((s) => s.group === FILES_GROUP).length)
  const foldable = $derived(filesRows >= 3 && total - filesRows >= 1)
  // A ticked row is never out of sight: while one is ticked the group is
  // open and offers no hide.
  const filesHeld = $derived(picked.some((s) => s.group === FILES_GROUP))

  function shut(g: Group): boolean {
    return g.name === FILES_GROUP && foldable && !filesHeld && !filesOpen
  }

  function toggle(key: string, on: boolean) {
    const next = new Set(ticked)
    if (on) next.add(key)
    else next.delete(key)
    ticked = next
  }

  function tickAll() {
    ticked = new Set(settings.map((s) => s.key))
  }

  // Leaves the fold as the operator last set it: if they never opened
  // it, the files group folds again.
  function clear() {
    ticked = new Set()
  }

  function copy(which: string) {
    return flash.run(which, () => copyToClipboard(block))
  }
</script>

<div class="config-upgrade">
  {#if closed}
    <!-- nothing: closed for this visit only -->
  {:else if configUpgradeState.error}
    <FailureLine verb="check for" thing="new settings" said={plainWords(configUpgradeState.error)} />
  {:else if configUpgradeState.loaded && total === 0}
    <p class="empty">Nothing new — every setting this version understands is already set.</p>
  {:else if configUpgradeState.loaded}
    <div class="head">
      <p class="intro">
        <b>{total} setting{total === 1 ? '' : 's'}</b> this version understands {total === 1 ? "isn't" : "aren't"}
        set in your config.yaml yet. Tick the ones you want and copy one block to paste into
        <code>config.yaml</code>, at the top level. Each arrives commented out, so pasting changes nothing until
        you take the <code>#</code> off a line; then restart MikroView.
      </p>
      <button type="button" class="close" onclick={() => (closed = true)} aria-label="close">×</button>
    </div>

    <div class="tally">
      {#if picked.length === 0}
        <span>none ticked</span>
        {#if !flat}
          <span class="dot">·</span>
          <button type="button" class="olink" onclick={tickAll}>tick all {total}</button>
        {/if}
      {:else}
        <span><b>{picked.length} of {total}</b> ticked <span class="dot">·</span> {lineCount} lines</span>
        <button type="button" class="pill" onclick={() => copy('tally')}>
          <i aria-hidden="true">⧉</i>{flash.label('tally', 'copy block')}
        </button>
        <button type="button" class="olink quiet" onclick={clear}>clear</button>
      {/if}
    </div>

    <div class="colhead" aria-hidden="true">
      <span></span><span class="lab">setting</span><span class="lab">what it does</span><span class="lab"
        >default</span
      ><span></span>
    </div>

    <div class="list">
      {#each groups as g (g.name)}
        <div class="grp">
          {#if !flat}
            <div class="grphead">
              <span class="lab">{g.name} <span class="n">· {g.rows.length}</span></span>
              {#if g.name === FILES_GROUP}
                <span class="cap">each only moves one file out of /var/lib/mikroview</span>
                {#if foldable && !filesHeld}
                  <button
                    type="button"
                    class="olink"
                    aria-expanded={filesOpen}
                    aria-label="{filesOpen ? 'hide' : 'show'} {g.name}"
                    onclick={() => (filesOpen = !filesOpen)}>{filesOpen ? 'hide' : 'show'}</button
                  >
                {/if}
              {/if}
            </div>
          {/if}
          {#if !shut(g)}
            {#each g.rows as s (s.key)}
              {@const on = ticked.has(s.key)}
              <label class="srow" class:on>
                <input
                  class="cbx"
                  type="checkbox"
                  checked={on}
                  aria-label="include {s.key}"
                  onchange={(e) => toggle(s.key, e.currentTarget.checked)}
                />
                <span class="nm">{s.name || s.key}</span>
                <span class="ds">{s.description}</span>
                <span class="un"><span class="pre">default: </span>{s.default}</span>
                {#if s.reference}
                  <a
                    class="olink quiet rf"
                    href="{CONFIG_REFERENCE_URL}#{s.reference}"
                    target="_blank"
                    rel="noopener noreferrer">reference</a
                  >
                {/if}
              </label>
            {/each}
          {/if}
        </div>
      {/each}
    </div>

    {#if picked.length > 0}
      <div class="under">
        <div class="blockhead"><span class="lab">your block</span><span class="lab">· in the file's own order</span></div>
        <div class="paste">
          <!-- One line: whitespace inside <pre> is part of the block. -->
          <pre class="script" tabindex="0" aria-label="the block to paste into config.yaml">{#each picked as s, i (s.key)}{#if i > 0}{'\n\n'}{/if}<span class="set">{#each blockLines(s) as l, j}{#if j > 0}{'\n'}{/if}<span class={l.kind}>{l.text}</span>{/each}</span>{/each}</pre>
          <button type="button" class="copy" onclick={() => copy('block')}>{flash.label('block', 'copy')}</button>
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .config-upgrade {
    display: flex;
    flex-direction: column;
    padding-top: var(--space-2);
  }

  .head {
    display: flex;
    align-items: flex-start;
    gap: var(--space-12);
  }

  .intro {
    margin: 0;
    max-width: 92ch;
    font-size: var(--text-130);
    color: var(--fg-muted);
    line-height: 1.5;
  }

  .intro b {
    color: var(--fg);
    font-weight: 600;
  }

  .intro code {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
  }

  .close {
    flex-shrink: 0;
    margin-left: auto;
    border-radius: var(--radius-5);
    padding: var(--space-2) var(--space-8);
    line-height: 1;
    font-size: var(--text-160);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    cursor: pointer;
  }

  .close:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .empty {
    margin: 0;
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-10) 0;
  }

  /* Round 8's label, text action and pill, carried forward. */
  .lab {
    font-family: var(--font-mono);
    font-size: var(--text-90);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .olink {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    font-family: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .olink:hover {
    text-decoration-color: currentColor;
  }

  .olink.quiet {
    color: var(--fg-dim);
  }

  .olink.quiet:hover {
    color: var(--accent);
  }

  .pill {
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg);
    background: transparent;
    border: var(--stroke-1) solid color-mix(in srgb, var(--accent) 55%, transparent);
    border-radius: var(--radius-pill);
    padding: var(--space-2) var(--space-11) var(--space-2) var(--space-9);
    cursor: pointer;
    line-height: 16px;
  }

  .pill i {
    font-style: normal;
    color: var(--accent);
    margin-right: var(--space-6);
    font-weight: 700;
  }

  .pill:hover {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }

  /* The tally: count, Copy and clear, or "none ticked" and tick all. */
  .tally {
    display: flex;
    align-items: center;
    gap: var(--space-12);
    flex-wrap: wrap;
    min-height: 24px;
    margin: var(--space-12) 0 var(--space-10);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .tally b {
    color: var(--fg);
    font-weight: 600;
  }

  .dot {
    color: var(--fg-dim);
  }

  /* One line a setting, in labelled columns across the panel. */
  .srow,
  .colhead {
    display: grid;
    grid-template-columns: 14px 176px minmax(0, 1fr) 190px 62px;
    grid-template-areas: 'cb nm ds un rf';
    column-gap: var(--space-14);
    align-items: baseline;
  }

  .colhead {
    padding: 0 var(--space-10) var(--space-8) var(--space-13);
    margin-bottom: var(--space-10);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .grp + .grp {
    margin-top: var(--space-16);
  }

  .grphead {
    display: flex;
    align-items: baseline;
    gap: var(--space-10);
    padding: 0 var(--space-10) var(--space-5) var(--space-13);
  }

  .grphead .n {
    color: var(--fg-muted);
  }

  .grphead .cap,
  .grphead .olink {
    font-size: var(--text-115);
  }

  .grphead .cap {
    color: var(--fg-dim);
  }

  /* Round 8's bench line: the accent stripe and the wash arrive with the
     tick -- accent is the admin's own ink, and a ticked row is the
     admin's choice. The whole row is the tick target. */
  .srow {
    padding: var(--space-6) var(--space-10) var(--space-6) var(--space-13);
    font-size: var(--text-125);
    cursor: pointer;
    border-radius: 0 var(--radius-4) var(--radius-4) 0;
  }

  .srow:hover {
    background: color-mix(in srgb, var(--bg-hover) 55%, transparent);
  }

  .srow.on {
    background: var(--bg-hover);
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .srow > * {
    min-width: 0;
  }

  .cbx {
    grid-area: cb;
    align-self: center;
    appearance: none;
    -webkit-appearance: none;
    width: 14px;
    height: 14px;
    margin: 0;
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-3);
    background: transparent;
    cursor: pointer;
    display: grid;
    place-content: center;
  }

  .cbx:checked {
    background: var(--accent);
    border-color: var(--accent);
  }

  .cbx:checked::after {
    content: '';
    width: 8px;
    height: 4px;
    margin-top: -2px;
    border-left: var(--stroke-2) solid var(--bg);
    border-bottom: var(--stroke-2) solid var(--bg);
    transform: rotate(-45deg);
  }

  .cbx:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }

  .nm {
    grid-area: nm;
    font-family: var(--font-mono);
    font-size: var(--text-120);
    font-weight: 700;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ds {
    grid-area: ds;
    color: var(--fg-muted);
    line-height: 1.45;
  }

  .srow.on .ds {
    color: var(--fg);
  }

  .un {
    grid-area: un;
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-muted);
  }

  .un .pre {
    display: none;
    color: var(--fg-dim);
  }

  .rf {
    grid-area: rf;
    font-size: var(--text-110);
    white-space: nowrap;
    justify-self: end;
  }

  /* The block: the wizard's paste idiom, on --bg so it has a ground
     inside the card. */
  .under {
    margin-top: var(--space-18);
    padding-top: var(--space-14);
    border-top: var(--stroke-1) solid var(--border);
  }

  .blockhead {
    display: flex;
    align-items: baseline;
    gap: var(--space-10);
    margin-bottom: var(--space-7);
  }

  .paste {
    display: flex;
    align-items: stretch;
  }

  pre.script {
    flex: 1;
    min-width: 0;
    margin: 0;
    padding: var(--space-12);
    background: var(--bg);
    border: var(--stroke-1) solid var(--border);
    border-right: none;
    border-radius: var(--radius-6) 0 0 var(--radius-6);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--fg);
    max-height: calc(26 * 1.5em + 24px);
    overflow-y: auto;
  }

  pre.script .c {
    color: var(--fg-muted);
  }

  pre.script .y {
    color: var(--fg);
  }

  /* Freshly ticked lines wash in; a setting already in the block keeps
     its element, so only the new one animates. */
  pre.script .set {
    animation: land 0.9s var(--ease-out);
  }

  @keyframes land {
    from {
      background: color-mix(in srgb, var(--accent) 22%, transparent);
    }
    to {
      background: transparent;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    pre.script .set {
      animation: none;
    }
  }

  button.copy {
    border-radius: 0 var(--radius-5) var(--radius-5) 0;
    padding: var(--space-7) var(--space-13);
    font-size: var(--text-130);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    cursor: pointer;
    align-self: stretch;
    font-family: var(--font-sans);
  }

  button.copy:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  /* Phone: each row is three short lines -- the key and its link, what
     it does, the default -- and the column labels go. */
  @media (max-width: 700px) {
    .colhead {
      display: none;
    }

    .srow {
      grid-template-columns: 14px minmax(0, 1fr) auto;
      grid-template-areas: 'cb nm rf' '. ds ds' '. un un';
      row-gap: var(--space-2);
      column-gap: var(--space-10);
      padding: var(--space-8) var(--space-6) var(--space-8) var(--space-9);
    }

    .un .pre {
      display: inline;
    }

    .grphead {
      padding-left: var(--space-9);
      flex-wrap: wrap;
    }

    .intro {
      font-size: var(--text-125);
    }

    .tally {
      margin: var(--space-10) 0 var(--space-8);
    }

    .under {
      margin-top: var(--space-14);
    }

    pre.script {
      font-size: var(--text-110);
      padding: var(--space-10);
    }
  }
</style>
