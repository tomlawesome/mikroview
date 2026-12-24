<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #1686 (Glass step 11): Settings' Theme group and, while a theme with its own
  // settings is applied, their card beside it. Ported from the Settings scene of
  // docs/design/concepts/round-76/glass.html. Only themes the registry marks
  // ready are offered; choosing one applies and saves it (setTheme).
  // #1764: the card is the applied theme's ThemeParts.settings, as it is: its
  // heading and controls are the theme's, no words of the app's.
  import { pickableThemes } from '../themes/index'
  import '../themes/swatches.css'
  import { setTheme, themeState } from '../lib/theme.svelte'
  import { themeLoader } from '../themes/loader.svelte'

  // #1727 item 5: Settings may set the theme's card in a pane of its own
  // beside the Theme section, so it can ask for either half alone.
  // Neither given: both, as before.
  let { choice = true, card = true }: { choice?: boolean; card?: boolean } = $props()

  const themes = pickableThemes()
  // #1764: the applied theme's parts are loaded by definition (the loader's stage then switch)
  const Settings = $derived(themeLoader.parts?.settings)
  let group: HTMLElement | undefined = $state()
  // #1704: the radio follows the choice at once; "in use" and the theme's card
  // follow the applied theme, which changes when the chosen chunk lands.
  const anyOn = $derived(themes.some((t) => t.id === themeState.chosen))

  function arrows(e: KeyboardEvent): void {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const all = [...group!.querySelectorAll<HTMLElement>('[role="radio"]')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    const next = all[(at + step + all.length) % all.length]
    next.focus()
    next.click()
  }
</script>

{#snippet themeCard()}
  {#if Settings}
    <div class="gcard">
      <Settings />
    </div>
  {/if}
{/snippet}

{#if choice}
<div class="tset">
  <p class="tsub">follows you to every browser you sign in from</p>
  <!-- svelte-ignore a11y_interactive_supports_focus (the radios are the tab stop; the arrow keys are heard as they bubble) -->
  <div class="themes" role="radiogroup" aria-label="Theme" bind:this={group} onkeydown={arrows}>
    {#each themes as t, i (t.id)}
      {@const on = themeState.chosen === t.id}
      {@const busy = on && themeLoader.loading && themeState.id !== t.id}
      <button
        type="button"
        class="theme"
        role="radio"
        aria-checked={on}
        aria-busy={busy ? 'true' : undefined}
        tabindex={on || (!anyOn && i === 0) ? 0 : -1}
        onclick={() => setTheme(t.id)}
      >
        <i class="sw" class:sw-atlas={t.id === 'atlas'}></i>
        <b>{t.name}</b>
        <span>{busy ? 'loading…' : themeState.id === t.id ? 'in use' : t.id === 'atlas' ? 'the default' : ''}</span>
      </button>
    {/each}
  </div>
  {#if card}{@render themeCard()}{/if}
</div>
{:else if card}
  {@render themeCard()}
{/if}

<style>
  .tset {
    display: grid;
    gap: var(--space-14);
  }
  .tsub {
    margin: 0;
    font-size: var(--text-115);
    color: var(--fg-muted);
  }
  .themes {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-12);
    max-width: 400px;
  }
  .theme {
    display: grid;
    gap: var(--space-2);
    justify-items: start;
    padding: var(--space-6) var(--space-6) var(--space-8);
    border: 0;
    border-radius: 14px;
    background: none;
    color: inherit;
    box-shadow: inset 0 0 0 1px var(--border);
    text-align: left;
    cursor: pointer;
  }
  .theme[aria-checked='true'] {
    box-shadow: inset 0 0 0 1.5px var(--accent);
    background: var(--bg-hover);
  }
  .theme:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }
  .sw {
    display: block;
    width: 100%;
    height: 62px;
    margin-bottom: var(--space-5);
    border-radius: 9px;
    background: var(--bg-hover);
    box-shadow: inset 0 0 0 1px var(--hair-2);
  }
  .theme b {
    padding-left: var(--space-3);
    font: 600 var(--text-130) inherit;
  }
  .theme span {
    padding-left: var(--space-3);
    font-size: var(--text-115);
    color: var(--fg-muted);
  }
  .theme[aria-checked='true'] span {
    color: var(--fg);
  }
  .gcard {
    padding-top: var(--space-4);
  }
</style>
