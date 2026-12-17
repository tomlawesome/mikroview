# Sign-in motion — round 2 (#1573)

Round 1 was not accepted; its README has the verdict. Its "Today" was a
replay written from notes, and it was wrong. This round shows what the
app really does, from film, and proposes one thing: the animated way in
plays on every sign-in.

| | Open |
|---|---|
| Proposed: the way in on every sign-in (live, can be signed in to) | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/way-in.html` |
| What the app does today, filmed | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

## What is proposed

`way-in.html` is a working page: sign in with any account, any password
and any code, or press the buttons along the bottom. The password
"wrong" shows the error.

- **Signing in plays the way in.** After the code, the journey ratified
  on #1386 (wizard round 15, without sparks) plays as it was drawn and
  lands on the app, the way Finish already lands on the fall. Today it
  plays only when the wizard is about to open. Its files are round 15's,
  copied unchanged by `build-way-in.py`.
- **The box never moves.** The sign-in screen hangs from a fixed top, so
  a taller step grows downwards.
- **Wrong password:** the red line is centred. Its room opens (220 ms,
  the button easing down), then the words fade in. Proposed wording:
  "Wrong account or password" (today: "invalid username or password").
- **A step changes** (password to code): what is under the box fades out
  (120 ms) and the new step fades in (220 ms). The box and the rain stay.
- **Waiting:** the button dims at once; it says "Please wait…" only if
  the answer takes longer than 400 ms.
- **Sign out:** the app dims to dark (220 ms), the page reloads as it
  does today, and the sign-in screen comes back with the box kindling
  from dark (300 ms), the fields rising 200 ms behind it and the rain
  fading up. No empty wait beyond the reload itself.
- **Reload while signed in:** no journey. Dark first, the bar's wordmark
  there from the first frame, and the bar and groups strike on when the
  data is in. No "Connecting" banner over a half-drawn app.
- **Reduced motion:** the sign-in screen fades (300 ms) and the app is
  there. Nothing moves.
- **Cold load:** dark from the first frame (a background in
  `index.html`); nothing to draw.

Decided for this round, for the owner to overrule:

- Everyone gets the same way in, admin or not.
- No skip control. Orbit's flight has none either.
- A session that expires plays as a sign-out.
- The way in does not play on a reload or when a saved session is
  restored: only after signing in. Orbit does the same.

Asked of the owner in chat, 2026-11-27, and answered (see "Owner
verdicts"):

- Sign out: short as drawn, or a full flight out. Answer: short, but a
  brand new animated exit. Drawn in round 3.
- Length of the way in: Full (about 6.5 s, as ratified at the door) or
  Shorter (about 5 s, the speed Finish plays at). Answer: Shorter.

## What the app does today

`today.html` plays eight recordings of the running app. Each frame is a
photograph of the app, shown for as long as the app showed it; nothing
is redrawn or retimed. It can be slowed to a tenth and stepped a frame
at a time.

| Moment | Account | Build |
|---|---|---|
| The animated way in (today: fresh install only) | admin, no devices: the journey (#1386) plays | batch-a at 81f3315c5 |
| Code to the app, as an admin (no animation) | admin, instance has devices | `0.7.1+gc9158cbc4-dirty.20261127T185618Z` |
| Code to the app, as an ordinary user (no animation) | user | batch-a at 81f3315c5 |
| Sign out | admin | `0.7.1+gc9158cbc4-dirty.20261127T185618Z` |
| Reload while signed in | admin | same |
| The page loads, signed out | none | batch-a at 81f3315c5 |
| Wrong password | user | same |
| Password to code | user | same |

No app code differs between the two commits; the later build came from
a checkout with uncommitted files. All in Chromium at
1280x800, on a demo instance with made-up data. What each shows, with
frame times, is on #1573 under "Why".

## Files

- `way-in.html`, `way-in.css`, `way-in.js`: the proposal. The CSS holds
  the app's sign-in screen (`AuthScreen.svelte`'s styles) and the moves
  proposed here; the script holds the order of events.
- `build-way-in.py`: copies wizard round 15's styles and scripts into
  `way-in/` unchanged and lifts the journey out of its `an.js`. Nothing
  in `way-in/` is edited by hand.
- `today.html`: the player.
- `build-today.py`: turns the frame recordings into `today/<clip>/*.webp`
  and `today/clips.js`. The recordings themselves are not in the
  repository.

## Honest gaps

- The landing in `way-in.html` is round 15's fall, standing in for the
  app's first screen. Its history is made up and its clock runs at round
  15's speed (four times real time). What each real first screen does
  as it arrives is not drawn.
- The landing is not drawn for a phone: round 15's column heads overlap
  at 400 px wide. The sign-in screen itself is checked at 400 px.
- The waits for the server and for the reload are fixed stand-ins
  (260 ms and 250 ms).
- The proposal is checked in Chromium only, at 1280x800, 1280x560 and
  400x780. Firefox and Safari have not been looked at.
- The film: Chromium only; one or two runs each; times move with how
  busy the machine is.
- Session expiry, forced enrolment, passkeys and set-a-new-password are
  neither filmed nor drawn.

## Owner verdicts

On the first version of `today.html` (owner, 2026-11-27, in chat,
verbatim):

- "You're entirely missing the intro animation. There's a huge bold
  animated flight/sequence/transition lasting 3-4s follow of colour,
  that you're not showing"
- "Where has it gone? We had an animated way in like orbit does, when
  you login"

What checking found:

- The animation is the journey (#1386). It was on the page, second, as
  "Code to the wizard, first admin on a fresh install". It is now first
  and named "The animated way in".
- It has not been removed. Since it was built (56f6120ed, 2026-09-30)
  the way in plays only when the wizard is about to open: an admin, no
  devices, no step skipped (`wizardState.wouldAutoLaunch`). Every other
  sign-in plays none of it.
- `docs/design/screens/wizard/DESIGN.md` says "One journey, played in
  on Enter at the door and again on Finish, onto the fall". No owner
  ruling limiting the way in to a fresh install was found on #1386.

Read as: the way in is to play on sign-in, landing on the app. This
round's proposal draws that from the ratified journey and Finish's
arrival on the fall. Not ratified until the owner has seen it.

On `way-in.html` (owner, 2026-11-27, in chat, verbatim). Question 5 was
sign-out, (a) short as drawn or (b) a full flight out; question 6 was
the length of the way in, (a) Full or (b) Shorter:

- "5a I'd like a brand new short animated exit ideally."
- "6b"

Read as: the way in plays on every sign-in at the Shorter length, about
5 s. Sign-out stays about a second, but the dim-and-kindle drawn here is
not it: a new short exit is wanted. Nothing else on the page was
objected to. Round 3 carries this page forward with both.
