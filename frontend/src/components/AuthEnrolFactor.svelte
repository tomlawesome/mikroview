<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // The forced-enrolment door (#1336, round 61's ratified "two keys" --
  // markup and CSS ported from docs/design/concepts/round-61/
  // two-keys.html, owner acceptance 2026-09-23): the ratified door
  // opened out into a short staged walk. A mono thread under the
  // wordmark names the whole of what stands between you and the app --
  // choose · prove it · keep the codes · enter -- so being stopped
  // reads as being three small steps deep, not locked out. The choice
  // is two keys side by side; proving is a two-column stage, QR left,
  // code right; the ten recovery codes close only on the explicit
  // "I have saved these" (the overlays' own no-escape rule). There is
  // deliberately no way to skip -- no cancel, no SSO -- and the mono
  // caption says so: the server 403s everything but the enrolment routes
  // while this state holds, so a skip here would be a lie. The one
  // exception (#1202): a passkey-only door at an address, or in a browser,
  // that cannot make a passkey offers a sign-out, and a link to the address that can --
  // otherwise the person is stuck with no way forward at all.
  //
  // Enrolment logic and copy are AuthenticatorOverlay's and
  // PasskeysOverlay's own, reached through the same lib calls
  // (enrolTOTP/confirmTOTP/registerPasskey/copyToClipboard) --
  // the overlays themselves are untouched and keep serving the account
  // menu (#1332 is that menu's own open defect; nothing here reaches
  // into it).
  import { couldNot, NO_ANSWER } from '../lib/plainWords'
  import { tick } from 'svelte'
  import { authState } from '../lib/auth.svelte'
  import { wizardJourney } from '../lib/wizardJourney.svelte'
  import { ApiError, PASSWORD_REQUIRED, STEP_EXPIRED, enrolTOTP, confirmTOTP, confirmRecoveryCodes } from '../lib/api'
  import { leaveGuard } from '../lib/leaveGuard.svelte'
  import { passkeysSupported, registerPasskey } from '../lib/passkeys.svelte'
  import { copyToClipboard } from '../lib/clipboard'
  import { CopyFlash } from '../lib/copyFlash.svelte'
  import QrCode from './QrCode.svelte'
  import Fullfall from './Fullfall.svelte'

  // The mockup's five scenes fold to four stages: 'first' and
  // 'no-passkey' are the same choose stage, differing only in whether
  // the passkey key is live -- a runtime fact here (passkeyUsable
  // below), two hand-drawn scenes there.
  //
  // 'totp-password' (#1418/#1422) is this door's own addition, not in
  // the mockup: the authenticator-app key used to call enrolTOTP() the
  // instant it was clicked, but starting enrolment now needs the
  // password checked first (same reasoning as AuthenticatorOverlay's own
  // 'enrol-password' step). The passkey side needs no equivalent extra
  // stage -- its password is asked for in the same form as the name,
  // mirroring PasskeysOverlay's own 'adding' step, since both are
  // collected before the ceremony starts either way.
  type Stage = 'choose' | 'totp-password' | 'totp' | 'passkey' | 'codes'

  let stage = $state<Stage>('choose')
  let qr = $state<unknown>(undefined)
  let secret = $state('')
  let code = $state('')
  let name = $state('')
  let password = $state('')
  // #1582: inside the 5-minute window after sign-in the first factor needs
  // no password. If the server says the window ran out between choosing and
  // asking (#password-required), windowGone sends the screen to the
  // password stage -- not a wrong password, so no error line.
  let windowGone = $state(false)
  const askPassword = $derived(!authState.passwordFresh || windowGone)
  let recoveryCodes = $state<string[]>([])
  const flash = new CopyFlash()
  let error = $state<string | null>(null)
  let busy = $state(false)
  // #1202 U13: where focus goes after the codes screen's call fails or
  // sends the person back to choosing. A disabled button drops focus, so
  // it is put back once the screen has rendered, never left on the body.
  let saveButton = $state<HTMLButtonElement | undefined>(undefined)
  let choiceSection = $state<HTMLElement | undefined>(undefined)
  async function focusWhenReady(find: () => HTMLElement | null | undefined) {
    await tick()
    find()?.focus()
  }
  const firstChoice = () =>
    choiceSection?.querySelector<HTMLElement>('button:not(:disabled)') ?? choiceSection
  // FR2-F1: a non-401 failure from confirm()/addPasskey() is ambiguous by
  // status alone (a passkey ceremony failure is also a plain error), so
  // the session is the signal -- re-checked after the failure, and
  // mustEnrolSecondFactor now false means the factor committed and only
  // the recovery codes failed to save. No retry is possible from here
  // (begin's excludeCredentials already lists the new passkey; confirmTOTP
  // would need a fresh secret), so the door offers Enter instead of the
  // form's ordinary submit.
  let codesLost = $state(false)
  // #1202: gauntlet holds a first factor, with its codes, until the person
  // says they saved them (confirmRecoveryCodes). Set from the result of
  // confirmTOTP / registerPasskey; false when the factor went live at once, so "I have saved these" then only re-reads the session.
  let pendingConfirmation = $state(false)

  // #1202: an admin held at gauntlet's passkey door sees the same walk
  // with passkeys only -- no authenticator-app key, no way across to one.
  const passkeyOnly = $derived(authState.state === 'must-enrol-passkey')
  // Either door still holding means the factor did not commit (FR2-F1).
  const stillHeld = () => authState.mustEnrolSecondFactor || authState.mustEnrolPasskey

  // The design's rule (PasskeysOverlay's own, restated by round 61):
  // passkeys unusable is a named state, never a hidden row -- the key
  // stays visible, disabled, with one line why. Same deployment/address
  // check as the overlay's unavailableReason, collapsed to the mockup's
  // one drawn line.
  // Browser capability is the third check -- the one passkeysUsableAt
  // applies for AuthLogin/AuthScreen. Without it a browser lacking the
  // WebAuthn JSON helpers is shown a live key that can only fail, and on
  // the passkey-only door fail with no way out (v0.7.0 audit A1-S1).
  const browserCanPasskey = passkeysSupported()
  const passkeyUsable = $derived(
    browserCanPasskey &&
      authState.passkeyStatus === 'ready' &&
      location.origin === authState.passkeyOrigin,
  )

  // #1202: where a passkey can be made, when it is not here -- only an
  // http(s) origin that differs from this one, so a bad or identical
  // value never becomes a link that goes nowhere.
  const passkeyHome = $derived.by((): { href: string; host: string } | null => {
    const origin = authState.passkeyOrigin
    if (!origin || origin === location.origin) return null
    try {
      const u = new URL(origin)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
      return { href: u.origin, host: u.host }
    } catch {
      return null
    }
  })
  let signOutError = $state<string | null>(null)
  async function signOut() {
    signOutError = await authState.logout()
  }

  // #1202: a held first factor that gauntlet no longer holds (the ten
  // minutes ran out, or nothing is waiting) leaves nothing to confirm.
  // Back to choosing a factor, with the words saying so -- never a
  // screen with no way forward.
  function startAgain(message: string) {
    recoveryCodes = []
    pendingConfirmation = false
    flash.key = null
    codesLost = false
    code = ''
    name = ''
    password = ''
    qr = undefined
    secret = ''
    busy = false
    error = message
    stage = 'choose'
  }

  // Shown when the held setup is gone but gauntlet's own words are what
  // say why (a 409: nothing is waiting to be confirmed).
  function startAgainText(refusal: string): string {
    if (refusal === STEP_EXPIRED) return refusal
    return `${refusal.trim().replace(/[.\s]+$/, '')}. Please start again.`
  }

  // AuthenticatorOverlay's own extraction, repeated rather than exported
  // from that component's instance scope: the secret lives in the URI's
  // own query string -- one value the server hands over, one place a
  // mistake in reading it could hide.
  function secretFromUri(u: string): string {
    try {
      return new URL(u).searchParams.get('secret') ?? ''
    } catch {
      return ''
    }
  }

  // The mockup draws the secret in groups of four ("GQ4T MNZV ..."), for
  // reading while typing it in by hand -- display only, the QR carries
  // the raw value.
  // #1476: groups are spans with a gap, not spaces, so the element's text
  // stays the raw secret (copying it, and reading it back, give a usable key).
  function groupSecret(s: string): string[] {
    return s.match(/.{1,4}/g) ?? [s]
  }

  // Reached by clicking the authenticator-app key -- #1418/#1422 needs
  // the password checked before enrolTOTP ever mints a secret, so this
  // just opens that password stage rather than calling enrolTOTP itself.
  function chooseTOTPPassword() {
    error = null
    codesLost = false
    password = ''
    if (!askPassword) {
      // #1582: fresh sign-in, so go straight to the QR code.
      void startTotpEnrol()
      return
    }
    stage = 'totp-password'
  }

  async function startTotpEnrol() {
    error = null
    codesLost = false
    busy = true
    // enrolTOTP throws instead of returning text on a 401 -- this door
    // has no cancel, skip or sign-out, so a session that died mid-
    // enrolment (most often: a second device finished enrolling first,
    // which ends every other session on the account) has to leave
    // through the same door everyone else's expired session does,
    // rather than stranding this one on an error line with no way past
    // it. See enrolTOTP's own comment for why a 401 here is never
    // anything else. A wrong password (or a spent re-check budget) comes
    // back as text instead, the one exception to that -- shown here and
    // the caller stays on this password stage to retry.
    try {
      const result = await enrolTOTP(askPassword ? password : undefined)
      if (result === PASSWORD_REQUIRED) {
        windowGone = true
        password = ''
        stage = 'totp-password'
        return
      }
      if (typeof result === 'string') {
        error = result
        return
      }
      qr = result.qr
      secret = secretFromUri(result.uri)
      code = ''
      password = ''
      stage = 'totp'
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      busy = false
    }
  }

  function choosePasskey() {
    error = null
    codesLost = false
    name = ''
    password = ''
    stage = 'passkey'
  }

  // The door opens: re-read the session, which now reports
  // mustEnrolSecondFactor false, and App.svelte plays its ordinary
  // entrance -- the app is simply there, no extra confirmation screen
  // (round 61's own words).
  //
  // #1573: wrapped the way AuthLogin's armed() wraps a sign-in step, so
  // the way in plays once setup is done: the door is taken before the
  // re-read, the way in is armed only if it ends authenticated, and the
  // door is released either way. Every exit that goes on into the app
  // comes through here.
  let added: 'totp' | 'passkey' = 'totp'
  const wayIn = $derived(wizardJourney.phase === 'in')

  async function enter() {
    wizardJourney.signingIn()
    try {
      // #1547: the factor is on whatever becomes of this read, so only a
      // dead session signs the person out.
      try {
        await authState.reread()
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) authState.handleUnauthorized()
        else authState.factorAdded(added)
      }
      if (authState.state === 'authenticated') wizardJourney.signedIn()
    } finally {
      wizardJourney.signInSettled()
    }
  }

  // Whether a refused step turned the factor on all the same (FR2-F1). A
  // read that fails says nothing either way, so the refusal stands; a dead
  // session is the caller's to handle.
  async function committedAnyway(): Promise<boolean> {
    try {
      await authState.reread()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) throw err
      return false
    }
    return !stillHeld()
  }

  async function confirm(e: Event) {
    e.preventDefault()
    if (!code) return
    error = null
    codesLost = false
    busy = true
    // Same reasoning as startTotpEnrol above -- confirmTOTP throws on a 401.
    try {
      const result = await confirmTOTP(code)
      if (result === STEP_EXPIRED) {
        // #1202: the scanned secret ran out -- not a dead session.
        startAgain(result)
        return
      }
      if (typeof result === 'string') {
        // FR2-F1: tell a ceremony refusal apart from "the factor is on,
        // the codes aren't" by re-reading the session -- see codesLost's
        // own comment above.
        if (await committedAnyway()) {
          codesLost = true
        } else {
          error = result
        }
        return
      }
      // A held factor is not on yet: finish() below turns it on.
      added = 'totp'
      if (result.pendingConfirmation !== true) authState.hasTOTP = true
      // Codes are minted once, by whichever factor activates first
      // (#1250). On this door that is almost always now -- but an account
      // whose factor was cleared after its codes were issued gets
      // alreadyIssued instead, with nothing new to show. The design draws
      // no scene for that, so the door simply opens.
      if (result.alreadyIssued) {
        await enter()
        return
      }
      recoveryCodes = result.recoveryCodes ?? []
      pendingConfirmation = result.pendingConfirmation === true
      stage = 'codes'
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      busy = false
    }
  }

  async function addPasskey(e: Event) {
    e.preventDefault()
    error = null
    codesLost = false
    busy = true
    // Same reasoning as startTotpEnrol above -- registerPasskey forwards
    // beginPasskeyRegistration/finishPasskeyRegistration's own 401 throw
    // unchanged. #1418: a wrong password (or a spent re-check budget)
    // comes back as a plain string too, before the browser is ever asked
    // for anything -- the FR2-F1 re-check below still applies (nothing
    // has happened yet, so it just confirms mustEnrolSecondFactor is
    // still true) and the caller stays on this same stage to retry.
    try {
      const result = await registerPasskey(name.trim(), askPassword ? password : undefined)
      if (result === PASSWORD_REQUIRED) {
        // #1582: the window ran out; ask for the password, name kept.
        windowGone = true
        password = ''
        return
      }
      if (result === STEP_EXPIRED) {
        // #1202: the ceremony ran out -- not a dead session.
        startAgain(result)
        return
      }
      if (typeof result === 'string') {
        // FR2-F1: same reasoning as confirm() above.
        if (await committedAnyway()) {
          codesLost = true
        } else {
          error = result
        }
        return
      }
      password = ''
      // A held passkey is not counted until finish() confirms it.
      added = 'passkey'
      if (result.pendingConfirmation !== true) authState.passkeyCount += 1
      if (result.recoveryCodes) {
        recoveryCodes = result.recoveryCodes
        pendingConfirmation = result.pendingConfirmation === true
        stage = 'codes'
        return
      }
      // Same already-issued case as confirm() above.
      await enter()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authState.handleUnauthorized()
        return
      }
      throw err
    } finally {
      busy = false
    }
  }

  async function copyCodes() {
    await flash.run('codes', () => copyToClipboard(recoveryCodes.join('\n')))
  }

  // "I have saved these". A held first factor (#1202) goes live only once
  // the server is told, so that call comes first and the session is read
  // again only if it succeeds. If the hold is gone (ran out, or nothing is
  // waiting) the person goes back to choosing a factor; if the session is
  // gone they are signed out; any other failure stays on this screen with
  // the button usable, so pressing it again is the retry.
  async function finish() {
    if (pendingConfirmation) {
      error = null
      busy = true
      try {
        const gone = await confirmRecoveryCodes()
        if (gone) {
          startAgain(startAgainText(gone))
          void focusWhenReady(firstChoice)
          return
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          authState.handleUnauthorized()
          return
        }
        error = couldNot('confirm', 'the codes', err instanceof ApiError ? err.message : NO_ANSWER)
        void focusWhenReady(() => saveButton)
        return
      } finally {
        busy = false
      }
    }
    await enter()
  }

  // X4-F1: the ten codes exist in clear nowhere else, and a reload before
  // "I have saved these" loses them for good -- held the same way
  // LogEveryRule's own guard is, on while this screen is the one
  // showing them, off the instant it isn't. leaveGuard (#1363) is what
  // actually prompts on beforeunload now; this just says whether that
  // prompt should fire.
  $effect(() => {
    if (stage !== 'codes') return
    leaveGuard.hold('enrol-factor-codes')
    return () => leaveGuard.release('enrol-factor-codes')
  })
