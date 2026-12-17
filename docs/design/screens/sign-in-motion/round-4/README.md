# Sign-in motion — round 4 (#1573)

Round 3's page, carried forward. Round 3's way out, "the close" (about a
second), was rejected. The owner (2026-11-27, verbatim, round 3's README
has it): "Absolutely rubbish. 4s length required, it's boring and I
didn't even notice it happened at all." This round draws a new way out,
"the flight out": four seconds of it, then the sign-in screen.

| | Open |
|---|---|
| The way in, and the flight out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-4/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. Once in, Sign out is under "alex", top right.

## New in this round: the way out, "the flight out"

The journey (the animated way in, #1386) played backwards. Times are
from the click on Sign out.

1. **The falter (0 to 130 ms).** The menu closes and the whole app dips
   once, like a tube failing. The wordmark in the top bar strikes amber
   letter by letter and leaves the bar as a box.
2. **The box lifts off (0 to 700 ms).** It flies from the bar to the top
   centre and grows to half as big again (less on a narrow screen, so it
   fits).
3. **The wipe (150 to 1050 ms).** A tube line the full width of the
   screen comes down from the top edge to the middle, flickering on as it
   arrives. It is dark behind it, and the rain pours in behind it in
   every colour. It picks the box up as it passes. What is left of the
   app below the line browns out in flickers (700 to 1250 ms).
4. **The storm (about 1050 to 2700 ms).** The line lets go of the drops
   it caught (900 to 1600 ms) and the whole screen is the rain at full
   swell: long streaks in all twelve colours. The box sits on the line in
   the middle, its border and line gliding through the colours, its
   letters flickering.
5. **The draw (2700 to 3200 ms).** The line's two ends run in to the
   box, each with a bright head.
6. **The return (2800 to 3800 ms).** The storm ebbs to a few slow drops.
   The box shrinks to the size it has on the sign-in screen and rides up
   to its place there. Its colour glides back to amber and the letters
   settle.
7. **Out (3850 to 4000 ms).** The box and the last rain flicker out like
   a tube dying.
8. **The page reloads in the dark**, as it does today. Here that is a
   250 ms stand-in; a slower reload is a longer dark, nothing else.
9. **The box strikes on (420 ms)** in the same place, at the same size.
   The fields rise 240 ms behind it (300 ms) and the sign-in screen's
   rain fades up (700 ms). This beat is round 3's, unchanged.

From the click to the dark is 4.0 s. The box is lit on the sign-in
screen at about 4.5 s and the fields are ready at about 4.8 s.

Nothing new is invented for the drawing. The box, line, heads, beads,
rain and letter flicker are the journey's, copied part for part into
this round's `way-in.js`. The journey's own files are not touched.

## Why backwards

One journey, in both directions, so signing out reads as leaving the way
you came. Orbit's sign-out is its sign-in flight in reverse too, about
4.1 s, by the owner's ruling there (2026-10-07): "signing out should
always play the reverse flight."

## For the build

- The app signs out by reloading the page (`frontend/src/lib/auth.svelte.ts`,
  `location.reload()`). Beats 1 to 7 play before the reload. Beat 9
  plays after it, on the sign-in screen (`AuthLogin.svelte` already knows
  it follows a sign-out, `consumeJustSignedOut()`).
- Send the sign-out request at the click, alongside the animation, and
  reload when both are done.
- It works from any screen of the app: it only covers what is showing.

## Reduced motion

As round 3: the app fades to dark (200 ms) and the sign-in screen fades
in (200 ms). Nothing moves.

## Changed from round 3

- Sign-out is the flight out. The close is gone.
- The "Sign out, slowed" button is gone.

## Carried forward, unchanged

Everything else on the page, from rounds 2 and 3: the way in on every
sign-in at the Shorter length (about 5 s, owner's 6b), the box that
never moves, the centred red line and its wording, the step change, the
waiting button, the reload while signed in, the dark cold load, and the
four points decided in round 2. Round 2's and round 3's READMEs describe
each.

## Files

- `way-in.html`, `way-in.css`, `way-in.js`: this round's page. The
  flight out is `flightOut` in `way-in.js`.
- The journey and the stand-in app are still round 2's copies in
  `../round-2/way-in/`, not edited.

## Honest gaps

- Round 2's gaps all still hold: the landing is round 15's fall standing
  in for the app's first screen, it is not drawn for a phone, the waits
  for the server and the reload are fixed stand-ins, and session expiry,
  forced enrolment, passkeys and set-a-new-password are not drawn.
- The flight out is checked in Chromium only, at 1280x800 and 400x780,
  and with reduced motion. Firefox and Safari have not been looked at.
- It was checked frame by frame with the page's clock driven by hand,
  not by watching it at speed, because the machine was too busy to play
  it smoothly.
- The stand-in app's first screen is round 15's fall. How the flight
  looks leaving other screens is not drawn (it covers whatever is
  showing).

## Owner verdicts

On the flight out (owner, 2026-11-27, in chat, verbatim). Question 8 was
"Is this exit right?":

- "8 it's alright, it's an option, but you copied the intro instead of
  creating somwthing unique..."

Read as: the flight out is kept as an option, not ratified. The exit
wanted is one of its own, not the way in run backwards. Round 5 draws
new ones and keeps this one beside them.
