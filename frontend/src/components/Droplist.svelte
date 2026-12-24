<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Settings' "drop list" group (#1225, #461): the third router-facing
  // thing mikroview hands over besides ingest and router backups -- a
  // list of addresses the router pulls and drops on its own, admin-only
  // like the backups group beside it (EngineRoom mounts this only for
  // isAdmin, and the server matches). Same shape as RouterBackups.svelte:
  // this component draws from the `resp` its parent polled, and every
  // mutating control here calls the API directly and then asks the
  // parent to refresh rather than guessing the new state itself.
  //
  // Left column: one honest drift line per router that has actually
  // reported its address-list snapshot (never "nothing to report" read
  // as agreement -- see the no-routers row below), the pull key's own
  // row and its one-time mint reveal, and the setup card -- four printed
  // blocks the operator pastes onto the router by hand. Right column:
  // the add form and the entries themselves, newest first.
  import { tick } from 'svelte'
  import { appState } from '../lib/state.svelte'
  import { topologyNavState } from '../lib/topologyNav.svelte'
  import { droplistNavState } from '../lib/droplistNav.svelte'
  import { wizardState } from '../lib/wizard.svelte'
  import { blocklistState } from '../lib/blocklist.svelte'
  import {
    createDroplistEntry,
    deleteDroplistEntry,
    mintDroplistKey,
    revokeDroplistKey,
    fetchSetupCommands,
  } from '../lib/api'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import { formatRelative } from '../lib/format'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import type { DroplistResponse, SetupCommandsResponse } from '../lib/types'
  import UpgradeWarnings from './UpgradeWarnings.svelte'
  import FailureLine from './FailureLine.svelte'
  import { couldNot } from '../lib/plainWords'

  let {
    resp,
    onrefresh,
  }: {
    resp: DroplistResponse
    /** Re-reads GET /api/droplist -- called after every mutation below
     * rather than each control inferring the new state itself. */
    onrefresh: () => Promise<void>
  } = $props()

  // The blocklist builder's door (#1360, BUILD.md part 8): one line,
  // opening the page for this group's router -- the first that has
  // reported its address lists, else the first the instance knows. The
  // page carries its own router picker for the rest.
  const blocklistDevice = $derived(resp.routers?.[0]?.device ?? appState.devices[0]?.id ?? '')

  const sortedEntries = $derived(
    [...resp.entries].sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime()),
  )

  // --- the pull key (mint/replace/revoke) ---------------------------------
  let submittingKey = $state(false)
  let keyError = $state<string | null>(null)
  let justMinted = $state<{ key: string; scheduler: string } | null>(null)
  // #1547: no automatic reload while the key is on screen.
  $effect(() => {
    if (!justMinted) return
    leaveGuard.holdReload('droplist-key')
    return () => leaveGuard.releaseReload('droplist-key')
  })
  let armedRevokeKey = $state(false)
  let armedReplaceKey = $state(false)

  // #1447: minting asks for the admin's own password at that moment, as
  // the wizard's mint step does (StepMint.svelte, #1291) -- the key lets
  // any machine that holds it fetch the list, so an admin session alone
  // is not enough. "mint key" and a confirmed "replace key" open this
  // prompt; Enter (or its mint button) spends the password on the one
  // call. A refusal reads back under the field and leaves the old key as
  // it was -- the server checks before it touches anything.
  let askingPassword = $state(false)
  let password = $state('')
  let passEl = $state<HTMLInputElement | null>(null)
  $effect(() => {
    passEl?.focus()
  })

  function askPassword() {
    keyError = null
    password = ''
    askingPassword = true
  }

  function cancelPassword() {
    askingPassword = false
    password = ''
    keyError = null
  }

  async function mintKey() {
    if (submittingKey) return
    keyError = null
    submittingKey = true
    // wizardState.address (#1213) is the operator's own saved answer to
    // "what address can your router reach mikroview on?", not this
    // tab's own window.location.host -- see EngineRoom.svelte's
    // copyRouterLines for the same rule applied to the ingest push
    // script. Reading it live at mint time rather than once, since the
    // operator may save it well after this card first mounted.
    const result = await mintDroplistKey(wizardState.address, password)
    submittingKey = false
    if (typeof result === 'string') {
      keyError = couldNot('mint', 'the key', result)
      password = ''
      // The field was disabled while the request ran, which drops focus:
      // put the person back in it to try again.
      await tick()
      passEl?.focus()
      return
    }
    askingPassword = false
    password = ''
    justMinted = { key: result.key, scheduler: result.scheduler }
    await onrefresh()
  }

  // Replacing a key stops the router's fetch exactly as revoking does,
  // until the new key is pasted in -- so it takes the same two clicks
  // (v0.6.0 audit S2, owner ruling 9a). Minting the first key does not:
  // there is nothing to stop.
  function onReplaceKeyClick(e: MouseEvent) {
    e.stopPropagation()
    if (armedReplaceKey) {
      armedReplaceKey = false
      askPassword()
      return
    }
    disarmAll()
    armedReplaceKey = true
  }

  function onRevokeKeyClick(e: MouseEvent) {
    e.stopPropagation()
    if (armedRevokeKey) {
      armedRevokeKey = false
      void doRevokeKey()
      return
    }
    disarmAll()
    armedRevokeKey = true
  }

  async function doRevokeKey() {
    keyError = null
    submittingKey = true
    const err = await revokeDroplistKey()
    submittingKey = false
    if (err) {
      keyError = couldNot('revoke', 'the key', err)
      return
    }
    justMinted = null
    await onrefresh()
  }

  // --- the setup card (#1225): printed, never applied ---------------------
  let setupOpen = $state(false)
  const flash = new CopyFlash()

  // upgradeCommands (#1378): this card never fetched POST
  // /api/setup/commands before -- it prints its own four blocks
  // (scheduler, drop rule, the two emergency ones) from `resp` alone --
  // so the wizard's upgrade-breaks-a-command warning (#1344) never
  // reached an operator who only ever opens this card. Fetched once, the
  // first time the card is opened, rather than on mount: the card starts
  // closed (see the test below), and a request nobody will see yet is
  // wasted work. wizardState.address is the same operator-saved answer
  // mintKey above already reads -- the least this needs, since this card
  // has no device or token of its own to send.
  let upgradeCommands = $state<SetupCommandsResponse | null>(null)
  $effect(() => {
    if (!setupOpen || upgradeCommands) return
    fetchSetupCommands({ address: wizardState.address }).then((result) => {
      if (typeof result === 'string') return
      upgradeCommands = result
    })
  })

  function copyBlock(key: string, text: string) {
    return flash.run(key, () => copyToClipboard(text))
  }

  // --- the add form --------------------------------------------------------
  let newCidr = $state('')
  let newReason = $state('')
  let newFlagID = $state<string | undefined>(undefined)
  let adding = $state(false)
  let addError = $state<string | null>(null)
  let addWarning = $state<string | null>(null)
  let addressInputEl = $state<HTMLInputElement | null>(null)

  async function submitAdd() {
    addError = null
    addWarning = null
    adding = true
    const result = await createDroplistEntry({ cidr: newCidr.trim(), reason: newReason.trim(), flagID: newFlagID })
    adding = false
    if (typeof result === 'string') {
      addError = couldNot('add', 'this address', result)
      return
    }
    if (result.warning) addWarning = result.warning
    newCidr = ''
    newReason = ''
    newFlagID = undefined
    await onrefresh()
  }

  // #1225's flag-drawer handoff: Flags.svelte's "block…" fills this in
  // and switches to this section; taken once, whether that lands on our
  // own mount or the instant it changes under an already-mounted
  // Settings tab (EngineRoom stays mounted like Docket's own tabs do).
  $effect(() => {
    const fill = droplistNavState.pendingDraft
    if (!fill) return
    droplistNavState.pendingDraft = null
    newCidr = fill.cidr
    newReason = fill.reason
    newFlagID = fill.flagID
    addError = null
    addWarning = null
    tick().then(() => addressInputEl?.focus())
  })

  // --- entries: remove, and the "from flag" deep link ----------------------
  let armedRemove = $state<string | null>(null)
  let removeError = $state<string | null>(null)

  function onRemoveClick(e: MouseEvent, cidr: string) {
    e.stopPropagation()
    if (armedRemove === cidr) {
      armedRemove = null
      void doRemove(cidr)
      return
    }
    disarmAll()
    armedRemove = cidr
  }

  async function doRemove(cidr: string) {
    removeError = null
    const err = await deleteDroplistEntry(cidr)
    if (err) {
      removeError = couldNot('remove', 'this address', err)
      return
    }
    await onrefresh()
  }

  // openFlag is the same handoff Topography.svelte's dial rows use
  // (#724) to open a flag's drawer on the flags tab -- topologyNav.svelte.ts's
  // pendingFlagId, read and cleared by Flags.svelte on arrival.
  function openFlag(id: string) {
    topologyNavState.requestFlag(id)
    appState.view = 'flags'
  }

  // Round 28's arm-then-confirm gesture (EngineRoom.svelte's own
  // revoke/remove buttons): a click anywhere that isn't the armed
  // button itself disarms it, so a stray click elsewhere can't trigger
  // a revoke or a removal.
  function disarmAll() {
    armedRevokeKey = false
    armedReplaceKey = false
    armedRemove = null
  }
