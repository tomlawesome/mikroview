<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import { authState } from '../lib/auth.svelte'
  import AuthScreen from './AuthScreen.svelte'
  import { wizardJourney } from '../lib/wizardJourney.svelte'
  import { passkeysUsableAt } from '../lib/passkeys.svelte'

  // The way out (#645, round 5): a sign-out plays the door's beat in
  // reverse before the ordinary entrance. authState.consumeJustSignedOut()
  // reads and clears the one-shot flag AuthState.logout() sets, so a
  // plain page load (never signed out) never replays it. Read once at
  // mount, matching AuthState's other consume-once URL flags.
  const reverseBeat = authState.consumeJustSignedOut()

  // Enter at the door starts the way in (#1386, #1573) -- for every
  // account; the journey decides once the shell has loaded whether it
  // plays onto the wizard or onto the app. Every step that can finish
  // signing in goes through here, not only the password: an account
  // holding a factor is signed in by the factor step, and arming on the
  // password alone never played it. The door is held from the moment the
  // step is sent (signingIn), so this very screen is the one held over
  // the loading app, not a fresh copy mounted after the state flips.
  async function armed(step: Promise<string | null>): Promise<string | null> {
    wizardJourney.signingIn()
    try {
      const result = await step
      if (result === null) wizardJourney.signedIn()
      return result
    } finally {
      wizardJourney.signInSettled()
    }
  }

  // #1573: held over the loading app, the screen keeps showing the step
  // just completed -- the code step after a code was accepted, never a
  // fresh password form -- though authState has already moved on to
  // 'authenticated'. The held block and the prove step go with it (#1446):
  // authState forgets both the moment somebody is signed in.
  type Step = 'password' | 'factor' | 'prove' | 'new-password'
  interface Shown {
    step: Step
    held: typeof authState.held
    prove: typeof authState.prove
  }
  const STEPS: Partial<Record<typeof authState.state, Step>> = {
    'must-change-password': 'new-password',
    'pending-factor': 'factor',
    'pending-prove': 'prove',
  }
  const live = $derived<Shown>({
    step: STEPS[authState.state] ?? 'password',
    held: authState.held,
    prove: authState.prove,
  })
  let last: Shown = { step: 'password', held: '', prove: null }
  const shown = $derived.by<Shown>(() => {
    if (wizardJourney.holdDoor && authState.state === 'authenticated') return last
    last = live
    return live
  })
  const step = $derived(shown.step)

  // #1251: after signing in with the one-time code an administrator read
  // out, the door does not open -- it asks for a password of your own
  // first, and there is nothing else on the screen until it has one. The
  // server agrees: this session can reach the change-password route and
  // nothing else, so a half-drawn app would be an app of failed
  // requests. Same door, same beat, one field swapped.
  const settingNewPassword = $derived(step === 'new-password')

  // #1249's second step: the password was right, but the account holds
  // a factor -- authState.login() already left this in 'pending-factor'
  // rather than 'authenticated', with the server's own pending cookie
  // carrying the login the rest of the way.
  const enteringCode = $derived(step === 'factor')

  // #1446: a held sign-in that a passkey settles. No password or code
  // left to ask for, so AuthScreen draws only the passkey and the ways
  // round it.
  const proving = $derived(step === 'prove')

  // The wording here has to follow what login() actually told us this
  // account holds (authState.pendingSecondFactor), not assume an
  // authenticator app -- a passkey-only account was being told to open
  // an app it doesn't have. AuthScreen's own factorOnly rendering already
  // picks the right control per entry (passkey button / code box /
  // recovery note); this only has to agree with it in words -- so a
  // passkey counts only where AuthScreen would offer its button.
  const hasPasskeyFactor = $derived(
    authState.pendingSecondFactor.includes('passkey') && passkeysUsableAt(authState.pendingPasskeyOrigin),
  )
  const hasTotpFactor = $derived(authState.pendingSecondFactor.includes('totp'))
  const factorTitle = $derived(hasPasskeyFactor && !hasTotpFactor ? 'Use your passkey' : 'Enter your code')
  const factorSubtitle = $derived(
    hasPasskeyFactor && hasTotpFactor
      ? "Your password was right. Use your passkey, or enter the current code from your authenticator app, to finish signing in."
      : hasPasskeyFactor
        ? 'Your password was right. Use your passkey to finish signing in.'
        : hasTotpFactor
          ? "Your password was right. Enter the current code from your authenticator app to finish signing in."
          : 'Your password was right. Enter one of your recovery codes to finish signing in.',
  )
</script>

<!-- One screen across the steps (#1573): the box and the rain stay
     mounted; AuthScreen swaps only the fields under the box, with a
     fade, when these props change. No title on the password step: the
     framed wordmark is the title and the submit is the scene's own
     "Enter" (round-29 door, #645). -->
<AuthScreen
  hung
  title={settingNewPassword ? 'Set a new password' : enteringCode ? factorTitle : ''}
  subtitle={settingNewPassword
    ? "Your one-time code got you in. Choose a password only you know, and that is the last you'll need the code for."
    : enteringCode
      ? factorSubtitle
      : ''}
  submitLabel={settingNewPassword ? 'Set password' : enteringCode ? 'Continue' : 'Enter'}
  passwordOnly={settingNewPassword}
  factorOnly={enteringCode && !settingNewPassword}
  onsubmit={settingNewPassword
    ? (_username, password) => armed(authState.setNewPassword(password))
    : enteringCode || proving
      ? undefined
      : (username, password) => armed(authState.login(username, password))}
  onSubmitFactor={enteringCode && !settingNewPassword ? (code) => armed(authState.submitFactor(code)) : undefined}
  onLoginWithPasskey={enteringCode && !settingNewPassword ? () => armed(authState.loginWithPasskey()) : undefined}
  held={step === 'password' ? shown.held : ''}
  prove={proving ? shown.prove : null}
  onProve={() => armed(authState.proveWithPasskey())}
  onEscape={(code) => armed(authState.submitEscape(code))}
  ssoAvailable={step === 'password' && authState.ssoAvailable}
  reverseBeat={reverseBeat}
/>
