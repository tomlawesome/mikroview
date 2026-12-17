# Glass audit part 4 (#1736)

Range `17727e9a392cedc4b21f6faa3df6ab346b5495bb..8852cd2e116ef48120cb46a3193760c9adb135bf` (feat/492-glass: Glass Entities #1730, Fleet #1732, Log every rule #1731, Topography #1729, overlays #1733, dock click #1734, the #1727 screen rounds, docs #1703/#1707). Fourth audit of the Glass branch. 13,723 counted lines. 18 slices: P1 5 (A1, A2), P2 8 (A3, X), DOCS 3, MOVES 1, FIX 1 (security only); no deletions. Baseline: part 3's `Audited-through` 17727e9a3 (#1723). Read-only worktree `~/projects/.worktrees/mikroview/audit-glass-4`.

Bug bar: the standing rule (severity scale v2).

Scripts: `2026-12-15-glass-4-*`, adapted from `2026-12-14-glass-3-*`.

## Ledger

| Run | Chunks | Run id | Agents | Tokens | Result |
|---|---|---|---|---|---|
| DOCS | 3 docs slices | not recorded in the result file | not recorded | not recorded | 3 docs findings (D1, D2, D3), no gaps |
| MOVES | 1 move slice | not recorded in the result file | not recorded | not recorded | no findings, no gaps |
| P1 | A1, A2 | not recorded in the result file | 10 | not recorded | 12 findings (8 to sweep, 2 unchecked, 2 duplicates), no gaps |
| P2 | A3, X | not recorded in the result file | 16 | not recorded | 7 findings (4 to sweep, 3 unchecked), no duplicates, no gaps |
| RULINGS 1 | 12 sweep findings | not recorded in the result file | not recorded | not recorded | 12 swept, 1 flagged, 1 ruled, grades changed 1, refuted 0 |
| SEC P1 | A1, A2 at fix head d45e32fc1 | not recorded in the result file | not recorded | not recorded | no findings, no gaps, no warnings |
| SEC P2 | A3 and the fix range (FIX) at fix head d45e32fc1 | not recorded in the result file | not recorded | not recorded | no findings, no gaps, no warnings |

Agent counts for P1 and P2 are the stage agents in the result ledger. The result files do not record tokens.

## Gaps

None. Every stage read every slice to its last line, in P1, P2, DOCS, MOVES and both security parts.

## Fix batch

Branch `fix/492-glass-audit4` from 8852cd2e1: 02c1e7943 (A1-T1), adb00e663 (A1-T2), 2aaf82a19 (A1-T3, live script, unrun), e56b6a520 (A2-T1, live script, unrun), 02f7a084e (A2-T2), 808370673 (A1-T4), 3ac9f541e (A3-T1), c3970dfc4 (A3-T2), 3bb65a742 (X-T1), 0db578f0c (A1-F1, failing test first), d45e32fc1 (A1-F1, the fix), e240d9539 (A1-T4 follow-up: keep the dock.css read clear of the frame guard). Docs: 3aedafeb1 (D1, D2), b833c7609 (keeps the flakes heading on textSettings.test.ts). One product change: A1-F1.

## Fix review

Round 1, one reviewer on the full fix range 8852cd2e1..d45e32fc1: nothing Broken. Two Lows, both only if code changes later, recorded not fixed: the live-glass-ribbons.mjs reduced-motion Glow 0 check fails if the ring is someday not rendered at Glow 0; the live-glass-controls.mjs exact 'Glass' name check is meaningful (no defect). Notes: A1-F1 renders e.action raw, matching the status line. The full suite on d45e32fc1 then showed one real clash: the A1-T4 test named glass/dock.css, which guards/glassFrame.test.ts forbids; sent back to the test writer, fixed by e240d9539 (after the review range).

## Docs pass

Three slices (reader-facing: docs/api/openapi.yaml, docs/configuration.md; records: the part 3 record, docs/decisions/glass-seams.md, docs/decisions/themes.md; working: docs/flakes.md), read to the last line. Issue #1736. Three findings: D1 and D2 fixed in 3aedafeb1; D3 refuted (false: textSettings.test.ts:181 holds the test), b833c7609 keeps the heading.

## Ruling and sweep, round 1

Run on 12 findings (11 Lows and the Low that became Medium). Swept 12, flagged 1, ruled 1. Grades changed: 1 (A1-F1, Low to Medium). Refuted by ruling: 0. Refuted by test: 0. Kept for the fix batch (now): A1-F1, A1-T1, A1-T2, A1-T3, A1-T4, A2-T1, A2-T2, A3-T1, A3-T2, X-T1. Fix-when next, on #1606: A1-R1 as g4:A1-R1, A3-F1 as g4:A3-F1. The ruling graded A1-F1 for Glass users, though Glass is still `ready: false` at this head; counted as nobody, it would be a Note. Fixed either way.

## Security

Last, alone, once, on fix head d45e32fc1: SEC P1 (A1, A2; lens frontend, plus the two property passes) and SEC P2 (A3 and the fix range; lenses frontend and ci, plus the two property passes). Both parts, every slice read to the last line. No findings, no gaps, no warnings.

## Counts

Stages run: docs pass, move pass, Function (with test pass), Robustness, Safety, the property passes, ruling and sweep, fix batch and fix review, Security. 13,723 counted lines. High 0, Medium 1 (fixed, reviewed Fixed), Low 11 (9 fixed in the batch and reviewed Fixed; 2 next on #1606), Notes 5 (unchecked), duplicates 2, refuted 0. Grades the ruling changed 1; Lows the sweep flagged 1. Docs findings 3 (2 fixed, 1 refuted).

## Findings

| id | stage | type / qualifier / area | CWE | finder grade | ruling | sweep | refuted by | dup of | regression of | severity | who | how | how many / dev cost | scale | source | Fix-when | fix commit | fix review | title | file |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1-F1 | Function | algorithm / incorrect / ui |  | Low | Medium | flagged |  |  |  | Medium | end users | misleading | some | 2 | judged | now | 0db578f0c, d45e32fc1 | Fixed | Glass hover tip names every non-drop line 'accept' | frontend/src/themes/glass/GlassRig.svelte:426 |
| A1-F2 | Function | documentation / incorrect / docs |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | ThemeParts.overlay comment still describes the removed round button | frontend/src/themes/parts.ts |
| A1-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 02c1e7943 | Fixed | Tautological not.toBeNull on querySelectorAll; the no-tabindex loop is vacuous when nothing matches | frontend/src/components/Fall.lines.svelte.test.ts |
| A1-T2 | Function (test pass) | test / missing / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | adb00e663 | Fixed | fallRig test named for flag drawing never asserts a flag | frontend/src/themes/glass/fallRig.svelte.test.ts |
| A1-T3 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 2aaf82a19 (live script, unrun) | Fixed, with one Low recorded not fixed: Glow 0 check fails if the ring is someday not rendered at Glow 0 | Reduced-motion ring check never compares with the Glow 50 value | frontend/scripts/live-glass-ribbons.mjs |
| A1-T4 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 808370673, e240d9539 (after the review range) | Fixed in the review range; the dock.css clash found by the full suite fixed by e240d9539, after the review | Dock 0.28 s and reduced-motion stylesheet checks use regexes loose enough to match unrelated text | frontend/src/components/Deck.dockHide.svelte.test.ts |
| A1-T5 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Glow 0 and flag/NOW/head colour checks pass vacuously on transparent or empty values | frontend/scripts/live-glass-ribbons.mjs |
| A2-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | e56b6a520 (live script, unrun) | Fixed; exact 'Glass' name check meaningful, no defect | Atlas II and door 'no Glass place' checks look for a name that no longer exists, so they pass whatever the code does | frontend/scripts/live-glass-controls.mjs |
| A2-T2 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 02f7a084e | Fixed | Ruling 2 A test 6 does not check that an older cut never lands over a newer one | frontend/src/themes/glass/paneManager.test.ts |
| A2-F1 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Note |  |  |  | A2-T1 |  |  | developers | other | none | 2 | judged | never |  |  | Live check for no Glass place under Atlas II and at the door looks for a button that no longer exists | frontend/scripts/live-glass-controls.mjs |
| A1-F3 | Function (property: every test, which failure fails it) | test / extraneous / tests |  | Note |  |  |  | A1-T1 |  |  | developers | other | none | 2 | judged | never |  |  | Always-true assertion in Fall.lines test | frontend/src/components/Fall.lines.svelte.test.ts |
| A1-R1 | Robustness (property: every multi-step write across a restart) | relationship / incorrect / ui |  | Low |  | kept |  |  |  | Low | end users | doesn't work | hardly anyone | 2 | judged | next (#1606 as g4:A1-R1) |  |  | Dock D-key switch: browser copy and account record written separately; a refused or lost save is silently overwritten by the older record on next load | frontend/src/themes/glass/adapter.ts |
| A3-F1 | Function | assignment / incorrect / ui |  | Low |  | kept |  |  |  | Low | end users | doesn't work | some | 2 | judged | next (#1606 as g4:A3-F1) |  |  | Glass pane buttons use invalid font shorthand ending in 'inherit', so the declarations are dropped | frontend/src/themes/glass/GlassDockPane.svelte |
| A3-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 3ac9f541e | Fixed | Docket by-type test 'narrows the table on a click' only checks aria-pressed | frontend/src/themes/glass/docketTally1727.svelte.test.ts |
| A3-T2 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | c3970dfc4 | Fixed | Log every rule drop-area test loops over empty and filled but asserts the same CSS both times | frontend/src/themes/glass/logEveryRule1731.svelte.test.ts |
| X-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 3bb65a742 | Fixed | Settings grid test never checks the left column is narrower | frontend/guards/glassDocketMetricsSettings1727.test.ts |
| X-T2 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | slab-tint check accepts any opacity, so it cannot fail on a flat wash | frontend/guards/glassTopography1729.test.ts |
| X-T3 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Head ring 'follows Glow' test accepts --g in any ring rule | frontend/guards/glassFall.test.ts |
| A3-F2 | Function (property: every test, which failure fails it) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Atlas 'no canvas' assertions never start the pane manager, so they cannot fail | frontend/src/themes/glass/scenes/topographyScene.svelte.test.ts |

## Docs findings

| id | group | kind | file | fix commit | fix review |
|---|---|---|---|---|---|
| D1 | reader-facing | unclear-plain-language | docs/api/openapi.yaml, docs/configuration.md | 3aedafeb1 | Fixed |
| D2 | records | inaccurate | docs/decisions/glass-seams.md | 3aedafeb1 | Fixed |
| D3 | working | stale | docs/flakes.md | none (refuted: textSettings.test.ts:181 holds the test); b833c7609 keeps the heading | none needed |

Audited-through: 8852cd2e116ef48120cb46a3193760c9adb135bf