</script>

<svelte:window onclick={disarmAll} onkeydown={(e) => e.key === 'Escape' && disarmAll()} />

<div class="wleft">
  {#if resp.routers && resp.routers.length > 0}
    {#each resp.routers as r (r.device)}
      <div class="orow">
        <span>{r.device}</span>
        <span class="ov">holds {r.held} of {r.total} · confirmed {formatRelative(r.confirmedAt, appState.now)}</span>
      </div>
    {/each}
  {:else}
    <div class="orow">
      <span>router</span>
      <span class="ov dim">nothing heard yet — no router has reported its address lists</span>
    </div>
  {/if}

  <div class="orow">
    <span>key</span>
    <span class="ov">
      {#if resp.key.present}
        minted {formatRelative(resp.key.createdAt ?? '', appState.now)} by {resp.key.createdBy}
        · {resp.key.lastUsedAt ? `last fetched ${formatRelative(resp.key.lastUsedAt, appState.now)}` : 'never fetched'}
        ·
        <button
          type="button"
          class="olink revoke"
          class:armed={armedReplaceKey}
          disabled={submittingKey}
          onclick={onReplaceKeyClick}
        >
          {armedReplaceKey ? 'confirm — the router cannot fetch until the new key is pasted in' : 'replace key'}
        </button>
        ·
        <button
          type="button"
          class="olink revoke"
          class:armed={armedRevokeKey}
          disabled={submittingKey}
          onclick={onRevokeKeyClick}
        >
          {armedRevokeKey ? 'confirm — the router can no longer fetch the list' : 'revoke'}
        </button>
      {:else}
        no key — the router cannot fetch the list until one is minted ·
        <button type="button" class="olink" disabled={submittingKey} onclick={askPassword}>mint key</button>
      {/if}
    </span>
  </div>
  {#if askingPassword}
    <div class="dform passform">
      <label class="lab">
        your password, to mint the key
        <input
          type="password"
          placeholder="password"
          aria-label="Your password"
          disabled={submittingKey}
          bind:value={password}
          bind:this={passEl}
          onkeydown={(e) => {
            if (e.key === 'Enter') void mintKey()
          }}
        />
      </label>
      <button type="button" class="olink" disabled={submittingKey} onclick={mintKey}>
        {submittingKey ? 'minting…' : 'mint'}
      </button>
      <button type="button" class="olink quiet" disabled={submittingKey} onclick={cancelPassword}>cancel</button>
    </div>
  {/if}
  {#if keyError}<div class="oghint"><FailureLine text={keyError} /></div>{/if}

  {#if justMinted}
    <div class="reveal">
      <div class="rk">
        <code>{justMinted.key}</code>
        <button type="button" class="olink" onclick={() => copyBlock('reveal-key', justMinted?.key ?? '')}>
          {flash.label('reveal-key', 'copy')}
        </button>
      </div>
      <div class="rnote">shown once — mikroview does not keep it in the clear, so copy it now</div>
      <div class="rk">
        <code>{justMinted.scheduler}</code>
        <button type="button" class="olink" onclick={() => copyBlock('reveal-scheduler', justMinted?.scheduler ?? '')}>
          {flash.label('reveal-scheduler', 'copy')}
        </button>
      </div>
      <button type="button" class="olink quiet" onclick={() => (justMinted = null)}>done</button>
    </div>
  {/if}

  {#if blocklistDevice}
    <div class="orow">
      <span>lists</span>
      <span class="ov">
        <button type="button" class="olink" onclick={() => blocklistState.openFor(blocklistDevice)}>Block known-bad addresses…</button>
      </span>
    </div>
  {/if}

  <div class="orow">
    <span>setup</span>
    <span class="ov">
      <button type="button" class="olink" onclick={() => (setupOpen = !setupOpen)}>
        {setupOpen ? 'setup ▾' : 'setup ▸'}
      </button>
    </span>
  </div>

  {#if setupOpen}
    <div class="setupcard">
      <p class="oghint">printed, never applied — paste these on the router yourself</p>
      {#if upgradeCommands}
        <UpgradeWarnings commands={upgradeCommands} />
      {/if}
      <div class="setupblock">
        <span class="sblab">scheduler</span>
        <code>{resp.setup.scheduler}</code>
        <button type="button" class="olink" onclick={() => copyBlock('setup-scheduler', resp.setup.scheduler)}>
          {flash.label('setup-scheduler', 'copy')}
        </button>
      </div>
      <div class="setupblock">
        <span class="sblab">drop rule</span>
        <code>{resp.setup.rule}</code>
        <button type="button" class="olink" onclick={() => copyBlock('setup-rule', resp.setup.rule)}>
          {flash.label('setup-rule', 'copy')}
        </button>
      </div>
      <div class="setupblock">
        <span class="sblab">emergency: disable the rule</span>
        <code>{resp.setup.disableRule}</code>
        <button type="button" class="olink" onclick={() => copyBlock('setup-disable', resp.setup.disableRule)}>
          {flash.label('setup-disable', 'copy')}
        </button>
      </div>
      <div class="setupblock">
        <span class="sblab">emergency: empty the list</span>
        <code>{resp.setup.emptyList}</code>
        <button type="button" class="olink" onclick={() => copyBlock('setup-empty', resp.setup.emptyList)}>
          {flash.label('setup-empty', 'copy')}
        </button>
      </div>
    </div>
  {/if}

  {#if !resp.ownRangesKnown}
    <p class="oghint">
      no router has reported its addresses yet, so new entries are not checked against the router's own ranges
    </p>
  {/if}
</div>

<div class="wrows">
  <div class="dform">
    <label class="lab">
      address
      <input
        type="text"
        placeholder="203.0.113.0/24"
        disabled={adding}
        bind:value={newCidr}
        bind:this={addressInputEl}
      />
    </label>
    <label class="lab">
      reason
      <input type="text" placeholder="why" disabled={adding} bind:value={newReason} />
    </label>
    <button type="button" class="olink" disabled={adding} onclick={submitAdd}>
      {adding ? 'adding…' : 'add'}
    </button>
  </div>
  {#if addError}<div class="oghint"><FailureLine text={addError} /></div>{/if}
  {#if addWarning}<p class="oghint">{addWarning}</p>{/if}

  {#if sortedEntries.length === 0}
    <p class="oghint">nothing dropped — add an address here, or use Block… on a flag</p>
  {:else}
    {#each sortedEntries as e (e.cidr)}
      <div class="drow">
        <div class="dline">
          <b>{e.cidr}</b>
          <span class="ov">{e.reason}</span>
        </div>
        <div class="dline">
          <span class="oghint dfoot">
            by {e.addedBy} {formatRelative(e.addedAt, appState.now)}
            {#if e.flagID}
              · <button type="button" class="olink" onclick={() => openFlag(e.flagID ?? '')}>from flag</button>
            {/if}
          </span>
          <button
            type="button"
            class="olink remove"
            class:armed={armedRemove === e.cidr}
            onclick={(ev) => onRemoveClick(ev, e.cidr)}
          >
            {armedRemove === e.cidr ? 'confirm — the router stops dropping it at its next fetch' : 'remove'}
          </button>
        </div>
      </div>
    {/each}
  {/if}
  {#if removeError}<div class="oghint"><FailureLine text={removeError} /></div>{/if}
</div>

<style>
  .wleft {
    grid-column: 1;
    min-width: 0;
  }

  .wrows {
    grid-column: 2;
    min-width: 0;
  }

  @media (max-width: 1100px) {
    .wleft,
    .wrows {
      grid-column: 1;
    }
  }

  .olink {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .olink:hover {
    text-decoration-color: currentColor;
  }

  .olink:disabled {
    cursor: default;
    opacity: 0.6;
  }

  .olink.quiet {
    color: var(--fg-dim);
  }

  .olink.armed {
    color: var(--alarm);
  }

  .oghint {
    margin: var(--space-4) 0 0;
    font-size: var(--text-115);
    font-style: italic;
    color: var(--fg-dim);
  }

  .oghint.dfoot {
    margin: 0;
  }

  .orow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-14);
    padding: var(--space-7) 0;
    font-size: var(--text-120);
  }

  .orow + .orow {
    margin-top: var(--space-3);
  }

  .orow > span:first-child {
    color: var(--fg-dim);
    flex: none;
  }

  .orow .ov {
    color: var(--fg-muted);
    text-align: right;
  }

  .orow .ov.dim {
    color: var(--fg-dim);
  }

  /* A freshly minted key: the one moment the secret exists on screen
     (copied from EngineRoom.svelte's own token reveal -- Svelte scopes
     styles per component, so this component draws its own copy). */
  .reveal {
    border: var(--stroke-1) solid color-mix(in srgb, var(--accent) 45%, transparent);
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    border-radius: var(--radius-8);
    padding: var(--space-9) var(--space-14) var(--space-8);
    margin: var(--space-6) 0 var(--space-4);
  }

  .reveal .rk {
    display: flex;
    align-items: center;
    gap: var(--space-10);
    font-size: var(--text-125);
    color: var(--fg-muted);
    flex-wrap: wrap;
  }

  .reveal code {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    background: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-3) var(--space-9);
    user-select: all;
    letter-spacing: var(--tracking-02);
    word-break: break-all;
  }

  .reveal .olink {
    margin-left: auto;
  }

  .rnote {
    font-size: var(--text-110);
    color: var(--fg-dim);
    margin-top: var(--space-6);
  }

  .setupcard {
    margin-top: var(--space-4);
    padding-top: var(--space-4);
  }

  .setupblock {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    margin-top: var(--space-8);
  }

  .setupblock .sblab {
    font-size: var(--text-110);
    color: var(--fg-dim);
  }

  .setupblock code {
    font-family: var(--font-mono);
    font-size: var(--text-115);
    color: var(--fg);
    background: var(--bg-hover);
    border-radius: var(--radius-5);
    padding: var(--space-6) var(--space-9);
    white-space: pre-wrap;
    word-break: break-all;
  }

  .setupblock .olink {
    align-self: flex-start;
  }

  .dform {
    display: flex;
    align-items: flex-end;
    gap: var(--space-14);
    flex-wrap: wrap;
    padding-bottom: var(--space-8);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .dform.passform {
    margin-top: var(--space-4);
  }

  .dform .lab {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    font-size: var(--text-110);
    color: var(--fg-dim);
    flex: 1;
    min-width: 140px;
  }

  .dform input {
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    padding: var(--space-3) 0;
    outline: none;
  }

  .dform input:focus {
    border-bottom-color: var(--accent);
  }

  .drow {
    padding: var(--space-6) 0;
  }

  .drow + .drow {
    border-top: var(--stroke-1) solid var(--border);
  }

  .dline {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-10);
    font-size: var(--text-120);
  }

  .dline b {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--fg);
  }

  .dline .ov {
    color: var(--fg-muted);
    text-align: right;
  }
</style>
