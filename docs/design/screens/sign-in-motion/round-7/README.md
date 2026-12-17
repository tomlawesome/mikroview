# Sign-in motion — round 7 (#1573)

Round 6's page, carried forward. Of round 6's two tiles the owner leaned
to the lit tiles, with this (2026-11-27, verbatim, round 6's README has
it): "The lit tiles is probably better but it's still not right... it's
overly uniform, I guess. It's not glitchy or chaotic enough". And then:
"In addition to the tiles, try some kind of transition into a
dysfunctional neon sign, that spells Mikroview. It's dodgy, it flickers
randomly and does other interesting things."

So this round draws two ways out. "The faulty tiles" are the lit tiles
with nothing left even. "The broken sign" turns the app into a big
faulty neon MIKROVIEW. Round 6's lit tiles are beside them to compare.
Each lasts four seconds, then the sign-in screen.

| | Open |
|---|---|
| The way in, and the two ways out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-7/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. The bar has three "Sign out:" buttons: The
faulty tiles, The broken sign, Round 6's lit tiles. Pressing one plays
it, and it stays lit amber: that is the one Sign out under "alex", top
right, plays from then on. The faulty tiles are lit to start with.

## What both share

- Four seconds from the click on Sign out to the dark (4.0 s exactly).
  Then the dark, and the sign-in screen's box striking on, as in
  round 3.
- **Nothing plays the same twice.** Which cell or letter fails, how,
  and when are drawn by lot on every play. Press a button several times
  to see the range.
- The colours still mean what they mean in the app: lane inks, red for
  refused, amber for now, the wordmark's amber MIKRO and blue VIEW.
- The flicker is the wordmark's own: tubes that strike, buzz, drop out
  and die.

## The faulty tiles

Round 6's lit tiles (neon cells in the lane ink of the column they
cover), with every even thing made uneven. Times are from the click on
Sign out.

1. **The app turns over in ragged clumps (20 ms to about 1500 ms).**
   The cells are no longer one size: singles, doubles side by side or
   stacked, and big ones four times the size. A few places never light
   at all and stay as dark holes. Neighbours come on together, out of
   step with the clump next to them. A few jump the queue and a few are
   late. Each cell turns over at its own speed, sideways or upright,
   and strikes on its own way: clean, buzzing, or with a stutter.
2. **While they hang, things go wrong.** Cells drop out, buzz or dim
   for a moment. A few never hold and buzz all the way through. A few
   are weak. Now and then one wears the wrong lane's ink. A whole lane
   loses its power for a third of a second and comes back.
3. **The screen tears.** About ten times, a strip of the screen (one to
   three rows of cells) jumps sideways for a few frames. Where it tears,
   each cell splits into a cyan ghost and a pink ghost either side of
   itself, and runs hot.
4. **The sign strikes on and takes the power (1450 ms).** Every cell on
   the screen dips and flickers back, and the whole screen jumps once.
   One ragged ring of amber light runs out from the sign (from 1500 ms).
   The sign is not sound either: its letters keep failing and coming
   back.
5. **The cells go out in chunks towards the sign (from about 1750
   ms).** A few give up early. Most go from the edges inwards, clump by
   clump. A few hang on alone in the dark until about 3700 ms. Each
   dies its own way: like a tube, in a buzz, or with a pop of light.
   The whole screen jumps once more on the way.
6. **Only the sign is lit,** and it flickers out (3850 to 4000 ms).

## The broken sign

The app loses its power and a big neon MIKROVIEW, about seven tenths of
the screen wide (960 px at most), tries to come on in the dark where the sign-in
screen's box will be. Amber MIKRO, blue VIEW, an amber frame of four
tubes round it, and its light on the floor beneath. It is not a sound
sign. Times are from the click on Sign out.

1. **The app goes dark a column at a time (0 to about 650 ms).** Each
   column flickers out like a tube, at its own moment. The sign's unlit
   glass shows as the dark comes.
2. **The letters strike on in no order (from about 320 ms).** One at a
   time, each its own way: clean, buzzing, or with a stutter. The frame
   comes on a side at a time. One side of the frame never holds and
   buzzes throughout.
3. **One letter cannot catch.** It flashes weakly while the others
   come on, and at last catches with a few sparks (about 1750 to 1950
   ms).
4. **One letter's fixing gives (about 1400 to 1560 ms).** It goes dark,
   swings loose from the fixing that still holds, and hangs crooked,
   buzzing back on. It is never the I.
5. **One letter runs the wrong colour (about 2000 ms, for half a
   second).** It buzzes red, then goes back to its own.
6. **MIKRO and VIEW take turns going out (about 2300 to 3000 ms).**
   MIKRO, then VIEW, then MIKRO again.
7. **All the while,** every letter drops out, buzzes or dims a time or
   three, by lot.
