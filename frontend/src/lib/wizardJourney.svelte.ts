// SPDX-License-Identifier: AGPL-3.0-only
//
// The wizard's way in and way out (#1386): the state the journey runs
// on, and its two doors. DESIGN.md, "The way in, and the way out": one
// journey, played in on Enter at the door and again on Finish, onto the
// fall; both a short crossfade under reduced motion.
//
// Not to be confused with lib/tour.svelte.ts, the deck tour (#646's
// last beat). The walk that used to come before the wizard on a
// brand-new install is retired (owner, 2026-09-30, on #1386): the
// install plays this way in straight after the admin account is made
// (AuthSetup's Continue), and the tour is offered after Finish instead.
//
// The sequence on the way in: a sign-in step that can land a session --
// the password alone, the second factor after it, a new password after a
// one-time code, or AuthSetup's Continue -- holds the door while its
// answer is awaited (signingIn) and arms the way in once it has landed
// (signedIn), for every account (#1573). The door stays mounted
// (holdDoor) while the shell loads underneath; once the first load and,
// for an admin, the ledger are known, WizardJourney.svelte asks
// decide(): if the wizard would auto-launch, the journey launches it and
// plays onto it (#1386); otherwise the journey plays onto the app
// itself, the account's own first screen (#1573, round 8's enter()).
// A reload or a restored session (authState.check()) never arms it.

import { appState } from './state.svelte'
import { authState } from './auth.svelte'
import { wizardState } from './wizard.svelte'
import { reducedMotion } from './wizardJourney'

type JourneyPhase = 'idle' | 'in' | 'out'

/** The reduced-motion crossfade's length: round-15's door.css fades the
 * door over 300ms and wizard.js's beat() caps every wait at 300ms. */
export const CROSSFADE_MS = 300

/** crossfade puts `journey-fade` on <body> (journey.css: the held door,
 * or the wizard page, fades to nothing over CROSSFADE_MS), then takes it
 * off and runs the hand-over. */
function crossfade(then: () => void): void {
  const body = typeof document === 'undefined' ? null : document.body
  body?.classList.add('journey-fade')
  setTimeout(() => {
    body?.classList.remove('journey-fade')
    then()
  }, CROSSFADE_MS)
}

class WizardJourneyState {
  phase = $state<JourneyPhase>('idle')
  /** the sign-in door stays mounted over the shell while this is true */
  holdDoor = $state(false)
  /** a successful sign-in is waiting for the shell to load before deciding */
  pending = $state(false)
  /** how far the door's stack (in) or the wizard's main (out) has slid */
  slideY = $state(0)
  /** the arriving groups: the bar's chips, the strip; body rows strike individually */
  bar = $state(false)
  strip = $state(false)
  /** the fall's body and axis, on the way out */
  fallBody = $state(false)
  /** the step rows have struck; the rail stands (the way in) */
  rows = $state(false)
  /** the footer's own beat (5.35s on the way in): it strikes last, after
   * the form's rows, and stays away until then (an.js's wayIn groups) */
  foot = $state(false)
  /** the ride has landed on the bar; the bar's own wordmark takes over */
  landed = $state(false)

  /** WizardJourney.svelte registers the way out here while mounted, so
   * wizardRun.finish() can ask for it without importing a component. */
  wayOutHandler: ((swap: () => void, after: () => void) => boolean) | null = null

  get active(): boolean {
    return this.phase !== 'idle'
  }

  /** enter is the door's Enter: a sign-in just succeeded. */
  enter(): void {
    if (this.active) return
    this.pending = true
    this.holdDoor = true
  }

  /** signingIn holds the door while a sign-in step's answer is awaited,
   * so the sign-in screen the account is looking at is the one held over
   * the loading app (#1573): the state flips to 'authenticated' before
   * the step's promise settles, and without the hold the screen would be
   * unmounted in that flush and a fresh copy mounted after it. */
  signingIn(): void {
    if (!this.active) this.holdDoor = true
  }

