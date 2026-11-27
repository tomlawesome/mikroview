# Sign-in motion — round 6 (#1573)

Round 5's page, carried forward. Of round 5's four ways out the owner
picked the tiles, with this (2026-11-27, verbatim, round 5's README has
it): "Hmmm I quite like the tiles, but its not quite right.. it doesn't
quite fit with the identity of mikroview yet". So this round keeps the
tiles' four seconds beat for beat and draws the tiles again, two ways,
in the app's own hand. Round 5's tiles are beside them to compare.

| | Open |
|---|---|
| The way in, and the tiles way out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-6/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. The bar has three "Sign out:" buttons: The lit
tiles, The lane tiles, Round 5's tiles. Pressing one plays it, and it
stays lit amber: that is the one Sign out under "alex", top right, plays
from then on. The lit tiles are lit to start with.

## What was off in round 5's tiles

They were flat squares in all twelve of the app's colours at random,
with white flashes. That is anybody's mosaic. MikroView's look, in the
owner's words (wizard round 8's README): "Mikroview uses beautiful,
elegantly delivered visuals for clear display, and colour to bring it
alive." In the app that means a dark ground, colour as light on it, and
every colour meaning something: a lane ink under each column, blue for
traffic let through, red for refused, amber for now, and a wordmark
whose letters strike on like tubes.

## What both new ones share

- **The beats are round 5's.** The app turns over a tile at a time from
  the Sign out click (20 ms to about 1400 ms). The sign strikes on over
  the tiles (from 1450 ms). One ring of light runs out from it (from
  1500 ms). The tiles go dark from the edges of the screen inwards,
  closing on the sign (2150 to about 3700 ms). Only the sign is lit,
  and it flickers out (3850 to 4000 ms). Then the dark, and the
  sign-in screen as in round 3. Four seconds from the click to the dark.
- **The lanes.** Each tile wears the lane ink of the column it covers
  on the app's first screen, so the screen turns over into the app's
  own columns of colour, edge to edge. The inks are read off the strip
  under the top bar. On a phone, or a screen with no columns, the lanes
  are even bands in four of the lane inks.
- **Red only where something was refused:** a few small bursts of red
  tiles, as the app's first screen shows refusals. Where they fall
  differs every time.
- **Amber only for the sign and its ring.** Amber is "now" in the app.
- **No white.** A tile flashes in its own ink.
- Tiles are 40 px (30 px on a phone), as round 5.

## The lit tiles

Neon cells. Each tile is a tube bent into a square: a thin glowing
outline in its lane ink on the dark, with a breath of the ink inside.

1. Each cell strikes on like one of the wordmark's tubes: a first
   flash, a dip, then full, filled with light for a moment (about half
   a second) before it settles to the outline.
2. While they hang, the cells breathe slowly. About one in seven stays
   part filled.
3. The ring out from the sign fills each cell it passes with amber.
4. Each cell goes out like a tube dying (300 ms of flicker), leaving a
   faint afterglow for a moment. Nothing shrinks or slides.

Most of the screen stays dark between the outlines. This is the one
that looks most like the sign-in screen's wordmark box.

## The lane tiles

Solid blocks, as the strip under the top bar draws a lane: filled
squares with slightly rounded corners and a hairline of dark between
them.

1. Each block flips on (240 ms) with a flash of its own ink made pale.
2. A lane is three depths of its one ink, so it is not a flat sheet,
   and it shimmers slowly.
3. The ring out from the sign turns each block it passes amber.
4. Each block flips off (240 ms), flattening to a line, with the same
   pale flash.

This is the closer of the two to round 5's tiles: the same solid
squares, with the colours put in order.

## Drawn and dropped

A third, "the log tiles": small dark cards, each with a lane line along
the top and the log's blue and red marks under it. Once the screen had
turned over it was mostly dark and dull. It is not on the page.

## For the build

- As rounds 4 and 5: the app signs out by reloading the page
  (`frontend/src/lib/auth.svelte.ts`, `location.reload()`). The exit
  plays before the reload. The box striking on plays after it, on the
  sign-in screen (`AuthLogin.svelte` already knows it follows a
  sign-out, `consumeJustSignedOut()`). Send the sign-out request at the
  click, alongside the animation, and reload when both are done.
- Each exit is drawn on one canvas laid over the app, plus the sign. It
  only covers what is showing, so it works from any screen.
- Only the chosen one is built. In `way-in.js` each is one small
  function (`litOut`, `laneOut`) on shared parts: `tileField` (the
  tiles, their lanes and their times), `tilesStage` (the beats) and
  `exitStage` (the sign and the four seconds). Round 5's is
  `tiles5Out`.
- The lit tiles stamp a small picture per ink (drawn once) rather than
  drawing a glow for every tile on every frame.
- This page reads the lane inks off the stand-in's strip. The build
  takes them from the app's own lanes.

## Reduced motion

As rounds 3, 4 and 5: the app fades to dark (200 ms) and the sign-in
screen fades in (200 ms). Nothing moves. The same for all three.

## Changed from round 5

- The tiles are drawn again, two ways.
- The iris, the shutters and the flight out are not on this page (they
  were not picked). Rounds 4 and 5 still play them.
- Three "Sign out:" buttons in place of four.
- Nothing else.

## Carried forward, unchanged

Everything else on the page, from rounds 2 to 5: the way in on every
sign-in at the Shorter length (about 5 s, owner's 6b), the box that
never moves, the centred red line and its wording, the step change, the
waiting button, the reload while signed in, the dark cold load, the
sign and how it strikes on and dies, the dark and the box striking on
after it, and the four points decided in round 2. Round 2's, round 3's
and round 5's READMEs describe each.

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
- Checked in Chromium only, at 1280x800 and 400x780 (the lit tiles at
  820x700 too), and with reduced motion. Firefox and Safari have not
  been looked at.
- Checked frame by frame with the page's clock driven by hand, not by
  watching at speed, because the machine was too busy to play them
  smoothly. How they feel at speed is for the owner to judge.
- How hard each is on a slow machine has not been measured. The lit
  tiles draw the most.
- The stand-in's first screen has every column watched. How a lane
  with no log should look in the tiles (the app hatches it) is not
  drawn.
- Leaving a screen with no columns, the lanes are even bands that
  follow nothing on that screen. Whether the lanes should always be the
  first screen's is for the build.
- On a phone the row of play buttons wraps and covers the bottom of
  the screen. The buttons are not part of the design.

## Owner verdicts

On the two tiles (owner, 2026-11-27, in chat, verbatim). Question 10 was
"Which tiles?":

- "The lit tiles is probably better but it's still not right... it's
  overly uniform, I guess. It's not glitchy or chaotic enough"

And, sent while round 7 was being drawn (verbatim):

- "In addition to the tiles, try some kind of transition into a
  dysfunctional neon sign, that spells Mikroview. It's dodgy, it
  flickers randomly and does other interesting things."

Read as: the lit tiles are the base, not ratified as drawn. They are too
even, and are to be made glitchy and chaotic. The lane tiles were not
picked. A second way out is wanted beside them: the app turns into a
faulty neon sign that spells MikroVIEW. Round 7 draws both.
