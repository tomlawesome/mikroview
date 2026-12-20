<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The account menu (#633, slimmed by #647 round 23): the scene bar's
  // account chip carries Run setup…, sign out, and About & licence
  // (AGPL 5(d)/13 -- the licence must stay reachable
  // from the running app). Settings, Entities and Audit log left the
  // menu once each had somewhere better to live -- Settings and
  // Entities joined the deck as cards of their own, and Audit log has
  // lived on the docket's own tab since rounds 17-19 -- so the menu's
  // only remaining page-shaped actions are the two that open something
  // over the deck rather than going anywhere: Run setup…, and Take the
  // tour (#1386, owner: the tour is "always available from" this menu).
  // The tour row is every role's -- the tour walks whatever deck the
  // signed-in tier can see -- and carries no ellipsis: it starts at
  // once, nothing is asked first.
  import { appState, type View } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { wizardState } from '../lib/wizard.svelte'
  import { tourState } from '../lib/tour.svelte'
  import { versionState } from '../lib/version.svelte'
  import AboutOverlay from './AboutOverlay.svelte'
  import AuthenticatorOverlay from './AuthenticatorOverlay.svelte'
  import PasskeysOverlay from './PasskeysOverlay.svelte'
  import RecoveryCodesOverlay from './RecoveryCodesOverlay.svelte'
  import UptimeBadge from './UptimeBadge.svelte'

  let open = $state(false)
  let showAbout = $state(false)
  // Local, like showAbout above -- not authState (#1332). The deck keeps
  // several cards mounted, each with its own AccountMenu and its own
  // copy of AuthenticatorOverlay; a flag shared through authState opened
  // every copy of the dialog at once instead of just this menu's.
  let showAuthenticator = $state(false)
  // Same reasoning, same fix, for #1250's own overlay.
  let showPasskeys = $state(false)
  // Same reasoning, same fix, for #1331's own overlay.
  let showRecoveryCodes = $state(false)
  let logoutError = $state<string | null>(null)
  let menuEl: HTMLElement | undefined

  const isAdmin = $derived(authState.role === 'admin')

  // The read-only viewer, declared once (round 37, accepted 2026-09-02):
  // the chip reads "anna (viewer) · read-only". This is the one place
  // every screen already says who you are, so it is the one place the
  // fact belongs -- not a READ-ONLY chip repeated in each page header
  // (#548's original home, which round 30 drew away and #700 unmounted),
  // and not lock icons on every control. Pages stay undisabled and say
  // nothing further; the sentence is here.
  //
  // Only the viewer tier gets the "· read-only" tail: "user" can edit,
  // so read-only would be a lie. The tier itself is named for every tier
  // though (#1171) -- the chip used to read "alex (admin)" and "anna
  // (viewer) · read-only" but a bare "kai" for the user tier, which left
  // the one tier in the middle the only one whose account said nothing
  // about itself. The tail stays the viewer's alone; only the caveat is
  // theirs, not the naming.
  const isViewer = $derived(authState.role === 'viewer')

  function toggle() {
    open = !open
    // The foot's version is fetched when the menu opens rather than at
    // load: nothing shows it until then, and /api/healthz answers
    // unauthed so this works for every tier.
    if (open) versionState.ensureLoaded().catch(() => {})
  }

  type Row = { label: string; view?: View; action?: 'run-setup' | 'tour'; admin?: boolean }
  const operate: Row[] = [
    { label: 'Run setup…', action: 'run-setup', admin: true },
    { label: 'Take the tour', action: 'tour' },
  ]

  function go(row: Row) {
    if (row.action === 'run-setup') wizardState.launch()
    else if (row.action === 'tour') tourState.begin()
    else if (row.view) appState.view = row.view
    open = false
  }

  async function signOut() {
    // #1573: the menu closes as the way out starts, as drawn; it must not
    // hang open under the tiles.
    open = false
    logoutError = await authState.logout()
  }

  function onWindowClick(e: MouseEvent) {
    if (open && menuEl && !menuEl.contains(e.target as Node)) open = false
  }

  function onKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.preventDefault()
      open = false
    }
  }
