# Sign-in motion — round 3 (#1573)

Round 2's proposal, carried forward, with the owner's two answers on it
(round 2's README has them verbatim): the way in plays at the Shorter
length, and sign-out gets a brand new short animated exit.

| | Open |
|---|---|
| The way in, and the new way out (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-3/way-in.html` |
| What the app does today, filmed (round 2's page, unchanged) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

Sign in with any account, any password and any code, or press the
buttons along the bottom. Once in, Sign out is under "alex", top right.
"Sign out, slowed" plays the exit at a fifth of its speed, for looking
at it; it is not part of the design.

## New in this round: the way out, "the close"

About a second from the click to the sign-in screen's box, the journey's
own amber line run backwards:

1. **The close (280 ms).** Two amber tube lines come in, one from the
   top edge and one from the bottom, and shut on the app like a pair of
   doors. It is dark behind each. They meet at the height where the
   sign-in screen's box sits.
2. **The line draws in (200 ms).** The one line they make flickers once,
   like a tube, and its two ends run in to the middle, each with a
   bright head: the journey's line growing out from the box, in reverse.
3. **Out (70 ms).** The heads meet in one bright point, and it is dark.
4. **The page reloads in the dark**, as it does today. Here that is a
   250 ms stand-in; a slower reload is a longer dark, nothing else.
5. **The box strikes on (420 ms)** where the line went out, flickering
   like a tube the way the app's groups strike on, and glowing hot for a
   moment. The fields rise 240 ms behind it (300 ms) and the rain fades
   up (700 ms).

The line is the journey's line: the same amber, the same glow and core,
the same bright head. Nothing new is invented for it.

**Reduced motion:** the app fades to dark (200 ms) and the sign-in
screen fades in (200 ms). Nothing moves.

It works from any screen of the app: it only covers what is showing.

## Changed from round 2

- The way in plays at one length: the speed Finish plays it at, about
  5 s (owner, 6b). The Full/Shorter switch is gone.
- Sign-out is the close. Round 2's dim-and-kindle is gone.

## Carried forward from round 2, unchanged

The way in on every sign-in (the journey ratified on #1386, without
sparks), the box that never moves, the centred red line and its wording,
the step change, the waiting button, the reload while signed in, reduced
motion on the way in, the dark cold load, and the four points decided
there (same way in for everyone, no skip control, an expired session
plays as a sign-out, no way in on a reload or a restored session).
Round 2's README describes each.

## For the build

- Sign-out reloads the page today, and still does. So the exit has two
  halves: steps 1 to 3 play in the app before the reload, and step 5
  plays on the sign-in screen's first load after a sign-out, which the
  app can already tell apart.
- Start step 1 on the click and send the sign-out request alongside it.
  Reload when both are done.
- Steps 1 to 3 are drawn on a canvas over the page, with the journey's
  own drawing helpers. Step 5 is CSS only.

## Files

- `way-in.html`, `way-in.css`, `way-in.js`: round 2's page with the two
  changes above. The close is `close()` in `way-in.js`; the box striking
  on is `box-strike` in `way-in.css`.
- The journey's styles and scripts are not copied again: the page loads
  round 2's `way-in/` folder, which is wizard round 15's files unchanged.

## Honest gaps

- Round 2's gaps all still hold: the landing is round 15's fall standing
  in for the app's first screen, it is not drawn for a phone, the waits
  for the server and the reload are fixed stand-ins, and session expiry,
  forced enrolment, passkeys and set-a-new-password are not drawn.
- The exit is drawn leaving the fall only.
- Checked in Chromium only, at 1280x800 and 400x780, and with reduced
  motion. Firefox and Safari have not been looked at.
- The machine was too busy to time the page by the clock, so the shots
  were taken with time driven by hand: the canvas half frame by frame on
  a stopped clock, the sign-in screen's half by setting each animation's
  own time. The order and lengths above are what the page asks for, not
  a measurement of a real browser keeping up.

## Owner verdicts

On the close, the new way out (owner, 2026-11-27, in chat, verbatim):

- "Absolutely rubbish. 4s length required, it's boring and I didn't even
  notice it happened at all."
- "i am talking about the exist"
- "exit"

Read as: the close is rejected. The way out is to last about 4 seconds
and be bold enough that it cannot be missed. This replaces "short" in the
owner's earlier answer 5a, now that a short one has been seen. The
verdict is about the way out; the way in stays at the Shorter length.
Round 4 draws the new way out.
