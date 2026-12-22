# A theme is a root attribute, a token block, a little wording and a few redrawn parts; water is built first

Status: Water paused 2026-12-12; see Decision 8. Decisions 1-5 and 7
stand, as amended by Decision 9 (2026-12-20): the root attribute is always
set, Atlas II included (Decision 1), and the floor carries scales as well as
colours (Decision 3). Glass has since left this tree for a package of its own;
the note under Decision 3 says what that changed.

Date: 2026-12-12. Issue #492. The owner's instruction the same day: "We
should focus on building water first." Water was approved at its
round-64 version; the file the build ports from is
`docs/design/concepts/round-64/water.html`, and the verdict trail is in
the round READMEs beside it.

`ui-framework.md` left this open on purpose: tokens are plumbing, not
identity, and theme identity "is design work above the floor". This
record says how an identity is carried into the app, in what order, and
which screens count as water being built.

## Where the app stands

This is the state of 2026-12-12, before step 1 of the order of work.

- One look, Atlas II. Its tokens are a single block in
  `frontend/src/app.css` under `:root, [data-void]`. Nothing selects a
  theme and nothing stores one.
- The per-user preferences record (`GET`/`PATCH /api/me/preferences`,
  `frontend/src/lib/preferences.svelte.ts`) is an opaque JSON object.
  The backend's tests already round-trip a `uiTheme` key; no code reads
  it.
- The token floor is incomplete: components still carry colour and font
  literals of their own, and the lane colours are literals in
  `frontend/src/lib/fall.svelte.ts` and `lib/flagPalette.ts`.
