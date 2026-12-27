<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Shared shell for the two pre-app states (setup/login) -- both are a
  // centered form, differing only in title, submit label, and what
  // happens on submit. Not a modal: this replaces App.svelte's entire
  // main content, same as Metrics being an independent view rather than
  // an overlay.
  //
  // This is the ratified door (#645, round 5's v3 amended by round 5's
  // fourth batch, restated unchanged in round 29's final walkthrough):
  // one sub-second, Orbit-speed beat -- the fall rains across the whole
  // screen behind the form, masked out of the centre so it never
  // crosses the login elements; the amber draws as a thin (1.5px) box
  // framing the wordmark; credential fields are underlined, not boxed.
  // After a sign-out (reverseBeat below) the box strikes on where the
  // exit's sign went out (#1573).
  import { onMount, tick, untrack } from 'svelte'
  import { authState } from '../lib/auth.svelte'
  import { passkeysUsableAt } from '../lib/passkeys.svelte'
  import Fullfall from './Fullfall.svelte'
  import { wizardJourney } from '../lib/wizardJourney.svelte'
  import { reducedMotion } from '../lib/wizardJourney'
  import { doorMeasure, hangTop, rememberDoor } from '../lib/doorPlace'

  // The way in (#1386): while the journey plays, the door is held over
  // the shell and its stack slides away (journey.css, .screen.in); the
  // rain fades and the wordmark's box gives way to the riding copy.
  const wayIn = $derived(wizardJourney.phase === 'in')

  let {
    title = '',
    subtitle = '',
    submitLabel = '',
    onsubmit,
    confirmPassword = false,
    ssoAvailable = false,
    // #646's first-run flow (scope note on #645): on a virgin instance
    // with no account yet, the door shows this same chrome but the
    // submit button's place holds an Enter button leading into the
    // untouched account-creation form -- AuthSetup.svelte toggles
    // between gate and its ordinary form, this component only renders
    // whichever is asked for.
    gate = false,
    onEnter,
    // The gate's button label, and #1252's other use of the gate: the
    // first-run confirmation shown when the admin account has been
    // created and there is no SSO to forward to. Same chrome, a title
    // and a line of explanation above the button instead of nothing --
    // the ratified door itself passes neither, so it is unchanged.
    enterLabel = 'Enter',
    // Set by AuthLogin when this mount follows a sign-out (see
    // authState.consumeJustSignedOut()): the box strikes on like a tube,
    // then the fields rise and the rain comes up (#1573, `.reverse`).
    reverseBeat = false,
    // #1251's forced change: the same door, with the account field gone.
    // The person is already signed in -- with a one-time code an
    // administrator read out to them -- so there is nobody to name; all
    // that is left is choosing a password of their own. The confirm
    // field comes with it, since a password typed once and never used
    // again until the next sign-in is the worst case for a typo.
    passwordOnly = false,
    // #1249's second step: the account and password fields are both gone
    // -- login() already carried them, and correct -- leaving one box for
    // a code from the app (or a recovery code; the server tells them
    // apart, this box doesn't). onSubmitFactor is a distinct prop rather
    // than reusing onsubmit(username, password) with the code smuggled
    // into one of those slots: a call whose two positional arguments no
    // longer mean what they say is a trap for whoever edits this next.
    factorOnly = false,
    onSubmitFactor,
    // #1415's first run (docs/design/screens/setup-code/DESIGN.md): the
    // create-account form also asks for the one-time setup code from
    // MikroView's log, first, above the account field. Submitted through
    // its own onSubmitSetup for the same reason onSubmitFactor is a
    // distinct prop. Reuses the code state below; never set together
    // with factorOnly.
    setupCode = false,
    onSubmitSetup,
    // #1250: the passkey alternative to onSubmitFactor above, for the
    // same pending login -- a distinct prop for the same reason
    // onSubmitFactor already is one (see its own comment): the primary
    // button in 'passkey' mode below fires this directly, with no code
    // to carry.
    onLoginWithPasskey,
    // #1446: the sign-in just made was held, by a password or through SSO
    // -- said in a block over the ordinary password form, not in red:
    // nothing the person entered was wrong.
    held = '',
    // #1446: the held sign-in a passkey settles. Set, this replaces every
    // field; onProve runs the passkey, on a click only, as
    // onLoginWithPasskey does.
    prove = null,
    onProve,
    // #1446: the one-time code from MikroView's log, offered under both.
    onEscape,
    // #1573: the sign-in door's own placement. The stack hangs from a top
    // worked out once from the plain password form (lib/doorPlace.ts), so
    // the wordmark's box never moves when the fields under it change.
    // Only the sign-in door asks for it; the other screens centre as
    // they always did.
    hung = false,
  }: {
    title?: string
    subtitle?: string
    submitLabel?: string
    onsubmit?: (username: string, password: string) => Promise<string | null>
    confirmPassword?: boolean
    // ssoAvailable: whether the backend has OIDC/SSO configured (see
    // authState.ssoAvailable) -- renders a secondary "Sign in with SSO"
    // link below the form. A plain <a>, not a button/fetch call: this
    // has to be a real top-level browser navigation for the OAuth
    // redirect to work at all, so clicking it leaves the SPA entirely.
    ssoAvailable?: boolean
    gate?: boolean
    onEnter?: () => void
    enterLabel?: string
    reverseBeat?: boolean
    passwordOnly?: boolean
    factorOnly?: boolean
    onSubmitFactor?: (code: string) => Promise<string | null>
    setupCode?: boolean
    // forgetPassword empties both password fields; a caller that has
    // finished with the password calls it so the form keeps no copy a
    // moment longer than it must (#1202 U10).
    onSubmitSetup?: (
      setupCode: string,
      username: string,
      password: string,
      forgetPassword: () => void,
    ) => Promise<string | null>
    onLoginWithPasskey?: () => Promise<string | null>
    held?: '' | 'password' | 'sso'
    prove?: { via: 'password' | 'sso'; origin?: string } | null
    onProve?: () => Promise<string | null>
    onEscape?: (code: string) => Promise<string | null>
    hung?: boolean
  } = $props()

  // A password-only door always confirms; every other one does as its
  // caller asks. factorOnly needs neither field this drives.
  const needsConfirm = $derived((confirmPassword || passwordOnly) && !factorOnly)

  let username = $state('')
  let password = $state('')
  let passwordConfirm = $state('')
  let code = $state('')
  let error = $state<string | null>(null)
  let submitting = $state(false)
  // #1573: "Please wait…" only once the answer has taken longer than 400 ms;
  // the button is disabled from the moment of submitting either way.
  let slow = $state(false)
  let slowTimer: ReturnType<typeof setTimeout> | undefined
  function beginWait() {
    submitting = true
    slow = false
    clearTimeout(slowTimer)
    slowTimer = setTimeout(() => (slow = true), 400)
  }
  function endWait() {
    clearTimeout(slowTimer)
    slow = false
    submitting = false
  }
  // Requires clicking through to a separate warning screen rather than
  // reacting to one click on the form -- this is a permanent, only-
  // CLI-reversible decision (see the plan's "informed choice, not
  // accidental click" requirement).

  // #1250: the door's three ways past a pending login -- a passkey (the
  // primary button, fired only by a click, never on mount: Safari
  // requires a real user gesture for the prompt), the authenticator app
  // (the existing code box), or a recovery code (the same box,
  // relabelled). authState.pendingSecondFactor/pendingPasskeyOrigin are
  // login()'s own answer for *this* pending login -- read directly here,
  // the same way this component already reads authState.ssoError, rather
  // than threading two more props through AuthLogin for values that
  // never change once this screen is up.
  const passkeyOffered = $derived(
    factorOnly &&
      authState.pendingSecondFactor.includes('passkey') &&
      passkeysUsableAt(authState.pendingPasskeyOrigin),
  )
  const totpOffered = $derived(factorOnly && authState.pendingSecondFactor.includes('totp'))
  // The design's empty-list case: an account whose only factor is a
  // passkey made for a different address has nothing usable at all --
  // said in words, not left for the operator to guess from an otherwise
  // ordinary code box.
  const noFactorUsable = $derived(factorOnly && authState.pendingSecondFactor.length === 0)
  // A passkey listed for this login but this browser/address can't use
  // it -- the design's other named case, with its own explanatory line
  // and link rather than simply omitting the button.
  const passkeyUnreachable = $derived(
    factorOnly && authState.pendingSecondFactor.includes('passkey') && !passkeyOffered,
  )

  // untrack: this is a one-time initial pick, not a live subscription --
  // once the operator has switched ways, a later re-render must not snap
  // it back (see the comment above on why this is local state at all).
  let factorWay = $state<'passkey' | 'totp' | 'recovery'>(
    untrack(() => (passkeyOffered ? 'passkey' : totpOffered ? 'totp' : 'recovery')),
  )

  // firePasskey is the passkey mode's own action, wired to the "Use your
  // passkey" button rather than the form's submit -- there is no field
  // for it to carry, only the click itself.
  //
  // #1345 R4-F3: the "instead" links stay live while a request is out
  // (the passkey prompt can sit open indefinitely), so a result can land
  // after the operator has switched ways. Its error is only shown if the
  // way it was sent from is still the one on screen -- otherwise it
  // would appear under a control that never sent it.
  async function firePasskey() {
    error = null
    submitting = true
    const result = await onLoginWithPasskey?.()
    submitting = false
    if (result && factorWay === 'passkey') error = result
  }

  // ---- #1446: a held sign-in ----
  // After SSO the address of this account's passkeys is not known, so the
  // button is offered and the browser answers for itself.
  const proveUnreachable = $derived(!!prove?.origin && !passkeysUsableAt(prove.origin))
  // Escape codes are only written for a password sign-in, so the note
  // depends on how this one was made.
  const heldVia = $derived(prove?.via ?? held)
  let escapeOpen = $state(false)
  let escapeCode = $state('')
  // Beside `error`, not in it: the code sits in its own fold, and what was
  // wrong with it is said there. One of the two shows at a time.
  let escapeError = $state<string | null>(null)
  let escaping = $state(false)

  async function fireProve() {
    error = null
    escapeError = null
    submitting = true
    const result = await onProve?.()
    submitting = false
    if (result) error = result
  }

  async function openEscape() {
    escapeOpen = true
    await tick()
    formEl?.querySelector<HTMLInputElement>('.escape input')?.focus({ preventScroll: true })
  }

  async function sendEscape() {
    if (submitting) return
    error = null
    escapeError = null
    if (!escapeCode) {
      escapeError = "Enter the escape code from MikroView's log."
      return
    }
    escaping = true
    submitting = true
    const result = await onEscape?.(escapeCode)
    submitting = false
    escaping = false
    if (result) escapeError = result
  }

  // The field is inside the sign-in form, whose Enter sends the password.
  function escapeKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    void sendEscape()
  }

  async function handleSubmit(e: Event) {
    e.preventDefault()
    if (prove) return
    error = null
    escapeError = null

    if (factorOnly) {
      if (!code) {
        error = factorWay === 'recovery' ? 'Enter a recovery code.' : 'Enter the code from your app.'
        return
      }
      const sentFrom = factorWay
      beginWait()
      const result = await onSubmitFactor?.(code)
      endWait()
      if (result && factorWay === sentFrom) error = result
      return
    }

    // #1187: the form carries novalidate, so an empty field is answered
    // here rather than by the browser's own bubble -- that bubble was
    // worded by the engine, in the browser's language rather than the
    // app's, and pointed at a field the error line below already covers.
    // The `required` attributes stay: they are what tells assistive tech
    // the fields are not optional, and they no longer trigger the bubble.
    //
    // #1415: the setup code is checked first, before the account -- the
    // server checks it before anything else too.
    if (setupCode && !code) {
      error = "Enter the setup code from MikroView's log."
      return
    }
    if (!passwordOnly && !username) {
      error = 'Enter your account name.'
      return
    }
    if (!password) {
      error = passwordOnly ? 'Choose a new password.' : 'Enter your password.'
      return
    }
    if (needsConfirm && !passwordConfirm) {
      error = 'Type the password a second time to confirm it.'
      return
    }

    if (needsConfirm && password !== passwordConfirm) {
      error = 'Passwords do not match.'
      return
    }

    beginWait()
    const forgetPassword = () => {
      password = ''
      passwordConfirm = ''
    }
    const result = setupCode ? await onSubmitSetup?.(code, username, password, forgetPassword) : await onsubmit?.(username, password)
    endWait()
    if (result) error = result
    // #1446: held again. The step is the same one, so nothing below clears
    // the fields for it.
    else if (authState.held) clearFields()
  }

  function clearFields() {
    username = ''
    password = ''
    passwordConfirm = ''
    code = ''
    error = null
    escapeOpen = false
    escapeCode = ''
    escapeError = null
    void tick().then(() => formEl?.querySelector('input')?.focus({ preventScroll: true }))
  }

  // ---- #1573: one screen across the steps ----
  // AuthLogin keeps one screen mounted and changes these props as the
  // sign-in moves on (password, code, set a new password). The box and
  // the rain stay; only what is under the box changes. Port of the
  // ratified mock-up's change(): the old fields fade out over 120 ms, then
  // the new step's fade in (round-8 way-in.js / way-in.css).
  const stepKey = $derived(gate ? 'gate' : prove ? 'prove' : factorOnly ? 'factor' : passwordOnly ? 'new-password' : held ? 'held' : 'form')
  let prevKey = untrack(() => stepKey)
  let screenEl: HTMLDivElement
  let boxEl: HTMLDivElement
  let wmEl: HTMLSpanElement
  let stackEl: HTMLDivElement
  let colEl = $state<HTMLDivElement>()
  let formEl = $state<HTMLFormElement>()
  let entering = $state(false)
  let ghost: HTMLElement | null = null
  let ghostTimer: ReturnType<typeof setTimeout> | undefined
  let enterTimer: ReturnType<typeof setTimeout> | undefined

  $effect.pre(() => {
    const key = stepKey
    if (key === prevKey) return
    prevKey = key
    untrack(() => {
      // The old fields, as they are now: a copy fades out where they were
      // while the real ones, already the new step's, wait and fade in.
      // Typed values are not copied (cloneNode copies markup only).
      if (!reducedMotion() && formEl && colEl) {
        ghost?.remove()
        const g = formEl.cloneNode(true) as HTMLElement
        g.classList.add('ghost')
        g.setAttribute('aria-hidden', 'true')
        g.setAttribute('inert', '')
        g.querySelectorAll('.sr-only').forEach((n) => n.remove())
        g.querySelectorAll('input, button').forEach((n) => n.setAttribute('tabindex', '-1'))
        // Where the form stood, whatever lines sit above it in the column.
        g.style.top = `${formEl.offsetTop}px`
        colEl.append(g)
        ghost = g
        clearTimeout(ghostTimer)
        ghostTimer = setTimeout(() => {
          g.remove()
          if (ghost === g) ghost = null
        }, 120)
        entering = true
        clearTimeout(enterTimer)
        enterTimer = setTimeout(() => (entering = false), 120 + 220)
      }
      // A fresh step starts as a fresh screen did: nothing typed carries over.
      clearFields()
      escaping = false
      endWait()
      factorWay = passkeyOffered ? 'passkey' : totpOffered ? 'totp' : 'recovery'
    })
  })

  // ---- #1573: the box never moves ----
  // Port of the mock-up's hang(): the stack's top is fixed from the plain
  // password form's height (measured once), so a taller step grows
  // downwards and the box stays put. The rule lives in lib/doorPlace.ts.
  let hangPx = $state<number | null>(null)
  let restH = 0
  function rehang() {
    if (hung && restH > 0) hangPx = hangTop(window.innerHeight, restH)
  }
  onMount(() => {
    if (!hung) return
    if (stepKey === 'form' && stackEl.offsetHeight > 0) {
      restH = stackEl.offsetHeight
      rememberDoor({ restH, boxH: boxEl.offsetHeight, wmW: wmEl.offsetWidth })
    } else {
      restH = doorMeasure().restH
    }
    rehang()
    window.addEventListener('resize', rehang)
    return () => window.removeEventListener('resize', rehang)
  })

  $effect(() => () => {
    clearTimeout(slowTimer)
    clearTimeout(ghostTimer)
    clearTimeout(enterTimer)
  })
