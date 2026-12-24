<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Step 3 · Paste once, and the router's turn (DESIGN.md, "The steps,
  // in detail"; #1383) -- ported from the prototype's pasteBody and
  // watchBody (docs/design/screens/wizard/round-15/wizard.js), the
  // track from track.js, and the two recoveries (refused sender,
  // ahead of review).
  //
  // The block is never hand-written here: wizardRun.blockSections reads
  // what POST /api/setup/commands already rendered
  // (wizardState.commands, kept current by Wizard.svelte's mint flow
  // and this step's own ingest-token effect below) and only orders and
  // numbers it. What the shell already provides: wizardRun.markCopied()
  // starts the router's turn; wizardRun.evidence carries every proof
  // the track and the observation line read; the footer's Next is
  // disabled until everything chosen has arrived (wizardRun.arrivedAll).

  import { fetchEvents } from '../../lib/api'
  import { copyToClipboard } from '../../lib/clipboard'
  import { CopyFlash } from '../../lib/copyFlash.svelte'
  import { formatTime } from '../../lib/format'
  import { TOKEN_EXPIRED_LINE, tokenExpired, type StepStatus } from '../../lib/setupsteps'
  import { wizardState } from '../../lib/wizard.svelte'
  import { wizardRun } from '../../lib/wizardRun.svelte'
  import { ENROL_USUAL_SECONDS, enrolTimer, enrolTimerInk } from '../../lib/wizardRun'
  import Track from './Track.svelte'

  const ev = $derived(wizardRun.evidence)
  // Before Copy the step is the paste; evidence only counts once the router's
  // turn has begun (stage 'watch').
  const live = $derived(wizardRun.stage === 'watch')
  const arrived = $derived(live && wizardRun.arrivedAll)
  const sections = $derived(wizardRun.blockSections)
  const blockText = $derived(wizardRun.blockText)
  const stations = $derived(wizardRun.trackStations)
  const latest = $derived(wizardRun.latestArrival)
  const certProblem = $derived(wizardRun.certificateProblem)

  // The push and backup sections need a persistent ingest token
  // (internal/api/ingest.go's bearer, distinct from the one-shot
  // enrolment marker Mint minted) to authenticate the router's own
  // posts -- see routeros.PushScript/BackupScript, embedded in
  // steps.schedule/steps.backup by POST /api/setup/commands. That
  // token is minted inside wizardRun.mint()/reroll() -- the
  // password-checked act -- never from a form toggle here: an API
  // credential must not be created by ticking Yes on The router before
  // the password step even runs. This step only reads what Mint
  // already put in wizardState.commands.

  // The wait for the enrol line (#1594, round 17 AV): a bar from the
  // certificate fetch, 0 to ENROL_USUAL_SECONDS. The clock only ticks
  // while it is running; landed, the bar stops where it is, and the clock
  // runs on only until the router gives up (gaveUp below).
  let nowMs = $state(Date.now())
  // The token's own expiry (#1578): the line turns to "Token expired" by
  // itself when the time passes, off one timer cleared with the component.
  let expiryNow = $state(new Date())
  const expiresAt = $derived(wizardState.enrolment?.expiresAt ?? '')
  // Only until the enrol line arrives: after that the token was used.
  const tokenGone = $derived(!!expiresAt && !ev.enrol && tokenExpired(expiresAt, expiryNow))
  $effect(() => {
    expiryNow = new Date()
    if (!expiresAt) return
    const left = new Date(expiresAt).getTime() - Date.now()
    if (!(left > 0)) return
    // A little late on purpose: a timer that fires a moment early would read
    // the token as still good, and nothing would look again.
    const id = setTimeout(() => (expiryNow = new Date()), left + 100)
    return () => clearTimeout(id)
  })
  // A Reroll and a new Copy restart the wait: it counts from the later of the
  // certificate fetch and the latest Copy.
  const timerFrom = $derived(
    ev.cert && wizardRun.copiedAt && Date.parse(wizardRun.copiedAt) > Date.parse(ev.cert) ? wizardRun.copiedAt : ev.cert,
  )
  const timer = $derived(live ? enrolTimer(timerFrom, ev.enrol, nowMs) : enrolTimer('', '', nowMs))
  // The router tries its push and backup for the usual time, whether or not
  // the enrol line landed inside it (#1606).
  const gaveUp = $derived(nowMs - Date.parse(timerFrom) > ENROL_USUAL_SECONDS * 1000)
  const waiting = $derived(live && !!ev.cert && !arrived && (!ev.enrol || !gaveUp))
  $effect(() => {
    if (!waiting) return
    nowMs = Date.now()
    const tick = setInterval(() => (nowMs = Date.now()), 1000)
    return () => clearInterval(tick)
  })
  const timerInk = $derived(enrolTimerInk(timer.fraction, timer.state))
  // The bar's minute marks and every sentence about the usual wait read
  // the one figure.
  const usualMinutes = Math.round(ENROL_USUAL_SECONDS / 60)
  const marks = Array.from({ length: usualMinutes + 1 }, (_, i) => ({
    at: (i * 60) / ENROL_USUAL_SECONDS,
    text: i === 0 ? '0' : `${i}m`,
  }))

  // What the router starts by itself once the enrol line is in.
  // A backup part the block left out is not started either.
  const backupIn = $derived(!!wizardRun.backup && !wizardRun.backupLeftOutWhy)
  const rest = $derived(
    wizardRun.push && backupIn
      ? 'its first push and backup'
      : wizardRun.push
        ? 'its first push'
        : backupIn
          ? 'its first backup'
          : '',
  )

  const restComes = $derived(rest.includes(' and ') ? 'they will come on their schedule' : 'it will come on its schedule')

  // The block shows in full until the certificate lights, then folds to
  // one line under the timer (round 17); Show the block opens it again.
  const folded = $derived(live && !!ev.cert)
  let showBlock = $state(false)

  // The stream of arriving lines (watchBody's own `stream`): the same
  // events endpoint the live view reads, narrowed to this router, never
  // a router-side read -- MikroView only reads what it has already
  // ingested.
  interface StreamLine {
    time: string
    pre: string
    text: string
  }
  let streamLines = $state<StreamLine[]>([])
  $effect(() => {
    if (wizardRun.stage !== 'watch' || !ev.enrol) {
      streamLines = []
      return
    }
    const device = wizardState.ledgerDevice
    let stale = false
    const poll = () => {
      fetchEvents({ device, limit: 6 })
        .then((result) => {
          if (stale) return
          streamLines = [...result.events].reverse().map((e) => ({
            time: formatTime(e.time),
            pre: e.ruleLabel,
            text: `${e.chain}: ${e.srcIp ?? ''}${e.srcPort ? ':' + e.srcPort : ''} → ${e.dstIp ?? ''}${e.dstPort ? ':' + e.dstPort : ''}`,
          }))
        })
        .catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 5000)
    return () => {
      stale = true
      clearInterval(timer)
    }
  })

  const flash = new CopyFlash()

  async function copy(key: 'paste' | 'again') {
    const ok = await flash.run(key, () => copyToClipboard(blockText))
    // The ledger line is kept (#1542); it records the first copy that
    // happened, and a second press does not move it.
    if (ok && !wizardRun.copied) wizardRun.markCopied()
  }

  let showReroll = $state(false)
  let rerollPass = $state('')

  function toggleReroll() {
    showReroll = !showReroll
    rerollPass = ''
    wizardState.enrolmentError = null
  }

  // From the long wait: back to the paste step, with the password field open.
  function rerollFromWait() {
    wizardRun.gotoStep(2)
    showReroll = true
    rerollPass = ''
    wizardState.enrolmentError = null
  }

  async function submitReroll() {
    if (!rerollPass) return
    const pass = rerollPass
    rerollPass = ''
    await wizardRun.reroll(pass)
    if (!wizardState.enrolmentError) showReroll = false
  }

  let showUseOther = $state(false)
  let useOtherPass = $state('')

  function toggleUseOther() {
    showUseOther = !showUseOther
    useOtherPass = ''
    wizardState.enrolmentError = null
  }

  async function submitUseOther() {
    if (!useOtherPass) return
    const pass = useOtherPass
    useOtherPass = ''
    await wizardRun.enrolAtOther(pass)
    if (!wizardState.enrolmentError) showUseOther = false
  }