</script>

<!-- data-void, same as AuthScreen: the door is always the void (#645);
     the mockup's :root palette is the void token block. -->
<!-- #1573: while the way in rides from here, the screen gives way as the
     sign-in screen does (AuthScreen.svelte): the wordmark is the one riding,
     so it goes; the rest fades and the stack slides with the flight. -->
<main class="door" class:in={wayIn} data-void>
  <div class="beat">
    <Fullfall mask="enrol" />

    <div class="stack" style:transform={wayIn ? `translateY(${-wizardJourney.slideY}px)` : null}>
      <div class="wm" class:gone={wayIn}>MIKRO<em>VIEW</em></div>

      <div class="thread" aria-label="Steps: choose, prove it, keep the codes, enter">
        {#if stage === 'choose'}
          <div class="thr"><span class="on">choose</span><span class="sep">·</span>prove it<span class="sep">·</span>keep the codes<span class="sep">·</span>enter</div>
        {:else if stage === 'totp-password' || stage === 'totp' || stage === 'passkey'}
          <div class="thr">choose<span class="sep">·</span><span class="on">prove it</span><span class="sep">·</span>keep the codes<span class="sep">·</span>enter</div>
        {:else}
          <div class="thr">choose<span class="sep">·</span>prove it<span class="sep">·</span><span class="on">keep the codes</span><span class="sep">·</span>enter</div>
        {/if}
      </div>

      {#if stage === 'choose'}
        <section
          class="state"
          bind:this={choiceSection}
          tabindex="-1"
          aria-label={passkeyOnly
            ? passkeyUsable
              ? 'Add a passkey'
              : browserCanPasskey
                ? 'Add a passkey: passkeys unavailable at this address'
                : 'Add a passkey: passkeys unavailable in this browser'
            : passkeyUsable
              ? 'Add a second step: choose a kind'
              : browserCanPasskey
                ? 'Add a second step: passkeys unavailable at this address'
                : 'Add a second step: passkeys unavailable in this browser'}
        >
          {#if passkeyOnly}
            <!-- #1202: the admin passkey rule -- one key, no app option. -->
            <h1>Add a passkey</h1>
            <p class="subtitle">Your password was right. An admin account here needs
              a passkey, and this one doesn&rsquo;t have one yet &mdash; set one
              up, prove it works, and you&rsquo;re in.</p>
          {:else}
            <h1>Add a second step</h1>
            <p class="subtitle">Your password was right. Signing in here needs a second
              step as well, and this account doesn&rsquo;t have one yet &mdash; pick a
              key, prove it works, and you&rsquo;re in.</p>
          {/if}
          <div class="keys">
            {#if !passkeyOnly}
              <button type="button" class="key" onclick={chooseTOTPPassword} disabled={busy}>
                <span class="glyph" aria-hidden="true"><span class="codeface">428 116</span></span>
                <span class="cname">Authenticator app</span>
                <span class="cdesc">a code from an app on your phone &mdash; Google
                  Authenticator, 1Password, Bitwarden, or similar. Works anywhere,
                  IP addresses included.</span>
                <span class="go">set it up &#9656;</span>
              </button>
            {/if}
            {#if passkeyUsable}
              <button type="button" class="key" onclick={choosePasskey} disabled={busy}>
                <span class="glyph" aria-hidden="true">
                  <svg viewBox="0 0 34 34">
                    <path d="M17 30c-3-4-5-8-5-13a5 5 0 0 1 10 0c0 3 .6 6 2 9"/>
                    <path d="M9 22c-1.3-2.3-2-4.6-2-7a10 10 0 0 1 17-7"/>
                    <path d="M28 13c.6 1.2 1 2.6 1 4 0 2.5-.3 5-1 7"/>
                  </svg>
                </span>
                <span class="cname">Passkey</span>
                <span class="cdesc">your fingerprint, face or device PIN &mdash; the
                  browser holds the key, nothing to install.</span>
                <span class="go">set it up &#9656;</span>
              </button>
            {:else}
              <span class="key off" aria-disabled="true">
                <span class="glyph" aria-hidden="true">
                  <svg viewBox="0 0 34 34">
                    <path d="M17 30c-3-4-5-8-5-13a5 5 0 0 1 10 0c0 3 .6 6 2 9"/>
                    <path d="M9 22c-1.3-2.3-2-4.6-2-7a10 10 0 0 1 17-7"/>
                    <path d="M28 13c.6 1.2 1 2.6 1 4 0 2.5-.3 5-1 7"/>
                  </svg>
                </span>
                <span class="cname">Passkey</span>
                <span class="cdesc">
                  {#if browserCanPasskey}
                    passkeys need a web address, and you&rsquo;re viewing
                    MikroView at {location.host}{passkeyOnly ? '.' : ' — your authenticator app works everywhere.'}
                  {:else}
                    this browser can&rsquo;t create a passkey &mdash; try updating it, or
                    {passkeyOnly ? 'sign in from a newer browser.' : 'use your authenticator app instead.'}
                  {/if}
                </span>
              </span>
            {/if}
          </div>
          {#if passkeyOnly && !passkeyUsable}
            <!-- #1202: passkey-only door at an address that cannot make a
                 passkey: the way forward is the address that can, and the
                 way out is signing out. -->
            {#if passkeyHome}
              <p class="aside">A passkey can be made at
                <a class="home-link" href={passkeyHome.href}>{passkeyHome.host}</a>.
                Open MikroView there and sign in to carry on.</p>
            {/if}
            <button class="link-btn" type="button" onclick={signOut}>Sign out</button>
            {#if signOutError}<p class="error">{signOutError}</p>{/if}
          {/if}
          <p class="noexit">
            {#if passkeyOnly}
              no skipping this one &mdash; every admin account here needs a
              passkey before the door opens.
            {:else}
              no skipping this one &mdash; every account here needs a
              second step before the door opens.
            {/if}
          </p>
        </section>
      {:else if stage === 'totp-password'}
        <section class="state" aria-label="Authenticator app: confirm your password">
          <h1>Confirm your password</h1>
          <p class="subtitle">Setting up an authenticator app needs your password
            once more.</p>
          <form
            class="cred pkform"
            onsubmit={(e) => {
              e.preventDefault()
              void startTotpEnrol()
            }}
            aria-label="Confirm your password"
          >
            <label class="seclabel" for="enrol-totp-password">Password</label>
            <input
              id="enrol-totp-password"
              type="password"
              autocomplete="current-password"
              bind:value={password}
            />
            {#if error}<p class="error">{error}</p>{/if}
            <div class="center">
              <button class="enter" type="submit" disabled={busy || !password}>
                {busy ? 'Checking…' : 'Continue'}
              </button>
            </div>
          </form>
          {#if passkeyUsable}
            <button class="link-btn" type="button" onclick={choosePasskey} disabled={busy}>
              Use a passkey instead
            </button>
          {/if}
        </section>
      {:else if stage === 'totp'}
        <section class="state" aria-label="Authenticator app: scan and confirm">
          <h1>Prove it works</h1>
          <p class="subtitle">Scan this with your authenticator app, or type the
            secret in by hand &mdash; then enter the code it shows.</p>
          <div class="prove">
            <div class="half">
              <div class="qr"><QrCode qr={qr} /></div>
              <div class="seclabel">Secret</div>
              <div class="secret" data-testid="totp-secret">{#each groupSecret(secret) as g, i (i)}<span class="grp">{g}</span>{/each}</div>
            </div>
            <div class="divide" aria-hidden="true"></div>
            <form class="half cred" onsubmit={confirm} aria-label="Confirm the authenticator app">
              <label class="seclabel" for="enrol-code">Code from the app</label>
              <input
                id="enrol-code"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                placeholder="123456"
                bind:value={code}
              />
              <p class="aside">When the setup is finished, this account is signed out
                everywhere else. You&rsquo;ll stay signed in here.</p>
              {#if codesLost}
                <!-- FR2-F1: the factor is already on -- confirmTOTP can't
                     be retried (it would need a fresh secret), so the
                     only way past this is in. -->
                <p class="error">Your second step is on, but the recovery codes
                  couldn&rsquo;t be saved. Go in, then get a set from the account
                  menu &mdash; New recovery codes&hellip;</p>
                <button class="enter" type="button" onclick={enter}>Enter</button>
              {:else}
                {#if error}<p class="error">{error}</p>{/if}
                <button class="enter" type="submit" disabled={busy || !code}>
                  {busy ? 'Confirming…' : 'Confirm'}
                </button>
              {/if}
            </form>
          </div>
          {#if passkeyUsable}
            <!-- Disabled while confirm() is in flight, same as the
                 choose-stage keys above -- otherwise a stale confirm
                 result can land after the click has already moved the
                 stage to 'passkey'. -->
            <button class="link-btn" type="button" onclick={choosePasskey} disabled={busy}>
              Use a passkey instead
            </button>
          {/if}
        </section>
      {:else if stage === 'passkey'}
        <section class="state" aria-label="Passkey: name it, then the browser asks">
          <h1>Prove it works</h1>
          <p class="subtitle">Give your passkey a name &mdash; something that will
            remind you which device it&rsquo;s on. Your browser asks for the
            fingerprint, face or PIN itself.</p>
          <form class="cred pkform" onsubmit={addPasskey} aria-label="Add a passkey">
            <label class="seclabel" for="enrol-name">Name</label>
            <input id="enrol-name" type="text" placeholder="this laptop" bind:value={name} />
            <!-- #1418: checked server-side by beginPasskeyRegistration
                 before the browser is ever asked for anything -- same
                 fold as PasskeysOverlay's own 'adding' step. -->
            {#if askPassword}
              <label class="seclabel" for="enrol-passkey-password">Password</label>
              <input
                id="enrol-passkey-password"
                type="password"
                autocomplete="current-password"
                bind:value={password}
              />
            {/if}
            <p class="aside">When the setup is finished, this account is signed out
              everywhere else. You&rsquo;ll stay signed in here.</p>
            {#if codesLost}
              <!-- FR2-F1: the factor is already on -- registerPasskey
                   can't be retried (begin's excludeCredentials already
                   lists it), so the only way past this is in. -->
              <p class="error">Your second step is on, but the recovery codes
                couldn&rsquo;t be saved. Go in, then get a set from the account
                menu &mdash; New recovery codes&hellip;</p>
              <div class="center">
                <button class="enter" type="button" onclick={enter}>Enter</button>
              </div>
            {:else}
              {#if error}<p class="error">{error}</p>{/if}
              <div class="center">
                <button class="enter" type="submit" disabled={busy || (askPassword && !password)}>
                  {busy ? 'Waiting…' : 'Add passkey'}
                </button>
              </div>
            {/if}
          </form>
          <!-- Same reason as the passkey link above: chooseTOTPPassword
               moves straight to a new stage, but that stage's own
               Continue awaits startTotpEnrol(), so a second click before
               that settles must not be possible -- disabled matches the
               same busy flag. -->
          {#if !passkeyOnly}
            <button class="link-btn" type="button" onclick={chooseTOTPPassword} disabled={busy}>
              Use an authenticator app instead
            </button>
          {/if}
        </section>
      {:else}
        <section class="state" aria-label="Recovery codes, shown once">
          <h1>Keep the codes</h1>
          <p class="subtitle">Ten recovery codes &mdash; each works once, in place of
            your second step, if you lose it. Save them somewhere safe now: this is
            the only time they are shown.</p>
          <div class="codesblock" data-testid="recovery-codes">
            {#each recoveryCodes as rc (rc)}
              <span class="rc">{rc}</span>
            {/each}
          </div>
          <button class="copy" type="button" onclick={copyCodes}>{flash.label('codes', 'Copy all', { copied: 'Copied', failed: 'Copy failed' })}</button>
          {#if !passkeyOnly}
            <p class="aside">Your ten recovery codes cover your authenticator app and
              your passkeys alike.</p>
          {/if}
          <button class="enter" type="button" bind:this={saveButton} onclick={finish} disabled={busy}>I have saved these</button>
        </section>
      {/if}
      <!-- #1202 U13: one live region, outside the stage chain so it is in
           the page before any message and survives the move from the
           codes screen back to choosing. It carries the choose and codes
           screens' messages; the forms above keep their own. -->
      <p class="error" role="status" aria-live="polite">{stage === 'choose' || stage === 'codes' ? (error ?? '') : ''}</p>
    </div>
  </div>
</main>

<style>
  /* two-keys.html's own CSS, token-mapped to the void block app.css's
     [data-void] re-declares (--void→--bg, --raised→--bg-elevated,
     --hair→--border, --ink→--fg, --ink-2→--fg-muted, --ink-3→--fg-dim;
     --hair-2/--accent/--now keep their names). The mockup's body wash
     rides here too: .screen elsewhere paints flat --bg over it, and the
     mockup draws the glow. */
  .door {
    flex: 1;
    display: flex;
    flex-direction: column;
    position: relative;
    overflow: hidden;
    background:
      radial-gradient(1100px 600px at 75% -15%, var(--ambience-glow), transparent 60%),
      var(--bg);
    color: var(--fg);
    font-size: var(--text-135);
    line-height: 1.5;
  }

  .beat {
    flex: 1;
    display: grid;
    place-items: center;
    position: relative;
    padding: var(--space-20);
  }

  .stack {
    text-align: center;
    width: 100%;
    max-width: 560px;
    position: relative;
    z-index: 2;
    animation: rise var(--motion-300) var(--ease-out);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  .wm {
    display: inline-block;
    font-size: 34px;
    font-weight: 800;
    letter-spacing: var(--tracking-04);
    padding: var(--space-12) 30px;
    border: 1.5px solid var(--now);
    border-radius: var(--radius-4);
    box-shadow:
      0 0 14px color-mix(in srgb, var(--now) 22%, transparent),
      inset 0 0 10px color-mix(in srgb, var(--now) 6%, transparent);
    animation: kindle 0.5s var(--ease-out);
    margin-bottom: var(--space-16);
  }

  .wm em {
    font-style: normal;
    color: var(--accent);
  }

  @keyframes kindle {
    from {
      box-shadow: none;
      border-color: transparent;
    }
  }

  /* The thread: the walk's whole shape, in the app's caption voice. */
  .thread {
    font: var(--text-110) var(--font-mono);
    color: var(--fg-dim);
    letter-spacing: var(--tracking-06);
    margin-bottom: 26px;
  }

  .thread .sep {
    padding: 0 var(--space-7);
    opacity: 0.6;
  }

  .thread .on {
    color: var(--fg);
    border-bottom: var(--stroke-1) solid var(--accent);
    padding-bottom: var(--space-1);
  }

  h1 {
    margin: 0 0 var(--space-8);
    font-size: 22px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .subtitle {
    font-size: var(--text-130);
    color: var(--fg-muted);
    margin: 0 auto var(--space-20);
    max-width: 440px;
  }

  /* The two keys: side by side, whole card the control. */
  .keys {
    display: flex;
    gap: var(--space-14);
    justify-content: center;
    align-items: stretch;
  }

  .key {
    flex: 1 1 0;
    max-width: 250px;
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    padding: var(--space-18) var(--space-16) var(--space-16);
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-12);
    text-decoration: none;
    text-align: center;
    background: color-mix(in srgb, var(--bg-elevated) 35%, transparent);
    color: inherit;
    font: inherit;
  }

  button.key:hover,
  button.key:focus-visible {
    border-color: var(--accent);
    outline: none;
  }

  button.key:focus-visible {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent);
  }

  .glyph {
    height: 44px;
    display: grid;
    place-items: center;
  }

  .glyph .codeface {
    font: 600 21px var(--font-mono);
    letter-spacing: 0.18em;
    color: var(--accent);
  }

  .glyph svg {
    width: 34px;
    height: 34px;
    stroke: var(--accent);
    fill: none;
    stroke-width: 1.6;
    stroke-linecap: round;
  }

  .key .cname {
    font-size: var(--text-140);
    font-weight: 600;
    color: var(--fg);
  }

  .key .cdesc {
    font-size: var(--text-115);
    color: var(--fg-muted);
    line-height: 1.45;
  }

  .key .go {
    margin-top: auto;
    font: var(--text-105) var(--font-mono);
    color: var(--fg-dim);
    letter-spacing: var(--tracking-06);
    padding-top: var(--space-8);
  }

  button.key:hover .go {
    color: var(--accent);
  }

  .key.off {
    border-color: var(--border);
    background: transparent;
  }

  /* The mockup's span.key rule also dims .codeface, but the one key
     that can be off is the passkey, whose glyph is the SVG -- that
     selector would be dead code here. */
  .key.off .cname,
  .key.off .cdesc {
    color: var(--fg-dim);
  }

  .key.off .glyph svg {
    stroke: var(--fg-dim);
    opacity: 0.6;
  }

  .noexit {
    margin: var(--space-20) 0 0;
    font: var(--text-105)/1.6 var(--font-mono);
    color: var(--fg-dim);
    letter-spacing: var(--tracking-02);
  }

  /* Stage two: the proving ground -- what you scan on the left, what
     you type on the right, one hairline between. */
  .prove {
    display: flex;
    gap: 26px;
    align-items: center;
    justify-content: center;
    text-align: left;
  }

  .prove .half {
    flex: 0 1 250px;
  }

  .prove .divide {
    align-self: stretch;
    width: 1px;
    background: var(--border);
  }

  .qr {
    width: 120px;
    height: 120px;
    border-radius: var(--radius-6);
    background: var(--qr-paper);
    padding: var(--space-7);
    margin-bottom: var(--space-10);
  }

  .seclabel {
    display: block;
    font-size: var(--text-100);
    color: var(--fg-dim);
    text-transform: uppercase;
    letter-spacing: var(--tracking-08);
  }

  .grp {
    display: inline-block;
    margin-right: 0.5em;
  }

  .secret {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    letter-spacing: var(--tracking-04);
    color: var(--fg);
    margin-top: var(--space-3);
    max-width: 230px;
  }

  .cred input {
    display: block;
    width: 100%;
    padding: var(--space-7) var(--space-4);
    margin-top: var(--space-4);
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) solid var(--hair-2);
    border-radius: 0;
    color: var(--fg);
    font-size: var(--text-135);
    font-family: var(--font-sans);
    outline: none;
  }

  .cred input::placeholder {
    color: var(--fg-dim);
    opacity: 1;
  }

  .cred input:focus {
    border-bottom-color: var(--accent);
  }

  .aside {
    font-size: var(--text-115);
    color: var(--fg-dim);
    margin: var(--space-12) 0 0;
    line-height: 1.5;
  }

  .enter {
    margin-top: var(--space-16);
    padding: var(--space-7) 30px;
    font-size: var(--text-130);
    font-weight: 600;
    font-family: var(--font-sans);
    letter-spacing: var(--tracking-04);
    color: var(--accent);
    background: transparent;
    border: var(--stroke-1) solid var(--hair-2);
    border-radius: var(--radius-pill);
    cursor: pointer;
  }

  .enter:hover,
  .enter:focus-visible {
    border-color: var(--accent);
    outline: none;
  }

  /* Not drawn (the mockup is static); the door's own disabled idiom,
     AuthScreen's .submit-btn:disabled. */
  .enter:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link-btn {
    display: inline-block;
    margin-top: var(--space-12);
    font-size: var(--text-120);
    color: var(--fg-dim);
    text-decoration: underline;
    text-underline-offset: 2px;
    background: transparent;
    border: 0;
    padding: 0;
  }

  .link-btn:hover,
  .link-btn:focus-visible {
    color: var(--fg-muted);
    outline: none;
  }

  .home-link {
    color: var(--fg);
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .codesblock {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-6) var(--space-22);
    padding: var(--space-12) var(--space-18);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    background: var(--bg-elevated);
    text-align: left;
    width: fit-content;
    margin: 0 auto var(--space-10);
  }

  .rc {
    font-family: var(--font-mono);
    font-size: var(--text-125);
    letter-spacing: var(--tracking-03);
    color: var(--fg);
    user-select: all;
  }

  .copy {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    padding: var(--space-5) var(--space-12);
    font-size: var(--text-115);
    cursor: pointer;
  }

  .copy:hover,
  .copy:focus-visible {
    color: var(--fg);
    border-color: var(--hair-2);
    outline: none;
  }

  /* Not drawn (the mockup is static); the door's own error idiom. */
  .error {
    margin: var(--space-10) 0 0;
    color: var(--reject);
    font-size: var(--text-120);
  }

  /* The passkey form's inline sizing, moved out of style attributes:
     the app's CSP (default-src 'self') refuses those (see Fullfall's
     own header comment). */
  .pkform {
    max-width: 260px;
    margin: 0 auto;
    text-align: left;
  }

  .center {
    text-align: center;
  }

  @media (max-width: 620px) {
    .keys {
      flex-direction: column;
      align-items: center;
    }

    .key {
      width: 100%;
      max-width: 300px;
    }

    .prove {
      flex-direction: column;
      gap: var(--space-16);
      text-align: center;
    }

    .prove .divide {
      display: none;
    }

    .prove .half {
      flex: none;
      width: 100%;
      max-width: 280px;
    }

    .qr {
      margin: 0 auto var(--space-10);
    }

    .secret {
      margin-left: auto;
      margin-right: auto;
    }

    .thread {
      font-size: var(--text-100);
    }

    .thread .sep {
      padding: 0 var(--space-4);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    /* The rain's own still-rain rule lives in Fullfall.svelte; this
       block declines only this screen's entrance beats. */
    .stack,
    .wm {
      animation: none !important;
    }
  }
</style>
