# Settings ▸ inside and outside (#1486, part 2) — round 11

2026-12-08. Issue #1486 (networks.home follow-ups), part 2 only. Round 10
drew three directions; the owner chose BB, the inside list, and said: "I
don't fully understand the purpose of the list." This round redraws it so
that someone who has never read the docs understands what the list is for
and whether they need it. The specification is round 10's "What round 11
draws". Part 3, suggestions, is closed for now and is not drawn.

## The problem

MikroView sorts every address into inside or outside from the address
alone. Private addresses are inside; anything else is inside only if
`networks.home` in `config.yaml` lists it. Most homes need nothing listed.
A home whose own devices use public addresses (an IPv6 prefix from the
provider, a routed public block) needs the list, or MikroView shows those
devices as external and looks them up for country and reputation. No
screen says any of this today.

## Decisions in this round

- **The reason comes first and is written to be read.** It uses the built
  `.intro` text style (13 px, the muted ink; `ConfigUpgrade.svelte`), not
  the group hint (`.oghint`: 11.5 px, italic, the dimmest ink). Three
  sentences that must be understood do not survive the hint style.
- **The group uses the built two-column shape** (`.stsection.wide`: 560 px
  left, rows right). The reason is on the left where other groups have
  their diagram and caption; the list, or "Nothing listed", is on the
  right. This keeps the reason at a readable width and puts the reader's
  own answer beside it. Below 1100 px and on a phone it stacks, as built.
- **The reason is two paragraphs**: the rule, then the exception and what
  it costs to ignore it. Same words as the specification.
- **One header row.** "Listed as yours · config.yaml" heads the network
  column and "seen on" heads the second, instead of a label with a second
  row of column names under it.
- **"No router reports it"** is in the same muted ink as the other
  "seen on" values, in italics, with no colour, icon or mark.
- **Placement**: where round 10 had it, after config and before keys. A
  viewer has neither group, so for a viewer it falls between ingest and
  detection.
- **When more than one interface carries a listed network**, the build
  lists each, comma-separated, and lets the cell wrap. Not drawn: the data
  story has no such network.
- **No link to the config editor** from this group. The config group is
  directly above for an admin, and the specification draws none.

## Carried forward, verbatim

- From round 10: the `app.css` tokens, the page and sheet chrome, `.lab`,
  the phone outline, the settings card (`.og`, `.stsection`,
  `.stsection.wide`), the stubs for neighbouring groups, and the routers
  and addresses of the data story.
- From DESIGN.md: colour is meaning. No colour is added, so the dataviz
  validator has nothing to check.

## Data story

Unchanged from round 10, less the unlisted networks. Two routers, rb5009
and hap-ax3. `config.yaml` lists `198.51.100.0/27` (rb5009 `bridge1`),
`198.51.100.32/27` (rb5009 `vlan20`), `198.51.100.160/27` (hap-ax3
`bridge1`) and `2001:db8:1::/48`, which no router reports. Documentation
ranges only.

## Direction

| Letter | Name | What it is |
|---|---|---|
| BD | Inside and outside | A group of its own that every signed-in person sees: the reason, then either "Nothing listed" with when that is right, or each listed network beside where it is seen. |

File: `bd-inside-and-outside.html`, self-contained, no build step. Every
scene is the same group mounted from one data set and one set of words.

## Scenes

| Scene | Shows |
|---|---|
| s1 | A home with nothing listed, as an admin sees it |
| s2 | Four listed, one an IPv6 prefix no router reports |
| s3 | The same, as a viewer sees it: no line about editing the file |
| s4 | 390 px |

**Not drawn: the light theme.** The brief asked for scene 2 in the app's
own light tokens. The app has none: #708 retired the light theme,
`app.css` has one token block and `color-scheme: dark`, and nothing in
the frontend answers `prefers-color-scheme`. Drawing one would mean
inventing colours.

## Departures from the specification

1. **Added, one line under the list, only when some row says "no router
   reports it":** "A network no router reports still counts as yours.
   Routers tell MikroView their IPv4 addresses only, so an IPv6 network
   never appears on one." The specification asks that the row not read as
   an error; the muted ink alone leaves the reader asking whether to do
   something about it.
