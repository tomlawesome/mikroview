# Setup wizard — round 16: the drop box caution, the paste instructions, the way out

2026-11-29. Issues: #1584 (drop box caution reads loose), #1585 (Copy
drops the block and the paste instruction), #1586 (no way out of the
wizard), #1592 (step 1 on Re-enrol…), #1594 (nothing says the enrol
line can take minutes), #1597 (the finished rules step reads as a
failure). Open `index.html`; every picture
opens that scene live.

## The problems, in the owner's words

- #1584, on v0.7.1: "This is cool but the aesthetics are a bit janky,
  just with the way the drop box warning layout is, especially when
  expanded."
- #1585: "There's no way to go back, and there's no instructions to be
  seen. We should make sure the instructions remain on screen until
  after the point they're needed." Decided by the owner before the
  round: the block, its Copy and the paste instruction stay on screen
  until the router has answered, at least until the certificate station
  lights.
- #1586: "There's no way to quit the process, so I'm stuck." /
  "Currently the only way is to refresh the page and start again - not a
  great solution."
- #1592: Re-enrol… lands on Mint the ingest token; Back on step 1 it
  still says "Your first router." and shows Push and Backup as No,
  because they are filled from evidence that arrived, not from what was
  chosen.

- #1594: on a real router the enrol line took some minutes to register
  after the paste, nothing said it was on its way, and the operator
  took it for a failure and did setup over. The owner asks for a
  countdown or a notice that it can take a few minutes.

- #1597: the finished rules step ("29 rules tagged" in the rail, "Rules
  tagged" in Where setup stands) wears `--ink-rules`, which is
  `--lane-guest`, a pink close to the app's alarm red. On a real screen
  the owner could not tell pink from red and read it as a failure.

## The ratified base, carried verbatim

Round 15's files are copied unchanged: `shell.css`, `fall.css`,
`inks.css`, `wizard.css`, `fullfall.css`, `door.css`, `an.css`,
`engine.js`, `fall.js`, `track.js`, `wizard.js`, `fx.js`, `an.js`,
`an-neon.html`. The round is two new files on top, `r16.css` and
`r16.js`; `pages.py` writes the direction pages from `an-neon.html`.
Everything not named below is `../DESIGN.md` as ratified: the frame,
the rail, the bar and strip, the track (all green), the observation
line, the two recoveries, steps 2, 4 and the ledger.

## Data story

The wizard rounds' own: router `rb5009` at 198.51.100.1, MikroView at
198.51.100.15:8080, copied 14:02:50, certificate 14:02:58, enrol
14:03:04, push 14:03:21 (RouterOS 7.24.4), backup 14:03:22, token good
until 14:17. New this round: the drop box opens on port 2222. For
Re-enrol…: the last push arrived 13:43:21 and no backup ever has.
Documentation-range addresses only. No data palette is drawn, so the
dataviz validator does not apply.

## Directions