- The page allows only its own files (`Content-Security-Policy:
  default-src 'self'`), and inline `style=` is forbidden by
  `style_guard_test.go` (#659). No font files are shipped.
- The sign-in door (`[data-void]`) keeps the void's tokens whatever
  else changes (#645).

## Decision 1 — selecting a theme: an attribute on the root

The standard pattern: one attribute on the root element, and token
values keyed on it. `<html data-theme="water">` selects water, and
`data-theme="atlas"` selects Atlas II, which stays the default. A registry
(`frontend/src/themes/index.ts`) lists the themes the app knows. An id
that is not in the registry resolves to the default.

Since #1780 step 6a the attribute is *always* set, the default included:
`/boot.js` puts `atlas` on before it reads the stored id, and the app's
switch names the default rather than removing the attribute. A missing
attribute still resolves to Atlas II — it is missing only before `/boot.js`
has run, and in a test that clears it. Until then, Atlas was the one theme
selected by the *absence* of a name.

Each theme also sets `color-scheme` and the page's `theme-color`, so
browser chrome, scrollbars and form controls follow it.

## Decision 2 — remembering it: the user's preferences, with a local copy for the first paint

The choice is stored per user under `uiTheme` in the existing
preferences record. The backend is unchanged: it stores the value and
the frontend decides whether it knows it.

Preferences arrive after sign-in, which is too late for the first
paint. The standard cure is a small script in `<head>` that applies the
stored choice before anything is drawn. Here it is a linked file
(`/boot.js`, next to `boot.css`), not an inline script, because the
content policy refuses inline code. It reads a local copy of the
choice, sets the attribute, and `boot.css` gives each theme its ground
colour so a light theme never flashes dark. The preferences record is
the truth; the local copy is rewritten whenever the record loads or
changes, and cleared on sign-out.

## Decision 3 — what a theme is made of: three layers

1. **Tokens.** A block `[data-theme="<id>"]` overrides the floor:
   ground, ink, rules, lane and action steps, type, radii, texture.
   The floor is finished first (below), because a colour a component
   hard-codes cannot follow a theme.
2. **Wording.** A theme may rename a short, listed set of captions
   (water: "the tide", "the undertow", "high water"). Operational
   words — actions, coverage states, verdicts, column heads — are the
   same in every theme. A theme's captions are a plain map with the
   default wording as fallback; this is not a translation system.
3. **Parts.** Where the identity changes how something is drawn, the
   theme restyles the scene's own markup or supplies its own drawing
   for a whole layer of it (decision 7). The scene's model, its
   behaviour, its keyboard and screen-reader contract and the hooks the
   live checks use stay in the scene component and are shared.

Water needs only parts: its fall is the app's fall (a port spectrum
above the NOW edge, marks sinking below it, flags, the unlogged band)
drawn differently. A later theme that draws a scene from a different
shape (interface's analyser, scope's clock-face metrics) may supply a
whole scene drawing over the same model. That door is recorded, not
built, until such a theme is.

A theme lives in one folder, `frontend/src/themes/<id>/`: its token
block, its captions, its scene styles and its drawn layers.

**Superseded for Glass (noted 2026-12-22).** Glass moved to ai/glass and is
installed as the package `@glass/mikroview` (ADR-0008 there, #1764, #1765).
There is no `frontend/src/themes/glass/` here: every `themes/glass/` path in
Decisions 7 and 8 now names a file of that package's source. The app finds
packs through `virtual:theme-packs`. `frontend/src/themes/pack.ts` is the
contract a pack is written to, set out in
`.agents/specs/1763-theme-pack-contract.md`, and a pack's `load()` returns the
drawn parts of `themes/parts.ts`. Atlas II and Water are still built in.

## Decision 4 — the pillars every theme keeps

From #492, restated because the build enforces them:

- One saturated colour, the alarm.
- Lane and action colours keep their meaning and hue family in every
  theme. Each theme carries steps validated for its own ground with
  the palette check (text 4.5:1, dim text and marks 3:1, lanes and
  actions told apart in normal and colour-blind vision). The check
  moves into the frontend's test run with one palette file per theme.
- The door stays the void.
- Motion respects `prefers-reduced-motion` in every part.

## Decision 5 — a theme is offered only when every screen is built

A redesign shipped on some screens and not others reads as broken.
Each registry entry carries a `ready` flag, and the theme picker lists
only ready themes. A theme that is not ready can still be applied by
setting the preference by hand; that is how the live checks and the
owner's side-by-side review reach it while it is being built. Water's
flag turns on in the change that completes the last screen below.

## Order of work

1. **Selecting and remembering** (#1660; decisions 1, 2 and 5): registry,
   attribute, preference, boot file. With no choice stored the app is
   unchanged.
2. **Finishing the floor** (#1661). Every colour and font a component uses
   comes from a token. The lane and flag colours move from the
   TypeScript literals to tokens. A guard test fails on a colour or
   font literal outside the token files, with a list of files still
   to be converted that only ever shrinks (the ratchet pattern), so
   the work lands component by component. Each step leaves Atlas II
   looking exactly as it did: every replacement is listed with the
   literal it replaced, and a script checks that each token's value
   equals that literal.
3. **Water's tokens, type and frame** (#1662): the bar, the rail, the
   ground. Then **how a theme's scene styles and drawn layers load**
   (#1663; decision 7).
4. **Water's four drawn scenes**: the fall (#1664), Stream (#1665),
   the Docket's flags (#1666), Metrics (#1667).
5. **The remaining screens**: Topography (#1668), Entities (#1669),
   Settings with the theme picker (#1670), Log every rule (#1671),
   Fleet (#1672), then tables, drawers and the remaining surfaces
   (#1673), then `ready` (#1674).

Steps 1 and 2 serve every theme and start now. Fidelity is as #492
says: the design record's claims asserted in the live checks, and the
owner's eye on mock-up and build side by side. No pixel gates.

The mock-up uses inline `style=` attributes; the port does not, and
moves those values into the theme's stylesheet (#659).

## Water's screens

| Screen | Drawn in `water.html` | Build |
|---|---|---|
| Frame: scene bar, roll rail, deck | yes | step 3 |
| The fall | yes | step 4 |
| Stream: filter, whisper, table, rows | yes | step 4 |
| The Docket: flags | yes | step 4 |
| Metrics: seismograph | yes | step 4 |
| The Docket: watchlist, audit log | no | step 5, from the approved ledger, index cards and fall; no round |
| Metrics: register, table | no | step 5, from the approved ledger, index cards and fall; no round |
| Drawers, modals, popovers, toasts | no | step 5, from the approved ledger, index cards and fall; no round |
| The full fall | no | step 5, from the approved ledger, index cards and fall; no round |
| Topography | in round 69 (`water-more.html`) | step 5 |
| Entities | in round 69 (`water-more.html`) | step 5 |
| Settings, with the theme picker | in round 69 (`water-more.html`) | step 5 |
| Log every rule | in round 69 (`water-more.html`) | step 5 |
| Fleet | in round 69 (`water-more.html`) | step 5 |
| Sign-in and enrolment | — | deferred for good: the door stays the void (#645) |

The owner's answer on 2026-12-12 to how water reaches the screens its
mock-up does not draw: "2a" — one more water round for the screens
with their own shape (topography, entities, settings with the theme
picker, log every rule, fleet); tables and drawers reuse the ledger and
index cards already approved, with no round. Round 69 drew the five
and the owner approved it the same day: "Round 69 water looks good!"

## Decision 6 — water's type ships with the app

Water is set in Bitstream Charter and Courier 10 Pitch, and both ship
with the app as font files it serves itself: the owner's answer on
2026-12-12 was "3a". This is the product's first bundled font, and it
was approved as a dependency on these facts: the files come from
X.Org's `font-bitstream-type1` release (Bitstream's 1992 donation); the
notice in that release grants permission "to use, copy, modify,
sublicense, sell, and redistribute" them "for any purpose and without
restriction", provided the notice stays with the fonts and the Charter
trademark is acknowledged; they are static files and carry no code.
The notice is shipped beside the fonts and named in the licence list.
Only the weights and styles the theme uses are included, loaded only
when water is selected, with each machine's nearest serif and Courier
as the fallback while they load.

Browsers cannot read the Type 1 format the fonts come in, so each file
is converted once to WOFF2. Asked how, the owner answered on 2026-12-12:
"5a but ensure we're compliant with the font's licensing in full". 5a
is FontForge from Debian's own package, run in a throwaway container by
a script kept in the repository; the inputs come from Debian's
`xfonts-scalable` package, so nothing is fetched from anywhere else and
nothing of the tool ships.

The grant has two conditions: the notice stays on every copy, and the
Charter trademark is acknowledged. They are met like this:

- The full notice ships as a text file beside the fonts.
- The notice is also written into each converted font file's own
  copyright, licence and trademark fields, so a file copied out on its
  own still carries it.
- The trademark is acknowledged in the notice file, in the font files
  and in the licence list, although the condition strictly covers
  unmodified copies only.
- The families keep their names; the grant has no rename condition.
- A manifest beside the fonts records the Debian package and version,
  the container image digest, the FontForge version and a SHA-256 of
  each input and output.
- A test fails if the notice text, the manifest or a font file's own
  fields drift.

## Decision 7 — a theme changes a scene in two ways, and one narrow third

Decision 3 said a scene offers small parts for replacement: the NOW
edge, the mark, the flag mark. Reading the four scenes against water's
mock-up showed that is the wrong grain. Most of what water changes is
how existing markup looks, and where it draws something of its own it
is a whole layer, not one mark. So:

1. **Scene styles.** Stylesheets in the theme's folder, every rule under
   `[data-theme="<id>"]`, restyling the scene's existing markup by its
   class names. A guard test fails when a theme's stylesheet names a
   class the scene component no longer has.
2. **Drawn layers.** A scene offers whole layers for replacement (the
   fall's ground, its marks) and the theme supplies a component for
   each one it redraws. The contract is typed, in
   `frontend/src/themes/parts.ts`. The fall's ground is the first
   layer, proved with a test-only theme before water uses it.
3. **A scene option** (#1697, added for Glass's Line detail). Where a
   scene already has two presentations of the same thing, both built
   and tested in the scene, a theme may say which one it uses. The
   typed contract carries the choice; the theme supplies no behaviour.
   The only option is `lineDetail: 'aside'`: Stream's Line detail as a
   side panel beside the table rather than the sheet. Both
   presentations exist whatever the theme, because Glass on a phone
   still needs the sheet. Glass asks for it; Atlas II and Water do not
   (owner, 2026-12-13, question 32a: the side panel is Glass's only,
   and Atlas II keeps its sheet unchanged).

**Amended for Metrics' seismograph (#1749).** Metrics offers a drawn
layer, `'metrics.seismograph'`, with data-only props: the hour, the
cursor, the minute under it, `onselect`, when counting began, the
events per second and the provenance statement. Glass supplies it
(`themes/glass/GlassSeismograph.svelte`, round 76's #metrics: one pane
with its header, plot, capsules, the before-counting block, the figures
column and the hour block); a theme without it gets the app's own drum.
`Metrics.svelte` keeps the hour, the poll, the cursor and its keyboard,
the slider role and its `aria-valuetext`, the screen-reader summary,
the switcher, the register and the table. The per-minute totals and
the peak are pure functions in `lib/metricsSeries.ts` that both
drawings read. Glass's earlier means for this scene, branches on the
chosen theme in the shared components and `.drum` rules in its
stylesheet (#1727), are removed: a theme that draws a different shape
supplies the layer instead of steering shared code. This is the first
layer that draws a whole pane rather than one part of it; the "whole
scene drawing" door of decision 3 stays unbuilt.

Both are the standard shapes: a scoped theme stylesheet, and a slot
with a default.

A theme's scene styles and drawn layers are one chunk, fetched only
when that theme is selected. Its token block stays in the main
stylesheet, so the first paint is already in the theme's colours.
Applying a theme is a two-phase stage then switch (#1704, amending #1663
point 3). While the chunk loads, the theme already showing stays applied
and every mounted scene stays mounted; when the chunk lands, `data-theme`,
the theme's root values and its parts change in one step. Because every
rule in a theme's stylesheet sits under `[data-theme="<id>"]`, a staged
chunk changes nothing until that step. The deck mounts no scene only on
page load with a saved choice: boot.js has already put the theme's colours
on the document, there is no earlier theme to hold, and scenes wait for
the chunk. The earlier rule unmounted scenes on every change so that none
showed in a theme's colours without its scene styles; holding the old
theme removes that case without losing focus or a scene's state. If
it fails to load, the app shows Atlas II for the session and says so
("Water could not be loaded. Showing Atlas II."). Switching theme keeps
each scene's state.

## Decision 8 — Glass

Date: 2026-12-12. Issues #492, #1675, #1676. The owner approved round 76
the same day: "I think we're at the point where this can be built".
Water is paused ("Honestly, I think we should pause water."). Glass is
built next, to `docs/design/concepts/round-76/glass.html` on branch
`docs/492-theme-round-1`. The verdict trail is in the round 74, 75 and
76 READMEs beside it.

Glass is one theme, id `glass`. The user sets five things: the glass
position (0 darkest, 50 clear, 100 lightest), the background, the finish
(liquid to frosted), the edge light and the glow. Decisions 1 to 5 and 7
stand. This record adds what Glass needs on top of them.

### 8.1 — The groundwork leaves the water branch on its own

The shared groundwork is split onto its own branch,
`feat/492-theme-groundwork`, cut from the open batch. Glass is built on
`feat/492-glass-theme`, cut from that. Water's branch stays as it is and
is rebased when water resumes.

What moves, unchanged:

- #1660, select a theme and remember it: the registry, the root
  attribute, the preference, `boot.js`. Its commits are picked as they
  are.
- #1661, the token floor and its guard. Its commits are picked as they
  are.
- The shared parts of #1662, lifted out of water's commits into one new
  commit: the palette checker in `frontend/guards/palette/`, a palette
  test that runs every palette file it finds, `cssToken(name, surface)`
  and `voidSurface()` with the sign-out effect and the setup journey
  reading the void (#645).
- `docs/decisions/themes.md`, with this section.

What stays behind as water-only: `themes/water/`, the font files, their
build script and notices, water's guards and live check, water's line in
`boot.css`, and the two imports in `main.ts`. The registry keeps water's
entry, not ready, because #1660's tests use it.

Why: building Glass on the water branch would ship a paused, unfinished
theme and its fonts with Glass, and every review and audit of Glass
would have to read them. The split costs one new commit and one rebase
of water later; the picked commits drop out of that rebase by
themselves. #1663 (how a theme's chunk loads) was never built. It is
shared groundwork and is built first on the Glass branch.

The mock-ups stay on the docs branch. The build branch does not merge
them. Each step names the round-76 file it ports from.

### 8.2 — Glass's settings: one preference key, a local copy, and numbers on the root

Pattern: the same as decision 2, a server record with a local copy
applied by a linked boot file before the first paint.

- The settings are one object under the key `glass` in the user's
  preferences record: `{ v: 1, shade, ground, frost, edge, glow }`.
  `shade`, `frost`, `edge` and `glow` are whole numbers 0 to 100.
  `ground` is a ground id or `own`. The backend stays opaque. `uiTheme`
  stays the theme choice, so the settings survive a change of theme.
- Anything the frontend does not understand reads as the default: shade
  10 (80% dark), ground `scales`, frost 0, edge 50, glow 50. Reset
  writes the same. This is round 76's starting position.
- A slider applies as it moves and saves when it is let go, through the
  preferences store's existing delayed save.
- A local copy, `mikroview.glass`, holds the same five values and one
  flat colour for the ground (the ground's mean, or the image's).
  `boot.js` reads it and sets on `<html>`: `data-glass-side` (`dark`
  under 50, `light` from 50), and the custom properties `--gx-shade`,
  `--gx-frost`, `--gx-edge`, `--gx-glow` and `--boot-ground`. It sets
  only those names, only from numbers in range and one six-digit hex
  colour. `boot.css` paints `--boot-ground`.
- So the first frame has the right inks and a ground of the right
  lightness. The drawn ground and the panes arrive with the theme's
  chunk (decision 7). The copy is rewritten whenever the record loads or
  changes and cleared on sign-out, as the theme's is.

Why not the address bar, as the mock-up does: that was a device for
linking design reviews. Why not per-browser only: the owner's settings
page says "kept with your account".

### 8.3 — Your own image: validate, re-encode, store per account, serve from the app

Pattern: the standard untrusted-image upload (OWASP's file upload
guidance). Check the real type, bound the bytes and the pixels before
decoding, decode, re-encode to one format, store under a name the
server chooses, serve it with a fixed type to its owner only.

- **In the browser first.** The picked file is decoded by the browser,
  turned upright, scaled so its longer side is at most 2560 pixels and
  encoded as JPEG. Only that is sent. So the user may pick any format
  their browser can show, and the server needs no new decoder.
- **Endpoints.** `PUT /api/me/glass/background` with the image as the
  body, `GET` and `DELETE` on the same path. Signed-in accounts only,
  always the caller's own image: there is no id in the path. `PUT` and
  `DELETE` carry the CSRF header like every other change. (#1765: the
  path is now `/api/me/background`, an account picture any theme may
  use, stored in `account-backgrounds/`.)
- **Limits.** Body at most 4 MiB. Type decided from the first bytes,
  never the header or a file name: JPEG or PNG, nothing else. Width and
  height read before decoding: each at most 2560, at least 16. One
  decode at a time across the server, so memory is bounded. (#1684
  ruling: one upload decodes and one waits; the rest are told to retry,
  503, and an account's second simultaneous upload gets 429. A JPEG of
  more than 32 scans, a decode over 3 seconds, or a re-encoded image
  over 6 MiB is refused, 422.)
- **Re-encode.** The server decodes with Go's standard library and
  writes a new baseline JPEG, quality 85, transparency flattened onto
  the void. Nothing of the uploaded bytes is kept, so metadata, location
  tags and anything hidden in the file are gone.
- **Storage.** One image per account, replaced whole, through the same
  persistence layer as the other per-user stores, so it is protected at
  rest where the data is and is written atomically. It is in the backup.
  The preferences record holds only `ground: "own"`. (#1684 ruling: each
  image is its own record -- a sealed file in `glass-backgrounds/`
  beside the preferences file, or its own `store_blob` row on Postgres
  (postgres-backend.md §1b) -- read on demand, so a write touches one
  account and a damaged record harms only its own. A damaged image is
  not served and not deleted; the backup skips it and says so.)
- **Serving.** `Content-Type: image/jpeg`, `nosniff` (already global),
  `Cache-Control: private, no-cache` with an `ETag`, and
  `Cross-Origin-Resource-Policy: same-origin`. The page fetches it and
  draws it into the ground canvas. The content policy stays
  `default-src 'self'`: no `data:` or `blob:` address is used anywhere.
  The service worker never caches it.
- **Deletion.** The user removes it in the Glass panel; the ground goes
  back to the default. Removing an account removes its image, by the
  same sweep at start-up that removes orphaned preferences.

Why re-encode on the server when the browser already did: the server
never trusts what a client sends.

### 8.4 — The grounds and the bending

**A ground is one module.** `themes/glass/engine/grounds/<id>.ts` exports
`{ id, label, family, palette, point }`. `point(x, y, w, h, out)` writes
the colour of one point. It is pure and repeatable: no canvas, no
clock, no random source. One shape serves the window, the thumbnail,
the palette test and the worker. A ground is added by adding its file
and one line in the ground list (#1676 adds 38 this way). A contract
test runs over every ground in the list.

**Only the chosen ground is fetched.** The list holds each ground's id,
label, family and mean colour, and a lazy import. Each ground is its own
small file. Glass's files and the thumbnail sheet are left out of the
service worker's precache and cached on first use, so nobody downloads
grounds they have not chosen.

**Thumbnails are one picture made ahead of time.** A script draws every
ground small through `point` and writes one sheet, its stylesheet of
positions and the mean colours. The sheet is kept in the repository and
a test fails if it no longer matches the grounds. The mock-up's
data-address thumbnails are refused by the content policy; the user's
own image gets a small canvas instead.

**Drawing.** The ground is drawn off the main thread, in a worker served
by the app, once per ground, finish and window size, at CSS pixel size
capped at 2560 by 1440. If no worker can start, it is drawn on the main
thread in slices. One `GlassGround` component holds the ground canvas,
mounted in a new `backdrop` layer of decision 7's contract.

**Bending.** Panes that lie on the ground get a canvas under their
content, cut from the ground by the lens and tint maths, ported from
round 76 as pure modules. One pane manager owns those canvases. It
finds panes by a list of class names in the theme's folder (decision
7's scene styles; the same guard fails on a class the app no longer
has), watches for size and scroll, cuts only panes on screen, and puts
a canvas back if the scene removes it. Scene components do not change.
Pattern: a decorator layer driven by observers, with a quick pass while
things move and a full pass at rest.

**Floating glass** (the dock, drawers, popovers, toasts, the floating
controls) sits over content that moves, so it uses `backdrop-filter`.
In Chromium it also bends, through an SVG displacement filter whose
map is three same-origin picture files (left cap, stretched middle,
right cap). Everywhere else it is clear or frosted glass with its rim
and glow and no bend. Pattern: progressive enhancement. The pane
canvases are plain canvas and bend the same in every browser.

**Budget.** Asserted in the live check, on the gate's machine, as
compositor layers rather than time (#1696: frame times and 50 ms tasks
swung with the test browser's software compositing and timed the host,
not Glass). Each figure is the median of 10 or more fresh pages a theme,
Atlas II and Glass taking turns in the same run, read through CDP
LayerTree (`frontend/scripts/glass-layers.mjs`):

- At rest (no scroll, resize or setting change) Glass cuts nothing: the
  cut counter stands still for 3 s on the fall, and scrolling Stream's
  500 rows moves it by nothing.
- A pane's glass (cut, fill and rim) is one compositor layer. The pane
  has at most 3 layers in all on the fall (the scroller's own and the
  sticky canvas's empty one, ruled acceptable) and 1 on Stream's table.
- Glass has at most 14 more compositor layers than Atlas II on the fall
  and 16 more on Stream (each the measured excess plus one).
- Glass runs at most 0.1 more full layer-tree updates per frame than
  Atlas II.

Long tasks while Stream scrolls are printed against Atlas II's, not
checked: Glass measured 1.4 to 2.8 times Atlas II's count, which swung
by two thirds between runs. #1710 tracks that cost.

**Reduced motion.** Glass's own transitions and animated glows are off.
Bending stays: it is a still picture.

Rejected: WebGL shaders (twelve painters rewritten in another language
would drift from the approved drawings, and #1676 would write 38 more);
editing every scene component to mark its panes (decision 7 keeps scene
markup shared and untouched); loosening the content policy for `data:`
or `blob:` pictures.

### 8.5 — The palette: two ink sets, crossed over only at the clear middle

Round 76's rule: the inks are always the opposite of the glass. Dark
side, round 74's light inks at full strength. Light side, round 75's
dark inks at full strength. They cross-fade only from 46 to 54.

- One table, `themes/glass/tokens.ts`, holds every token that differs
  between the two rounds as a pair (72 at round 76).
- The stylesheet has two static blocks: `[data-theme="glass"]` (dark
  side) and `[data-theme="glass"][data-glass-side="light"]`. A guard
  fails if a block and the table disagree, or if a token differs
  between the blocks and is missing from the table.
- Inside 46 to 54 the theme sets all the pairs on the root, blended in
  OKLCH by a typed port of `blend.js`. Outside the band it removes them
  and the static blocks apply. The side attribute flips at 50, under
  the blend, so nothing jumps.
- What changes along the whole slider (the pane's coat, the bar, the
  slips, the rims, the glow) is worked out from the four `--gx-`
  numbers, in the stylesheet where a `calc` can, by the theme's script
  otherwise.

Why not blend everything in the stylesheet with `color-mix`: outside the
band nothing is blended at all, so two static blocks are exact, need no
script for the first paint, and can be checked as plain values.

**The palette test** checks only what the owner asked for. For every
ground in the list and a hard test image: the pane at shade 0 and at
shade 100, with that side's inks, against the palette checker's hard
floors. Plus the two starting positions: shade 10 on Wave scales, shade
90 on Terrazzo. Nothing between is tested, and the app shows no floor
and no warning anywhere (owner: "let the user look for themselves").
The test walks the ground list, so a new ground is covered by being
listed.

### 8.6 — The page: one scene at a time, the dock at the top right, no bar

Date: 2026-12-15. Issue #1747, round 86 and the owner's verdict on it.
Supersedes round 76's `.mb` bar (#1727 item 2) and round 83's dock at
the foot (#1683, #1700).

- **One scene at a time.** No scrolling deck: the dock is the only way
  between scenes. The new scene's title and panes rise in; the ground
  stands still. A theme asks for this with `scenes: 'one'` in its parts
  (`themes/parts.ts`); Atlas II keeps the deck.
- **No top bar.** The title row (64 high) sits at the top left, the dock
  at the top right. Live and its rate, the watch count and the account
  move to the dock's right end; the flag count is the Docket place's
  badge. The MikroView wordmark leaves the scene chrome.
- **The dock** is tucked by default and opens leftwards. Its places are
  icons, named on hover or focus and on the current place. Tucked, it
  shows a "more" mark, the current place and the status. "Keep the dock
  open" in the Glass settings pins it; the pin is saved in the account's
  Glass record (`dockPinned`), like the shade. At 1000 px and under it
  tucks whatever the pin; at 700 px and under the bottom bar is the dock
  and the status ends the title row.
- **Scrolling.** A scene of several panes (Settings, Entities, Fleet,
  Log every rule) scrolls whole, title included, out through the
  window's edge. A list in one pane (Stream, the Docket) keeps the pane
  still; its rows fade at an edge with more to show. The fall and
  Topography do not scroll.
- **One 28 px gutter all round** (#1752): the panes' foot sits 28 px
  above the window's bottom. The fall's foot (the (i) and the credits)
  lies in that gutter above 700 px; at 700 px and under it keeps its row
  above the bottom bar.

### The Glass fall against round 76 (#1752)

Date: 2026-12-15. The ruling on #1752's items 1 and 4-8 and its review;
Atlas II unchanged.

- **Rows fill the pane** and the minute axis sits on its foot, however
  few the rows: no padding to 8, the pane does not shrink. `ROW_MAX`
  (120) caps only the ribbons' room, centred in a taller row
  (`GlassRig.svelte`).
- **Time marks at 15 m**: a bold label and a full-height line every 5
  minutes, a tick every minute. Glass-only (`GLASS_MAJOR` in
  `GlassRig.svelte`); the shared `railStep` and Atlas II keep 3 minutes.
- **Flag tags** are culled greedily, the standard label-placement
  pattern (`themes/glass/flagCull.ts`): every pole is drawn; poles under
  14 px apart merge into one tag, `type ×N · latest time` or `N flags ·
  latest time`; per row, newest first, a tag goes right, else left,
  else is hidden, 6 px clear of those placed. A hidden tag shows while
  its pole is hovered or focused, keyed by the flag (row, type, time),
  not its place in the list.
- **Keyboard**: the poles are one roving tab stop (the WAI-ARIA roving
  tabindex pattern): Left and Right move along a row, Up and Down to the
  nearest pole in the next row with flags; Enter or Space shows the tag.
  Each pole is a `button` named `Flag: <tag>`.
- **The attention strip** is one glass pill, a pane (`panes.ts`: the
  bar's lens, a pane's fill and rim), on the pane's left edge: 34 px
  high, 26 px chips in 12.5 px sentence case, ink text with a muted
  detail, hairline dividers. The case comes from the registry
  (`chipCase` in `themes/index.ts`), so `Fall.svelte` stays shared. The
  alarm dot pulses by colour, not opacity, so it is no compositor layer
  of its own. Atlas II's stays centred, its chips outlined and in
  capitals (owner ruling, 2026-08-31).
- **The lane dot** is 9 px (r 4.5). The fall's foot paints under the
  panes (z-index -1), 3 to 25 px above the bottom, on one clipped line,
  so it never overlaps the pane.

### Order of work

1. **The groundwork on its own branch** (8.1).
2. **How a theme's chunk loads** (#1663, decision 7), with the
   `backdrop` layer.
3. **Glass's settings and the first paint** (8.2).
4. **Glass's tokens and the cross-fade** (8.5).
5. **The grounds** (8.4): the module shape, the twelve, the worker, the
   thumbnail sheet.
6. **The panes** (8.4): lens and tint, the pane manager, the frame.
7. **The palette test** (8.5).
8. **Floating glass**: the dock, drawers, popovers, toasts.
9. **Your own image, server** (8.3).
10. **Your own image, browser** (8.3).
11. **The controls**: the theme picker, the Glass panel, the round
    button.
12. **The fall.**
13. **Stream.**
14. **The Docket.**
15. **Metrics.**
16. **The screens round 76 does not draw.**
17. **Glass is offered.**

The 38 further backgrounds are #1676 and are not in this order.

### Glass's screens

| Screen | Drawn in `glass.html` | Build |
|---|---|---|
| Frame: bar, dock, ground | yes | steps 5, 6, 8 |
| The fall, and with a row selected | yes | step 12 |
| Stream, and empty | yes | step 13 |
| The Docket | yes | step 14 |
| Metrics | yes | step 15 |
| Settings: theme picker and Glass panel | yes | step 11 |
| Topography, Entities, Log every rule, Fleet | no | step 16 |
| Tables, drawers, modals, popovers, toasts, the full fall | no | step 16 |
| Sign-in and enrolment | — | never: the door stays the void (#645) |

### Decided here, open to overrule

- A new Glass user starts on dark glass (80% dark, Wave scales), and
  Reset returns there, as in round 76. The light start is checked but
  is reached by the slider.
- Settings are not in the address bar.
- Glass uses each machine's own fonts, as the mock-up does. No font
  files.
- The browser shrinks the image before sending; JPEG and PNG are the
  only types the server reads.
- Topography at zones (#1748): no rim can part the zones plan, so the
  pane rises to 12 px under the dials and filter chips, the plan is
  fitted into it (insets 48/24/52/24, river included; `fitIntoBox`),
  cards are clamped into that box and the map is clipped to the pane.
  The services drawing's lane links, flows and coverage halves are
  hidden at zones in both themes. A dark zone card is dotted and
  hatched, with one key at the pane's top left. With nothing saved,
  Glass opens Topography at services; Atlas II keeps city.

## Decision 9 — the floor carries scales, not only colours; Atlas II becomes a theme

Measured 2026-12-20, over `frontend/src/**/*.svelte` excluding tests (121
files, 94 with a `<style>` block):

- `frontend/src/app.css` defines 118 custom properties. Every one is a colour,
  bar four font families and five shadow tints. There is no spacing scale, no
  radius scale, no size scale, no type-size scale and no motion scale. Not
  under-used: absent. No component anywhere uses a `var(--space*)` or
  `var(--radius*)`, because none exists.
- 4,014 literal lengths sit in those components' own styles, across 224
  distinct values, in 92 of the 121 files: 1,518 spacing, 881 typography, 382
  border width, 299 radius, 445 size, 296 position and geometry.
- Every `box-shadow`'s offsets and blur are literal; the `var()` in them
  supplies only the colour. Every duration and easing is literal.

So the floor carries colour and nothing else, and a theme can change colour
and nothing else without restating the basics itself. That is part of why
Glass ships 3,533 lines of its own stylesheets. Decision 3 said the floor is
finished first "because a colour a component hard-codes cannot follow a
theme"; that was done for colour, where the ratchet now stands at zero, and
never begun for anything else.

This does not reopen **tokens only**, rejected below and still rejected. A
theme still changes parts (decision 7) and still carries its own scene styles;
identities do run deeper than colour. What changes is that a theme should not
have to restate the spacing rhythm, the radii, the type sizes and the motion
in order to make a change the floor could have carried for it.

**What was built (noted 2026-12-22).** The measurements above are from before
the work. `app.css` now carries spacing, radius, border width, type size,
letter-spacing and motion scales, and the components use them. Where the
sections below differ from what was built, a note says so.

### 9.1 The scales

**Superseded in part (noted 2026-12-22).** The names below were not used. The
steps are named for their value: `--space-1` to `--space-24` and `--radius-2`
to `--radius-16` in px (with `--radius-pill` and `--radius-circle`),
`--stroke-1` and `--stroke-2`, `--text-90` to `--text-160` in tenths of a px,
`--tracking-02` to `--tracking-16` in hundredths of an em, `--motion-120` to
`--motion-350` in ms, and `--ease-*`. `app.css` gives the reason beside them: a
sweep of thousands of uses can be checked by eye. A theme may still give a step
another value. `--hair-2` was not folded in, and the **Shadow** item is not
built: the five `--shadow-*` tokens are still colours, so a whole `box-shadow`
value in one breaks every rule that uses it.

- **Spacing.** An ordinal scale, `--space-1` to `--space-8`, deliberately not
  named after pixel values, so a theme can retune the rhythm rather than
  inherit this one. The measured rhythm is stepped in 2 px, not on a 4 px
  grid: 8, 6, 10, 4, 12, 14, 2 and 7 px account for over two thirds of the
  1,518 spacing uses spread across 53 distinct values.
- **Radius.** `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-pill`,
  `--radius-circle`. Five cover the dominant 5 px, 6 px, 999 px, 4 px and 50%.
- **Border width.** `--border-hair` and `--border-strong`. 364 of the 382
  border widths are `1px`. The existing `--hair-2` folds in here.
- **Type size.** `--text-*` for sizes and `--tracking-*` for letter-spacing.
  620 font-size and 129 letter-spacing literals: the largest look-defining
  block, and the one the colour ratchet never covered, because it tracks font
  family only.
- **Motion.** `--motion-fast`, `--motion-base`, `--motion-slow` and the
  easings. None exists today, against 107 literal animation values and 24
  transitions. Reduced motion stays decision 4's rule, unchanged.
- **Shadow.** The five `--shadow-*` tokens become whole `box-shadow` values
  rather than tints, so a theme changes the lift itself rather than only its
  colour.

### 9.2 What stays literal, and why the guard must leave it alone

Structure is not look. These stay literal, and the guard must not ask for a
token for them: percentage and zero resets, `min-width: 0`, widths and heights
set by layout, `top`/`right`/`bottom`/`left` offsets, `transform` geometry,
`clip-path`, `mask` and `grid-template`. They describe how the markup nests,
and no theme would want them different.

`opacity` is left out for now. Its 232 uses are mostly shown-and-hidden
states, and a theme that wants a different one can say so in its own styles.
Revisit only if a theme actually asks.

A guard that demands tokens for structural values becomes noise, and a noisy
guard is one people learn to skip. The boundary above is the point of this
section.

### 9.3 How it lands: a ratchet, not a project

**Superseded in part (noted 2026-12-22).** The new categories have a guard of
their own, `guards/measureFloor.ts`, with `measure-floor-baseline.json`.
`tokenFloor.ts` still counts colour and font only. Both block. The reduction
was done as one sweep rather than over months: one spacing use is left in the
baseline.

`guards/tokenFloor.ts` is already a ratchet over `token-floor-baseline.json`
whose counts may only fall, and it took colour from components full of
literals to zero. The same tool takes the new categories: the baseline is set
to today's counts, and each area comes down alongside whatever work touches
those components.

About 2,800 of the 4,014 lengths are look-defining rather than structural, so
this is months of small reductions, not a migration anything waits on. No
release is blocked by it, and no part of it is urgent.

### 9.4 Atlas II stops being the floor

**Done (#1780, #1782).** The next paragraph is the plan as written; the two
"is done" notes after it say what holds now.

Today `:root, [data-void]` *is* Atlas II. Once the scales exist, Atlas's
values move into `[data-theme="atlas"]` like any other theme's, the floor
keeps only what every theme shares, and `/boot.js` always sets an attribute,
defaulting to `atlas`. The sign-in door keeps the void either way (#645).

**Step 6a is done (#1780).** The attribute is now always set and
`[data-theme="atlas"]` is in the first block's selector list beside `:root`
and `[data-void]`, so Atlas is selected the way every theme is. `:root` is
still in that list, and taking it out is #1782: while it is there a pack
inherits every colour token it does not declare, which is what lets a pack
ship an override block rather than a complete one (contract rule 16). Removing
it needs a pack that declares the full set and a check that it does —
otherwise every token a pack leaves unstated resolves to nothing, silently,
because nothing in a build resolves custom properties.

**Step 6b is done (#1782).** `:root` is out of the list; water wears Atlas's
block by name until it has its own; a pack declares the full set and the build
fails one that does not.

One knock-on: `boot.css`'s themed rule is `html[data-theme]`, which at (0,1,1)
would beat `app.css`'s (0,1,0) for the whole life of the page once Atlas has
an attribute. It is scoped `:not([data-theme="atlas"])` so Atlas keeps being
painted by `app.css`, exactly as before 6a.

Atlas stays in the app's own tree. It is not published as a package: nothing
is gained by putting the app's own default look behind a registry, and a
package would need the registry credential to build the app at all.

### 9.5 What this is for

A theme version that can ship without re-proving the whole app needs the theme
to be a real seam. It is not one while a theme can vary colour and nothing
else — the proof being that Glass had to bring its own stylesheets. The
release path itself is a separate decision, recorded when it is designed; this
one only makes it possible.

### Order of work

**Done, in a different order (noted 2026-12-22).** Step 2 is a separate guard
and it blocks (9.3). The sweep covered steps 3 to 5 together, and step 6 is
done (9.4). The shadow item of 9.1 is what remains.

1. Add the scales to `app.css` with Atlas II's current values, so nothing
   changes on screen.
2. Extend `guards/tokenFloor.ts` to count spacing, radius, border width, type
   size and motion, with the boundary in 9.2, and set the baseline to today's
   counts. The guard goes in reporting only until the baseline is proven
   stable over a few merges, then blocks on an increase.
3. Reduce, area by area, alongside other work. Radius and border width first:
   together 681 uses over 24 distinct values, the cheapest to finish and the
   quickest to show the ratchet works.
4. Type size next. It is the largest block and the most visible, so it is
   where a wrong scale would be caught early.
5. Spacing last of the large blocks, because 53 distinct values is where the
   judgement about what the rhythm really is gets made.
6. Only once the counts are low enough that a theme's own stylesheet need not
   restate the basics, move Atlas's values to `[data-theme="atlas"]` and make
   the boot script always set an attribute.

Steps 1 and 2 are a day. Steps 3 to 5 are the ratchet. Step 6 is small and
comes last.

## Rejected

- **A separate stylesheet per theme, swapped by `<link>`,** for
  selecting a theme and for its tokens. A second request and a flash
  on change, for nothing the attribute does not give. (A theme's scene
  styles do load separately, decision 7: they are large, and only one
  theme's are ever needed.)
- **A copy of each scene component per theme.** The fall alone is over
  two thousand lines of behaviour; copies drift, and every live check
  would need a twin.
- **Tokens only.** Ruled out on the record: "theme identities run a lot
  deeper than changing a few trivial colours."
- **A backend list of allowed themes.** The server would have to be
  released in step with every new theme to no purpose; an unknown
  value already degrades to the default.
