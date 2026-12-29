<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Multi-router-fleet health view (issue #98), reshaped onto the deck's
  // own clothes for #657/#706: every known device (both configured, from
  // config.yaml's `devices` list, and auto-discovered -- seen on the
  // wire but not yet added there), with the server-computed
  // live/stale/never-seen status GET /api/devices reports.
  //
  // #647 folded the old table into Entities' card for the user/admin
  // tiers, leaving this component reachable only from the phone-width
  // bottom bar -- but #657's ratified matrix keeps Fleet itself
  // viewer-visible ("a stale router is *why* the log looks wrong")
  // while ruling Entities and Settings out of a viewer's navigation
  // entirely, so this is a deck card again for a viewer (deckCards.ts's
  // `fleet` key). Being a card of round 30's deck, it wears the deck's
  // identity, not the retired operate-page frame it was born in:
  //
  // - The same router cards as Entities' leading row (#675/#718), not
  //   the old flat table -- deviceState/ratePerSecond live in
  //   lib/fleet.ts so the two surfaces literally share the vocabulary
  //   and cannot drift. A viewer's Fleet and a user's Entities describe
  //   the same routers in the same voice.
  // - No page heading and no strap (#697, "I meant all... No page
  //   heading, no strap"); the row keeps only the .og h3 label, the
  //   same one Entities prints over the same cards.
  // - Adding a router is a change, and #657's grammar is absent rather
  //   than disabled -- so Add a router is drawn for an admin and is
  //   simply not there for anyone else (#1284). For a viewer this is
  //   still what it always was: a card that says why the log looks
  //   wrong, where a quiet router is a fact to read and not a fault to
  //   fix.
  // - Re-enrol… and the refused senders are *not* here, though #1284
  //   first put them here: an admin's deck answers the fleet view with
  //   the Entities card and never draws this component at all
  //   (deckCards.ts, #785), and GET /api/devices/refused is admin-only,
  //   so on this card they could be reached by nobody. Both live on
  //   Entities' own routers row.
  // - Status is a mark plus a written label (#616: never colour alone),
  //   and a router with an active silence flag carries a real link into
  //   the docket's flags tab -- the one place a viewer can take that
  //   reading further.
  //
  // Fleet never carried a readOnly chip (#548/#490's grammar): the view
  // has no edit affordance for anyone, admin included, so there is no
  // distinction to declare.
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { formatLastHeard } from '../lib/format'
  import { themeLoader } from '../themes/loader.svelte'
  import {
    deviceState,
    loggingLeftovers,
    multihomedEcho,
    routerAddress,
    setupEcho,
    sortedDevices,
    ratePerSecond,
  } from '../lib/fleet'
  import { wizardState } from '../lib/wizard.svelte'
  import GhostRows from './GhostRows.svelte'
  import LoggingLeftovers from './LoggingLeftovers.svelte'

  const rows = $derived(sortedDevices(appState.devices))

  // The same read the empty state below already makes -- one admin
  // test on this card, not two that could disagree.
  const isAdmin = $derived(authState.role === 'admin')

  // #1732, #1764: with the applied theme's `surfaces: 'separate'` the cards are the same panes as Entities'; with its
  // `device.rate` layer a live card's events per second is a large figure and the layer draws the rate at the card's
  // edge (its own slot, apart from `surfaces`). Without either, Atlas II's markup.
  const surfaces = $derived(themeLoader.parts?.surfaces === 'separate')
  const RateLayer = $derived(themeLoader.layer('device.rate'))

  // Adding a router is the setup wizard's own router steps, opened at
  // Name your router (#1284) -- not a second dialog that would have to
  // say the same things in different words.
  function addRouter() {
    wizardState.openAddRouter()
  }

  // True when this device has an active (unacknowledged) device_silence
  // flag -- distinct from status === 'stale': the flag only exists for a
  // *configured* device that was active and went quiet past
  // deviceStaleAfter, while `status` also covers auto-discovered devices
  // and a shorter/different threshold could in principle apply (today
  // they share deviceStaleAfter, but the API doesn't guarantee that).
  function hasActiveSilenceFlag(deviceId: string): boolean {
    return flagsState.list.some((f) => f.type === 'device_silence' && f.target === deviceId && !f.cleared)
  }

  // The flag chip is a real door, not a decoration: the flags tab is
  // where a viewer reads what the silence means, and they can reach it.
  // Setting the view rolls the deck there (Deck.svelte's own effect);
  // at phone width the same assignment lands on the docket card.
  function openFlags() {
    appState.view = 'flags'
  }

  // Mirrors LiveTable's own emptyState derived (#549): zero devices is
  // either "the app's one loadInitial() call hasn't come back yet" or
  // "it has, and mikroview has never seen a device" -- the second is
  // first-run's sharpest client-side signal, since seeing a device is
  // exactly what running setup produces. See appState.initialLoadDone's
  // doc comment for why that flag, rather than rows.length or
  // fetchFailed alone, is what tells the two apart.
  const emptyState = $derived.by((): { kind: 'ghost' } | { kind: 'text'; text: string } => {
    if (!appState.initialLoadDone) return { kind: 'ghost' }
    return {
      kind: 'text',
      text:
        authState.role === 'admin'
          ? 'No routers seen yet — your account menu ▸ Run setup… to point one at MikroView.'
          : 'No routers seen yet. Ask an administrator to run setup.',
    }
  })
</script>

<div class="page scrollbar op-page">
  <div class="opwrap"><div class:opanel={!surfaces} class:ostage={surfaces}>
    <div class="og">
      <div class="oghead">
        <h3>routers — every one that pushes here</h3>
        {#if isAdmin}
          <button type="button" class="og-action" onclick={addRouter}>Add a router</button>
        {/if}
      </div>
      {#if rows.length === 0}
        {#if emptyState.kind === 'ghost'}
          <GhostRows label="Loading devices…" rows={4} />
        {:else}
          <div class="empty">{emptyState.text}</div>
        {/if}
      {:else}
        <div class="fcards fgrid">
          {#each rows as d (d.id)}
            {@const st = deviceState(d, appState.now)}
            <div class="fcard" class:panel={surfaces} class:live={d.status === 'live'}>
              <div class="fhead"><b>{d.name}</b><span class="fstate {st.cls}">{st.mark} {st.text}</span></div>
              <!-- #1372: the address under the name -- acceptedIp when
                   enrolled, else the address its lines arrive from, else
                   an honest "no address yet". Same fallback chain as
                   Entities' router cards (lib/fleet.ts's routerAddress),
                   so the two surfaces cannot read a router's address
                   differently. -->
              <div class="frow dim mono">{routerAddress(d)}</div>
              <div class="frow">
                {d.routerosVersion ? `RouterOS ${d.routerosVersion}` : 'RouterOS version not yet reported'}
              </div>
              {#if d.status === 'live' && RateLayer}
                {@const rate = ratePerSecond(appState.events, d.id, appState.now)}
                <div class="fnum"><b>{rate}</b><span>events/s now</span></div>
                <div class="frow">{d.eventCount} event{d.eventCount === 1 ? '' : 's'} ever</div>
              {:else if d.status === 'live'}
                <div class="frow">
                  {ratePerSecond(appState.events, d.id, appState.now)} events/s now · {d.eventCount} event{d.eventCount === 1 ? '' : 's'} ever
                </div>
              {:else if d.status === 'never_seen'}
                <div class="frow dim">never heard from yet</div>
              {:else}
                <div class="frow dim">
                  last heard {formatLastHeard(d.lastSeen, appState.now)} — quiet is a fact, not a fault
                </div>
              {/if}
              {#if multihomedEcho(d)}
                <!-- The source-address split's echo (#442): Send logs
                     owns the diagnosis and the command (named, not
                     numbered -- it read "step 2" until #1284 moved Send
                     logs to third; see fleet.ts's multihomedEcho
                     comment); this card only says the pair is visible
                     and where the fix is. -->
                <div class="frow dim">{multihomedEcho(d)}</div>
              {/if}
              {#if setupEcho(d, false)}
                <!-- The router's own report of the setup the wizard left
                     on it (#1241): this line and no more -- the fuller
                     upgrade notice is #1240's. -->
                <div class="frow dim">{setupEcho(d, false)}</div>
              {/if}
              <!-- #1373: what else is still sending logs here from a
                   setup this instance's wizard has moved past. The fix
                   commands are admin-only, same as Re-enrol… below. -->
              <LoggingLeftovers leftovers={loggingLeftovers(d)} canFix={isAdmin} />
              {#if !d.configured}
                <div class="frow dim">seen on the wire, not in the <span class="mono">devices</span> config</div>
              {/if}
              {#if hasActiveSilenceFlag(d.id)}
                <button type="button" class="flag-door" onclick={openFlags} aria-label="Read the silence flag for {d.name} in the docket">
                  ⚑ silence flagged — read it in the docket
                </button>
              {/if}
              {#if RateLayer}
                <RateLayer rate={d.status === 'live' ? Number(ratePerSecond(appState.events, d.id, appState.now)) : null} />
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>

  </div></div>
</div>

<style>
  /* The deck's own frame (#675/#718, same fields as Entities.svelte):
     no bordered panel around already-bordered cards, label but no
     heading, cards on the glass. Svelte scopes styles per component, so
     these are the ported fields, with lib/fleet.ts holding the logic
     that must not fork. */
  .page {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-14) var(--space-16) var(--space-24);
  }

  .op-page .opwrap {
    display: flex;
    justify-content: center;
  }

  .op-page .opanel,
  .op-page .ostage {
    width: 100%;
    max-width: 1500px;
  }

  .og {
    margin-bottom: var(--space-20);
  }

  .og h3 {
    margin: 0 0 var(--space-6);
    font-size: var(--text-100);
    font-weight: 650;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  /* The header row: the label the deck's other cards print, with the
     screen's one action beside it. */
  .oghead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-12);
    margin-bottom: var(--space-6);
  }

  .oghead h3 {
    margin: 0;
  }

  .og-action {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-6);
    padding: var(--space-4) var(--space-10);
    font-size: var(--text-115);
    font-weight: 600;
    cursor: pointer;
  }

  .og-action:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .og-action:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }

  .empty {
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-10) 0;
  }

  .fcards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: var(--space-14);
  }

  .fcard {
    background: var(--bg-veil);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-12);
    padding: var(--space-16) var(--space-20);
    font-size: var(--text-125);
    color: var(--fg-muted);
  }

  .fcard.live {
    border-color: var(--hair-2);
  }

  .fhead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: var(--space-8);
    gap: var(--space-10);
  }

  .fhead b {
    font-size: var(--text-150);
    color: var(--fg);
  }

  .fstate {
    font-family: var(--font-mono);
    font-size: var(--text-100);
    font-weight: 600;
    letter-spacing: var(--tracking-08);
    white-space: nowrap;
  }

  .fstate.ok {
    color: var(--accept);
  }

  .fstate.quiet {
    color: var(--fg-dim);
  }

  .fcard .frow {
    padding: var(--space-3) 0;
  }

  .frow.dim {
    color: var(--fg-dim);
  }

  .mono {
    font-family: var(--font-mono);
    font-size: var(--text-115);
  }

  /* The silence flag's door into the docket: mark + words (#616), a
     bordered chip rather than bare text so it reads as pressable, in
     the reject family because that is the flag palette's own colour for
     an uncleared flag -- but never colour alone. */
  .flag-door {
    margin-top: var(--space-8);
    display: inline-flex;
    align-items: center;
    gap: var(--space-6);
    background: var(--reject-bg);
    color: var(--reject);
    border: var(--stroke-1) solid var(--reject);
    border-radius: var(--radius-6);
    padding: var(--space-3) var(--space-8);
    font-size: var(--text-115);
    font-weight: 600;
    cursor: pointer;
  }

  .flag-door:hover {
    filter: brightness(1.15);
  }

  .flag-door:focus-visible {
    outline: var(--stroke-2) solid var(--accent);
    outline-offset: 2px;
  }
</style>
