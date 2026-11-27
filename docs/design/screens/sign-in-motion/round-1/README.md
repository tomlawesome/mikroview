# Sign-in motion — round 1 (#1573): no blank frames, no hard cuts

The door (#645, round 29) and the way in to the wizard (#1386, wizard
round 15, AN) stay exactly as ratified; their markup and CSS are carried
into this round verbatim. This round draws the moments around them,
which today cut, blink or flash white. What today does, frame by frame,
is on #1573.

| | Concept | Open |
|---|---|---|
| | The round, on one page | `http://192.0.2.30:8307/screens/sign-in-motion/round-1/index.html` |
| **AO** | **Fade** | `http://192.0.2.30:8307/screens/sign-in-motion/round-1/ao-fade.html` |
| **AP** | **Let go** | `http://192.0.2.30:8307/screens/sign-in-motion/round-1/ap-let-go.html` |
| **AQ** | **The wordmark travels** | `http://192.0.2.30:8307/screens/sign-in-motion/round-1/aq-wordmark.html` |

Each page plays six scenes (cold load, wrong password, password to code,
recovery code instead, code to app, sign out) two ways: **Today**, a
replay of the running app from the record on #1573, and **Proposed**.
Tick boxes add a slow server, quarter speed and reduced motion. The door
is live: the password `wrong` is refused.

## The same in all three

1. **Dark from the first frame.** The page ground is dark before the
   app's CSS arrives. Pattern: a static first paint (app shell).
2. **The door stands still while a step changes.** What is under the
   box fades out (120 ms), the box glides to its new rest (420 ms), the
   new step fades in one line after another (220 ms each, 40 ms apart).
   The box and the rain are never taken down. Patterns: Material's "fade
   through" for the content; FLIP (first, last, invert, play) for the
   glide, which Svelte ships as `flip` in `svelte/animate`.
3. **The error line arrives.** Room for it opens first (the same glide),
   then it fades in. Nothing jumps.
4. **"Use ... instead" fades only what changes:** the field and the link.
5. **The button dims at once and relabels late.** "Please wait…" only
   appears when the answer takes longer than 400 ms, and the pill eases
   to its new width. Pattern: delayed busy indicator.
