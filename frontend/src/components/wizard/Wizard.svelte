<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The setup wizard as a full screen (#1381), replacing the modal
  // (SetupWizard.svelte, retired with this build). Built from
  // docs/design/screens/wizard/DESIGN.md, the ratified record -- where
  // it and the prototype disagree, the record wins.
  //
  // This is the shell: the bar (wordmark, chips as proofs arrive, the
  // live rate), the strip under it, the gated step rail, the body and
  // the footer. Each step's body is its own component under
  // ./wizard/, filled in by the step issues; the footer's controls are
  // wired here for every step, as the prototype's renderFoot has them.
  //
  // The model is still a claim ledger: every check is an observation --
  // MikroView never connects to a router (the invariant in docs/decisions/observe-never-probe.md) --
  // and the wizard is stateless beyond the evidence, so reopening shows
  // the ledger as it stands (wizardRun.begin()).
  //
  // Mounted once in App.svelte where the modal was: it covers the shell
  // while open, and the same doors open it -- auto-launch on the first
  // admin sign-in with no router sending, Admin ▸ Run setup…, Add a
  // router and Re-enrol… (all through wizardState).

  import { tick, untrack } from 'svelte'
  import { authState } from '../../lib/auth.svelte'
  import { appState } from '../../lib/state.svelte'
  import { fallState } from '../../lib/fall.svelte'
  import { wizardState } from '../../lib/wizard.svelte'
  import { wizardJourney } from '../../lib/wizardJourney.svelte'
  import { wizardRun } from '../../lib/wizardRun.svelte'
  import { announce, chipsFor, footSpec, railRows, stageOf, stripFor, type FootAction } from '../../lib/wizardRun'
  import FailureLine from '../FailureLine.svelte'
  import StepRouter from './StepRouter.svelte'
  import StepMint from './StepMint.svelte'
  import StepPaste from './StepPaste.svelte'
  import StepTune from './StepTune.svelte'
  import StepStand from './StepStand.svelte'
  import { blocklistState, showKeyPrompt } from '../../lib/blocklist.svelte'
  import { CopyFlash } from '../../lib/copyFlash.svelte'
  import { partsSummary } from '../../lib/blocklistBuild'
  import './wizard.css'

  // Steps land seconds to minutes apart (the push scheduler runs every
  // 20 minutes), so this polls rather than streaming -- and only while
  // the wizard is open.
  const POLL_MS = 5000

  const flash = new CopyFlash()
  const isAdmin = $derived(authState.state === 'authenticated' && authState.role === 'admin')

  // One read of the ledger on sign-in, whether or not the wizard is
  // ever opened: the surfaces that explain their own silence need the
  // marks (#490).
  $effect(() => {
    if (authState.state !== 'authenticated') return
    wizardState.refresh()
  })

  // The record's auto-launch: first admin sign-in with no router
  // sending, after the shell has painted (appState.initialLoadDone).
  $effect(() => {
    if (!isAdmin) return
    if (!appState.initialLoadDone || appState.fetchFailed) return
    // A sign-in's way in (#1386) decides the launch itself while it is
    // pending or playing; this rule resumes once it has let the door down.
    if (wizardJourney.pending || wizardJourney.active) return
    wizardState.maybeAutoLaunch(appState.devices.length > 0)
  })

  // The entrance: the rail, the body and the footer arrive by their own
  // transitions once the page stands (wizard.js's showWizard) -- unless
  // the way in (#1386) is driving: then the rows strike on when the
  // journey says so, and the bar's wordmark appears as the ride lands.
  let away = $state(true)
  let live = $state(false)

  // A fresh run every time the wizard opens; the answers go with the
  // walk they were given in.
  $effect(() => {
    if (!wizardState.open) {
      away = true
      live = false
      return
    }
    // untrack: begin() reads the evidence to place the run, and this
    // effect must not re-run (and re-reset the answers) on every poll.
    untrack(() => wizardRun.begin())
    // The ledger it placed the run from may be the one read at sign-in,
    // or when the wizard last closed (#1404): read it again, and place
    // the run once more on what it says -- unless the operator has
    // already answered something, which a re-place would throw away.
    // Only the bare Run setup… door: Add a router and Re-enrol… place
    // their walk on the door, not on the evidence.
    if (untrack(() => !wizardState.ledgerDevice && !wizardState.addingRouter)) {
      const placed = untrack(() => wizardRun.placement)
      wizardState.refresh().then(() => {
        if (wizardState.open && wizardRun.placement === placed) wizardRun.begin()
      })
    }
    if (untrack(() => wizardJourney.phase === 'in')) return
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f: () => void) => setTimeout(f, 0)
    raf(() => raf(() => {
      away = false
      live = true
    }))
  })

  // The way in's beats: the rail stands as its rows strike (4.55s), the
  // wordmark takes over as the ride lands (4.8s). The way out slides the
  // main away and takes the rail with it.
  $effect(() => {
    if (wizardJourney.phase !== 'in') return
    if (wizardJourney.rows) away = false
    if (wizardJourney.landed) live = true
  })
  // The footer strikes last (5.35s), after the form's rows: on the way
  // in it stays away past the rail's beat, until the journey's own.
  const footAway = $derived(away || (wizardJourney.phase === 'in' && !wizardJourney.foot))
  const goingOut = $derived(wizardJourney.phase === 'out')
  // The bar's wordmark goes as the ride leaves it on the way out and
  // comes back when the ride lands (an.js's wayOut: barwm opacity 0,
  // restored in landed). Otherwise two wordmarks stand for 3.7s.
  const barLive = $derived(live && (!goingOut || wizardJourney.landed))

  // While open: the ledger, the backups and the refused senders on one
  // cadence, then the run's own bookkeeping (the live rate).
  $effect(() => {
    if (!wizardState.open) return
    wizardState.refreshBackups()
    wizardState.refreshRefused()
    const timer = setInterval(() => {
      wizardState.refresh()
      wizardState.refreshBackups()
      wizardState.refreshRefused()
      wizardRun.poll()
    }, POLL_MS)
    return () => clearInterval(timer)
  })

  // Re-enrol… (#1592): evidence that lands after the run was placed
  // answers a choice still unanswered.
  $effect(() => {
    if (!wizardState.open || !wizardRun.reEnrol) return
    void wizardRun.evidence.push
    void wizardRun.evidence.backup
    untrack(() => wizardRun.adoptEvidence())
  })

  // The strip's boundaries come from the pushed rule tables, the same
  // read the fall makes (MikroView's own store, never the router).
  // Asked for once per open, once the push has arrived.
  let fallAsked = $state(false)
  $effect(() => {
    if (!wizardState.open) {
      fallAsked = false
      return
    }
    if (fallAsked || !evidence.push) return
    fallAsked = true
    fallState.refresh()
  })

  const answers = $derived(wizardRun.answers)
  const evidence = $derived(wizardRun.evidence)
  const step = $derived(stageOf(answers))
  const rows = $derived(railRows(answers, evidence))
  const chips = $derived(chipsFor(answers, evidence))
  const ticks = $derived(stripFor(evidence))
  // The tail's Copy counts the builder's block, as the page's does.
  const tailLists = $derived(blocklistState.data?.catalogue.filter((e) => blocklistState.choices[e.key]?.on).length ?? 0)
  const copyLabel = $derived.by(() => {
    const parts = blocklistState.block?.parts.length ?? 0
    if (!blocklistState.data || (!parts && tailLists > 0)) return ''
    return partsSummary(tailLists, parts)
  })
  // Bound as the page's own Copy is: the block's copy text, and a list on.
  const canCopy = $derived(!!blocklistState.block?.copyText && tailLists > 0)
  const foot = $derived(footSpec(answers, evidence, copyLabel, canCopy))

  // The tail's stage is the blocklist builder's body, fetched as its own
  // chunk the first time a walk opens it: most walks never do, and the
  // entry bundle stays inside its budget (check-bundle-budget.mjs).
  type BodyModule = typeof import('../blocklist/lazy')
  let bodyModule = $state<BodyModule | undefined>(undefined)
  let bodyFailed = $state(false)
  $effect(() => {
    // Leaving the step forgets a failure, so coming back tries afresh.
    if (step !== 'block') {
      bodyFailed = false
      return
    }
    if (bodyModule || bodyFailed) return
    import('../blocklist/lazy').then(
      (m) => (bodyModule = m),
      () => (bodyFailed = true),
    )
  })
  const announcement = $derived(announce(rows))

  // Close (#1586; DESIGN.md, "The bar and the strip"): the explicit way
  // out, from the bar's button or Esc. Nothing is undone or marked --
  // wizardState.close() is all of it -- and focus goes back to the
  // control that opened the wizard.
  let opener: HTMLElement | null = null
  $effect.pre(() => {
    // However the wizard closed (Close, Esc or Finish), forget the opener,
    // so the next open remembers its own.
    if (!wizardState.open) {
      opener = null
      return
    }
    const was = untrack(() => opener)
    const at = document.activeElement
    // Only remember a control outside the wizard, once per open.
    if (!was?.isConnected && at instanceof HTMLElement && at !== document.body && !at.closest('.wiz')) opener = at
  })
  function closeSetup() {
    const back = opener
    opener = null
    wizardState.close()
    if (back) tick().then(() => back.isConnected && back.focus())
  }
  // Esc does what Close does, from anywhere in the wizard -- except while
  // the drop box's password is unfolded (it folds itself on that Esc, and
  // the next one closes) and during the way in or out. Capture, so the
  // dialog is still in the DOM when this looks.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !wizardState.open) return
    if (wizardJourney.phase !== 'idle') return
    if (document.querySelector('.wiz .dbox')) return
    // An armed Forget on the last step disarms on this Esc (StepStand).
    if (document.querySelector('.wiz button.armed')) return
    closeSetup()
  }

  function act(a: FootAction) {
    switch (a) {
      case 'to-block':
        wizardRun.toBlock()
        break
      case 'block-back':
        wizardRun.blockBack()
        break
      case 'block-not-now':
        wizardRun.blockNotNow()
        break
      case 'block-copy':
        showKeyPrompt()
        flash.run('block-copy', () => wizardRun.blockCopy())
        break
      case 'router-next':
        wizardRun.routerNext()
        break
      case 'back-router':
        wizardRun.gotoStep(0)
        break
      case 'back-pass':
        wizardRun.gotoStep(1)
        break
      case 'mint':
        wizardRun.mint()
        break
      case 'to-tune':
        wizardRun.toTune()
        break
      case 'tune-skip':
        wizardRun.tuneSkip()
        break
      case 'to-done':
        wizardRun.toDone()
        break
      case 'another':
        wizardRun.another()
        break
      case 'finish':
        wizardRun.finish()
        break
      case 'none':
        break
    }
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

{#if wizardState.open}
  <div class="page wiz" class:live={barLive}>
    <div class="bar">
      <span class="wm">MIKRO<em>VIEW</em></span>
      <div class="chips">
        {#each chips as c, i (i)}
          <span class="att {c.kind}"><i></i>{c.text}</span>
        {/each}
      </div>
      <div class="right">
        {#if evidence.enrol}
          <span class="att logs"><i></i>live · {wizardRun.rate}/s</span>
          <span>{evidence.lines.toLocaleString()} lines</span>
        {:else}
          <span class="att"><i></i>no router yet</span>
        {/if}
      </div>
      <button type="button" class="wclose" aria-label="Close setup" title="Close setup (Esc). Admin ▸ Run setup… reopens it at the first step still waiting." onclick={closeSetup}>Close<span aria-hidden="true">✕</span></button>
    </div>
    <!-- The strip: one grey tick until the router speaks, green when
         logs flow, one tick per boundary in its lane once the push
         names them. The lane colour is set the way Fall.svelte sets
         its own ticks (a style: directive, which the CSP allows). -->
    <div class="striprow">
      <div class="ovstrip" aria-hidden="true">
        {#each ticks as t, i (i)}
          <span class="ovtick" class:on={t.on} class:dark={t.dark} style:background={t.lane || null}></span>
        {/each}
      </div>
    </div>
    <!-- The rail: five rows, gated. A step ahead of the furthest reached
         is locked -- dashed number, dim, disabled, titled with the
         reason. An earlier completed step is a real button while the run
         is still yours to change; once the router is answering nothing
         goes back. On the tail only Where setup stands is live, as Back.
         Each row carries its receipt in the ink of what it records
         (--ink, read by the done rules in wizard.css). -->
    <nav class="rail" class:away={away || goingOut} aria-label="Setup steps">
      <ol>
        {#each rows as r (r.id)}
          <li>
            <button
              type="button"
              class="step-row {r.state.cls}"
              class:locked={r.locked}
              class:current={r.current}
              disabled={!r.can}
              aria-current={r.current ? 'step' : 'false'}
              aria-disabled={r.locked ? 'true' : undefined}
              style:--ink={r.state.cls === 'done' && r.state.ink ? `var(--ink-${r.state.ink})` : null}
              title={r.id === 'block' && !r.state.cls.includes('done') ? 'Optional · first run only' : r.locked ? 'After the step before it' : undefined}
              onclick={() => (r.id === 'block' ? wizardRun.toBlock() : wizardRun.gotoStep(rows.indexOf(r)))}
            >
              <span class="step-n">{r.n}</span>
              <span class="step-text">
                <span class="step-title">{r.title}</span>
                {#if r.state.receipt}
                  <span class="step-receipt">{r.state.receipt}</span>
                {/if}
              </span>
            </button>
          </li>
        {/each}
      </ol>
    </nav>
    <div class="main" style:transform={goingOut ? `translateY(${-wizardJourney.slideY}px)` : null}>
      {#if step === 'block'}
        <!-- The first-run tail's stage (#1360): the builder's own body in
             the wizard's frame, as round 2's tail.html draws it. -->
        {#if bodyModule}
          {@const BuilderBody = bodyModule.BuilderBody}
          <BuilderBody variant="tail" />
        {:else if bodyFailed}
          <div class="chunk-failed" role="alert">
            <p>Could not load this step.</p>
            <button type="button" onclick={() => (bodyFailed = false)}>Try again</button>
          </div>
        {/if}
      {:else}
      <div class="body" class:away>
        {#if step === 'router'}
          <StepRouter />
        {:else if step === 'pass'}
          <StepMint />
        {:else if step === 'paste'}
          <StepPaste />
        {:else if step === 'tune'}
          <StepTune />
        {:else}
          <StepStand />
        {/if}
      </div>
      {/if}
      <div class="foot" class:away={footAway}>
        {#if foot.left}
          <button type="button" class:primary={foot.left.primary} disabled={foot.left.disabled} onclick={() => act(foot.left!.action)}>
            {foot.left.label}
          </button>
        {/if}
        {#each foot.leftMore ?? [] as b (b.action)}
          <button type="button" class:primary={b.primary} disabled={b.disabled} onclick={() => act(b.action)}>
            {b.label}
          </button>
        {/each}
        {#if step === 'block' && wizardRun.blockNotNowFailed}
          <div class="fhint"><FailureLine verb="save" thing="your choice" said={wizardRun.blockNotNowError} /></div>
        {:else}
          <span class="fhint">{foot.hint}</span>
        {/if}
        {#each foot.right as b (b.action + b.label)}
          <button type="button" class:primary={b.primary} disabled={b.disabled} onclick={() => act(b.action)}>
            {flash.label(b.action, b.label, { copied: 'Copied', failed: 'copy failed' })}
          </button>
        {/each}
      </div>
    </div>
  </div>
  <p class="wiz-sr-only" role="status">{announcement}</p>
{/if}

<style>
  .chunk-failed {
    padding: var(--space-24);
    color: var(--fg);
    font-size: var(--text-130);
  }

  .chunk-failed p {
    margin: 0 0 var(--space-8);
    color: var(--reject);
  }
</style>
