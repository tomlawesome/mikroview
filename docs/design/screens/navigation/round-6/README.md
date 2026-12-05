# Navigation (#1425) — design round 6: the name rail in a short window

Opened 2026-12-05. Rounds 1–5 settled the rail's look; this round is only
about how it fits when the window is short.

## The problem

The deck's rail of card names (`Deck.svelte`, `.roll-rail`) keeps a fixed
spacing and is centred on the deck. At 1280×720 it is taller than the deck.
With the connection banner up the deck is 32 px shorter again, and the ends
of the first and last names are cut off. A keyboard user who tabs to the
last name sees a partly hidden focused button.

Found while drawing this round: the rail's height depends on which card is
current, because the current name is drawn larger. With "Log every rule"
current the rail is about 12 px taller than the 744 px on the issue, so the
last card is the worst case and every column shows it.

## The page

`index.html` holds all four directions as columns, so they can be compared
side by side. Each column is the right-hand 190 px of a 1280-wide window at
true size, with the banner up. Two rows: a 720-tall window and a 600-tall
one. A full 1280×720 window of the recommended direction follows. Names can
be clicked. The line under each column is measured by the page.

| Letter | Name | What changes | 720 tall | 600 tall |
| --- | --- | --- | --- | --- |
| – | Today | nothing | 2 names cut | 3 names cut |
| AF | Tighter rail | gaps flex from 18 px down to 10 px; letter spacing eases from 0.18em to 0.12em | fits, all names in view | 1 name cut |
| AG | Rolling rail | spacing stays; the rail is capped to the deck and rolls to keep the current name in view; a cut end fades out | fits, 1 name out of view | fits, 2 out of view |
| AH | Short names | "Fall", "Docket", "Log rules" on the rail only | fits, all names in view | 2 names cut |
| AI | Tighten, then roll | AF first; AG only when AF is not enough | fits, all names in view | fits, 2 out of view |

## Recommendation: AI, "Tighten, then roll"

- The names are the desktop navigation, so the first aim is to keep every
  name in view. Tightening does that at 1280×720 with the banner up.
- Tightening alone has a floor (a deck about 663 px tall on the capture
  host's font). Below it something still gets cut, so a second step is
  needed whatever the first is. Rolling is the only one that works at any
  height and for any number of cards.
- Rolling alone hides a name at 720, where there is room to show them all.
- Short names leave one card with two names (the rail says "Log rules", the
  card says "Log every rule") and still fail in a shorter window.

## Notes for the build

- No step changes: gaps and letter spacing follow the deck's height
  continuously, so nothing jumps when the banner appears.
- The rail rolls the least it can: just enough to show the current name and
  44 px of its neighbour. Names do not move under the pointer otherwise.
- Keyboard focus on a name rolls the rail, never the app (#1423).
- A cut end fades over 44 px; an end with nothing beyond it does not fade.
- The 663 px and 740 px anchors in the mock-up's letter-spacing rule come
  from the capture host's font. Measure them again in the app.

## Stand-ins

The banner and the card are placeholders. Dark theme only: the question is
geometry, and the rail's colours are unchanged from round 5.

Screenshots in `shots/`, regenerated with
`cd frontend && node ../docs/design/screens/navigation/round-6/capture.mjs`.

## Owner verdicts

2026-12-05, question 7: "7a" — AI, "Tighten, then roll", is ratified.
Build it from the notes above.
