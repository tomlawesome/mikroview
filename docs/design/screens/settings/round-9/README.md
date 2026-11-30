# Settings ▸ new settings (#1587) — round 9: pick new settings from a list

2026-11-29. Issue #1587 (new settings: pick from a list).

## Why

Settings' "new settings" group (#1218) shows every setting the running
version understands that `config.yaml` does not set, as raw YAML with all
its comments and a Copy. After 0.6.1 → 0.7.1 that is 29 settings: the
operator reads comments to find the ones they want, then cuts the rest out
by hand.

Owner, 2026-11-29, on a screenshot of v0.7.1: *"It would be much better to
allow a user to select the ones they want from a beautiful list with a
brief description, and create a single copy block."*

Decided by the owner before this round: a tickable list, a brief
description per setting, one copy block built from the ticked ones. This
round decides how the list looks and reads, what a row shows, how the block
follows the ticks, and how the panel behaves at nothing ticked, at 29 and
at 2.

## Carried forward, verbatim

- From round 8 (ratified, the conditions editor): the `app.css` tokens,
  the `.lab` label, the `.olink` text action, the `.p` pill, the bench
  line's shape (tick, name, facts, with the ink stripe and `--bg-hover`
  wash on the row in play), the phone outline and the sheet chrome.
- From the built page: the settings card (`.og`, `.stsection`, its `h3`),
  the panel's head with its `×` (owner, #1218: "Just have a close button"),
  the wizard's paste block (`pre.script` with its copy button on the right
  edge) and the "Nothing new" line when the list is empty, which this
  round does not redraw.
- From DESIGN.md: colour is meaning. No new colour is minted, so the
  dataviz validator has nothing to check. Accent is the admin's own ink,
  so it marks a ticked row and nothing else. Absent, never disabled: with
  nothing ticked there is no block and no Copy, not greyed ones.

## Decisions shared by both directions

- **A row is five things**: the tick; the key exactly as the file spells
  it; one plain line saying what it does; its default, meaning what
  MikroView does while the setting is left out (`both feeds on`, `info`,
  `mac-registry.json`), since most settings hold many values and have no
  single default; and a `reference` link to its entry in
  `docs/configuration.md`. A setting with no entry of its own
  (`deviceRegistry` today) has no link.
- **Grouped by what the operator is trying to do**, not by file order:
  Access and sign-in, Lookups and names, Detection, Keeping and recovery,
  Where files are kept. Five settings or fewer: no groups.
- **The block is the example file's own text** for each ticked setting,
  comments and all, joined by a blank line, **in the file's order**
  whatever order they were ticked in, so two operators ticking the same
  things get the same block. Explanation lines are muted and the lines an
  operator would edit are bright. Freshly ticked lines wash in for under
  a second; with reduced motion they simply appear.
- **The head says the block arrives commented out**, so pasting changes
  nothing until a `#` comes off. Today's panel leaves that to be found.
- **The tally** reads `none ticked` or `3 of 29 ticked · 24 lines`, with
  `clear`. `tick all 29` is offered only while nothing is ticked and
  there are more than five, and gives back today's copy-everything.
- **The whole row is the tick target.** The reference link is the one
  part of a row that does not tick.
- **The block sits on `--bg`**, not `--bg-elevated` as built: inside the
  card the built colour is the card's own and the block has no ground.
- `ruleNames` and `hostNames` are one row, as they are one unit on the
  server.

## Data story

One operator, upgraded 0.6.1 → 0.7.1, whose `config.yaml` sets `devices`,
`listen`, `store`, `geoip`, `notify` and `history`: the other 29 units are
new to it. Scene 2 ticks `reputation`, `networks` and `log` (24 lines).
The two-setting scene is a later upgrade where only `publicUrl` and `seen`
are left. Setting names and block text are the product's own, from
`deploy/config.example.yaml`; addresses shown are documentation ranges.

## Directions