  /** signedIn arms the way in once a sign-in step has settled, if it
   * actually landed a session -- any account, admin or not (#1573).
   * Called after every step that can finish signing in, not only the
   * password: with a second factor owed the password step leaves
   * 'pending-factor'. Where it did not land one, signingIn's hold is let
   * go. */
  signedIn(): void {
    if (authState.state === 'authenticated') this.enter()
    else this.signInSettled()
  }

  /** signInSettled lets signingIn's hold go when the step did not arm
   * the way in (a refusal, a second factor owed, an error). */
  signInSettled(): void {
    if (!this.pending && !this.active) this.holdDoor = false
  }

  /** decide is called once the shell has loaded under the held door.
   * Returns 'play' when the wizard is launching and the journey should
   * run onto it, 'app' when the journey should run onto the app itself
   * (#1573), and 'release' when there is no journey: nothing was armed,
   * or reduced motion's crossfade takes the door down. */
  decide(listLoaded = true): 'play' | 'app' | 'release' {
    if (!this.pending) return 'release'
    this.pending = false
    // The wizard is an admin's (Wizard.svelte's own auto-launch is gated
    // the same way): the ledger is readable by every account, so its
    // answer alone would launch it for a viewer.
    // A device list that has not loaded is not an empty one (#1578): past
    // the wait with no list the door goes without launching, and the
    // wizard's own auto-launch (Wizard.svelte, which also waits for the
    // list) opens it if the list then arrives empty. The slot is not
    // spent here, so only one of the two can launch it.
    if (
      !authState.isAdmin ||
      !listLoaded ||
      !wizardState.wouldAutoLaunch(appState.devices.length > 0)
    ) {
      if (reducedMotion()) {
        // The same short crossfade: the held door fades over the app
        // standing under it, then comes down.
        crossfade(() => {
          this.holdDoor = false
        })
        return 'release'
      }
      // The journey runs the door away (AuthScreen's `.in`) as it does
      // onto the wizard; WizardJourney.svelte plays it onto the app.
      this.phase = 'in'
      return 'app'
    }
    wizardState.markAutoLaunchSpent()
    if (reducedMotion()) {
      // The short crossfade (DESIGN.md, "Reduced motion"): the wizard
      // mounts under the held door and plays its own opacity-only
      // entrance (wizard.css's reduced rule) while the door fades over
      // it; then the door comes down. Letting the door down outright
      // was a cut, not a crossfade.
      wizardState.launch()
      crossfade(() => {
        this.holdDoor = false
      })
      return 'release'
    }
    // The phase is set before the launch so Wizard.svelte mounts already
    // knowing the journey drives its entrance.
    this.phase = 'in'
    wizardState.launch()
    return 'play'
  }

  /** wayOut plays Finish's journey; `swap` (show the fall, close the
   * wizard) runs under its cover, and `after` once it has landed.
   * Returns false -- and does nothing -- where the journey cannot play,
   * so the caller swaps outright (and runs `after` itself). */
  wayOut(swap: () => void, after: () => void): boolean {
    if (reducedMotion()) {
      // The short crossfade: the wizard fades over the fall standing
      // behind it (the deck is already there), then the hand-over.
      crossfade(() => {
        swap()
        after()
      })
      return true
    }
    if (!this.wayOutHandler) return false
    return this.wayOutHandler(swap, after)
  }

  /** begin marks the journey running in a direction; end clears it. */
  begin(phase: 'in' | 'out'): void {
    this.phase = phase
    this.slideY = 0
    this.bar = false
    this.strip = false
    this.fallBody = false
    this.rows = false
    this.foot = false
    this.landed = false
  }

  end(): void {
    this.phase = 'idle'
    this.holdDoor = false
    this.pending = false
    this.slideY = 0
    this.bar = false
    this.strip = false
    this.fallBody = false
    this.rows = false
    this.foot = false
    this.landed = false
  }

  /** the door is gone (the swap on the way in) */
  dropDoor(): void {
    this.holdDoor = false
  }
}

export const wizardJourney = new WizardJourneyState()
