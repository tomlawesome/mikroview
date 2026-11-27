# Sign-in motion — round 5 (#1573)

Round 4's page, carried forward. Round 4's way out, "the flight out",
got this verdict (owner, 2026-11-27, verbatim, round 4's README has it):
"8 it's alright, it's an option, but you copied the intro instead of
creating somwthing unique..." So this round draws three ways out of
their own, none of them the way in run backwards, and keeps the flight
out beside them as a fourth. Each lasts four seconds, then the sign-in
screen.

| | Open |
|---|---|
| The way in, and the ways out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-5/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. The bar has four "Sign out:" buttons: The
iris, The shutters, The tiles, The flight out (round 4). Pressing one
plays it, and it stays lit amber: that is the one Sign out under
"alex", top right, plays from then on. The iris is lit to start with.

## Why three

Three single attempts at the way out have missed (rounds 2, 3 and 4).
Three side by side lets the owner choose by looking. One is picked; the
others are dropped.

## What all three share

- Four seconds from the click on Sign out to the dark (4.0 s exactly).
- Each covers the whole screen in colour, so it cannot be missed.
- None uses the rain, the tube line or a box that flies: those belong to
  the way in.
- "The sign" is the sign-in screen's wordmark box, at the place and size
  it has on the sign-in screen. In each exit it strikes on amber,
  letter by letter, over the colour. It is the last thing lit (in the
  iris, a point of light where it was), and that flickers out like a
  tube dying from 3850 to 4000 ms.
- Then, unchanged from round 3: the page reloads in the dark (a 250 ms
  stand-in here; a slower reload is a longer dark, nothing else). The
  box strikes on (420 ms) in the same place at the same size. The
  fields rise 240 ms behind it (300 ms). The sign-in screen's rain
  fades up (700 ms). The box is back by about 4.7 s after the click and
  the fields are ready at about 4.8 s.
- Borrowed, and only this: the way the letters flicker on, and the
  tube-dying flicker, are the app's existing ones.

## The iris

MikroVIEW is a lens, and it closes. Times are from the click on Sign
out.

1. **The iris closes in three clicks (0 to 1950 ms).** Twelve blades,
   one in each of the app's twelve colours, each edged with a tube of
   light, swing in from outside the screen around the place where the
   sign will be. There are three steps: 0 to 550, 750 to 1250, and 1450
   to 1950 ms. Each lands with a small overshoot and its edges flare.
   The iris turns as it closes. The app shows through the hole, smaller
   at each click, and what is left of it in the hole dims to dark (1250
   to 1950 ms).
2. **The sign strikes on in the hole (from 2000 ms)** and holds there
   until 3000 ms, with the iris turning slowly round it.
3. **The iris shuts over the sign (3000 to 3450 ms),** down to a point.
4. **A point of amber light is left where the sign was (from 3250
   ms).** The twelve edges spin and pull back into it (3450 to 3830
   ms).
5. **The point flickers out (3850 to 4000 ms).**

## The shutters

Closing up for the night. Times are from the click on Sign out.

1. **The shutters come down (60 to 1250 ms).** Six of them side by side
   (four on a mid-width screen, three on a phone), each its own colour:
   blue, red, amber, green, purple, pink. The outer ones drop first,
   working inwards, 150 ms apart. Each takes 440 ms to fall, lands with
   a bounce that jolts the screen, and a band of light runs up its
   slats.
2. **The sign strikes on over the shutters (from 1400 ms).**
3. **While they hang,** a slow band of light idles down each shutter.
4. **Lights out, one shutter at a time (2300 to 3450 ms),** outer ones
   first. Each flickers out over 300 ms like a tube and leaves a faint
   afterglow that fades.
5. **Only the sign is lit, on the dark (to 3850 ms),** then it flickers
   out (3850 to 4000 ms).

## The tiles

Mikro is small, so the app turns over into small things. Times are from
the click on Sign out.

1. **The app turns over, a tile at a time (20 ms to about 1400 ms).**
   Small square tiles (40 px; 30 px on a phone) flip on starting at the
   Sign out click, top right, and spread across the whole screen in
   about a second. Each flips in 240 ms with a white flash. Their
   colours are all twelve of the app's, in slanted bands with strays,
   and they shimmer.
2. **The sign strikes on over the tiles (from 1450 ms),** and one ring
   of light runs out from it across them (from 1500 ms).
3. **The tiles flip off to dark (2150 to about 3650 ms),** from the
   edges of the screen inwards, closing on the sign, each with a white
   flash.
4. **Only the sign is lit (to 3850 ms),** then it flickers out (3850 to
   4000 ms).

Which tile gets which stray colour, and the exact order, differ a
little every time.

## The flight out (round 4's, unchanged)

Kept as the fourth option, exactly as drawn in round 4. Round 4's
README describes it.

## For the build

- As round 4: the app signs out by reloading the page
  (`frontend/src/lib/auth.svelte.ts`, `location.reload()`). The exit
  plays before the reload. The box striking on plays after it, on the
  sign-in screen (`AuthLogin.svelte` already knows it follows a
  sign-out, `consumeJustSignedOut()`). Send the sign-out request at the
  click, alongside the animation, and reload when both are done.
- Each exit is drawn on one canvas laid over the app, plus the sign. It
  only covers what is showing, so it works from any screen.
- Only the chosen exit is built. In `way-in.js` each is one function
  (`irisOut`, `shuttersOut`, `tilesOut`, `flightOut`) on a shared stage
  (`exitStage`, not used by `flightOut`).

## Reduced motion

As rounds 3 and 4: the app fades to dark (200 ms) and the sign-in
screen fades in (200 ms). Nothing moves. The same for all four.

## Changed from round 4

- Three new ways out, and four "Sign out:" buttons in the bottom bar to
  choose between them and the flight out.
- Sign out under "alex" plays whichever is lit.
- Nothing else.

## Carried forward, unchanged

Everything else on the page, from rounds 2, 3 and 4: the way in on
every sign-in at the Shorter length (about 5 s, owner's 6b), the box
that never moves, the centred red line and its wording, the step
change, the waiting button, the reload while signed in, the dark cold
load, and the four points decided in round 2. Round 2's and round 3's
READMEs describe each.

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
- The three new exits are checked in Chromium only, at 1280x800 and
  400x780, and with reduced motion. Firefox and Safari have not been
  looked at.
- They were checked frame by frame with the page's clock driven by
  hand, not by watching at speed, because the machine was too busy to
  play them smoothly. How they feel at speed is for the owner to judge.
- How hard each is on a slow machine has not been measured.
- The flight out was re-checked from this page at 1280x800 only.
- On a phone the row of play buttons wraps to three lines and covers
  the bottom of the screen. The buttons are not part of the design.
- How each exit looks leaving screens other than the stand-in's first
  screen is not drawn (each covers whatever is showing).

## Owner verdicts

On the four ways out (owner, 2026-11-27, in chat, verbatim). Question 9
was "Which way out?":

- "Hmmm I quite like the tiles, but its not quite right.. it doesn't
  quite fit with the identity of mikroview yet"

Read as: the tiles are the direction, not ratified as drawn. They are to
be redrawn so they look like MikroView. The iris, the shutters and the
flight out were not picked. Round 6 redraws the tiles.
