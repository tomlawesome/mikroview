<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The way in, and the way out (#1386): the canvas the journey draws
  // on, the riding wordmark box, and the choreographies -- wayIn from
  // the sign-in door into the wizard, wayInApp from the sign-in door onto
  // the app (#1573), wayOut from Finish onto the fall. Ported from
  // round-15's an.js (wayIn, wayOut) and sign-in-motion round 8's
  // way-in.js (enter); the six beats themselves are lib/wizardJourney.ts's
  // journey().
  //
  // Mounted once in App.svelte beside the wizard. The door is the real
  // AuthScreen, held over the shell (App.svelte's .door-hold) while the
  // shell loads; the wizard mounts under it, and the swap -- the door
  // dropped, the wizard shown -- happens under the canvas's cover.
  //
  // Cross-component cues are classes on <body> (journey.css): the three
  // components involved never import each other.

  import { untrack } from 'svelte'
  import { authState } from '../../lib/auth.svelte'
  import { appState } from '../../lib/state.svelte'
  import { wizardState } from '../../lib/wizard.svelte'
  import { wizardJourney } from '../../lib/wizardJourney.svelte'
  import { journey, strike } from '../../lib/wizardJourney'
  import './journey.css'

  let canvas = $state<HTMLCanvasElement | null>(null)
  let ride = $state<HTMLElement | null>(null)

  const LETTERS_A = 'MIKRO'.split('')
  const LETTERS_B = 'VIEW'.split('')

  // The way in decides once the shell has loaded under the held door:
  // the ledger (wizardState.status, read on sign-in by Wizard.svelte) and
  // the device list (appState.initialLoadDone) are what "would the
  // wizard auto-launch" needs. Only an admin's answer waits on the
  // ledger, and not past its failing (wizardState.error): the wizard is
  // not launched for anyone else. initialLoadDone settles on a failed
  // load too, so a server that stops answering after the sign-in still
  // lets the door go, onto the app's own failure line. A load that never
  // answers (no request times out) would hold the door for good, with
  // no way on and no way to sign out: past LOAD_WAIT_MS it decides on
  // what it has, onto the shell's own loading states.
  const LOAD_WAIT_MS = 4000
  let waitOver = $state(false)
  $effect(() => {
    if (!wizardJourney.pending) return
    waitOver = false
    const id = setTimeout(() => (waitOver = true), LOAD_WAIT_MS)
    return () => clearTimeout(id)
  })
  $effect(() => {
    if (!wizardJourney.pending) return
    if (authState.state !== 'authenticated') return
    if (!waitOver && !appState.initialLoadDone) return
    if (!waitOver && authState.isAdmin && !wizardState.status && !wizardState.error) return
    untrack(() => {
      // A load that failed leaves the list empty without it being so.
      const how = wizardJourney.decide(appState.initialLoadDone && !appState.fetchFailed)
      if (how === 'play') wayIn()
      else if (how === 'app') wayInApp()
    })
  })

  const body = () => document.body
  const raf = (f: () => void) => requestAnimationFrame(() => requestAnimationFrame(f))

  function wayIn() {
    // The wizard has just been launched (decide()); it mounts under the
    // door this frame. Two frames on, both rects can be read.
    raf(() => {
      const src = (
        document.querySelector<HTMLElement>('.door-hold .wm-box .wm') ??
        document.querySelector<HTMLElement>('.door-hold .wm')
      )
      const bar = document.querySelector<HTMLElement>('.wiz .bar .wm')
      if (!src || !bar || !canvas || !ride) {
        wizardJourney.end()
        return
      }
      const from = src.getBoundingClientRect()
      const to = bar.getBoundingClientRect()
      wizardJourney.begin('in')
      body().classList.add('journey', 'am')
      // The sign-in screen's wordmark sits in a box; the setup screen's has none.
      ;(src.closest('.wm-box') ?? src).classList.add('gone')
      const ok = journey({
        canvas,
        ride,
        from,
        to,
        D: window.innerHeight * 3.2,
        scale: 1,
        slide: (y) => {
          wizardJourney.slideY = y
        },
        swap: () => {
          // Under the cover: the door goes, the page stands bare.
          wizardJourney.dropDoor()
        },
        groups: [
          [4350, () => body().classList.add('ak-bar')],
          [4450, () => body().classList.add('ak-strip')],
          [
            4550,
            () => {
              wizardJourney.rows = true
              strike([...document.querySelectorAll<HTMLElement>('.wiz .rail li')], 90)
            },
          ],
          [4800, () => strike([...(document.querySelector('.wiz .body')?.children ?? [])] as HTMLElement[], 120)],
          [
            5350,
            () => {
              // The footer's own beat: it stays away until here (an.js
              // removed #foot's `away` at 5350, not with the rail).
              wizardJourney.foot = true
              strike([...document.querySelectorAll<HTMLElement>('.wiz .foot')], 0)
            },
          ],
        ],
        landed: () => {
          wizardJourney.landed = true
        },
        done: () => {
          body().classList.remove('journey', 'am', 'ak-bar', 'ak-strip')
          document.querySelectorAll('.strike').forEach((el) => el.classList.remove('strike'))
          wizardJourney.end()
          document.querySelector<HTMLElement>('.wiz .body input')?.focus()
        },
      })
      if (!ok) {
        // No canvas context (jsdom): the reduced path.
        body().classList.remove('journey', 'am')
        wizardJourney.end()
      }
    })
  }

  // The length Finish plays the journey at (owner's "6b"): about 5 s.
  // Sign-in's way in onto the app plays at the same length (#1573).
  const FINISH_LENGTH = 0.78

  // Everything the way in onto the app put on <body> and the groups.
  const APP_CLASSES = ['journey', 'am', 'way-in', 'ak-bar', 'ak-strip', 'ak-fb', 'ak-landed']
  function settleApp() {
    body().classList.remove(...APP_CLASSES)
    document.querySelectorAll('.strike').forEach((el) => el.classList.remove('strike'))
  }

  // The way in onto the app (#1573): round 8's enter(), the journey from
  // the door's box to the first screen's bar, at Finish's length and on
  // its groups' clock. journey.css (`way-in`) holds the beats: the bar's
  // wordmark waits for the box, the rest of the bar fades on (ak-bar),
  // then on the fall the strip (ak-strip, at the swap), the columns
  // strike and the body arrives (ak-fb). Any other first screen (the
  // owner's "13a") has its bar fade on the same way and its own body
  // fade in over 300 ms where the fall's body would arrive.
  function wayInApp() {
    raf(() => {
      const src = (
        document.querySelector<HTMLElement>('.door-hold .wm-box .wm') ??
        document.querySelector<HTMLElement>('.door-hold .wm')
      )
      // The first screen: the deck's card in view, or the page outside
      // the deck.
      const screen =
        document.querySelector<HTMLElement>('.deck .card:not([aria-hidden="true"])') ??
        document.querySelector<HTMLElement>('#main-content')
      const bar = screen?.querySelector<HTMLElement>('.fall > .bar > .wm, .scene-bar > .wm')
      if (!src || !screen || !bar || !canvas || !ride) {
        wizardJourney.end()
        return
      }
      const from = src.getBoundingClientRect()
      const to = bar.getBoundingClientRect()
      wizardJourney.begin('in')
      body().classList.add('journey', 'am', 'way-in')
      const ok = journey({
        canvas,
        ride,
        from,
        to,
        D: window.innerHeight * 3.2,
        scale: FINISH_LENGTH,
        slide: (y) => {
          wizardJourney.slideY = y
        },
        swap: () => {
          // Under the cover: the door goes, the app stands, its strip on.
          wizardJourney.dropDoor()
          body().classList.add('ak-strip')
        },
        groups: [
          [4350, () => body().classList.add('ak-bar')],
          [4450, () => strike([...screen.querySelectorAll<HTMLElement>('.fall .rig g.band')], 90)],
          [4800, () => body().classList.add('ak-fb')],
          [5300, settleApp],
        ],
        landed: () => {
          wizardJourney.landed = true
          body().classList.add('ak-landed')
        },
        done: () => {
          settleApp()
          wizardJourney.end()
        },
      })
      if (!ok) {
        // No canvas context (jsdom): the reduced path.
        settleApp()
        wizardJourney.end()
      }
    })
  }

  // The way out: Finish plays the same journey at three-quarters speed.
  // `swap` is what finish() used to do outright -- show the fall and
  // close the wizard -- now done under the cover. `after` runs once the
  // journey is done and the fall stands: the tour's offer (#1386) waits
  // on it rather than on a clock of its own.
  export function wayOut(swap: () => void, after: () => void): boolean {
    // Only a bar to leave from is needed up front -- canvas and ride are
    // bound inside {#if wizardJourney.active}, so they do not exist
    // until begin('out') below mounts them (#1386). Reading them before
    // that always failed and Finish snapped straight to the fall.
    if (wizardJourney.active) return false
    const bar = document.querySelector<HTMLElement>('.wiz .bar .wm')
    if (!bar) return false
    wizardJourney.begin('out')
    // ak-bar and ak-strip from the start: the bar's chips and the strip
    // are the record and stay as the box leaves (DESIGN.md: "the bar's
    // chips as the record"). In an.js they were still on <body> from
    // the way in, which its done() never removed; wayIn's done() here
    // does, so the way out puts them back.
    body().classList.add('journey', 'am', 'ak-bar', 'ak-strip')
    // The canvas and ride mount this frame; two frames on, as wayIn
    // waits, both are in the DOM and the bar's rect is settled.
    raf(() => {
      const from = document.querySelector<HTMLElement>('.wiz .bar .wm')?.getBoundingClientRect()
      if (!from || !canvas || !ride) {
        body().classList.remove('journey', 'am')
        wizardJourney.end()
        swap()
        after()
        return
      }
      const ok = journey({
        canvas,
        ride,
        from,
        to: from,
        D: window.innerHeight,
        scale: FINISH_LENGTH,
        slide: (y) => {
          wizardJourney.slideY = y
        },
        swap: () => {
          swap()
          body().classList.add('ak-strip')
        },
        groups: [
          [4350, () => body().classList.add('ak-bar')],
          [4450, () => strike([...document.querySelectorAll<HTMLElement>('.fall .rig g.band')] as unknown as HTMLElement[], 90)],
          [4800, () => body().classList.add('ak-fb')],
          [
            5300,
            () => {
              body().classList.remove('journey', 'am', 'ak-bar', 'ak-strip', 'ak-fb')
              document.querySelectorAll('.strike').forEach((el) => el.classList.remove('strike'))
            },
          ],
        ],
        landed: () => {
          wizardJourney.landed = true
        },
        done: () => {
          body().classList.remove('journey', 'am', 'ak-bar', 'ak-strip', 'ak-fb')
          wizardJourney.end()
          after()
        },
      })
      if (!ok) {
        // No canvas context (jsdom outside the test's stand-in): the
        // reduced path -- hand over outright, same as wayIn's own !ok.
        body().classList.remove('journey', 'am')
        wizardJourney.end()
        swap()
        after()
      }
    })
    return true
  }

  // finish() asks for the way out through the state module rather than
  // importing this component: wizardRun.svelte.ts stays a plain module.
  $effect(() => {
    wizardJourney.wayOutHandler = wayOut
    return () => {
      wizardJourney.wayOutHandler = null
    }
  })
</script>

{#if wizardJourney.active}
  <canvas class="journey-fx" bind:this={canvas} aria-hidden="true"></canvas>
  <div class="ride" bind:this={ride} aria-hidden="true">
    <span class="wm">{#each LETTERS_A as c, i (i)}<span class="l">{c}</span>{/each}<em>{#each LETTERS_B as c, i (i)}<span class="l">{c}</span>{/each}</em></span>
  </div>
{/if}