Step 1, the drop box caution (#1584). Words and behaviour are DESIGN.md's
and the built dialog's, unchanged.

| | Plain name | What is different |
|---|---|---|
| **AO** | **One box** (`ao-one-box.html`) | The caution is closed all the way round in the caution ink, as wide as the value column, its left edge the Yes / No's. Unfolded, the caveat (under a hairline), the password and Open / Cancel are inside it: field, Open and Cancel on one line. Opened, the same box turns to the accept green. |
| **AP** | **A row of the form** (`ap-form-row.html`) | No box. The drop box is a row on the form's grid with its own label ("The drop box · Where every router's backup arrives.", a caution dot beside it); the words sit in the value column, and the password field is the form's own 320px with Open / Cancel beside it. Opened, the dot and the lead turn green. |

Step 3, block, instruction and track together (#1585).

| | Plain name | What is different |
|---|---|---|
| **AQ** | **The track joins below** (`aq-track-joins.html`) | The page keeps its shape. The instruction stays in the lead; after Copy the lead becomes "Now paste it." and still carries it. Copy becomes Copy again with "Copied 14:02:50" beside it, and the track and the waiting line arrive under the block. |
| **AR** | **The instruction sits with Copy** (`ar-instruction-at-copy.html`) | Block, Copy and where-to-paste are one card. Before Copy the card's foot reads "Copy · Then paste it into the router's terminal …"; after Copy that same line lights and reads "Copied 14:02:50. Now paste it into the router's terminal …", with Copy again at its right. The lead no longer repeats the instruction. Token life sits under the card. |

The ink of a finished step (#1597), judged on Where setup stands with
every step finished.

| | Plain name | What is different |
|---|---|---|
| **AS** | **Finished is green** (`as-finished-green.html`) | Every finished step, in the rail and in the ledger, wears the one green, as the track already does. The things are told apart by their words. Nothing finished can be any colour but green, so nothing finished can read as an error. This is what round 15's own files draw; the build followed the "One ink per thing" table instead. |
| **AT** | **Rules wear the lane blue** (`at-lane-blue.html`) | One ink per thing stays, as built (the owner, round 8: "give the 'success' things a mix of mikroview colours"). Only the rules ink moves, from `--lane-guest` to `--lane-lan`: still the lane family, the first lane, and as far from the alarm red as the family goes. It sits near the token's blue; neither is a warning. |

`today.html?scene=stand` is the pink as built. The other lanes were
ruled out: `--lane-srv` is a dull green beside the logs' green,
`--lane-iot` an amber beside the backup's and near the caution.

`today.html` is v0.7.1 as built, redrawn from `StepRouter.svelte`,
`RouterBackupOpenDialog.svelte` and `StepPaste.svelte` for comparison;
it has no letter and is not a candidate.

## Decided in this round, shared by every direction

One sane answer each; the owner can overrule any of them.

- **The hand-over (#1585).** When the certificate station lights, the
  block folds to one line where it stood — "The block · 5 parts · copied
  14:02:50 · Show the block" — and the track moves up under the lead.
  "Show the block" opens it again with Copy again and the instruction
  beside it, so the refused-sender recovery ("paste the last line of
  the block again") always has the block within reach. The line goes
  when everything chosen has arrived; that screen is the ratified one.
- **The leads.** Before Copy: "One paste." After Copy, nothing arrived:
  "Now paste it. The block is on your clipboard, not on the router yet.
  …" — replacing the untrue "The block is on the router". From the
  first arrival: DESIGN.md's "The router's turn. The block is on the
  router. …", now true. All arrived: unchanged.
- **Back.** The footer keeps Back after Copy until the first arrival
  (DESIGN.md's gate already says the run is yours "before the paste
  lands"). After that nothing goes back, as ratified.
- **The lead does not say which part is last.** It lists the parts in
  the block's own order ("5 parts, in order — trust the certificate,
  send logs, push router state, back up nightly, enrol."), because the
  order may change (#1589, #1591). "And the enrol line last" is gone.
- **Block and track share one right edge** (720px) now that they are
  stacked; on a screen shorter than 820px the block's window shortens
  from 14 lines to 8, so the track and the waiting line stay in view
  without scrolling (shots at 1366 × 768).
- **The way out (#1586).** "Close ✕" at the far right of the bar, past
  the rate and the line count, on every step; Escape does the same.
  No confirmation: closing never loses progress, and Admin ▸ Run setup…
  reopens at the first step still waiting, as DESIGN.md already says.
  While the drop box dialog is unfolded, Escape cancels that first.
- **Open / Cancel in the wizard are capitalised and Open is the
  primary**, as the wizard's other buttons are; the field's label reads
  "Your password". Enter in the field opens.
- **Settings ▸ router backups is not redrawn.** Its dialog wears that
  panel's own form grammar (dashed underline field, link acts), the
  same as the passphrase forms beside it, and nothing in it reads loose
  against its neighbours. The words and their order stay shared with
  the wizard.
- **Step 1 on Re-enrol… (#1592).** Heading "Re-enrol rb5009." with its
  own lead; the name is shown, not editable; the address is. A choice
  that stands on evidence is Yes with its receipt under it ("Arriving —
  last push 13:43:21, RouterOS 7.24.4."). A choice that never produced
  evidence is shown unanswered, not as No, with "No backup has arrived
  from rb5009, so MikroView cannot tell what you chose before. Choose
  again." Footer hint "Both answered, then Next". It follows that
  Re-enrol… lands on Mint the ingest token only when nothing is
  unanswered, and on step 1 otherwise: a block cannot be built from an
  answer nobody gave.
- **The wait (#1594).** While anything chosen has not arrived, a
  waiting line under the track names what is awaited and counts up:
  "Waiting for the enrol line. · 0:02 since the certificate · usually
  within 3 minutes". It counts from the last thing MikroView saw (Copy,
  then each arrival), because MikroView cannot see the paste itself.
  Elapsed, not a countdown: a countdown promises an arrival at zero and
  the wizard cannot keep that promise; the one true deadline, the
  token's, is already on the page. Past the usual figure the line
  becomes a caution: "4:20 since the certificate, and no enrol line —
  longer than the usual 3 minutes. Nothing is lost and nothing needs
  doing over: this page keeps waiting, and the token is good until
  14:17.", then two or three things to check, chosen by which station
  is awaited (nothing arrived: was it pasted, the terminal's red lines,
  can the router reach this host; certificate lit but no enrol line:
  red lines, the router's own log, the logging action). The refused
  box stays the only word on a refused sender. **The figure is one
  value** (`S.usual` in `r16.js`, 180 seconds here, not measured): the
  "usually within" words, the threshold and the caution all read it.
- **Step 2's title** reads "Mint the ingest token", DESIGN.md's name;
  the prototype predated it.

## Scenes

Step 1: closed · unfolded · opened · Re-enrol…. Step 3: before Copy ·
after Copy, nothing arrived · the same, running long · first station
lit · the same, the enrol line running long · first station lit with
the block shown again · all arrived. Step 5: every step finished
(`stand`). Each is `?scene=…` on its
direction page (`drop-closed`, `drop-unfolded`, `drop-opened`,
`reenrol`, `paste-before`, `paste-copied`, `paste-long`, `paste-first`,
`paste-first-long`, `paste-first-shown`, `paste-arrived`); without `?scene` a page runs
live from step 1 with the drop box closed.

## Capture

From `frontend/` (any checkout with its packages installed):
`node ../docs/design/screens/wizard/round-16/drive.mjs`. 32 shots in
`shots/` at 1600 × 1000, deviceScaleFactor 2, plus two at 1366 × 768.
The script fails if any scene's body scrolls, and runs AP and AR live:
Open is held until a password is typed, Enter opens the drop box
without leaving step 1, the block, the instruction, Copy again and Back
are on screen after Copy, Back goes and "Show the block" appears at the
first arrival, the run arrives, Close is in the bar. Last run: 32 shots,
no errors, exit 0.

All 32 were looked at. Fixed on the way: AP's label lost its small
print's styling; AR's bold "terminal" did not read as bold on the lit
foot; Close was wiped by the bar's own redraw once lines flowed; at
1366 × 768 the waiting line fell under the footer, which is where the
shorter block window comes from.

## Honest gaps

- The fold is drawn as two states; its motion (the block closing, the
  track sliding up) is the build's, with reduced motion as a cut.
- "The backup part is left out" under Copy (drop box still closed) is
  not drawn: it stays where it is, under the Copy row (AQ) or under the
  card (AR), and its station stays "left out". The prototype's block
  always carries the backup part.
- A wrong password in the drop box dialog is not drawn: the server's
  words go between the field's row and the caveat, in `--warn`, as the
  address problem does.
- In the Re-enrol… scene the bar still reads "no router yet"; the bar
  is the prototype's and was not taught about a known router.
- The rail's rows are not clickable after Copy in the prototype; Back
  in the footer is.
- The running-long caution is still scenes only: the live prototype's
  router answers in seconds. Its checks are a first draft; what really
  delayed the enrol line (#1594) is not diagnosed yet, and the list
  should follow that. On a 768px-high screen the caution before any
  arrival, under the open block, makes the step's body scroll.
- The finished-step scene shows 5 rules, the prototype's story, not the
  29 of the report. The bar's chips and the strip are round 15's and
  are not part of the question.
- Phone form: later, with #635, as DESIGN.md says.

## Owner verdicts

2026-11-29, as relayed by the coordinator; the owner's own words are on
#1584, #1585, #1597 and #1592.

- **49, the drop box: AP accepted** (a fifth row of the form). AO dropped.
- **50, block, instruction and track: neither AQ nor AR.** The progress
  track comes first, and the paste instruction and the block go below it.
  Both dropped; redrawn in round 17. The owner also caught that both still
  offered the old one-paste block, which cannot work (#1589, #1591, #1593).
  Left behind as ideas: AR's instruction beside Copy; the fold.
- **51, the ink of a finished step: AS accepted** — every finished step is
  the one green. AT dropped.
- **52, when the block folds: not answered**; stays as drawn.
- **53, Re-enrol… opens on step 1 when a choice has no evidence: yes**,
  leaving that choice unanswered.
- **#1594, the wait:** the "0:04 since Copy · usually within 3 minutes"
  words are replaced: the owner wants a visual timer that starts at 0 and
  runs to 3 minutes, changing colour as it goes. Round 17.

The build ports AP's step 1 and the Re-enrol… form from `r16.js` /
`r16.css` (`dropRow`, `routerBody`), the way out from the same files, and
AS from round 15's own `wizard.css`. Step 3 is round 17's.