</script>

{#snippet passkeysElsewhere(origin: string | undefined)}
  <p class="subtitle-note">
    Your passkeys work at <a href={origin}>{origin}</a>
    -- open MikroView there (you'll enter your password again), or use another way in below.
  </p>
{/snippet}

<!-- data-void: the door is always the void (#645). The ratified scene
     -- round 29's door, "the fall rains over the whole void" -- was
     accepted against the dark ground, and the sign-in is the one screen
     whose job is that identity: night outside, the operator's own view
     once they enter. app.css's [data-void] rule re-declares the dark
     token block on this subtree. -->
<div class="screen" class:hung class:reverse={reverseBeat} class:in={wayIn} data-void>
  <!-- The fall, rained across the whole void behind the door -- never
       over the login elements: the shared layer's `door` mask carves
       the centre out entirely (round 5 fourth batch). Fullfall.svelte
       carries the strokes, the CSP lesson and the reduced-motion rule
       (extracted under #1214; the enrolment door rains the same
       weather). -->
  <Fullfall mask="door" />

  <div
    class="stack"
    bind:this={stackEl}
    style:top={hung && hangPx !== null ? `${hangPx}px` : null}
    style:transform={wayIn ? `translateY(${-wizardJourney.slideY}px)` : null}
  >
    <!-- The amber 1.5px box framing the wordmark (round 5 third batch,
         "v2 accepted... the amber draws as a thin box... instead of the
         underline"). Replaces the pre-door top-left corner lockup --
         this page is the door, not a scene carrying SceneBar's chrome. -->
    <div class="wm-box" class:gone={wayIn} bind:this={boxEl}><span class="wm" bind:this={wmEl}>MIKRO<em>VIEW</em></span></div>

    {#if gate}
      <div class="col">
        {#if title}
          <h1>{title}</h1>
        {/if}
        {#if subtitle}
          <p class="subtitle">{subtitle}</p>
        {/if}
        <button type="button" class="submit-btn" onclick={() => onEnter?.()}>{enterLabel}</button>
      </div>
    {:else}
      <div class="col" bind:this={colEl}>
        {#if authState.ssoError}
          <p class="error">{authState.ssoError}</p>
        {/if}
        {#if authState.signInTimedOut}
          <!-- #1249's pending-factor step falling back here on
               PENDING_LOGIN_EXPIRED (see AuthState.pendingFactorFailed) --
               the code box's own session died of old age, not a wrong
               code, so the word for it lives beside ssoError's, on the
               form this falls back to rather than in the code box that
               is gone by the time this shows. -->
          <p class="error">
            Your sign-in timed out -- {authState.signInTimedOutVia === 'sso' ? 'sign in again' : 'enter your password again'}.
          </p>
        {/if}

        <form class="form-body" class:entering bind:this={formEl} onsubmit={handleSubmit} novalidate>
          <!-- No heading on the door itself: the framed wordmark is the
               title (the round-29 scene carries none). Setup still
               passes one -- that form explains itself. -->
          {#if title}
            <h1>{title}</h1>
          {/if}
          {#if subtitle}
            <p class="subtitle">{subtitle}</p>
          {/if}

          {#if prove}
            <p class="held" role="status">
              <b>Prove it's you.</b>
              {prove.via === 'sso' ? 'Your SSO sign-in went through' : 'Your password and code were right'}, but MikroView
              doesn't recognise this browser or place on your account. Your passkey settles it.
            </p>
            {#if proveUnreachable}
              {@render passkeysElsewhere(prove.origin)}
            {:else}
              <button type="button" class="submit-btn" disabled={submitting} onclick={fireProve}>
                {submitting && !escaping ? 'Waiting…' : 'Use your passkey'}
              </button>
            {/if}
          {:else if factorOnly}
            <!-- #1250: the design's two named cases where the ordinary
                 code box is not the whole story -- said in words, above
                 whichever control (the passkey button or the code/
                 recovery box) is actually offered. -->
            {#if noFactorUsable}
              <p class="subtitle-note">
                This account's passkeys were made for a different web address. Enter one of your
                recovery codes to finish signing in.
              </p>
            {:else if passkeyUnreachable}
              {@render passkeysElsewhere(authState.pendingPasskeyOrigin)}
            {/if}

            {#if factorWay === 'passkey'}
              <!-- Fired only by this click -- never on mount -- because
                   Safari requires a real user gesture before it will show
                   the platform prompt at all. -->
              <button type="button" class="submit-btn" disabled={submitting} onclick={firePasskey}>
                {submitting ? 'Waiting…' : 'Use your passkey'}
              </button>
            {:else}
              <!-- #1249: one box, doing double duty as the TOTP code and
                   the recovery-code field -- the server is what tells
                   them apart. The links below only change what this
                   field asks for and how it is typed, never which
                   request goes out. -->
              <label>
                <span class="sr-only">{factorWay === 'recovery' ? 'recovery code' : 'code'}</span>
                <input
                  type="text"
                  inputmode={factorWay === 'recovery' ? 'text' : 'numeric'}
                  autocomplete="one-time-code"
                  placeholder={factorWay === 'recovery' ? 'recovery code' : '6-digit code'}
                  bind:value={code}
                  required
                />
              </label>
            {/if}
          {:else}
            {#if held}
              <p class="held" role="status">
                <b>Your sign-in was held.</b>
                Everything you entered was right, but MikroView doesn't recognise this browser or place on your account, so
                it stopped here.
              </p>
              <p class="subtitle-note">
                Ask an admin to allow your next sign-in, then sign in again within ten minutes. Or use a browser and
                place you've signed in from before.
              </p>
            {/if}

            {#if setupCode}
              <!-- #1415: the note before the field, because the
                   operator looks for the thing before they type it; the
                   field first, above account, because proof of host
                   access is the key to this door. Letters and digits,
                   so neither numeric input nor one-time-code autofill,
                   and no reformatting: the server takes it with or
                   without dashes, in either case. -->
              <p class="subtitle-note">
                It's in MikroView's log from when it last started (docker compose logs mikroview), on the line
                that says “create the first admin with setup code”. Lost it? Restart MikroView and it prints a new
                one.
              </p>
              <label>
                <span class="sr-only">setup code</span>
                <input
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="setup code"
                  bind:value={code}
                  required
                />
              </label>
            {/if}

            <!-- "account" / "password" is the ratified scene's own copy
                 (round 15 amended its "passphrase"; "account" stood), and
                 it sits inside the field as the mockup draws it (owner,
                 2026-08-30). The <label> stays for assistive tech,
                 visually hidden -- the placeholder is presentation, not
                 the accessible name. -->
            {#if !passwordOnly}
              <label>
                <span class="sr-only">account</span>
                <input type="text" autocomplete="username" placeholder="account" bind:value={username} required />
              </label>
            {/if}

            <label>
              <span class="sr-only">{passwordOnly ? 'new password' : 'password'}</span>
              <input
                type="password"
                autocomplete={needsConfirm ? 'new-password' : 'current-password'}
                placeholder={passwordOnly ? 'new password' : 'password'}
                bind:value={password}
                required
              />
            </label>

            {#if needsConfirm}
              <label>
                <span class="sr-only">confirm password</span>
                <input type="password" autocomplete="new-password" placeholder="confirm password" bind:value={passwordConfirm} required />
              </label>
            {/if}
          {/if}

          {#if error}
            <p class="error">{error}</p>
          {/if}

          {#if prove}
            <p class="subtitle-note">
              No passkey with you? Ask an admin to allow your next sign-in, then sign in again within ten minutes. Or
              use a browser and place you've signed in from before.
            </p>
          {:else if !(factorOnly && factorWay === 'passkey')}
            <button type="submit" class="submit-btn" disabled={submitting}>{slow ? 'Please wait…' : submitLabel}</button>
          {/if}

          {#if factorOnly && !noFactorUsable}
            <!-- #1250: "switching between the three is client-side state
                 only" (the design's own words) -- each link just moves
                 factorWay, the pending cookie carries the login the rest
                 of the way regardless of which one is picked. -->
            {#if factorWay !== 'passkey' && passkeyOffered}
              <button type="button" class="link-btn" onclick={() => (factorWay = 'passkey')}>
                Use your passkey instead
              </button>
            {/if}
            {#if factorWay !== 'totp' && totpOffered}
              <button type="button" class="link-btn" onclick={() => (factorWay = 'totp')}>
                Use your authenticator app instead
              </button>
            {/if}
            {#if factorWay !== 'recovery'}
              <button type="button" class="link-btn" onclick={() => (factorWay = 'recovery')}>
                Use a recovery code instead
              </button>
            {/if}
          {/if}

          {#if heldVia && !escapeOpen}
            <button type="button" class="link-btn" onclick={openEscape}>Have an escape code from MikroView's log?</button>
          {:else if heldVia}
            <!-- Shaped as the setup code's note and field above. The page
                 cannot know whether a code was written -- the refusal
                 looks the same to everyone -- so the note says who gets
                 one. -->
            <div class="escape">
              <p class="subtitle-note">
                {#if heldVia === 'sso'}
                  Escape codes are only written for a password sign-in. If you're the only admin who could act, sign in
                  with your password first; if that is held too, MikroView writes a one-time code to its log
                  (<code>docker compose logs mikroview</code>),
                {:else}
                  If you're the only admin who could act, MikroView wrote a one-time escape code to its log when it held
                  you (<code>docker compose logs mikroview</code>),
                {/if}
                on the line that says “escape code”. It works from this browser only, for 15 minutes.
              </p>
              <label>
                <span class="sr-only">escape code</span>
                <input
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="escape code"
                  bind:value={escapeCode}
                  onkeydown={escapeKey}
                />
              </label>
              {#if escapeError}
                <p class="error">{escapeError}</p>
              {/if}
              <button type="button" class="submit-btn" disabled={submitting} onclick={sendEscape}>Sign in with the code</button>
            </div>
          {/if}

          {#if ssoAvailable && !escapeOpen}
            <div class="divider"><span>or</span></div>
            <a class="sso-link" href="/api/auth/oidc/login">Sign in with SSO</a>
          {/if}
        </form>
      </div>
    {/if}
  </div>

</div>

<style>
  .screen {
    flex: 1;
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: var(--space-20);
    background: var(--bg);
    overflow: hidden;
  }

  .stack {
    position: relative;
    z-index: 2;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    animation: rise var(--motion-300) var(--ease-out);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  .wm-box {
    display: inline-block;
    margin: 0 auto var(--space-22);
    padding: var(--space-12) 30px;
    border: 1.5px solid var(--now);
    border-radius: var(--radius-4);
    box-shadow:
      0 0 14px color-mix(in srgb, var(--now) 22%, transparent),
      inset 0 0 10px color-mix(in srgb, var(--now) 6%, transparent);
    animation: kindle 0.5s var(--ease-out);
  }

  .wm {
    font-size: 34px;
    font-weight: 800;
    letter-spacing: var(--tracking-04);
    color: var(--fg);
  }

  .wm em {
    color: var(--accent);
    font-style: normal;
  }

  @keyframes kindle {
    from {
      box-shadow: none;
      border-color: transparent;
    }
  }

  /* #1573: the sign-in screen after a sign-out (class `reverse`, set
     once after the reload). The exit ended on the sign lit alone where
     this box now stands, then went dark; so the box strikes on like a
     tube in that place, glowing hot for a moment, then the fields rise
     and the rain comes up. Port of the round-8 mock-up's `.door.back`
     rules (docs/design/screens/sign-in-motion/round-8/way-in.css). */
  .screen.reverse .stack {
    animation: none;
  }

  .screen.reverse .wm-box {
    animation: box-strike 420ms var(--ease-linear) both;
  }

  .screen.reverse .col {
    animation: rise var(--motion-300) var(--ease-out) 240ms backwards;
  }

  .screen.reverse :global(.fullfall) {
    animation: fade 700ms var(--ease-out) 240ms backwards;
  }

  @keyframes box-strike {
    0% {
      opacity: 0;
    }
    18% {
      opacity: 0.85;
    }
    26% {
      opacity: 0.12;
    }
    40% {
      opacity: 1;
      box-shadow:
        0 0 30px color-mix(in srgb, var(--now) 60%, transparent),
        inset 0 0 16px color-mix(in srgb, var(--now) 22%, transparent);
    }
    52% {
      opacity: 0.45;
    }
    62% {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    /* The rain's own still-rain rule lives in Fullfall.svelte; this
       block declines only this screen's entrance beats. */
    .stack,
    .wm-box,
    .screen.reverse .stack,
    .form-body.entering > :not(.error) {
      animation: none !important;
    }

    /* After a sign-out, as the mock-up: a plain 200 ms fade in. */
    .error,
    .screen.reverse .wm-box,
    .screen.reverse .col,
    .screen.reverse :global(.fullfall) {
      animation: fade var(--motion-200) var(--ease-linear) backwards !important;
    }
  }

  /* #1573: the sign-in door hangs from a fixed top (set from script, see
     rehang) instead of being centred by its own height, so a taller step
     grows downwards. Port of way-in.css `.door .stack`. A short window
     scrolls rather than clips. */
  .screen.hung {
    overflow-x: hidden;
    overflow-y: auto;
  }

  .screen.hung .stack {
    position: absolute;
    left: 0;
    top: 0;
    padding: 0 var(--space-20);
    box-sizing: border-box;
  }

  .col {
    position: relative;
    width: 100%;
    max-width: 260px;
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
  }

  .form-body {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
  }

  h1 {
    margin: 0;
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--fg);
    text-align: center;
  }

  .subtitle {
    margin: -6px 0 var(--space-14);
    font-size: var(--text-130);
    color: var(--fg-dim);
    text-align: center;
  }

  /* #1250: the two explanatory lines above the passkey control (a wrong
     address, or an account with nothing usable at all) -- prose rather
     than the centred single-sentence .subtitle above, so it wraps left-
     aligned like an ordinary paragraph instead of a strip of centred
     lines. */
  .subtitle-note {
    width: 100%;
    margin: 0;
    font-size: var(--text-120);
    line-height: 1.5;
    color: var(--fg-dim);
    text-align: left;
  }

  .subtitle-note a {
    color: var(--accent);
  }

  /* #1446: a held sign-in (docs/design, account-holds round 1). Amber, not
     the error's red: everything entered was right. */
  .held {
    width: 100%;
    margin: 0 0 var(--space-2);
    padding: var(--space-2) 0 var(--space-2) var(--space-12);
    border-left: var(--stroke-2) solid var(--now);
    font-size: var(--text-125);
    line-height: 1.5;
    color: var(--fg-muted);
    text-align: left;
  }

  .held b {
    display: block;
    color: var(--fg);
    font-weight: 600;
    margin-bottom: var(--space-3);
  }

  .escape {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
  }

  .escape code {
    font-family: var(--font-mono);
    font-size: var(--text-115);
    color: var(--fg-muted);
  }

  label {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  /* The label exists for assistive tech only; the field's visible word
     is its placeholder, in the box as the round-29 scene draws it. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  input::placeholder {
    color: var(--fg-dim);
    opacity: 1;
  }

  /* Underline credential fields (round 5 v3, the app's input idiom
     applied to this app's own labeled fields rather than the mockup's
     placeholder-only mini-form -- #645 builds on the existing Atlas
     restyle's accessible label structure, it does not revert it). */
  input {
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) solid var(--border);
    color: var(--fg);
    border-radius: 0;
    padding: var(--space-7) var(--space-4);
    font-size: var(--text-135);
    text-align: center;
  }

  input:focus {
    outline: none;
    border-bottom-color: var(--accent);
  }

  /* #1573: the red line, centred. Its room opens first, the line easing
     down, then the words fade in (way-in.css `.door .error`). */
  .error {
    width: 100%;
    margin: 0;
    color: var(--reject);
    font-size: var(--text-130);
    line-height: 1.5;
    text-align: center;
    overflow: hidden;
    animation:
      error-room var(--motion-220) cubic-bezier(0.2, 0, 0, 1),
      fade var(--motion-220) var(--ease-out) 100ms backwards;
  }

  @keyframes error-room {
    from {
      max-height: 0;
      margin-top: -14px;
    }
    to {
      max-height: 40px;
      margin-top: 0;
    }
  }

  @keyframes fade {
    from {
      opacity: 0;
    }
  }

  /* A step changes (way-in.css): what is under the box fades out over
     120 ms (the copy), then the new step's fields fade in. */
  .col :global(.ghost) {
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
    pointer-events: none;
    animation: ghost-out var(--motion-120) var(--ease-linear) forwards;
  }

  @keyframes ghost-out {
    to {
      opacity: 0;
    }
  }

  .form-body.entering > :not(.error) {
    animation: fade var(--motion-220) var(--ease-out) 120ms backwards;
  }

  /* The round-29 scene's Enter: a quiet outlined pill, centred -- not a
     filled bar. The door's weight lives in the brink and the fall; the
     control defers to them. */
  .submit-btn {
    align-self: center;
    margin-top: var(--space-12);
    background: transparent;
    border: var(--stroke-1) solid var(--hair-2);
    color: var(--accent);
    font-weight: 600;
    letter-spacing: var(--tracking-04);
    border-radius: var(--radius-pill);
    padding: var(--space-7) 30px;
    font-size: var(--text-130);
    cursor: pointer;
    transition:
      opacity var(--motion-120) var(--ease-linear),
      border-color var(--motion-120) var(--ease-linear);
  }

  .submit-btn:hover {
    border-color: var(--accent);
  }

  .submit-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .divider {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--space-10);
    margin-top: var(--space-4);
    color: var(--fg-dim);
    font-size: var(--text-110);
    text-transform: uppercase;
    letter-spacing: var(--tracking-05);
  }

  .divider::before,
  .divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
  }

  .sso-link {
    width: 100%;
    box-sizing: border-box;
    text-align: center;
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-8);
    padding: var(--space-10);
    font-size: var(--text-140);
    text-decoration: none;
  }

  .sso-link:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  /* Lower weight than .sso-link on purpose: that one leaves the SPA
     entirely, this one only relabels the field above it. */
  .link-btn {
    width: 100%;
    background: transparent;
    border: 0;
    color: var(--fg-dim);
    font-size: var(--text-120);
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: var(--space-2);
  }

  .link-btn:hover {
    color: var(--fg-muted);
  }

</style>