</script>

{#snippet certWarning(p: StepStatus)}
  <!-- #1365: the certificate does not cover the address the block
       fetches from. The whole resulting tls.hosts list, not just
       the missing address, so pasting it only adds coverage. -->
  <div class="warnbox" aria-live="polite">
    <span>{p.detail}</span>
    <pre>{p.pasteBlock}</pre>
  </div>
{/snippet}

{#if arrived}
  <h3>{wizardRun.name} is sending.</h3>
  <p class="hint">Everything you chose has arrived; each station stands on evidence.</p>
{:else if wizardRun.stage === 'paste'}
  <h3>One paste.</h3>
  <p class="hint">
    {sections.length} parts — {sections.map((s) => s.title.toLowerCase()).join(', ')}. MikroView takes nothing from a router
    until its enrol line has arrived{rest
      ? `, so the router starts ${rest} in the background and keeps trying ${rest.includes(' and ') ? 'them' : 'it'} by itself`
      : ''}.
  </p>
{:else if !folded}
  <h3>Now paste it.</h3>
  <p class="hint">
    The block is on your clipboard, not on the router yet. Each part answers in its own time — every station that lights is
    something that arrived.
  </p>
{:else}
  <h3>The router’s turn.</h3>
  <p class="hint">
    The block is on the router. Each part answers in its own time — every station that lights is something that arrived.
  </p>
{/if}
<Track {stations} />
{#if live && latest}
  <div class="obs arrived">{latest.text}<small>{latest.small}</small></div>
{:else}
  <div class="obs waiting">{wizardRun.copied ? 'Copied. Waiting for the router — the certificate fetch comes first.' : 'Nothing has arrived yet. Copy, paste, and this line will say what the router did.'}</div>
{/if}
{#if timer.state !== 'idle' && !arrived}
  <div
    class="tm long {timer.state}"
    role="timer"
    aria-label="Waiting for the enrol line"
    style:--f={timer.fraction}
    style:--ink={timerInk}
  >
    <div class="tm-say">
      {#if timer.state === 'landed'}
        <b>The enrol line arrived after {timer.label}.</b>
        <span>
          {wizardRun.name} is enrolled and its lines are flowing.
          {#if rest && gaveUp}The router has stopped trying {rest}; {restComes}.
          {:else if rest}The router is still trying {rest} by itself; that station lights when it lands.{/if}
        </span>
      {:else if timer.state === 'over'}
        <b>{usualMinutes} minutes have passed, and no enrol line.</b>
        <span>
          {#if rest}The router has stopped trying {rest}; {restComes} once the router is enrolled. {/if}This page
          keeps waiting.
        </span>
      {:else}
        <b>Waiting for the enrol line.</b>
        <span>
          It can take up to {usualMinutes} minutes. The router keeps trying by itself — nothing to do, and nothing to paste
          again.
        </span>
      {/if}
    </div>
    <div class="tm-rail">
      <div class="tm-fill"></div>
      <div class="tm-head" class:end={timer.fraction > 0.94} class:start={timer.fraction < 0.04}>
        <b data-tm>{timer.label}</b>
      </div>
      {#each marks as m (m.text)}
        <i style:left="{m.at * 100}%"><em>{m.text}</em></i>
      {/each}
    </div>
  </div>
  {#if timer.state === 'over'}
    <div class="cautionbox longwait" aria-live="polite">
      {#if tokenGone}
        <p>
          <b>What to check</b> — the token has expired, so an enrol line that arrives now will be refused.
          <button type="button" class="linkish" onclick={rerollFromWait}>Reroll</button> to mint a new one and paste again.
        </p>
      {:else}
        <p>
          <b>What to check</b> — nothing is lost and nothing needs doing over{ev.tokenUntil ? `; the token is good until ${ev.tokenUntil}` : ''}.
        </p>
      {/if}
      <ol>
        <li>Read the terminal: a line in red there is where the block stopped; nothing after it ran.</li>
        <li>
          Look in the router’s own log for <span class="mono">mikroview-enrol</span>. If it is not there, paste the block
          again — Show the block has it.
        </li>
        <li>
          If it is there, the line is not reaching this host: check the logging action’s address and anything between that
          drops it. Lines from another address show here as refused.
        </li>
      </ol>
    </div>
  {/if}
{/if}
{#if certProblem}{@render certWarning(certProblem)}{/if}
{#if ev.refused}
  <div class="warnbox">
    <span>
      <b>Lines from {ev.refused} arrived without the enrol line and were refused.</b> If that is this router, its logging
      action is sending from another address — usually an older <span class="mono">remote</span> action, or a
      <span class="mono">src-address</span> left from a previous setup. Fix it on the router, then paste the last line of
      the block again:
    </span>
    <pre>{wizardRun.refusedFixWithEnrol}</pre>
    <span>
      Or, if {ev.refused} is the address it should send from:
      <button type="button" class="linkish" onclick={toggleUseOther}>enrol at {ev.refused} instead</button>.
    </span>
    {#if showUseOther}
      <div class="form single">
        <div class="v">
          <input
            type="password"
            bind:value={useOtherPass}
            placeholder="password"
            aria-label="Your password, to enrol at {ev.refused} instead"
            onkeydown={(e) => {
              if (e.key === 'Enter') submitUseOther()
            }}
          />
          {#if wizardState.enrolmentError}
            <p class="problem" aria-live="polite">{wizardState.enrolmentError}</p>
          {/if}
        </div>
      </div>
    {/if}
  </div>
{/if}
{#if ev.push && ev.ahead}
  <div class="cautionbox">
    <b>RouterOS {ev.version} is newer than these commands were reviewed on ({wizardRun.reviewedVersion}).</b> They ran and
    the push arrived. If anything reads wrong, this is the first suspect.
  </div>
{/if}
{#if !arrived}
  <!-- #1585: the instruction, the block and Copy stay on screen after Copy,
       until the certificate lights; then the block folds to one line
       (round 17), and Show the block brings it, and Copy again, back. -->
  {#if !folded}
    <div class="pastebox">
      <!-- No block (a failed re-enrol left none, #1636): no instruction,
           nothing to show and no Copy that would copy nothing. Reroll stays. -->
      {#if blockText}
        <p class="instr">
          Paste this into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script. The braces make the
          router read all of it before it runs any of it.
        </p>
        <pre class="script" aria-label="The block to paste">{blockText}</pre>
      {/if}
      <div class="copyrow">
        <!-- The label flips to "copied" for a moment (#1542); the control's
             name stays Copy so it can be found and pressed again. -->
        {#if blockText}
          <button
            type="button"
            class:primary={!live}
            aria-label={live ? 'Copy again' : 'Copy'}
            onclick={() => copy('paste')}>{flash.label('paste', live ? 'Copy again' : 'Copy')}</button
          >
          <span class="wiz-sr-only" role="status">{flash.key === 'paste' ? flash.label('paste', '') : ''}</span>
        {/if}
        {#if live && wizardRun.copiedAt}<span class="copied-at">Copied {formatTime(wizardRun.copiedAt)}</span>{/if}
        <span class="token-life">
          {#if tokenGone}{TOKEN_EXPIRED_LINE}{:else if ev.tokenUntil}Token good until {ev.tokenUntil} (15 minutes){/if}{#if !live}{ev.tokenUntil ? ' · ' : ''}<button type="button" class="linkish" onclick={toggleReroll}>Reroll</button>{/if}
        </span>
      </div>
    </div>
    {#if showReroll && !live}
      <div class="form single">
        <div class="v">
          <input
            type="password"
            bind:value={rerollPass}
            placeholder="password"
            aria-label="Your password, to reroll the token"
            onkeydown={(e) => {
              if (e.key === 'Enter') submitReroll()
            }}
          />
          {#if wizardState.enrolmentError}
            <p class="problem" aria-live="polite">{wizardState.enrolmentError}</p>
          {/if}
        </div>
      </div>
    {/if}
    {#if wizardRun.backupLeftOutWhy}
      <div class="cautionbox" aria-live="polite">
        <b>The backup part is left out</b> — {wizardRun.backupLeftOutWhy}. Open the drop box from step 1, The router, and
        the part appears here; or paste without it and set up backups later from Settings → router backups.
      </div>
    {/if}
  {:else}
    <div class="fold" class:shown={showBlock}>
      <div class="fold-h">
        <span class="fold-t"
          ><b>The block</b> · {sections.length} parts{wizardRun.copiedAt
            ? ` · copied ${formatTime(wizardRun.copiedAt)}`
            : ''}</span
        >
        <button type="button" class="linkish" aria-expanded={showBlock} onclick={() => (showBlock = !showBlock)}
          >{showBlock ? 'Hide the block' : 'Show the block'}</button
        >
      </div>
      {#if showBlock && blockText}
        <pre class="script" aria-label="The block to paste">{blockText}</pre>
        <div class="copyrow">
          <button type="button" aria-label="Copy again" onclick={() => copy('again')}>{flash.label('again', 'Copy again')}</button>
          <span class="wiz-sr-only" role="status">{flash.key === 'again' ? flash.label('again', '') : ''}</span>
          <span class="instr">Into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.</span>
        </div>
      {/if}
    </div>
  {/if}
{/if}
{#if ev.enrol}
  <div class="stream" aria-label="Lines arriving">
    {#each streamLines as l, i (i)}
      <div class="l"><span class="dim">{l.time}</span> <b>{l.pre}</b> {l.text}</div>
    {/each}
  </div>
{/if}
