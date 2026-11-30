# Setup wizard — round 17: the track first, one wrapped paste, the timer

2026-11-29. Issues: #1585 (block, instruction and track together),
#1594 (the wait for the enrol line), with the block's new shape from
#1589, #1591 and #1593. Open `index.html`; every picture opens that
scene.

## The problem

Round 16's verdicts (its README): neither AQ nor AR — "the progress
track (the bar) comes first, and the paste instructions and copy block
go BELOW it" (as relayed). The owner also caught that both still
offered the old one-paste block, which cannot work. Verified on a CHR
(#1589):

- `/tool fetch`'s progress pager eats pasted keys, so an unwrapped block
  loses the lines after the certificate fetch. Wrapped in `{ ... }` the
  router reads the whole block before it runs any of it. A runtime error
  then stops the rest, so the fetch gets an `on-error` with a readable
  reason.
- MikroView refuses a push or a backup until the enrol line has arrived
  (#1591), and on a real router that took minutes (#1594).
- The enrol line needs its own logging rule: `topics=firewall,info` does
  not forward `:log info` (#1593).

The owner then set the shape (as relayed): **one wrapped paste**, the
router does the waiting itself — the block saves and schedules the push
and backup scripts and starts their first run in the background,
retrying until MikroView accepts it, for up to about 3 minutes — and,
while the wizard waits for the enrol line, "a beautiful visual timer
that starts at 0 and runs to 3 minutes, changing colour as it goes",
replacing round 16's "0:04 since Copy · usually within 3 minutes".

## The ratified base, carried verbatim

Round 15's files unchanged (`shell.css`, `fall.css`, `inks.css`,
`wizard.css`, `fullfall.css`, `door.css`, `an.css`, `engine.js`,
`fall.js`, `track.js`, `wizard.js`, `fx.js`, `an.js`, `an-neon.html`),
and round 16's `r16.css` / `r16.js` unchanged, with the answers the
owner gave on it switched on: the drop box as a row of the form (AP,
verdict 49), Re-enrol… on step 1 with an unanswered choice (53), every
finished step the one green (AS, 51). Close in the bar (#1586) is
switched on too, but it was a design ruling, not an owner answer. Round
17 is `r17.css` and `r17.js` on top; `pages.py` writes the two pages.

## Data story

The wizard rounds' own: `rb5009` at 198.51.100.1, MikroView at
198.51.100.15:8080, copied 14:02:50, certificate 14:02:58, token good
until 14:17. Changed for this round so the wait can be seen: the enrol
line lands 0:42 after the certificate (14:03:40), the first push at
14:03:46, the backup's schedule at 14:03:47. Documentation-range
addresses only. No data palette; the dataviz validator does not apply.

## Shared by both directions

- **Order on the page:** lead, the track, the observation line, then the
  instruction, the block and Copy. The track is there before Copy, all
  stations waiting.
- **The block's shape:** one `{ ... }`. 1 Trust the certificate (the
  fetch in `:do … on-error`), 2 Send logs (with the rule that carries
  the enrol line), 3 Enrol, 4 Push router state, 5 Back up nightly —
  each of the last two saved, scheduled, and its first run started in
  the background and retried by the router. The instruction says why
  the braces are there. The lines are the shape, not reviewed RouterOS:
  the build prints the server's block.
- **The lead before Copy** says why nothing more is asked: "MikroView
  takes nothing from a router until its enrol line has arrived, so the
  router starts its first push and backup in the background and keeps
  trying them by itself."
- **The timer starts when the certificate is fetched.** That is the
  first thing MikroView sees of the paste and the moment the router's
  own retrying starts; MikroView cannot see the paste itself, and a
  timer started at Copy would count the operator's own delay. Between
  Copy and the certificate the old waiting line stands.
- **Its colour** travels `--log` blue, `--now` amber, `--warn` orange.
  It never reaches the alarm red: running out of time is not a failure
  (the lesson of #1597).
- **Landing early:** the timer stops where it is and turns green — "The
  enrol line arrived after 0:42." — the logs station lights, the lines
  stream, and the push station waits ("the router retries").
- **Past 3 minutes:** the timer stays full, the time keeps counting
  ("4:20"), and it says "3 minutes have passed, and no enrol line. The
  router has stopped trying the first push; it will come on its
  schedule once the router is enrolled. This page keeps waiting." Under
  it, "What to check", round 16's three checks reworded for a wrapped
  block (a red line is where the block stopped).
- **One figure.** `S.usual` in `r17.js` (180 seconds): the timer's
  length, the "up to 3 minutes" words, the bar's minute marks and the
  retry count printed in the block all read it.
- **The fold** (verdict 52, unanswered) stays as round 16 drew it: the
  block folds to one line when the certificate lights, under the timer.
- Reduced motion: the timer's value still changes; its colour and ring
  do not ease.

## Directions

| | Plain name | What is different |
|---|---|---|
| **AU** | **The dial** (`au-dial.html`) | A ring, 92px, that fills clockwise from 0 to 3:00, the time in its middle ("1:35 of 3:00"), the words beside it. The ring, the number and the card's edge wear the travelling ink. |
| **AV** | **The bar** (`av-bar.html`) | One bar as wide as the track, minutes marked under it (0, 1m, 2m, 3m). The whole journey of colour is painted along it and the fill uncovers it, so where you are and what colour you are at are the same thing; the time rides on the head. |

## Scenes

`?scene=` on either page: `paste-before`, `paste-copied`, `timer-early`
(0:20), `timer-mid` (1:35), `timer-late` (2:45), `enrol-landed` (0:42),
`timer-past` (4:20), `timer-shown` (the block shown again),
`paste-arrived`. Carried: `drop-closed`, `drop-unfolded`, `drop-opened`,
`reenrol`, `stand`. Without `?scene` a page runs live from step 1; time
then runs 12×, so the three minutes pass in fifteen seconds and the
enrol line lands after three and a half. `?scene=paste-before&late`
runs live with an enrol line that never comes.

## Capture

From `frontend/` (any checkout with its packages installed):
`node ../docs/design/screens/wizard/round-17/drive.mjs`. 27 shots in
`shots/` at 1600 × 1000, deviceScaleFactor 2, four of them at
1366 × 768. The script fails if a scene's page scrolls, and runs both
pages live: the drop box opens, the track is above the block before
Copy, the block starts with `{`, the block and Back are there after
Copy, the timer runs after the certificate, stops when the enrol line
lands, the run arrives; and, late, the timer says so and the checks
appear. Last run: 27 shots, no errors, exit 0.

All 27 were looked at. Fixed on the way: the bar's rail collapsed to
nothing because its class collided with the wizard's own top bar; the
time on the bar's head ran off the right edge when full.

## Honest gaps

- Step 3 here is its own small state machine, not round 15's simulated
  router: the scenario and speed controls of the prototype bar do not
  drive it, and the refused-sender and newer-RouterOS recoveries are not
  redrawn (they stay as ratified, under the track).
- The retry line in the block is a sketch of the idea, not tested on a
  router. What the router does when its retries run out, and whether the
  first backup can be retried the same way, are the build's to settle.
- "Past 3 minutes" assumes the push then waits for its 20-minute
  schedule; if the build keeps retrying longer, the sentence changes.
- With push and backup both No, parts 4 and 5 are absent and the timer
  is the whole wait; not drawn.
- The rail's receipt for step 3 is round 15's wording.
- At 1366 × 768 past 3 minutes, the folded block's line sits at the
  very bottom of the body.
- Phone form: later, with #635.

## Owner verdicts
