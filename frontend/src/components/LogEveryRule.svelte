<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Log every rule (#435, renamed from "Tune logging" by #1134): the
  // config annotation helper. Its own surface, not a sixth wizard step
  // (the issue's decision 2) -- reached from the wizard's finish screen
  // and from the topography's coverage lens on a dark pair, and built to
  // recur (#895 later adds a second way in). The operator hands over
  // their router's `/export hide-sensitive`, and gets it back with
  // logging switched on for every rule that crosses a dark connection --
  // their exact config, changed only in its logging attributes -- or the
  // equivalent `set` commands to paste individually.
  //
  // #1134 is the owner's ruling on three faults found in v0.5.1, and it
  // is what this file's shape now answers to:
  //
  // - A page nobody could leave. It rendered outside the deck, whose
  //   roll rail is the app's navigation, so it had none. It is a deck
  //   card now (lib/deckCards.ts's `log-every-rule`), taking the deck's
  //   shell exactly as Entities and Settings do -- not a second shell
  //   invented for it. The old "workflow you step into and leave"
  //   reading is superseded: a workflow with no way out is a trap.
  // - A raw <input type="file"> beside a bare textarea. One drop zone
  //   now: drop a file on it, click it to browse, or paste -- the same
  //   control for all three, with the native file control kept but never
  //   shown.
  // - It never said what it was for. The lead sentence, verbatim from
  //   the ruling, is the first thing on the page, and the never-stored
  //   line is a footnote under the drop zone rather than the headline.
  //
  // The invariant this page exists to keep honest: the export never
  // leaves the browser except in the two POSTs it drives
  // (fetchTuneLoggingAnalyse/fetchTuneLoggingRender, lib/api.ts). Nothing
  // here writes it to storage or a log -- the pasted export and whatever
  // Analyse/Render made of it live in lib/logEveryRuleWork.svelte.ts, a
  // module-lifetime store rather than this component's own state, so
  // scrolling the deck away and back (Deck.svelte unmounts an
  // off-screen card's scene) does not throw the operator's work away.
  // It is still gone the moment the tab closes or reloads, which is
  // what the ephemerality note below states in the operator's own
  // words.
  //
  // The `TuneLogging*` names it imports keep theirs: they mirror the two
  // /api/tune-logging endpoints, and #1134 leaves those paths alone.
  import FailureLine from './FailureLine.svelte'
  import { themeLoader } from '../themes/loader.svelte'
  import { untrack } from 'svelte'
  import { appState } from '../lib/state.svelte'
  import { policyState } from '../lib/policy.svelte'
  import { coverageState } from '../lib/coverage.svelte'
  import { logEveryRuleNavState } from '../lib/logEveryRuleNav.svelte'
  import { logEveryRuleWorkState as work } from '../lib/logEveryRuleWork.svelte'
  import { fetchTuneLoggingAnalyse, fetchTuneLoggingRender } from '../lib/api'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import { downloadText } from '../lib/export'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import {
    countFilterRules,
    counterText,
    darkBoundaryKeys,
    everyPacketNote,
    exportProblem,
    groupRules,
    initialSelection,
    waitingMessage,
  } from '../lib/logEveryRule'
  import type { TuneLoggingAnalyseResponse, TuneLoggingRenderResponse, TuneLoggingRule } from '../lib/types'

  // The pushed tables the dark-boundary set is computed from -- the same
  // two refreshes Topography.svelte runs, so the "dark" this page sends
  // the server never disagrees with what the coverage lens painted.
  $effect(() => {
    policyState.refresh()
    coverageState.refresh()
  })

  // The pair that prompted this visit, from the topography's coverage
  // lens (contract §6: "passes that pair's key so it is pre-selected").
  // Read once on mount and cleared -- see tuneLoggingNav.svelte.ts's own
  // doc comment for why this is a separate slot from topologyNav's.
  let preselectedBoundary = $state<string | null>(null)

  // The router this component has already settled everything against.
  // null until it mounts. Compared rather than trusted: the picker, the
  // nav request and the single-device auto-pick all write work.device,
  // and only a change none of them has already handled needs clearing
  // up after.
  let reconciledDevice: string | null = null

  // The request tokens these two use live on work, not here -- see
  // logEveryRuleWork.svelte.ts. This component does not outlive a deck
  // scroll; a request in flight does.

  $effect(() => {
    const pending = logEveryRuleNavState.consume()
    if (!pending) return
    // Arriving for a different router than the one whose work is still
    // held. That work outlives this component now (see
    // logEveryRuleWork.svelte.ts), so without this the operator would
    // see the previous router's pasted export, and the rules analysed
    // from it, sitting under the new router's name -- and Render would
    // pair this device with that export, producing an .rsc built from
    // the wrong router's config. Same device, different boundary, is a
    // second look at work in progress and is kept.
    if (pending.device !== work.device) work.reset()
    work.device = pending.device
    preselectedBoundary = pending.boundaryKey
    // This effect has just reconciled everything to pending.device
    // itself, the export included. Say so, or the router-change effect
    // below sees a change it did not cause and clears the highlight
    // this line has just set.
    reconciledDevice = pending.device
  })

  // Device pick is only shown when there is a real choice to make
  // (contract §6: "device pick (if >1)"); the only known device is
  // picked for the operator otherwise.
  $effect(() => {
    if (!work.device && appState.devices.length === 1) work.device = appState.devices[0].id
  })

  // The router changed -- by the dropdown above all, which binds
  // straight to work.device and so passes none of the guards the nav
  // request does. work.adoptDevice decides what that means for the
  // export still being held; untrack keeps this watching the router
  // only, since adoptDevice writes the very state it reads.
  //
  // The two error lines go with it. They name what went wrong for the
  // router that was selected when Analyse or Render was pressed, so
  // leaving one up after a switch puts the old router's failure under
  // the new router's name -- the same wrong-router-on-screen fault as
  // the export itself, one line further down. They are cleared for any
  // router change, not only one that drops an export: an error about
  // router A is never about router B.
  $effect(() => {
    const device = work.device
    untrack(() => {
      // Only a change this effect has not already accounted for. Its
      // first run is the component mounting, which reconciles nothing
      // -- the deck remounts this card on every scroll past it, and
      // treating that as a router change would throw away the work
      // #1134 exists to keep.
      if (reconciledDevice === device) return
      const mounting = reconciledDevice === null
      reconciledDevice = device
      if (mounting) return

      work.adoptDevice()
      analyseError = null
      renderError = null
      flash.key = null
      // A request still in flight was asked about the router we have
      // just left. Retiring the tokens discards its answer wherever it
      // lands -- including in an instance of this card that has since
      // been unmounted -- so this view is no longer waiting on
      // anything.
      work.retireRequests()
      // The pre-selected pair came from a nav request naming the old
      // router. Another router's rules can reuse the same boundary key
      // -- "bridge|ether1" says nothing about which router it is on --
      // and the row would light up as the pair that prompted a visit
      // that never happened.
      preselectedBoundary = null
    })
  })

  // #1731, #1764: with the applied theme's `surfaces: 'separate'` the page is two panes (round 77); without it, Atlas
  // II's one card.
  const surfaces = $derived(themeLoader.parts?.surfaces === 'separate')

  let dragging = $state(false)
  let fileInput = $state<HTMLInputElement | null>(null)
  const ruleCount = $derived(work.exportText ? countFilterRules(work.exportText) : 0)
  // #1186: what is wrong with the text in the zone, said here rather
  // than left for Analyse to answer with the under-24h waiting line.
  const problem = $derived(exportProblem(work.exportText))

  // Which request this card is waiting on, or 0 for none. Whether it is
  // busy is derived from that rather than held beside it, so a retired
  // request cannot leave the button claiming work that is not
  // happening: retiring the token settles the label in the same move.
  let analysingToken = $state(0)
  const analysing = $derived(analysingToken !== 0 && analysingToken === work.analyseToken)
  let analyseError = $state<string | null>(null)

  let renderingToken = $state(0)
  const rendering = $derived(renderingToken !== 0 && renderingToken === work.renderToken)
  let renderError = $state<string | null>(null)
  const flash = new CopyFlash()

  // The one intake. Every door into the drop zone -- a dropped file, a
  // chosen file, a paste -- ends here, so a second export always lands
  // in exactly the state the first one did. The text and the router it
  // came from are stored together by work.take; only the two error
  // lines, which belong to this component, are cleared here.
  function take(text: string, name: string) {
    work.take(text, name)
    analyseError = null
    renderError = null
  }

  async function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    take(await file.text(), file.name)
    // Cleared so choosing the same file twice (after editing it outside
    // the browser) still fires a change event.
    input.value = ''
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault()
    dragging = false
    const file = e.dataTransfer?.files?.[0]
    if (file) {
      take(await file.text(), file.name)
      return
    }
    // Dragging a selection rather than a file: the text is the export
    // just as much as a file's contents are.
    const text = e.dataTransfer?.getData('text/plain')
    if (text) take(text, 'dragged text')
  }

  // Paste is listened for on the window, not on the zone: the zone's
  // click opens the file browser, so there is no way to focus it first
  // and "paste into it" the way an input would allow. Anything already
  // typing into a field of its own keeps its own paste -- including a
  // neighbouring deck card's, since the deck mounts more than the card
  // you are on.
  function onPaste(e: ClipboardEvent) {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return
    const text = e.clipboardData?.getData('text/plain')
    if (!text?.trim()) return
    e.preventDefault()
    take(text, 'pasted export')
  }

  $effect(() => {
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  // darkBoundaries mirrors Topography.svelte's own coverageOf: logged ->
  // observed, declared -> quiet, neither -> dark. Estate-wide, the same
  // scope the coverage lens itself draws in today.
  const darkBoundaries = $derived(darkBoundaryKeys(policyState.edges, new Set(coverageState.byKey.keys())))

  async function analyse() {
    if (!work.device || !work.exportText.trim() || problem || analysing) return
    // Clearing state when the picker moves is not enough on its own: a
    // request already in flight resolves afterwards, and without this
    // it wrote the old router's rules -- or its error -- onto the new
    // router's view, which is the same fault one beat later.
    const token = ++work.analyseToken
    analysingToken = token
    analyseError = null
    // api.ts's send() answers a dropped connection as an error string,
    // but anything the call can still throw (a 200 whose body is not
    // JSON) would otherwise skip everything below -- including the line
    // that frees the button, leaving it reading "Analysing…" for a
    // request that ended.
    let res: TuneLoggingAnalyseResponse | string
    try {
      res = await fetchTuneLoggingAnalyse({ device: work.device, export: work.exportText, darkBoundaries })
    } catch (err) {
      res = err instanceof Error ? err.message : String(err)
    }
    if (token !== work.analyseToken) return
    analysingToken = 0
    if (typeof res === 'string') {
      analyseError = res
      return
    }
    work.result = res
    work.selected = initialSelection(res.rules)
  }

  const grouped = $derived(work.result ? groupRules(work.result.rules) : { dark: [] as TuneLoggingRule[], other: [] as TuneLoggingRule[] })

  function toggle(id: number) {
    const next = new Set(work.selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    work.selected = next
  }

  async function render() {
    if (!work.device || work.selected.size === 0 || rendering) return
    // Same reason as analyse, and it matters more here: the result is
    // a file the operator downloads and pastes into a router, and a
    // stale one landing after a fresh one also resets resultSaved, so
    // the unsaved-work guard misreads what is on screen.
    const token = ++work.renderToken
    renderingToken = token
    renderError = null
    let res: TuneLoggingRenderResponse | string
    try {
      res = await fetchTuneLoggingRender({ device: work.device, export: work.exportText, selected: [...work.selected] })
    } catch (err) {
      res = err instanceof Error ? err.message : String(err)
    }
    if (token !== work.renderToken) return
    renderingToken = 0
    if (typeof res === 'string') {
      renderError = res
      return
    }
    work.renderResult = res
    work.resultSaved = false
  }

  // Download first, copy second (the record, contract §6): the page's
  // own command snippets overwrite the clipboard, so the file -- which
  // does not -- is the button that comes first.
  function download() {
    if (!work.renderResult) return
    downloadText(`${work.device}-logging.rsc`, work.renderResult.annotated)
    work.resultSaved = true
  }

  async function copy(text: string, label: string) {
    if (await flash.run(label, () => copyToClipboard(text))) work.resultSaved = true
  }

  // The guard (issue's own invariant list, "Warn on leave"): held only
  // while a rendered result exists that has been neither downloaded nor
  // copied, released the instant either happens -- see lib/export.ts's
  // download-a-blob precedent this page's own download() reuses.
  // leaveGuard (#1363) is what actually prompts on beforeunload now;
  // this just says whether that prompt should fire.
  $effect(() => {
    if (!work.renderResult || work.resultSaved) return
    leaveGuard.hold('log-every-rule-export')
    return () => leaveGuard.release('log-every-rule-export')
  })
</script>

{#snippet ruleRow(r: TuneLoggingRule)}
  {@const ct = work.result ? counterText(r, work.result.observing.since) : null}
  {@const epn = everyPacketNote(r)}
  <label class="rule-row" class:highlight={preselectedBoundary !== null && r.boundary === preselectedBoundary}>
    <input type="checkbox" checked={work.selected.has(r.id)} onchange={() => toggle(r.id)} />
    <span class="rule-main">
      <span class="rule-title">
        {r.chain} · {r.action} · {r.inInterface || 'any'} → {r.outInterface || 'any'}{r.comment ? ` — ${r.comment}` : ''}
        <!-- #1529: the name a render gives the rule, from the server. -->
        {#if r.prefix}<span class="rule-prefix">{r.prefix}</span>{/if}
      </span>
      <!-- #1230: said beside the rule rather than only in the docs, and
           this rule starts unticked whatever its boundary says. -->
      {#if epn}<span class="rule-warning">{epn}</span>{/if}
      {#if ct}<span class="rule-counter">{ct}</span>{/if}
    </span>
  </label>
{/snippet}

{#snippet rowsOf(list: TuneLoggingRule[])}
  {#if surfaces}
    {#if list.length > 0}<div class="lrows">
      {#each list as r (r.id)}
        {@render ruleRow(r)}
      {/each}
    </div>{/if}
  {:else}
    {#each list as r (r.id)}
      {@render ruleRow(r)}
    {/each}
  {/if}
{/snippet}

<!-- The lead and the 24-hour note: the first things on the page. -->
{#snippet intro()}
  <!-- The lead sentence, verbatim from #1134's ruling, and the
       first thing on the page: what you put in, what you get
       back, and what happens to it. -->
  <p class="lead">
    Drop in your router's export (<code>/export hide-sensitive</code>). You get it back with logging switched on
    for every firewall rule that is not logging yet, ready to paste into the router. Nothing you paste is stored.
  </p>

  <!-- #1186: the 24-hour gate, said before the operator hands
       anything over. It used to appear only after Analyse, as
       "watching for 0 hours" -- which arrives as a refusal, in a
       place where the operator has already done the work. -->
  <p class="note">
    Which rules are worth logging is worked out from 24 hours of watching the router. Until
    that has passed, this page can only say how far along it is.
  </p>
{/snippet}

<!-- Router pick, the drop zone, its notes and Analyse: what goes in. -->
{#snippet controls()}
  {#if appState.devices.length > 1}
    <div class="field lpick">
      <label for="ler-device">Router</label>
      <select id="ler-device" bind:value={work.device}>
        <option value="" disabled>Which router is this export from?…</option>
        {#each appState.devices as d (d.id)}
          <option value={d.id}>{d.name && d.name !== d.id ? `${d.name} (${d.id})` : d.id}</option>
        {/each}
      </select>
    </div>
  {/if}

  <!-- One control for all three ways in (#1134). The native
       file control is kept -- it is the only way to open the
       browser's own file chooser -- but never shown; the zone
       clicks it. -->
  <div class="field">
    <button
      type="button"
      class="drop"
      class:dragging
      class:filled={work.exportText.trim().length > 0}
      onclick={() => fileInput?.click()}
      ondragenter={(e) => {
        e.preventDefault()
        dragging = true
      }}
      ondragover={(e) => {
        e.preventDefault()
        dragging = true
      }}
      ondragleave={() => (dragging = false)}
      ondrop={onDrop}
    >
      {#if work.exportText.trim()}
        <span class="drop-picked">{work.exportName}</span>
        <span class="drop-sub">
          {ruleCount} firewall rule{ruleCount === 1 ? '' : 's'} in it — drop, click or paste another to replace
          it
        </span>
      {:else}
        <span class="drop-picked">Drop the export here</span>
        <span class="drop-sub">or click to choose a file, or paste it</span>
      {/if}
    </button>
    <input
      bind:this={fileInput}
      id="ler-file"
      class="sr-only"
      type="file"
      accept=".rsc,.txt,text/plain"
      tabindex="-1"
      aria-hidden="true"
      onchange={onFile}
    />

    <!-- #1186: text that cannot be an export is said so here,
         under the zone that took it, rather than after a round
         trip that could only answer with "watching for 0
         hours". The Analyse button below is held until it is
         sorted -- there is nothing for the server to find in
         text with no firewall rules in it. -->
    {#if problem}
      <p class="load-error">{problem}</p>
    {/if}

    <!-- The ephemerality sentence, verbatim from #435's issue
         body. #1134 moved it here, under the zone, as the
         footnote it always was rather than the headline.
         #895 reworded it once scheduled backups existed: "never
         stored" was true of this helper and only ever meant
         this helper, and leaving it at that would have read as
         a promise about a backup that is stored. So the
         sentence now says which of the two it is about, and
         names the other. -->
    <p class="note ephemeral">
      This helper stores nothing you paste — it runs through memory, and once you leave this page it is
      gone. Scheduled backups are a different thing: those are kept, with their secrets removed as they
      arrive, and you can annotate one from here too.
    </p>
  </div>

  {#if analyseError}<FailureLine verb="analyse" thing="the export" said={analyseError} />{/if}

  <button
    type="button"
    class:primary={!surfaces}
    class:act={surfaces}
    onclick={analyse}
    disabled={!work.device || !work.exportText.trim() || problem !== null || analysing}
  >
    {analysing ? 'Analysing…' : 'Analyse'}
  </button>
{/snippet}

<!-- What the analysis found, the render, and the commands: what comes back. -->
{#snippet back()}
  {#if work.result?.rejected}
    <p class="load-error">{work.result.rejected.reason}</p>
  {:else if work.result && !work.result.ready}
    <p class="observation waiting">
      <span class="dot" aria-hidden="true"></span>
      {waitingMessage(work.result.observing.hours)}
    </p>
  {:else if work.result}
    <div class="rules">
      {#if surfaces}
        <h3 class="ldark"><i class="hatch" aria-hidden="true"></i>crosses a dark connection — ticked by default</h3>
      {:else}
        <h4>crosses a dark connection — ticked by default</h4>
      {/if}
      {#if grouped.dark.length === 0}
        <p class="note">No forward rule crosses a dark connection here.</p>
      {/if}
      {@render rowsOf(grouped.dark)}

      {#if grouped.other.length > 0}
        <button type="button" class="ghost" onclick={() => (work.showOther = !work.showOther)}>
          {work.showOther ? 'Hide' : 'Show'} the other {grouped.other.length} rule{grouped.other.length === 1
            ? ''
            : 's'}
        </button>
        {#if work.showOther}
          {@render rowsOf(grouped.other)}
        {/if}
      {/if}
    </div>

    {#if renderError}<FailureLine verb="render" thing="the rules" said={renderError} />{/if}
    {#if surfaces}
      <!-- Round 77: the render row is one line of controls, the commands sit in a well with Copy inside it. -->
      <div class="lrender">
        <button type="button" class="act primary" onclick={render} disabled={rendering || work.selected.size === 0}>
          {rendering ? 'Rendering…' : `Render (${work.selected.size} selected)`}
        </button>
        {#if work.renderResult}
          {@const rr = work.renderResult}
          <span class="ldone">{rr.changed} rule{rr.changed === 1 ? '' : 's'} changed.</span>
          <span class="sp"></span>
          <button type="button" class="act" onclick={download}>Download {work.device}-logging.rsc</button>
          <button type="button" class="act" onclick={() => copy(rr.annotated, 'annotated')}>
            {flash.label('annotated', 'Copy the annotated export')}
          </button>
        {/if}
      </div>
      {#if work.renderResult}
        {@const rr = work.renderResult}
        <div class="lsheet">
          <button type="button" class="act" onclick={() => copy(rr.commands, 'commands')}>
            {flash.label('commands', 'Copy')}
          </button>
          <pre class="cmds">{rr.commands}</pre>
        </div>
      {/if}
    {:else}
      <button type="button" class="primary" onclick={render} disabled={rendering || work.selected.size === 0}>
        {rendering ? 'Rendering…' : `Render (${work.selected.size} selected)`}
      </button>

      {#if work.renderResult}
        {@const rr = work.renderResult}
        <div class="render-result">
          <p class="note">
            {rr.changed} rule{rr.changed === 1 ? '' : 's'} changed.
          </p>
          <!-- Download first, copy second -- the page's own copy
               buttons overwrite the clipboard, so the file (which
               does not) is the one to reach for first. -->
          <button type="button" class="primary" onclick={download}>
            Download {work.device}-logging.rsc
          </button>
          <button type="button" onclick={() => copy(rr.annotated, 'annotated')}>
            {flash.label('annotated', 'Copy the annotated export')}
          </button>
          <pre>{rr.commands}</pre>
          <button type="button" onclick={() => copy(rr.commands, 'commands')}>
            {flash.label('commands', 'Copy')}
          </button>
        </div>
      {/if}
    {/if}
  {:else if surfaces && appState.devices.length > 0}
    <p class="note">Nothing yet — analyse an export and the rules that cross a dark connection come back here.</p>
  {/if}
{/snippet}

<div class="page scrollbar op-page">
  <div class="opwrap">
    {#if surfaces}
      <!-- #1731: under Glass the page is two panes side by side (round 77), the export going in on the left and what
           comes back on the right. Atlas II keeps its one card. -->
      <div class="lcols">
        <div class="opanel lpane">
          <h2 class="lh">Your router's export</h2>
          {@render intro()}
          {#if appState.devices.length === 0}
            <p class="empty">No routers known yet — finish setup first, and this fills in on its own.</p>
          {:else}
            {@render controls()}
          {/if}
        </div>
        <div class="opanel lpane">
          <h2 class="lh">What comes back</h2>
          {@render back()}
        </div>
      </div>
    {:else}
      <div class="opanel">
        <div class="og">
          <h3>log every rule</h3>
          {@render intro()}
          {#if appState.devices.length === 0}
            <p class="empty">No routers known yet — finish setup first, and this fills in on its own.</p>
          {:else}
            {@render controls()}
            {@render back()}
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  /* The deck's operate-page frame (Fleet.svelte's own fields). */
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

  .op-page .opanel {
    width: 100%;
    max-width: 900px;
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
  }

  .og h3 {
    margin: 0 0 var(--space-6);
    font-size: var(--text-100);
    font-weight: 650;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .og {
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
  }

  .note {
    margin: 0;
    font-size: var(--text-125);
    line-height: 1.6;
    color: var(--fg-muted);
  }

  /* The lead sentence: page ink, a size up from the notes around it,
     because it is what the page is for. */
  .lead {
    margin: 0;
    max-width: 62ch;
    font-size: var(--text-140);
    line-height: 1.65;
    color: var(--fg);
  }

  /* A footnote since #1134, not the headline it used to be: the quiet
     register of every other .note, one size down again. */
  .note.ephemeral {
    font-size: var(--text-120);
    color: var(--fg-dim);
  }

  .empty {
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-10) 0;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .field label {
    font-size: var(--text-125);
    color: var(--fg-muted);
  }

  select {
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    color: var(--fg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-10);
    font-size: var(--text-130);
    align-self: flex-start;
  }

  /* The drop zone (#1134). The dashed edge is the app's own
     "something belongs here and does not yet" mark -- Entities' empty
     third slot and AddTopTalkerWidget's berth wear the same one -- on
     the elevated surface every other input here sits on. It is a real
     <button> so the keyboard reaches it, Enter opens the file browser
     and the a11y rules are satisfied without a role attribute. */
  .drop {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-5);
    min-height: 112px;
    padding: var(--space-18) var(--space-16);
    border: var(--stroke-1) dashed var(--border);
    border-radius: var(--radius-8);
    background: var(--bg-elevated);
    cursor: pointer;
    text-align: center;
    transition:
      border-color var(--motion-150),
      color var(--motion-150);
  }

  /* :not(:disabled) only to outweigh the generic button:hover rule
     below, which would otherwise win on specificity and grey the edge
     back down. */
  .drop:hover:not(:disabled),
  .drop.dragging:not(:disabled) {
    border-color: var(--accent);
  }

  /* Solid once it is holding something: the border stops asking. */
  .drop.filled:not(:disabled) {
    border-style: solid;
    border-color: var(--accent);
  }

  .drop-picked {
    font-size: var(--text-135);
    font-weight: 600;
    color: var(--fg);
  }

  .drop.filled .drop-picked {
    font-family: var(--font-mono);
    font-weight: 500;
  }

  .drop-sub {
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  /* The native file control, kept for the browser's own chooser and
     never shown (#1134). Not display:none: a hidden-by-display input
     cannot be clicked open in every engine. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  code {
    font-size: var(--text-115);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-3);
    padding: var(--space-1) var(--space-4);
  }

  button {
    align-self: flex-start;
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-13);
    font-size: var(--text-130);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
  }

  button:hover:not(:disabled) {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--bg);
    font-weight: 600;
  }

  button:disabled {
    opacity: 0.5;
  }

  .load-error {
    margin: 0;
    color: var(--reject);
    font-size: var(--text-130);
  }

  .observation {
    margin: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--space-8);
    font-size: var(--text-130);
    line-height: 1.5;
    padding: var(--space-9) var(--space-12);
    border-radius: var(--radius-6);
    border: var(--stroke-1) dashed var(--border);
    color: var(--fg-muted);
  }

  .dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: var(--radius-circle);
    background: var(--fg-muted);
    animation: pulse 1.8s var(--ease-in-out) infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
      opacity: 0.7;
    }
  }

  .rules {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }

  .rules h4 {
    margin: 0;
    font-size: var(--text-110);
    font-weight: 650;
    letter-spacing: var(--tracking-08);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .rule-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-10);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    padding: var(--space-8) var(--space-10);
    cursor: pointer;
  }

  .rule-row.highlight {
    border-color: var(--accent);
  }

  .rule-row input {
    margin-top: var(--space-2);
  }

  .rule-main {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  .rule-title {
    font-size: var(--text-130);
    color: var(--fg);
  }

  .rule-prefix {
    margin-left: var(--space-6);
    font-size: var(--text-115);
    color: var(--fg-muted);
    font-family: var(--font-mono);
  }

  .rule-counter {
    font-size: var(--text-115);
    color: var(--fg-muted);
    font-family: var(--font-mono);
  }

  /* #1230: the one line on this page that is a caution rather than a
     fact about the rule, so it is the only one that takes --warn. */
  .rule-warning {
    font-size: var(--text-115);
    color: var(--warn);
  }

  pre {
    margin: 0;
    align-self: stretch;
    padding: var(--space-12);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    font-size: var(--text-125);
    line-height: 1.6;
    overflow-x: auto;
    white-space: pre;
    color: var(--fg);
    user-select: all;
  }

  .render-result {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-8);
    border-top: var(--stroke-1) solid var(--border);
    padding-top: var(--space-12);
  }
</style>