| Letter | Name | What is different |
|---|---|---|
| AR | The list, then the block | One line a setting, in labelled columns across the panel's full width. The block appears under the list once something is ticked. The tally at the head carries a second Copy, because with every row open the block is far below. Shortest and calmest at 29; the block is out of sight while ticking a long list. |
| AS | The list beside the block | Two lines a setting on the left; the block builds on the right and stays in view while the list scrolls, with Copy beside the count. With nothing ticked the right side is one sentence. On a phone the block rides the bottom edge as a bar that opens. A tick shows its lines at once; the open list is about half as tall again and the right half is empty until the first tick. |

Files: `ar-list-then-block.html`, `as-list-beside-block.html`, both built
by `build.py` from `src/` so the data and wording cannot drift apart.

## Scenes

| Scene | Shows |
|---|---|
| s1 | 29 new settings, none ticked; the file group folded |
| s2 | Three ticked, the block showing; the file group opened so all 29 rows are drawn |
| s3 | 2 new settings: none ticked, then both |
| s4 | 390 px |

## Capture

`python3 build.py`, then from `frontend/`:
`node ../docs/design/screens/settings/round-9/capture.mjs`. 8 shots in
`shots/`, at 2x, dark only. All 8 were looked at. Fixed along the way:
AS's block wrapped the file's 72-column lines (the column was widened and
Copy moved up beside the count); AS's descriptions wrapped because the
default shared their line (the default and link moved up beside the key);
AS's default was right-aligned on the phone; AS's block was captured
mid-column because it rides the scroll (pinned to the top for the shots).

## For the build

- Each setting needs two short texts the server does not send today: the
  one-line description and the default phrase. Per the issue they come
  from one source shared with the configuration reference, not a second
  copy written for this panel. The wording drawn here is the proposal for
  that source.
- The group a setting belongs to, and the reference section it links to,
  are per-setting facts from the same source.
- The block is built client-side from the per-setting blocks the server
  already returns, in the order the server returns them.

## Open for the owner

1. **Which arrangement.** Recommended: AR, the list then the block.
2. **The ten settings that only move a file**: folded to one line until
   asked for (drawn, recommended), or always listed like the rest.
3. **`tick all 29`**: kept as drawn (recommended, it preserves today's
   copy-everything), or dropped.

## Owner verdicts

- 2026-11-29, 46a: **AR**, the list then the block. AS is dropped.

## Design rulings for the build

2026-11-30. These settle the two points the owner's verdict left open.
Both are decided here, not asked; the owner can overrule either.

### The ten settings that only move a file: folded

The screen is for picking which new settings to adopt. These ten each
only move one file out of `/var/lib/mikroview`, and most operators want
none of them. Listed in full they are a third of the list and push the
block further down. So they fold, as AR draws them.

- The group "Where files are kept" is the only group that folds. It is
  always the last group.
- Which settings belong to it is a per-setting fact from the shared
  source, like the group name. Do not work it out from the key or the
  default.
- Folded, the group is one line: its name, its count, the caption
  `each only moves one file out of /var/lib/mikroview`, and `show`.
- `show` opens it and becomes `hide`. It is a button that says whether
  the group is open (`aria-expanded`).
- While any of its rows is ticked, the group is open and has no `hide`.
  A ticked row is never out of sight.
- It starts folded on every visit. The fold is not remembered.
- `clear` unticks everything and leaves the fold as the operator last
  set it; if they never opened it, it folds again.
- The fold needs at least three rows in the group and at least one row
  in another group. Otherwise the group is drawn open with no `show`.
  A fold that hides one row, or leaves an empty list, saves nothing.
- With five settings or fewer there are no groups, so nothing folds.
- The tally always counts every new setting, folded or not: `of 29`.

### `tick all 29`: kept

Today's panel copies everything in one go. Some operators paste the
whole block to keep it in the file as reference. The block arrives
commented out, so pasting all of it changes nothing. Dropping the
action would take that away and leave 29 ticks in its place.

- It is offered only while nothing is ticked and there are more than
  five new settings. The number is the real count.
- It ticks every setting, the folded ones too. The file group then
  opens, by the rule above, so every ticked row can be seen.
- Once anything is ticked it is gone and `clear` stands in its place.
  There is no "tick the rest".
- There is no tick-all on a group.