6. **The door waits for the app.** On a right code what is under the box
   lets go at once (the journey's own first beat, same numbers). The box
   and the rain hold until the shell has its first data, at most 1.5 s;
   past 0.5 s the box breathes. After the cap the app arrives with its
   loading line and the data fades in when it lands. Pattern: hold until
   first data, with a cap.
7. **Sign-out leaves before the reload**, and the dark ground holds
   through it. The reload itself stays. This leans on the browser
   keeping the old page painted until the new one has something to show
   ("paint holding"), which is why 1 matters here too.
8. **One set of timings:** three lengths (120 / 220 / 420 ms) and two
   curves, in `motion.css` under "the motion this round proposes".
9. **One reduced-motion rule:** a step is a fade of 220 ms or less, or
   an instant swap; nothing moves, the rain stands still, no breathing.

## Where the three differ

| | Page loads | Door to app | Sign out |
|---|---|---|---|
| **AO · Fade** | dark, then today's entrance | the door fades (300 ms) over an app that is already whole | the app dims to dark (220 ms), reload, today's entrance |
| **AP · Let go** | dark, the box lights, the fields rise in turn | the door fades, the box opening a little; the app's groups rise in turn (bar, strip, columns left to right, body, rail) | the groups leave, last in first out (380 ms); reload; box, then fields |
| **AQ · The wordmark travels** | dark and the box from the first frame; fields rise when the app is up | the box flies to the bar's wordmark (520 ms), its border going out; the bar comes up at once, the strip and what is under it wait until the wordmark has all but landed | the app goes dark all at once (120 ms) and the wordmark flies back over the dark and becomes the box, which holds through the reload; then the fields |

In AQ nothing moves under the wordmark's path: the first sheets showed
it landing on a rising strip on the way in and crossing column headers
on the way out, and both were changed before the owner saw the round.

AQ's pattern is a shared-element move (Material's "container
transform"). AP's groups are the journey's groups, quicker and without
the strike.

## Found on the way: the reverse beat cannot be seen

`AuthScreen.svelte` delays the whole stack's entrance on the way out:
`.screen.reverse .stack { animation: rise 0.3s ease-out 0.35s both }`.
With `both`, the stack, box included, sits at opacity 0 for those
0.35 s, so the box's own `doorway-reverse` (0.55 s) plays mostly unseen.
That matches the third of a second of nothing measured after sign-out.
Each direction here replaces that beat with its own way back; the owner
rules whether the ratified reverse beat should instead be made visible.

## Files

- `ao-fade.html`, `ap-let-go.html`, `aq-wordmark.html`: written by
  `build.py`, identical but for the direction's letter and name.
- `motion.css`: carried-forward rules first, the proposed motion second
  (every rule under `body.proposed`), prototype furniture last.
- `motion.js`: when each class goes on and comes off; the glide; the
  wordmark's flight.
- `fall.css`, `fall.js`, `fullfall.css`: copied unchanged from wizard
  round 15.
- `capture.mjs`: films every scene at one fifth speed and writes a
  contact sheet per scene into `shots/`, each still labelled with its
  time after the trigger.

## Honest gaps

- The fall page from the wizard rounds stands in for the shell. The
  build has to say what the real shell's "first data" is.
- Session expiry is not drawn; it would play as sign-out does.
- Forced enrolment, first run, passkey sign-in and set-a-new-password
  are not drawn; they would change steps the way password to code does.
- 400 ms, 0.5 s and 1.5 s are first guesses, to be tuned on the running
  app.
- "Today" is a replay written from the frame record, not the app.
- AQ carries a build risk the others do not: the box has to be in the
  page's static first paint, in the same place the door later draws it,
  and its hold through the reload relies on paint holding, which
  browsers do not promise.
- The app refuses static inline `style` attributes under its CSP
  (#659); the glide and the flight are done from script here and must
  be in the build too.

## Owner verdicts

**Not accepted** (owner, 2026-11-27, in chat, verbatim):

- "this doesn't have the proper transition shown for 'today' at all,
  much of this is worse than before"
- On the wrong-password scene, with a screenshot of the red line sitting
  left under centred fields: "This is just awful, off center?!"

What checking found after the verdict:

- **"Today", code to app, was filmed as the wrong kind of account.** The
  record on #1573 signed in as a non-admin, for whom the door is never
  held: a cut to a near-empty page. For an admin the app holds the door
  until its first load is done (`WizardJourney.svelte` waits for
  `appState.initialLoadDone`), then either plays the journey (wizard
  about to open) or takes the door away. Neither is in this round's
  "Today".
- **The red line is left-aligned in the running app too**
  (`AuthScreen.svelte`, `.error` has no `text-align`); this round copied
  it instead of fixing it.

An earlier version of this section said the held door comes away "over
an app that is already there". That was read off the code and is wrong.
Filmed as an admin on a seeded demo (build stamp
`0.7.1+gc9158cbc4-dirty.20261127T185618Z`, Chromium, 1280x800, real
time, two runs of the sign-in):

- **Code to app, admin, wizard not due.** The code step shows "Please
  wait…", then one fully empty frame (+505 / +360 ms). Then a bare
  sign-in form (account, password, Enter; no code step, no rain) fades
  up for 150 to 250 ms: the held door is a second, fresh copy of the
  sign-in screen, not the one the person was looking at. It goes in one
  frame (+755 / +526 ms) to an app that has only its top bar, four alert
  chips and the line "Reading pushed firewall rules…". The app is whole
  1.1 to 1.7 s after that (+2455 / +1660 ms). So `initialLoadDone` does
  not mean the app has anything to show.
- **Sign out, admin.** The app goes in one frame at about +280 ms. The
  screen is then completely empty for about 650 ms (+361 to +1011 ms),
  and the door fades in, settled by +1145 ms.
- **Reload while signed in, admin.** No door. Empty at +221 ms, then the
  bar-only app with a "Connecting to MikroView" banner; the banner goes
  by +421 ms and the app is whole at +1388 ms.
- **Admin on a fresh install** (wizard due) plays the journey; that was
  filmed earlier and is unchanged.

Nothing here is ratified. The next round starts from this record.
