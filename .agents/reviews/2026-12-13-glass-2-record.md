# Glass audit part 2 (#1706)

Range `739dcf882b051a954f3ba30baf166ed475bccf1f..e1f4774fba09476907710af646655ba777805334` (feat/492-glass, Glass steps 9 to 13a: your own background image, server and client; the Glass controls and Settings; the fall and Stream restyles; Stream's small parts). Second of three audits of the Glass branch. 14,399 counted lines; docs/design mock-ups not counted. 18 slices: P1 8 (A1, A2, O), P2 8 (A3, A4, A5, X), DOCS 2, FIX 1 (security only), MOVES none; no moves or deletions. Baseline: part 1's `Audited-through` 739dcf882 (#1702). Read-only worktree `~/projects/.worktrees/mikroview/audit-glass-2`.

Bug bar: the standing rule (severity scale v2), stamped 2026-12-13; no release exceptions.

Scripts: `2026-12-13-glass-2-*`, adapted from `2026-12-13-glass-1-*` (names, shas, paths, chunk patterns and part cut only).

Cost estimate given to the owner: about 10M to 13M sub-agent tokens for parts 2 and 3 together (question 38a).

## Ledger

| Run | Chunks | Run id | Agents | Tokens | Result |
|---|---|---|---|---|---|
| DOCS | 2 docs slices | wf_e397d2b9-5af | 3 | 180,800 | 4 findings (docs), no gaps |
| P1 | A1, A2, O | wf_3daf8fe8-ba6 | 25 | 2,794,363 | 10 findings (5 Low to sweep, 5 unchecked), no High or Medium from finders, no duplicates, no gaps |
| P2 | A3, A4, A5, X | wf_7ead779a-d26 | 24 | 2,194,808 | 10 findings (6 Low to sweep, 4 unchecked), no duplicates, no gaps |
| RULINGS 1 | 11 sweep findings | wf_f338d1e3-777 | 2 | 127,649 | 11 swept, 1 flagged and ruled (A2-R1 Low to Medium), grades changed 1, refuted 0 |
| SEC P1 | A1, A2, O at fix head 059dd5547 | wf_b5c17d8b-c3b | 11 | 1,006,710 | no findings, no gaps, no warnings |
| SEC P2 | A3, A4, A5 and the fix range (FIX) at fix head 059dd5547 | wf_cc64c24c-747 | 10 | 808,864 | no findings, no gaps, no warnings |

Fix and review agents: about 0.15M tokens. Total about 7.3M.

## Gaps

None: every stage read every slice to its last line.

## Fix batch

Branch `audit/glass-2-fixes` from e1f4774fb: 41dbe49ad (A1-T1, A2-T1), ce5f6f8f1 (A4-T1, A5-T1), 8847579be (A5-T2, X-T1, X-T2), 787003172 (A5-T3), 059dd5547 (X-T2, fix review). On feat/492-glass: 735a2c09d, 7bf4a50f6, ea460f292, 0473edb66, b7074f9d7. Tests only; no product code changed. Each fix was proved by a mutation of the guarded code that makes the tightened test fail, recorded in its commit message. Unmutated: vitest on every touched test file exits 0; `go test -count=1 ./internal/persist/ ./internal/authe2e/` exits 0 (the Postgres case skips without MIKROVIEW_TEST_POSTGRES); `npm run check` exits 0. A5-T3 ran live on the fix branch: both reject-badge checks pass; the script's two frame-timing checks fail, which is #1696's subject, not this fix.

## Fix review

Round 1, one reviewer with the findings: Fixed A1-T1, A2-T1, A4-T1, A5-T1, A5-T2, X-T1. Partly fixed X-T2 (Medium on the fix: the setTimeout allow-list was per file, so a new timer in an allowed file passed); fixed in 059dd5547 with a per-file cap at today's call count (GlassGround.svelte 3, paneManager.ts 2, all else 0), mutation: a fourth call in GlassGround fails. Partly fixed A5-T3 for want of a recorded clean run only; the fixer's live run on the fix branch is that record. Two review Lows kept as Notes with no harm shown: A5-T2's rule regex misses a base rule inside an at-rule; X-T1's `\.cell\.time\b` also matches `.cell.time-x`. Nothing Broken.

## Docs pass

Run wf_e397d2b9-5af. Two slices (reader-facing: docs/configuration.md, docs/api/openapi.yaml), read to the last line. Four findings (DOCS-D1 to DOCS-D4), filed on #1707.

## Ruling and sweep, round 1

Run wf_f338d1e3-777 on 11 Lows. Swept 11, flagged 1, ruled 1. Grades changed: 1 (A2-R1 Low to Medium: Glass image adoption onto Postgres is never retried after a transient database failure; recoverable, hardly anyone, Fix-when next). Refuted by ruling: 0. Refuted by test: 0. Kept for the fix batch: 8 developer Lows (now). Graded next and filed on the post-release issue #1637: A2-R1 (Medium), A1-R1 (Low), A1-F2 (Low).

## Security

Last, alone, once, on fix head 059dd5547 after the clean fix-review round: SEC P1 (wf_b5c17d8b-c3b) and SEC P2 with the fix range (wf_cc64c24c-747). No findings, no gaps.

## Counts

Stages run: docs pass, Function (with test pass), Robustness, Safety, the property passes, ruling and sweep, fix batch and fix review, Security. 14,399 counted lines. High 0, Medium 1 (next, #1637), Low 10 (8 fixed and reviewed Fixed, 2 next on #1637), Notes 9 (unchecked), duplicates 0, refuted 0. Grades the ruling changed 1; Lows the sweep flagged 1. Docs findings 4 (#1707).

## Findings

| id | stage | type / qualifier / area | CWE | finder grade | ruling | sweep | refuted by | dup of | regression of | severity | who | how | how many / dev cost | scale | source | Fix-when | fix commit | fix review | title | file |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1-F1 | Function | documentation / incorrect / docs |  | Note |  |  |  |  |  | Note | no one | misleading | none | 2 | judged | never |  |  | handleTestReset doc comment omits Glass background images from what it clears | internal/api/testhooks.go |
| A1-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 41dbe49ad | Fixed | Unreachable-record test only logs when the required Warn line is missing | internal/authe2e/glass_background_1684_test.go |
| A1-R1 | Robustness | documentation / incorrect / server |  | Low |  | kept |  |  |  | Low | end users | misleading | hardly anyone | 2 | judged | next (#1637) |  |  | Orphan sweep log says every image is kept and drops the removed count when one removal fails | internal/api/orphanprefs.go |
| A2-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 41dbe49ad | Fixed | Over-cap listing tests have only upper bounds and a log check that always passes | internal/persist/collection_cap_1684_test.go |
| A2-T2 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Sparse 1 GB test cannot tell a size check from a full read except by a wall-clock bound | internal/persist/collection_1684_test.go |
| A2-R1 | Robustness | timing / missing / server |  | Low | Medium | flagged |  |  |  | Medium | end users | data | hardly anyone | 2 | judged | next (#1637) |  |  | Glass image adoption onto Postgres is never retried after a transient failure | storage.go |
| A1-F2 | Function (property: every server-consumer contract) | timing / incorrect / server |  | Low |  | kept |  |  |  | Low | end users | doesn't work | hardly anyone | 2 | judged | next (#1637) |  |  | Glass image PUT body read shares the server's 15 s ReadTimeout/WriteTimeout; the 'fits the write timeout' sum leaves out the upload time | internal/glassbg/image.go |
| A2-F1 | Function (property: every rule stated twice) | interface / incorrect / server |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | -migrate-data does not skip the Glass collection's .lock file though the lock-file rule says it does | internal/persist/file.go |
| A1-F3 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Account-delete test's 'not resurrected' check asserts nothing about the deleted account's image | internal/authe2e/glass_background_test.go |
| A1-F4 | Function (property: every test, which failure fails it) | test / missing / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Restore without --force over existing Glass images only checks a non-zero exit, not that the Glass check refused it | internal/authe2e/glass_background_1684_test.go |
| A3-T1 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Default-ground-while-loading test only checks a background colour is non-empty | frontend/src/themes/glass/ownGround.test.ts |
| A4-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | misleading | a user fault slips past | 2 | judged | now | ce5f6f8f1 | Fixed | Test 'a disabled control is out of the focus order and still named' never disables a control | frontend/src/themes/glass/GlassControls.a11y.svelte.test.ts |
| A5-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | ce5f6f8f1 | Fixed | Hovered/flagged row test never mounts a flagged row and only greps selector text | frontend/src/themes/glass/streamScene.svelte.test.ts |
| A5-T2 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 8847579be | Fixed | Base-stylesheet test for .wend passes without a base rule | frontend/src/components/streamParts13a.svelte.test.ts |
| A5-T3 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 787003172 | Fixed (live run on the fix branch: both reject-badge checks pass; fails on the mutation) | Reject badge live check accepts nearly any token colour | frontend/scripts/live-glass-stream.mjs |
| A5-T4 | Function (test pass) | test / extraneous / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Fall test asserts that canvas is not inside svg/nowline, which cannot fail | frontend/src/themes/glass/fallScene.svelte.test.ts |
| X-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 8847579be | Fixed | Sticky Time/Rule cell tests pass on .cell alone | frontend/guards/glassStream.test.ts |
| X-T2 | Function (test pass) | test / missing / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 8847579be, 059dd5547 | Partly fixed, then Fixed (round 2, 059dd5547) | No-observer/timer guard only counts setInterval | frontend/guards/glassFall.test.ts |
| A4-F1 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | developers | none | none | 2 | judged | never |  |  | A11y test named for disabled controls leaving the focus order checks only that buttons have names | frontend/src/themes/glass/GlassControls.a11y.svelte.test.ts |
| A3-R1 | Robustness (property: every unbounded read from outside) | checking / incorrect / ui |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Stored-picture size cap is checked after the whole body is read | frontend/src/themes/glass/ownImage.ts |

## Docs findings

| id | group | kind | file | fix commit | fix review |
|---|---|---|---|---|---|
| DOCS-D1 | reader-facing | inaccurate | docs/configuration.md |  |  |
| DOCS-D2 | reader-facing | inaccurate | docs/api/openapi.yaml |  |  |
| DOCS-D3 | reader-facing | inaccurate | docs/api/openapi.yaml |  |  |
| DOCS-D4 | reader-facing | unclear-plain-language | docs/configuration.md |  |  |

Audited-through: e1f4774fba09476907710af646655ba777805334
