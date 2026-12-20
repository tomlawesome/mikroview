# Glass audit part 3 (#1723)

Range `e1f4774fba09476907710af646655ba777805334..17727e9a392cedc4b21f6faa3df6ab346b5495bb` (feat/492-glass, Glass steps 13b to 14: text, muted and dim; the engine behind a seam #1711; empty Stream and Line detail; the fall model; controls, Metrics and Settings; the Docket; the first sliced pane cut #1714). Third of three audits of the Glass branch. 14,540 counted lines; docs/design mock-ups not counted. 23 slices: P1 10 (A4, D, A1, A2), P2 8 (A3, X), DOCS 2, MOVES 2, FIX 1 (security only); no deletions. Baseline: part 2's `Audited-through` e1f4774fb (#1706). Read-only worktree `~/projects/.worktrees/mikroview/audit-glass-3`.

Bug bar: the standing rule (severity scale v2).

Scripts: `2026-12-14-glass-3-*`, adapted from `2026-12-13-glass-2-*`.

## Ledger

| Run | Chunks | Run id | Agents | Tokens | Result |
|---|---|---|---|---|---|
| DOCS | 2 docs slices | not recorded in the result file | not recorded | not recorded | no findings, no gaps |
| MOVES | 2 move slices | not recorded in the result file | not recorded | not recorded | 1 finding (1 Low to sweep), no gaps |
| P1 | A4, D, A1, A2 | not recorded in the result file | 20 | not recorded | 8 findings (4 Low to sweep, 4 unchecked), no High or Medium from finders, no duplicates, 1 gap |
| P1G | A1 Safety, 03-A1-product-s1 removed lines 701-2000 | wf_d13e02d5-b54 | not recorded | not recorded | no findings, gap closed |
| P2 | A3, X | wf_496c3e89-679 | 13 | not recorded | 9 findings (4 Low to sweep, 5 unchecked), no duplicates, no gaps |
| RULINGS 1 | 9 sweep findings | wf_338ef69c-d75 | not recorded | not recorded | 9 swept, 0 flagged, grades changed 0, refuted 0 |
| SEC P1 | A1, A2, D at fix head 33f49f014 | wf_e0a182a9-62e | not recorded | not recorded | no findings, no gaps, no warnings |
| SEC P2 | A3 and the fix range (FIX) at fix head 33f49f014 | wf_0c7d5dd1-7cc | not recorded | not recorded | no findings, no gaps, no warnings |

Agent counts for P1 and P2 are the stage agents in the result ledger. The result files do not record tokens.

## Gaps

P1's A1 Safety finder left removed lines 701-2000 of 03-A1-product-s1 unread (added lines were read). The gaps round P1G (wf_d13e02d5-b54) read them to line 2000: no findings. Every other stage read every slice to its last line.

## Fix batch

Branch `audit/glass-3-fixes` from 17727e9a3: e97781865 (X-T2), 6b00ad07d (X-T3), 2ac70f2ae (MOVES-M1), 33f49f014 (fix review). On feat/492-glass: f8dcecc64, 5856c69a8, 91c66f8ba, 50b22df06. Tests only; no product code changed. X-T1 was already fixed after the audited tip by c8ded2d2b ("Merge fallout: Docket and Metrics guards know each other's panes"): no new change. Each fix was proved by a mutation of the guarded code that makes the tightened test fail, recorded in its commit message. Unmutated: vitest on glassFrame, glassOnePane and glassStream, 58 passed, exit 0 on the fix branch; on feat/492-glass with glassDocket and glassMetrics added, 122 passed, exit 0; `npm run check` exits 0.

## Fix review

Round 1, one reviewer with the findings: Fixed X-T3. Fixed MOVES-M1 with a Partly gap (the frame stylesheets' own reduced-motion transition blocks were no longer asserted, and the every-animation test did not read engine/glass.css). Fixed X-T2 with one Broken Low (the derived pane class list was not pinned, so a dropped pane or an unreadable entry went unseen). Both fixed in 33f49f014: the list is pinned whole (16 classes); the frame reduced-motion test is restored beside the engine one; the every-animation test reads the frame files and the engine. Mutations: cls "act" in double quotes fails glassOnePane; `transition: none` turned to `transition: all` in fall, floating and metrics fails glassFrame. Round 2: the 17-line change, checked by its author (under 50 lines). Two review Notes kept, no harm shown: `\.cell\.time\b` also matches `.cell.time-x`; a pointer-events:none only inside the reduced-motion block would satisfy the canvas check. Nothing Broken.

## Docs pass

Two slices (records: the two earlier audit records, docs/decisions/glass-seams.md, docs/decisions/themes.md; working: docs/flakes.md), read to the last line. No findings.

## Ruling and sweep, round 1

Run wf_338ef69c-d75 on 9 Lows. Swept 9, flagged 0, ruled 0. Grades changed: 0. Refuted by ruling: 0. Refuted by test: 0. Kept for the fix batch: X-T2, X-T3, MOVES-M1 (now). X-T1 (release) was already fixed by c8ded2d2b. Graded next and filed on the post-release issue #1637 (note posted 2026-12-14): A1-F1, A1-F2, A2-F1, A4-F1, A3-R1.

## Security

Last, alone, once, on fix head 33f49f014 after the clean fix-review round: SEC P1 (wf_e0a182a9-62e) and SEC P2 with the fix range (wf_0c7d5dd1-7cc). Both parts, every slice read to the last line. No findings, no gaps.

## Counts

Stages run: docs pass, move pass, Function (with test pass), Robustness, Safety, the property passes, gaps round, ruling and sweep, fix batch and fix review, Security. 14,540 counted lines. High 0, Medium 0, Low 9 (4 fixed: 3 in the batch and reviewed Fixed, 1 fixed after the tip by c8ded2d2b; 5 next on #1637), Notes 9 (unchecked), duplicates 0, refuted 0. Grades the ruling changed 0; Lows the sweep flagged 0. Docs findings 0.

## Findings

| id | stage | type / qualifier / area | CWE | finder grade | ruling | sweep | refuted by | dup of | regression of | severity | who | how | how many / dev cost | scale | source | Fix-when | fix commit | fix review | title | file |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1-F1 | Function | documentation / incorrect / ui |  | Low |  | kept |  |  |  | Low | developers | misleading | a little time | 2 | judged | next (#1637) |  |  | New Glass line wedged between the OIDC startup comment and the OIDC calls it describes | frontend/src/App.svelte |
| A1-F2 | Function | documentation / incorrect / other |  | Low |  | kept |  |  |  | Low | developers | misleading | a little time | 2 | judged | next (#1637) |  |  | Move left a half-deleted comment on NOMINAL_BAND_W in both the old rig and the new model | frontend/src/lib/fallModel.svelte.ts |
| A2-F1 | Function | documentation / incorrect / docs |  | Low |  | kept |  |  |  | Low | developers | misleading | a little time | 2 | judged | next (#1637) |  |  | Engine comments still point at frame.css/app.css for rules and tokens that moved to engine/glass.css | frontend/src/themes/glass/engine/paneDraw.ts |
| A2-T1 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | paneDraw 'Atlas II' test starts nothing, so it passes whatever the code does | frontend/src/themes/glass/paneDraw.test.ts |
| A2-T2 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Local-copy test passes vacuously if no copy is written | frontend/src/themes/glass/textUrl.test.ts |
| A4-F1 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Low |  | kept |  |  | 735a2c09d | Low | developers | other | a little time | 2 | judged | next (#1637) |  |  | Keys-over-cap test demands exactly 3 keys but the cap counts the directory's .lock file | internal/persist/collection_cap_1684_test.go |
| A2-F2 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Atlas II pane-draw test never starts anything, so it cannot fail | frontend/src/themes/glass/paneDraw.test.ts |
| A2-R1 | Robustness (property: every unbounded read from outside) | checking / missing / ui |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Own-image GET reads the whole body before the size cap is applied (cap only enforced after arrayBuffer when Content-Length is absent) | frontend/src/themes/glass/engine/ownImage.ts |
| A3-T1 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Test named 'new lines still arrive in the table while open' never adds a line | frontend/src/components/streamLineDetail13c.svelte.test.ts |
| A3-T2 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Metrics 'table styled' check can pass on Stream's .table-wrap rule | frontend/src/themes/glass/metricsScene.svelte.test.ts |
| A3-T3 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | 'No Glass markup' tests assert no canvas without starting the pane manager | frontend/src/themes/glass/metricsScene.svelte.test.ts |
| A3-T4 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Metrics view-card tests use OR-of-class-names and a <= canvas bound | frontend/src/themes/glass/metricsScene.svelte.test.ts |
| A3-R1 | Robustness | function / missing / ui |  | Low |  | kept |  |  |  | Low | end users | doesn't work | hardly anyone | 2 | judged | next (#1637) |  |  | Open Line detail panel turns into a modal sheet when the window narrows | frontend/src/components/LiveTable.svelte |
| X-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | doesn't work | a little time | 2 | judged | release | c8ded2d2b (after the audited tip; no new change) | none needed | glassDocket pane-list test counts step 15's Metrics panes as the Docket's, so it fails at head | frontend/guards/glassDocket.test.ts |
| X-T2 | Function (test pass) | test / missing / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | e97781865, 33f49f014 | Fixed, with one Broken Low (pane class list not pinned), then Fixed (round 2, 33f49f014) | glassOnePane never looks at the pane classes added after step 13, so docket.css and metrics.css pseudo-elements go unchecked | frontend/guards/glassOnePane.test.ts |
| X-T3 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 6b00ad07d | Fixed | glassStream 13a selected-and-flagged test still accepts .cell alone for the sticky cells | frontend/guards/glassStream.test.ts |
| X-F1 | Function (property: every test, which failure fails it) | test / missing / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | One-pane guard does not cover the pane classes or stylesheet added by steps 13c, 14 and 15 | frontend/guards/glassOnePane.test.ts |
| MOVES-M1 | Move pass | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 2ac70f2ae, 33f49f014 | Partly fixed, then Fixed (round 2, 33f49f014) | glassFrame guard no longer reads the engine's canvas and reduced-motion rules | frontend/src/themes/glass/engine/glass.css |

## Docs findings

| id | group | kind | file | fix commit | fix review |
|---|---|---|---|---|---|

Audited-through: 17727e9a392cedc4b21f6faa3df6ab346b5495bb