8. **The surge (3000 to 3130 ms).** The whole sign goes white hot and
   shakes.
9. **The letters blow, one after another (3130 to 3600 ms),** in no
   order, each with a few sparks. The frame's sides go out among them.
   The loose letter drops off and falls out of the sign, flickering out
   as it goes.
10. **One letter is left, buzzing alone in the dark (from about 3640
    ms),** near the middle. It flickers out (3850 to 4000 ms).

On a phone the sign is two rows, MIKRO over VIEW.

The sign-in screen's small box does not show during this one: the big
sign is the sign. The box strikes on after the dark as usual.

### The sparks

The journey (the way in) was ratified without sparks. These are few and
small: when the dud letter catches, when the fixing gives, and as each
letter blows. If they are not wanted they come out without changing
anything else.

## Round 6's lit tiles

On the page unchanged, to compare. Round 6's README describes them.
The lane tiles and round 5's tiles are not on this page (not picked);
rounds 5 and 6 still play them.

## For the build

- As rounds 4 to 6: the app signs out by reloading the page
  (`frontend/src/lib/auth.svelte.ts`, `location.reload()`). The exit
  plays before the reload. The box striking on plays after it, on the
  sign-in screen (`AuthLogin.svelte` already knows it follows a
  sign-out, `consumeJustSignedOut()`). Send the sign-out request at the
  click, alongside the animation, and reload when both are done.
- Each exit is drawn on one canvas laid over the app. It only covers
  what is showing, so it works from any screen.
- Only the chosen one is built. In `way-in.js` each is one function
  (`faultyOut`, `brokenOut`, and round 6's `litOut`) on `exitStage`
  (the sign and the four seconds). `lanes` gives the lane inks.
- Both stamp small pictures drawn once (a cell per ink and size; a
  letter as glass, lit and white hot) rather than drawing a glow for
  every part on every frame.
- Everything drawn by lot is decided once, when the exit starts. The
  flicker is a repeatable function of the time, so a frame can be
  drawn at any moment without having played the frames before it.
- This page reads the lane inks off the stand-in's strip. The build
  takes them from the app's own lanes.
- The big sign uses the wordmark's own typeface, at weight 800.

## Reduced motion

As rounds 3 to 6: the app fades to dark (200 ms) and the sign-in screen
fades in (200 ms). Nothing moves, flickers or tears. The same for all
three.

## Changed from round 6

- Two new ways out, and three "Sign out:" buttons to choose between
  them and round 6's lit tiles.
- The lane tiles and round 5's tiles are off the page.
- Nothing else.

## Carried forward, unchanged

Everything else on the page, from rounds 2 to 6: the way in on every
sign-in at the Shorter length (about 5 s, owner's 6b), the box that
never moves, the centred red line and its wording, the step change, the
waiting button, the reload while signed in, the dark cold load, the
dark and the box striking on after a way out, and the four points
decided in round 2. Round 2's, round 3's and round 5's READMEs describe
each.

## Files

- `way-in.html`, `way-in.css`, `way-in.js`: this round's page.
- The journey and the stand-in app are still round 2's copies in
  `../round-2/way-in/`, not edited.

## Honest gaps

- Round 2's gaps all still hold: the landing is round 15's fall
  standing in for the app's first screen, it is not drawn for a phone,
  the waits for the server and the reload are fixed stand-ins, and
  session expiry, forced enrolment, passkeys and set-a-new-password are
  not drawn.
- Checked in Chromium only, at 1280x800 and 400x780, and with reduced
  motion. Firefox and Safari have not been looked at.
- Checked frame by frame with the page's clock driven by hand, not by
  watching at speed, because the machine was too busy to play them
  smoothly. Both of these are about flicker and timing, which stills
  show worst. How they feel at speed is for the owner to judge.
- Each was looked at on a handful of plays. Because every play differs,
  an unlucky draw (too quiet, or too busy) may exist that was not seen.
- Flashing: both flicker hard over the whole screen for four seconds.
  Neither has been measured against the three-flashes-a-second limit in
  WCAG 2.3.1. Reduced motion turns all of it off, but the default has
  not been checked.
- How hard each is on a slow machine has not been measured.
- Leaving a screen with no columns, the lanes are even bands that
  follow nothing on that screen (as round 6).
- On a phone the row of play buttons wraps and covers the bottom of
  the screen. The buttons are not part of the design.

## Owner verdicts

- 2026-11-28, in chat, verbatim, answering "which way out" (11c was
  "neither yet"): "11c Tiles is the way to go but there's a couple of
  big full screen 'glitches' that just look like the page has stalled.
  Those are too far, as to the user they just read as genuine lag."

  Read as: the faulty tiles are the direction. The broken sign is not
  picked. What has to go is anything done to the whole screen at once:
  the two jumps of the whole screen, and the dip of every cell together
  as the sign strikes. Round 8 draws the tiles without them.
