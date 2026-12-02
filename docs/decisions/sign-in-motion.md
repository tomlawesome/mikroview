# Sign-in motion: the journey on every sign-in, and the faulty tiles on the way out

Date: 2026-11-28. Issue #1573. The owner's words that started it,
2026-11-27: "I want you to take a look at improving the mikroview
animated transitions for login etc." and, once the first round missed
it, "We had an animated way in like orbit does, when you login".

## The problem

Filmed frame by frame on the running app (#1573, "Why"): signing in and
out cut between screens in one frame, showed frames with nothing on
them, and showed a white page before the stylesheet arrived. The
animated way in (the journey, #1386) played only when the wizard was
about to open, so almost no sign-in showed it. Signing out had no
motion of its own.

## The decision

Build from the mock-up in
`docs/design/screens/sign-in-motion/round-8/` (`way-in.html`,
`way-in.css`, `way-in.js`; its README describes every beat). Eight
rounds led to it; the owner's verdicts are verbatim in each round's
README.

1. **The way in.** After the code is accepted, the journey plays as
   ratified on #1386 and lands on the app, on every sign-in, for every
   account, at the length Finish plays it (about 5 s; owner's "6b").
   No skip. Not on a reload or a restored session. When the account's
   first screen is not the fall, the way in plays anyway: the box rides
   to the bar, the bar lights, and their own first screen fades in
   where the fall's body would arrive (owner's "13a", 2026-11-28). The
   mock-up draws only the fall, so that fade is the one part not drawn.
   A sign-in that ends by setting up an authenticator ("Add a second
   step", the forced enrolment) gets the way in too, once the setup is
   done: the setup screen's wordmark rides to the bar as the box does
   (owner's "14a", 2026-11-28, after the demo's first sign-in landed
   there with no motion).
2. **The way out.** Signing out plays the faulty tiles for four seconds
   (round 8, owner's "12a"), then the dark, the reload in the dark, and
   the sign-in screen's box striking on with the fields and rain
   following. The pattern is "play the exit, then reload": the sign-out
   request goes at the click, alongside the animation, and the page
   reloads when both are done.
3. **Nothing happens to the whole screen at once.** Every fault in the
   way out is one cell, one clump, one strip or one lane. A fault that
   stops or shifts everything together reads as the page hanging
   (owner on round 7: "they just read as genuine lag").
4. **Reduced motion.** No journey and no tiles: a 200 ms fade to dark
   and a 200 ms fade in.

Taken as decided without a separate verdict, because each removes a
filmed defect and was on the page in every round from 2 to 8 (the owner
can overrule any of them):

- The sign-in screen's box never moves; the screen grows downwards.
- Wrong password: a centred red line; its room opens, then the words
  fade in.
- Password to code: the step fades under a box and rain that stay.
- "Please wait…" only when the answer takes longer than 400 ms.
- Reload while signed in: dark, the bar's wordmark, then the bar and
  groups strike on when the first data is in.
- Cold load: dark from the first frame, never white.

## What was drawn and not picked

- Round 1: small fixes only. Not accepted; it missed the journey.
- Round 3, "the close", a one-second exit: "Absolutely rubbish. 4s
  length required, it's boring and I didn't even notice it happened at
  all."
- Round 4, "the flight out", the way in reversed: "it's alright, it's
  an option, but you copied the intro instead of creating somwthing
  unique..."
- Round 5: the iris and the shutters. The tiles were liked but did not
  yet "fit with the identity of mikroview".
- Round 6: the lane tiles (solid blocks); the lit tiles were "overly
  uniform", "not glitchy or chaotic enough".
- Round 7: the broken sign (a big faulty neon MIKROVIEW).

## Gaps the mock-up does not draw

Not designed, so not invented in the build. Each keeps what the app
does today, apart from the dark first frame:

- Session expiry, passkeys and set-a-new-password. (Forced enrolment
  was here until "14a", above.)
- The journey's landing on a phone.
- The way out from a screen with no columns: the mock-up uses even
  bands of lane ink there.

## Not checked in the mock-up

The feel at full speed, Firefox and Safari, the cost on a slow machine,
and the flicker against the three-flashes-a-second limit in WCAG 2.3.1.
The build checks the first three on the running app; the last needs a
measurement before release.

Measured on the build (#1573, 2026-11-28, an approximation of the
standard method, not PEAT): both pass. The way out peaks at 2 flashes in
a second, the way in at 3, the limit itself, while the rain is densest.
A denser or brighter rain needs measuring again.
