# Sign-in motion — round 2 (#1573)

Round 1 was not accepted; its README has the verdict. Its "Today" was a
replay written from notes, and it was wrong. This round starts by
showing what the app really does, from film, and proposes nothing yet.

| | Open |
|---|---|
| What the app does today, filmed | `http://192.0.2.30:8307/screens/sign-in-motion/round-2/today.html` |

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

- `today.html`: the player.
- `build-today.py`: turns the frame recordings into `today/<clip>/*.webp`
  and `today/clips.js`. The recordings themselves are not in the
  repository.

## Honest gaps

- Chromium only. Firefox and Safari have not been filmed.
- One or two runs each; times move with how busy the machine is.
- Session expiry, forced enrolment, passkeys and set-a-new-password are
  not filmed for this page.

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
