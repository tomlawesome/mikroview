# Sign-in motion — round 8 (#1573)

Round 7's page, carried forward. Of round 7's two ways out the owner
chose the tiles, with this (2026-11-28, verbatim, round 7's README has
it): "11c Tiles is the way to go but there's a couple of big full
screen 'glitches' that just look like the page has stalled. Those are
too far, as to the user they just read as genuine lag."

So this round keeps the faulty tiles and takes out everything that was
done to the whole screen at once. Round 7's version is beside it to
compare. It lasts four seconds, then the sign-in screen.

| | Open |
|---|---|
| The way in, and the way out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-8/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. The bar has two "Sign out:" buttons: The
faulty tiles, and Round 7's, with the whole-screen jumps. Pressing one
plays it, and it stays lit amber: that is the one Sign out under
"alex", top right, plays from then on. The faulty tiles are lit to
start with.

## The rule this round adds

**Nothing happens to the whole screen at once.** Every fault is one
cell, one clump of cells, one strip or one lane, and the rest of the
screen keeps moving while it happens. A fault that stops or shifts
everything together looks like the page itself has hung; a fault that
the rest of the screen carries on around looks like part of the show.

## What changed from round 7

Three things were done to the whole screen in round 7. All three are
gone:

1. **The jump as the sign strikes (about 1740 ms).** The whole screen
   moved sideways for a few frames. Removed.
2. **The second jump (between 2450 and 3000 ms).** The same. Removed.
3. **The dip as the sign strikes (1450 ms).** Every cell on the screen
   went dim and flickered back together. Now the dip runs out from the
   sign just behind the amber ring: each cell flickers as the ring
   passes it, so it crosses the screen as a wave and the rest stays
   lit.

Kept, because none of them stops the whole screen: cells dropping out,
buzzing and dimming on their own; a lane losing its power for a third
of a second; and about ten tears, each a strip one to three rows of
cells high that jumps sideways for a few frames.

The broken sign and round 6's lit tiles are off the page (not picked);
rounds 6 and 7 still play them. Nothing else changed.

## The faulty tiles, as drawn now

Neon cells in the lane ink of the column they cover, with nothing even.
Times are from the click on Sign out. Nothing plays the same twice:
which cell fails, how, and when are drawn by lot on every play.

1. **The app turns over in ragged clumps (20 ms to about 1500 ms).**
   The cells are not one size: singles, doubles side by side or
   stacked, and big ones four times the size. A few places never light
   and stay as dark holes. Neighbours come on together, out of step
   with the clump next to them. A few jump the queue and a few are
   late. Each cell turns over at its own speed, sideways or upright,
   and strikes on its own way: clean, buzzing, or with a stutter.
2. **While they hang, things go wrong.** Cells drop out, buzz or dim
   for a moment. A few never hold and buzz all the way through. A few
   are weak. Now and then one wears the wrong lane's ink. A whole lane
   loses its power for a third of a second and comes back.
3. **Strips of the screen tear.** About ten times, a strip one to three
   rows of cells high jumps sideways for a few frames. Where it tears,
   each cell splits into a cyan ghost and a pink ghost either side of
   itself, and runs hot.
4. **The sign strikes on and takes the power (1450 ms).** One ragged
   ring of amber light runs out from the sign (from 1500 ms), and the
   dip follows it: each cell flickers as the ring passes. The sign is
   not sound either: its letters keep failing and coming back.
5. **The cells go out in chunks towards the sign (from about 1750
   ms).** A few give up early. Most go from the edges inwards, clump by
   clump. A few hang on alone in the dark until about 3700 ms. Each
   dies its own way: like a tube, in a buzz, or with a pop of light.
6. **Only the sign is lit,** and it flickers out (3850 to 4000 ms).

Then the dark, and the sign-in screen's box striking on, as in round 3.

## For the build

- As rounds 4 to 7: the app signs out by reloading the page
  (`frontend/src/lib/auth.svelte.ts`, `location.reload()`). The exit
  plays before the reload. The box striking on plays after it, on the
  sign-in screen (`AuthLogin.svelte` already knows it follows a
  sign-out, `consumeJustSignedOut()`). Send the sign-out request at the
  click, alongside the animation, and reload when both are done.
- The exit is drawn on one canvas laid over the app. It only covers
  what is showing, so it works from any screen.
- In `way-in.js` it is one function, `faultyOut(then, whole)`, on
  `exitStage` (the sign and the four seconds). Build it with `whole`
  false and leave out what `whole` switches on: that is round 7's, kept
  on this page only to compare. `lanes` gives the lane inks.
- It stamps small pictures drawn once (a cell per ink and size) rather
  than drawing a glow for every cell on every frame.
- Everything drawn by lot is decided once, when the exit starts. The
  flicker is a repeatable function of the time, so a frame can be drawn
  at any moment without having played the frames before it.
- This page reads the lane inks off the stand-in's strip. The build
  takes them from the app's own lanes.

## Reduced motion

As rounds 3 to 7: the app fades to dark (200 ms) and the sign-in screen
fades in (200 ms). Nothing moves, flickers or tears.

## Carried forward, unchanged

Everything else on the page, from rounds 2 to 7: the way in on every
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
  watching at speed. Whether anything still reads as the page hanging
  is a judgement about feel at speed, and that is the owner's.
- It was looked at on a handful of plays. Because every play differs,
  an unlucky draw (several tears and a lane dip landing together) may
  exist that was not seen.
- Flashing: it flickers over the whole screen for four seconds. It has
  not been measured against the three-flashes-a-second limit in WCAG
  2.3.1. Reduced motion turns all of it off, but the default has not
  been checked.
- How hard it is on a slow machine has not been measured. A slow
  machine dropping frames would look like the lag this round removes.
- Leaving a screen with no columns, the lanes are even bands that
  follow nothing on that screen (as round 6).
- On a phone the row of play buttons wraps and covers the bottom of
  the screen. The buttons are not part of the design.

## Owner verdicts

- 2026-11-28, in chat, verbatim, answering "Is this the way out?" (12a
  was "Yes, build it"): "12a"

  Read as: ratified. The faulty tiles as drawn in this round are the
  way out. Recorded in `docs/decisions/sign-in-motion.md`.