2. **The opening is set as two paragraphs.** No word is changed.
3. **"Nothing listed." is in the bright ink**, the rest of that sentence
   muted, so the answer is the first thing read on the right.
4. **No light-theme scene**, as above.

Nothing else differs: the opening, the empty-state sentence, the label
and the admin line are word for word.

## Claims checked

- Private addresses inside, the rest outside; the list only adds:
  `docs/configuration.md`, "Home networks". Loopback, link-local and
  unspecified are also inside; "and the like" covers them.
- "Shows them as external": the filters are labelled Internal and
  External (`FilterBar.svelte`). "Looks them up for country and
  reputation": the same section, "which addresses are geolocated or sent
  to reputation lookups (home addresses are not)".
- "Restart MikroView after changing it": "Read at start-up; restart after
  changing it."
- "Routers tell MikroView their IPv4 addresses only": the push reads
  `/ip/address` and no `/ipv6/address` (`internal/routeros/commands.go`).
- **A viewer may read everything drawn.** `GET /api/networks`,
  `GET /api/devices` and `GET /api/routeros/{device}/addresses` are all
  viewer-level in `internal/api/authz_matrix_test.go`. So "seen on" is
  the same for a viewer as for an admin.
- The admin line is absent for a viewer, not greyed, per DESIGN.md.

## For the build

- **No new endpoint and no new permission.** The page joins
  `GET /api/networks` with each device's
  `GET /api/routeros/{device}/addresses`, which viewers already read.
- **"Seen on"** means a pushed address row whose network lies inside the
  listed prefix (contained in it, not only equal to it). Show the device
  name and the interface.
- **Pushed tables live in memory only** (`internal/routerstate`). After a
  restart, and in a home whose routers send logs but push no state, every
  row says "no router reports it". That is true as worded, and the line
  under the list covers it. If the owner wants the two cases told apart,
  that is a new state to draw, not a build choice.
- The line under the list appears only when at least one row is unseen.
  Its second sentence is true while routers push no IPv6 addresses; drop
  that sentence when they do.
- The group is one `.stsection.wide` between config and keys, shown to
  every signed-in person. The admin line follows `isAdmin`.
- With nothing listed there is no header row, only the sentence.
- `docs/configuration.md` says "Not yet editable in Settings". That stays
  true: this group shows the list and does not edit it.

## Capture

From `frontend/`:
`node ../docs/design/screens/settings/round-11/capture.mjs`. 4 shots in
`shots/`, at 2x, dark only. All 4 were looked at. Fixed along the way: on
the phone the header "Listed as yours · config.yaml" wrapped onto two
lines (the first column widened there and the label kept on one line).
This checkout's `frontend/` had no `node_modules`, so the script was run
from the main checkout's `frontend/`; it resolves Playwright from the
directory it is run in. Nothing was installed.

## Open for the owner

1. **The line under the list** (departure 1). Recommended: keep it. It
   answers "is this row a problem?" where the question arises. Without
   it the group is one line shorter and exactly as specified.
2. **Telling "the router has not reported yet" apart from "no router
   carries it"** after a restart. Recommended: do not; one wording, true
   in both cases, and the gap closes by itself when the router next
   pushes.

## Owner verdicts

- 2026-12-08, 3a: **BD**, build it as drawn. Both points under "Open for
  the owner" stand as recommended: the line under the list is kept, and
  there is one wording for a network no router reports.
  The build ports from `bd-inside-and-outside.html`.
- Correction, 2026-12-08, found in the build: a viewer is not offered
  Settings at all (the owner's ruling on #657), so "every signed-in
  person" above means an admin and a user. Scene s3 is what a user sees.
- Ruling, 2026-12-08, on the built page: at 390 px the real page leaves the
  group about 270 px, narrower than s4's frame, so the two columns do not
  fit. Each network takes a line of its own with "seen on ..." under it and
  the "seen on" header goes. This replaces s4's columns. "No router reports
  it" is upright, not italic: the app's font has no italic face.