</script>

<svelte:window onclick={onWindowClick} onkeydown={onKeydown} />

<div class="account" bind:this={menuEl}>
  <button
    class="chip"
    class:open
    onclick={toggle}
    aria-haspopup="menu"
    aria-expanded={open}
    title="Account and operate pages"
  >
    {authState.username}{#if isAdmin}&nbsp;(admin){:else if isViewer}&nbsp;(viewer) · read-only{:else if authState.role === 'user'}&nbsp;(user){/if}
  </button>

  {#if open}
    <div class="menu" role="menu">
      {#each operate.filter((r) => !r.admin || isAdmin) as row (row.label)}
        <button class="row" role="menuitem" class:on={row.view === appState.view} onclick={() => go(row)}>
          {row.label}
        </button>
      {/each}
      <div class="rule"></div>
      {#if authState.hasLocalPassword}
        <button class="row" role="menuitem" onclick={() => ((authState.showChangePassword = true), (open = false))}>
          Change password
        </button>
        <!-- #1249: gated on the same hasLocalPassword an SSO-only account
             lacks, since a factor guards a password that account no
             longer has -- the admin keeps both after linking (#1252), so
             it keeps this row too. Unlike Change password's silent
             absence, the issue asks this one to say so in words rather
             than just vanish -- see the else branch below. -->
        <button class="row" role="menuitem" onclick={() => ((showAuthenticator = true), (open = false))}>
          Authenticator app{#if authState.hasTOTP}<span class="on-tag">&nbsp;· on</span>{/if}
        </button>
        <!-- #1250: directly under Authenticator app, per the design's own
             account-menu composition call -- two rows, not a merged one,
             each opening its own overlay. Always present, even when this
             deployment can't offer a passkey right now (no publicUrl, an
             IP, http) -- the design forbids the row silently vanishing;
             PasskeysOverlay itself says why. Count tag only when > 0,
             same convention as Authenticator app's "· on" above. -->
        <button class="row" role="menuitem" onclick={() => ((showPasskeys = true), (open = false))}>
          Passkeys{#if authState.passkeyCount > 0}<span class="on-tag">&nbsp;· {authState.passkeyCount}</span>{/if}
        </button>
        <!-- #1331: only offered once there's a factor for the codes to
             stand behind -- the server refuses the route on an account
             with none (recovery codes are a spare key, not a
             replacement for one), so this row would only invite that
             refusal before either row above it has been set up. -->
        {#if authState.hasTOTP || authState.passkeyCount > 0}
          <button class="row" role="menuitem" onclick={() => ((showRecoveryCodes = true), (open = false))}>
            New recovery codes…
          </button>
        {/if}
      {:else}
        <p class="row-note">
          Authenticator app — not offered. This account signs in through single sign-on; your
          identity provider is what verifies you.
        </p>
      {/if}
      <!-- Offered while there is something to connect: a password to
           convert, and no identity attached yet. The admin keeps its
           password after connecting (#1252), so that alone no longer
           answers it. -->
      {#if authState.ssoAvailable && authState.hasLocalPassword && !authState.ssoConnected}
        <button class="row" role="menuitem" onclick={() => ((authState.showSSOLink = true), (open = false))}>
          Use single sign-on
        </button>
      {/if}
      <button class="row" role="menuitem" onclick={signOut}>Sign out</button>
      <button class="row foot" role="menuitem" onclick={() => ((showAbout = true), (open = false))}>
        About &amp; licence<span class="ver"
          >{#if versionState.version}{versionState.version}{' · '}{/if}AGPL-3.0<UptimeBadge /></span
        >
      </button>
      {#if logoutError}<p class="err" role="alert">{logoutError}</p>{/if}
    </div>
  {/if}
</div>

<AboutOverlay bind:open={showAbout} />
<AuthenticatorOverlay bind:open={showAuthenticator} />
<PasskeysOverlay bind:open={showPasskeys} />
<RecoveryCodesOverlay bind:open={showRecoveryCodes} />

<style>
  .account {
    position: relative;
  }

  /* Round 30's `.scstatus .who`, ported field-for-field: plain text at
     rest -- no border, no fill -- with the pill's border and a
     brighter ink appearing only on hover (or while the menu the chip
     opens is itself open). The build used to draw the border at all
     times, turning a text label into a permanent button. */
  .chip {
    background: transparent;
    border: var(--stroke-1) solid transparent;
    border-radius: var(--radius-pill);
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-4) var(--space-12);
    cursor: pointer;
  }

  .chip:hover,
  .chip.open {
    color: var(--fg-muted);
    border-color: var(--border);
  }

  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    min-width: 200px;
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-10);
    padding: var(--space-6);
    display: flex;
    flex-direction: column;
    z-index: 40;
    box-shadow: 0 10px 30px var(--shadow-menu);
    /* #1144: the menu hangs below the scene bar inside #app, which is
       `height: 100vh; overflow: clip` -- so on a short window a menu
       taller than the space left under the bar was simply cut off, with
       no way to reach its last rows. Cap it at what the viewport leaves
       (bar plus the 6px gap, and a margin at the foot) and scroll
       inside instead of growing past the edge. */
    max-height: calc(100vh - 56px);
    overflow-y: auto;
  }

  /* A capped flex column squashes its children rather than scrolling,
     unless they are told not to give ground -- the rules would vanish
     first, being 1px tall. */
  .menu > * {
    flex: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-10);
    background: transparent;
    border: none;
    border-radius: var(--radius-6);
    color: var(--fg-muted);
    font-size: var(--text-130);
    text-align: left;
    padding: var(--space-7) var(--space-10);
    cursor: pointer;
  }

  button.row:hover {
    color: var(--fg);
    background: var(--bg-hover);
  }

  .row.on {
    color: var(--fg);
  }

  /* The menu's foot, from round 37's `.whomenu .mg.foot`: the label on
     the left and the build's own line on the right -- version, licence
     and uptime, spaced apart so the two do not read as one sentence.
     Baseline-aligned because the two sit at different sizes. */
  .row.foot {
    justify-content: space-between;
    align-items: baseline;
    /* The drawing's version is "0.9"; a real build stamps a full
       "0.4.0+g<sha>.<timestamp>", which is deliberate -- a demo has to
       say which build it is -- and far too long to sit on one line
       beside the label. So the line wraps under it rather than
       stretching the menu to fit. With a short version it stays on one
       line, exactly as drawn. */
    flex-wrap: wrap;
  }

  .ver {
    margin-left: var(--space-18);
    font-family: var(--font-mono);
    font-size: var(--text-105);
    color: var(--fg-dim);
    /* Wraps between its middot-joined parts if it has to, but never
       inside "up 12 d 4 h", which reads as one figure. */
    overflow-wrap: anywhere;
  }

  .ver :global(.uptime) {
    white-space: nowrap;
  }

  .rule {
    height: 1px;
    background: var(--border);
    margin: var(--space-5) var(--space-4);
  }

  .on-tag {
    color: var(--accept);
  }

  /* The one non-interactive line this menu carries besides the logout
     error (#548's grammar again: a fact said in words, not a disabled
     control standing in for one). Same padding as a .row so it lines up
     with the rows around it despite not being one. */
  .row-note {
    margin: 0;
    padding: var(--space-7) var(--space-10);
    font-size: var(--text-120);
    line-height: 1.5;
    color: var(--fg-dim);
  }

  .err {
    color: var(--alarm);
    font-size: var(--text-120);
    margin: var(--space-4) var(--space-10);
  }
</style>
