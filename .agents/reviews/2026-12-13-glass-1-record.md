# Glass audit part 1 (#1702)

Range `03a334314981346548c6e24624c50a914a66620c..739dcf882b051a954f3ba30baf166ed475bccf1f` (feat/492-glass, from where it left batch-a to the end of the dock step #1683). First of two audits of the Glass branch, which carries about 28,000 counted lines. 12,809 counted lines; docs/design mock-ups not counted. 18 slices: P1 10 (A1, A2, D, A3, A4), P2 6 (A5, X), DOCS 1, FIX 1 (security only), MOVES none; no moves or deletions. Baseline: the branch point 03a33431, inside the batch-a range #1695 audits. Read-only worktree `~/projects/.worktrees/mikroview/audit-glass-1`.

Bug bar: the standing rule (severity scale v2), stamped 2026-12-13; no release exceptions.

Scripts: `2026-12-13-glass-1-*`, adapted from `2026-12-12-v0.8.x-batch-a-*` (names, shas, paths, chunk patterns and part cut only; scope.py also counts frontend/guards/fixtures/ as test). The audit-wf diff was name-only and checked before use.

Cost estimate given to the owner: about 10M to 13M sub-agent tokens.

## Ledger

| Run | Chunks | Run id | Agents | Tokens | Result |
|---|---|---|---|---|---|
| P1 | A1, A2, D, A3, A4 | wf_f905a45d-c46 | 29 | 2,668,373 | 5 findings (3 Low to sweep, 2 hardening unchecked), no High or Medium, no duplicates, no warnings, no gaps |
| DOCS | 1 docs slice | wf_ef9c4eac-6d4 | 2 | 103,070 | 3 findings (docs), no gaps |
| P2 | A5, X | wf_6f95381d-89b | 23 | 2,771,660 | 2 findings (1 Low to sweep, 1 hardening unchecked), no High or Medium, no duplicates, no warnings; 1 gap (A5 Safety, slice 11 lines 2001-2939 and 3091-3994 unread) |
| P2 gaps | A5 Safety, slice 11 lines 2001-2939 and 3091-3994 | wf_d2e7de2d-133 | 2 | 117,264 | ranges read through line 3994, nothing unreached; no findings (the run marks last_line_read missing because it read ranges, not the whole slice) |
| RULINGS 1 | 4 sweep findings | wf_0e629523-2e0 | 1 | 44,202 | 4 swept, none flagged, no grade changed; all four kept Low, fix now |
| SEC P1 | A1, A2, D, A3, A4 at fix head 1d2bc302a | wf_239c5fe6-d26 | 11 | 833,157 | no findings, no gaps, no warnings |
| SEC P2 | A5, X and the fix range (FIX) at fix head 1d2bc302a | wf_7ed52100-c71 | 7 | 727,438 | no findings, no gaps, no warnings |

Fix, review and ruling agents: about 0.33M tokens.

## Gaps

P2's A5 Safety slice 11 (lines 2001-2939 and 3091-3994) was re-read in P2G: no findings. Slice 16-X-test-s1 lines 145 and 152 are single-line generated fixture JSON (grounds.json, lens.json, written by make-fixtures.mjs): tool-written, not read, checked by the fixture comparison tests.

## Fix batch

Branch `audit/glass-1-fixes`: A3-T1 fixed in ace85ec87 on feat/492-glass (89bc10843 on the fix branch); X-T2 fixed in 69691b1df (1d2bc302a on the fix branch). A3-T2 and A4-T1 needed no fix: refuted by test. The fixer's mutation for A4-T1: the unchanged test fails when the fallback is broken, because vitest clears mock history before each test. A3-T2: scene identity is not promised; #1663 point 3 unmounts scenes during a load, and the ruling recorded the finding refuted.

## Fix review, round 1

One reviewer per fix with the original finding. A3-T1: Fixed. X-T2: Fixed. Nothing Broken.

## Docs pass

Run wf_ef9c4eac-6d4. One slice (records: docs/decisions/themes.md), read to its last line; no gaps. Three findings (DOCS-D1 to DOCS-D3), filed on #1703.

## Ruling and sweep, round 1

Run wf_0e629523-2e0 on 4 Lows. Ruled 0, swept 4, flagged 0. Grades changed: 0. Refuted by ruling: 0. Refuted by test: 2 (A3-T2, A4-T1; found when the fixer mutated the code). Kept for the fix batch: A3-T1 (Low, now) and X-T2 (Low, now).

Product Note from the A3-T2 ruling: choosing a chunked theme in Settings rebuilds the Settings scene. Filed as #1704; it must be fixed before Glass is marked ready.

## Security

Last, alone, once, on fix head 1d2bc302a after the clean fix-review round: SEC P1 (wf_239c5fe6-d26) and SEC P2 with the fix range (wf_7ed52100-c71). No findings, no gaps.

## Counts

Stages run: docs pass, Function (with test pass), Robustness, Safety, the property passes, ruling and sweep, fix review, Security. 12,809 counted lines. High 0, Medium 0, Low 4 (2 fixed, 2 refuted by test), Notes 3 (hardening, unchecked), duplicates 0, refuted 2 (both by test). Docs findings 3 (filed on #1703). All fixes reviewed Fixed.

## Findings

| id | stage | type / qualifier / area | CWE | finder grade | ruling | sweep | refuted by | dup of | regression of | severity | who | how | how many / dev cost | scale | source | Fix-when | fix commit | fix review | title | file |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A2-T1 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | No-load tests for atlas and water assert on a mock those themes cannot reach | frontend/src/themes/loader.svelte.test.ts |
| A3-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | ace85ec87 (89bc10843) | Fixed | Pane manager 'scanned once a frame' test passes with no per-frame throttle | frontend/src/themes/glass/paneEdges.test.ts |
| A3-T2 | Function (test pass) | test / incorrect / tests |  | Low | refuted | kept | test |  |  | Low | developers | other | a user fault slips past | 2 | judged | now |  |  | Deck theme 'scene state survives' test checks a global store the deck never owns | frontend/src/components/Deck.theme.svelte.test.ts |
| A4-T1 | Function (test pass) | test / incorrect / tests |  | Low |  | kept | test |  |  | Low | developers | other | a user fault slips past | 2 | judged | now |  |  | Second no-worker fallback test passes on the first test's putImageData call | frontend/src/themes/glass/GlassGround.test.ts |
| A3-F1 | Function (property: every rule stated twice) | interface / incorrect / ui |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | Glass dock lens map is 64px high with 32px radius but the desktop dock (roll-rail) is 66px high with 33px radius | frontend/src/themes/glass/floating.css |
| X-T1 | Function (test pass) | test / incorrect / tests |  | Note |  |  |  |  |  | Note | no one | none | none | 2 | judged | never |  |  | First-use cache rule test matches any 'ground-' text in sw.js | frontend/guards/glassGroundsBuild.test.ts |
| X-T2 | Function (test pass) | test / incorrect / tests |  | Low |  | kept |  |  |  | Low | developers | other | a user fault slips past | 2 | judged | now | 69691b1df (1d2bc302a) | Fixed | Near-solid fallback tint test never checks the alpha it claims to bound | frontend/guards/glassFloating.test.ts |

## Docs findings

| id | group | kind | file | fix commit | fix review |
|---|---|---|---|---|---|
| DOCS-D1 | records | superseded-not-marked | docs/decisions/themes.md |  |  |
| DOCS-D2 | records | stale | docs/decisions/themes.md |  |  |
| DOCS-D3 | records | stale | docs/decisions/themes.md |  |  |

Audited-through: 739dcf882b051a954f3ba30baf166ed475bccf1f
