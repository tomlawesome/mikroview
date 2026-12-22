# #1762: Glass inventory for the move to @glass/mikroview

ai/glass ADR-0008 step M1. Read at feat/1761-switch f1f3257be (the Glass batch with #1761). The lift (G3) and the
hook design (M2) read this file. Nothing here was built or run.

(noted 2026-12-22) This file is a snapshot of the tree before the lift, kept as written. Today glass_backup.go, docs/glass-theme.md, docs/decisions/glass-seams.md and .agents/specs/1692-glass-leg.md no longer exist, and the entries that map those files, or say what moved or was renamed, describe a tree that is gone. The audit records `.agents/reviews/2026-12-13-glass-1-record.md` to `2026-12-15-glass-4-record.md` are in the tree, so finding 8 below ("stay on the feature branch") no longer holds.

## Method and classes

Every tracked file matching `glass`, `--gx-` or `data-glass` (case-insensitive) in the whole tree, plus the files
that use Glass's dock without naming it (BottomBar, Deck). A line range lists the matching lines, widened to the
whole block where a Glass branch spans lines. Entry form: `file[:ranges] — CLASS — phrase`, grouped by directory.

- MOVES: draws or is Glass (colours, blur, shapes, SVG, CSS values, tokens, components, kits, dock, tests, guards, live scripts, docs, audit records).
- HOOK: a shared file's Glass branch that becomes a generic option or slot; the phrase names the behaviour. A branch that draws inside a shared file is a HOOK ("slot: ..."); the drawing moves with it at M3.
- STAYS: generic glue per ADR-0008 section 2, or a comment or false positive that only needs rewording.
- RENAME: own-picture server to acctimage (section 3). Also used for the `--glass` token, see finding 2.
- SPLIT: a test or live script that covers both the app and Glass; the ranges are the Glass lines, the rest stays.

Whole-file entries have no range. Line totals count a range's lines (a whole file counts all of it); a file with
ranges in two classes appears in both rows, so the "all" row counts each file once.

## Findings that differ from the ADR's picture

1. Only 19 `live-glass-*.mjs` exist, not 22 (the ADR's 22 counts `glass-layers.mjs` and the two lock-check files). `frontend/guards` holds 31 `glass*` files (tests and helpers) plus 3 fixtures.
2. `--glass` is also Atlas II's own pane colour (app.css:20, City, Entities, Fleet, Topography) and appears in 107 old design mock-ups. The no-Glass guard bans the name, so the token needs a rename (a RENAME entry, not in ADR section 3); the mock-ups are history and the guard must exclude `docs/design/`.
3. `break-glass` (SECURITY.md, docs/configuration.md, supply-chain/coverage-floors.yml) matches the guard's pattern; the guard needs an exception.
4. This tree holds no Glass pixel references and no Glass design round: its highest round is 61, and the round-76 mock-up that ThemeSettings.svelte cites is not in it. The 126 `docs/design` hits are Atlas II mock-ups saying "glass" (STAYS).
5. 18 shared components name Glass in code or comments; only 10 have a branch that needs a hook (the rest are comments or the wizard's old "glass" beat). The dock needs BottomBar and Deck too, though they do not say "Glass".
6. No licence-list entry for the package exists in supply-chain/ yet (only the lock entries).
7. Already generic, so STAYS without an entry: `themeLoader.parts?.dock`, `.scenes`, `.lineDetail` reads in Deck, BottomBar, SceneBar, Fall, LiveTable; ThemeHost, loader.
8. The audit records under `.agents/reviews/` record Glass batches; they are listed as MOVES but M5 leaves them in the feature branch's history, so they may only need to be absent from the landing branch.

## Inventory

### (repository root)
- .gitlab-ci.yml:1948-2023 — STAYS — gate:scenarios:glass jobs (three engines, Terrazzo): the live leg stays; names and shade vars become pack-generic
- .gitlab-ci.yml:2213-2222 — STAYS — needs list for those jobs
- .gitlab-ci.yml:848-855 — STAYS — lock check and no-pack type check steps
- CHANGELOG.md:21-30 — MOVES — Glass entry; app keeps a theme-pack line
- Makefile:113,123 — STAYS — theme-leg and shade variables; pack-generic
- Makefile:24 — STAYS — comment on no-pack type check
- README.md:98 — STAYS — link to docs/glass-theme.md; becomes the one docs note
- SECURITY.md:662,670 — STAYS — false positive: break-glass admin
- backup_cli.go:112-114,584-594,627-629,875-893,942-964,1140-1143 — RENAME — backup and restore of the own-picture bundle
- glass_backup.go — RENAME — bundle read, validate and write for backup
- glass_dir_1684_test.go — RENAME — test of that directory
- main.go:64,1150-1162,1658-1662,2091 — RENAME — own-picture store wiring (glassbg, glassStore, GlassBackgrounds)
- storage.go:224,587-641 — RENAME — collection name, directory, Postgres adoption for the own picture

### .agents/reviews/
- 2026-12-13-glass-1-record.md — MOVES — audit record of Glass batch 1 (stays on the feature branch as the record)
- 2026-12-13-glass-2-record.md — MOVES — audit record of Glass batch 2 (same)
- 2026-12-14-glass-3-record.md — MOVES — audit record of Glass batch 3 (same)
- 2026-12-15-glass-4-record.md — MOVES — audit record of Glass batch 4 (same)

### .agents/specs/
- 1692-glass-leg.md — MOVES — spec of the Glass live leg

### .claude/skills/live-check/
- SKILL.md:99-113 — MOVES — "The Glass leg" section; generic rule "run the pack's live/ scripts" replaces it

### docs/
- configuration.md:2104-2134 — RENAME — "Your own Glass background image" section
- configuration.md:4583,4998 — STAYS — false positive: break-glass admin
- configuration.md:5908-5910 — RENAME — three route rows
- flakes.md:10-16,350-352 — MOVES — two Glass flake records
- glass-theme.md — MOVES — user-facing Glass theme doc
- quality-strategy.md:87-89 — STAYS — Glass leg paragraph; reword to "theme leg"

### docs/api/
- openapi.yaml:3340-3430 — RENAME — /api/me/glass/background paths (operation ids, summaries)

### docs/decisions/
- glass-seams.md — MOVES — Glass seams decision record
- postgres-backend.md:74-80 — RENAME — store_blob names for the images
- themes.md:229,235-237,243-244,251 — STAYS — Decision 7 mentions Glass as the example; reword
- themes.md:279-358 — MOVES — Decision 8 intro, 8.1 groundwork, 8.2 settings
- themes.md:360-408 — RENAME — 8.3 own image: rewrite as the generic account background
- themes.md:409-644 — MOVES — 8.4 to 8.6, fall vs round 76, order of work, Glass's screens, decided here

### docs/design/concepts/round-1/
- README.md:37 — STAYS — mock-up prose or comment saying "glass"
- direction-c-luminous.html:11,18-19,58,61,100,115,192,217,250,277,282,328,337,344,352,362,371,381,419 — STAYS — Atlas II mock-up using its --glass pane token
- direction-d-atlas.html:22-23,82,107,129,193,218 — STAYS — Atlas II mock-up using its --glass pane token
- index.html:42 — STAYS — mock-up prose or comment saying "glass"

### docs/design/concepts/round-10/
- flags-watchers.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-11/
- the-deck.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-12/
- the-deck.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-13/
- aggregate-styles.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token
- the-deck.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-14/
- aggregate-style-c.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token
- aggregates-under.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-15/
- README.md:19 — STAYS — mock-up prose or comment saying "glass"
- account-menu.html:22,61,144,399 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-16/
- account-menu.html:22,61,144,399 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-17/
- account-menu.html:22,61,144,399 — STAYS — Atlas II mock-up using its --glass pane token
- the-docket.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-18/
- the-docket-opened.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-19/
- the-docket-opened.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token
- topography-dials.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-2/
- direction-f-atlas2.html:29,117,130,171,573 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-20/
- the-whole.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-21/
- the-whole.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-22/
- README.md:19 — STAYS — mock-up prose or comment saying "glass"
- the-whole.html:22,61,144,1889,1903 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-23/
- the-whole.html:22,61,144,1911,1925 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-24/
- the-whole.html:22,61,145,1969,1983 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-25/
- the-whole.html:22,61,145,1985,1999 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-26/
- README.md:26,46 — STAYS — mock-up prose or comment saying "glass"
- the-whole.html:22,61,145,2036,2050,2220 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-27/
- README.md:9,21,24 — STAYS — mock-up prose or comment saying "glass"
- the-whole.html:22,61,145,512,569,599,605,623,2058,2072,2242-2243 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-28/
- the-whole.html:22,61,145,569,599,605,623,2056,2070,2233-2234 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-29/
- the-whole.html:22,61,145,569,599,605,633,2066,2080,2245-2246 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-30/
- README.md:47,163 — STAYS — mock-up prose or comment saying "glass"
- the-whole.html:22,50,131,507,687,720,1509,2177,2191,2364-2365 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-31/
- watchlist-managed.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-32/
- settings-doors.html:22,50,131,507,803,817,887-888 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-33/
- suggestions-matches.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-34/
- verdicts-exclusions.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-35/
- verdicts-in-row.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-36/
- the-whole.html:22,50,139,520,700,733,1579,2262,2276,2482-2483 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-37/
- the-whole.html:22,50,139,510,703,736,1582,2309,2323,2543-2544 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-38/
- the-whole.html:22,50,139,510,703,736,1582,2305,2319,2539-2540 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-39/
- the-whole.html:22,50,139,510,703,736,1582,2318,2332,2559-2560 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-40/
- BRIEF.md:73 — STAYS — Atlas II mock-up using its --glass pane token
- isometric.html:22,161,186,337,970 — STAYS — Atlas II mock-up using its --glass pane token
- one-layout.html:28 — STAYS — Atlas II mock-up using its --glass pane token
- relief.html:27 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-41/
- warm-restart.html:22,50,139,513,706,739,2206,2943,2957,3184-3185 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-42/
- disk.html:22,50,139,510,703,736,1582,2419,2433,2673-2674 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-43/
- restart.html:22,50,139,510,703,736,1582,2420,2434,2678-2679 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-44/
- backups.html:22,50,139,510,703,736,1582,2463,2477,2751-2752 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-45/
- build.py:144,165 — STAYS — Atlas II mock-up using its --glass pane token
- wizard.html:22,50,139,510,703,736,1582,2535,2549,2807,2828,2856-2857 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-46/
- marks.html:26,155,180,326 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-47/
- campaigns.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-49/
- index.html:25,237,248,394 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-5/
- README.md:23,109 — STAYS — mock-up prose or comment saying "glass"
- direction-p-maphome.html:23,62,138 — STAYS — Atlas II mock-up using its --glass pane token
- direction-q-fallhome.html:24,63,139 — STAYS — Atlas II mock-up using its --glass pane token
- the-deck.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-50/
- index.html:22,234,245 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-51/
- index.html:23,99,244,255 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-52/
- index.html:26,102,247,258 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-53/
- index.html:39,251,262,422 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-54/
- index.html:39,253,264,424 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-55/
- index.html:39,253,264,467 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-56/
- index.html:39,253,264,461 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-58/
- bands.html:20,48,129,505 — STAYS — Atlas II mock-up using its --glass pane token
- one-hue.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token
- three-bands.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-59/
- combined.html:22,50,131,507 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-6/
- controls-concepts.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token
- the-deck.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-7/
- README.md:9 — STAYS — mock-up prose or comment saying "glass"
- stream-filters.html:22,61,144,329 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-8/
- stream-filters-bar.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/concepts/round-9/
- integration.html:22,61,144 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/entities/round-1/
- direction-w-entities.html:32,66,146,152 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/entities/round-2/
- direction-x-fieldguide.html:35,69,180,186 — STAYS — Atlas II mock-up using its --glass pane token
- direction-y-survey.html:38,73,150,161,192,217,223 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/entities/round-3/
- direction-aa-survey-upright.html:36,71,142,153,159,189,219,239,245 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/entities/round-4/
- direction-ad-survey-instep.html:41,76,140,194,199 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/metrics/round-1/
- direction-t-metrics.html:23,59,134,142 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/metrics/round-2/
- direction-u-metrics.html:27,64,171,177 — STAYS — Atlas II mock-up using its --glass pane token
- direction-v-metrics.html:28,62,149,155 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/navigation/
- DESIGN.md:46 — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/navigation/round-1/
- README.md:52 — STAYS — mock-up prose or comment saying "glass"
- direction-p-masthead.html:13,17,22-23,55,80,103,128,160,180,202,208,297,551 — STAYS — Atlas II mock-up using its --glass pane token
- direction-q-rail.html:21-22,54,99,119,149,158,175 — STAYS — Atlas II mock-up using its --glass pane token
- direction-r-places.html:22-23,54,76,92,113,144,150,165 — STAYS — Atlas II mock-up using its --glass pane token
- index.html:33-34 — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/navigation/round-2/
- README.md:26 — STAYS — mock-up prose or comment saying "glass"
- direction-q2-rail.html:26-27,65,108,163,351,360,371 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/navigation/round-3/
- README.md:19 — STAYS — mock-up prose or comment saying "glass"
- direction-q3-rail.html:22-23,61,105,165,172-173,396,405 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/navigation/round-4/
- direction-q4-rail.html:24-25,63,108,168,176-177,401,410 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/navigation/round-5/
- direction-q5-rail.html:21-22,60,105,165,173-174,398,407 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/settings/round-1/
- direction-z-readingroom.html:42,76,155,161 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/settings/round-2/
- direction-ab-charter.html:35,69,134,139 — STAYS — Atlas II mock-up using its --glass pane token
- direction-ac-engineroom.html:40,73,160,165 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/settings/round-3/
- direction-ae-engineroom-developed.html:41,74,192,197 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/settings/round-4/
- conditions-editor.html:18,29,46,72,112,118 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/sign-in-motion/round-1/
- motion.css:12 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/sign-in-motion/round-2/way-in/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/sign-in-motion/round-7/
- README.md:83,141 — STAYS — mock-up prose or comment saying "glass"
- way-in.js:458,464,524-527,531,545,552,557,564-565 — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/wizard/
- DESIGN.md:121-122 — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/wizard/review-1386/
- README.md:26 — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/wizard/review-1386/pairs/
- out-3700.png: — STAYS — mock-up prose or comment saying "glass"

### docs/design/screens/wizard/round-1/
- direction-s-wizard.html:25-26,65,163,171 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-10/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-11/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-12/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-13/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-14/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-15/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-16/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-17/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-2/
- direction-s2-wizard.html:22-23,137,145 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-4/
- direction-t-wizard.html:22 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-7/
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-8/
- README.md:60 — STAYS — mock-up prose or comment saying "glass"
- ac-alive.html:34,65,69 — STAYS — Atlas II mock-up using its --glass pane token
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### docs/design/screens/wizard/round-9/
- af-alive.html:42 — STAYS — Atlas II mock-up using its --glass pane token
- shell.css:9,111 — STAYS — Atlas II mock-up using its --glass pane token

### frontend/
- glassPlugin.ts — STAYS — guarded import of the pack's ./vite; renamed themePacks.ts
- package-lock.json:34,1725-1727 — STAYS — lock entries for the optional dependency
- package.json:12-13,45 — STAYS — no-pack check scripts and the optional dependency
- tsconfig.app.noglass.json — STAYS — no-pack type check config; exclude list shrinks
- tsconfig.node.json:22 — STAYS — includes glassPlugin.ts; renamed
- tsconfig.node.noglass.json — STAYS — no-pack node type check config; exclude list shrinks
- vite.config.ts:4-7,24,94-100,126 — STAYS — glassVite use; generic pack plug-in names
- vitest.config.ts:12,51-61 — STAYS — pack plug-in and no-pack exclusion
- vitest.config.ts:26-47 — MOVES — GLASS_ONLY list of tests that move

### frontend/guards/
- glassBoot.test.ts:3-10,14,27,31,58-59,65-67,71-75,78-81,86-87,91-94,99,102-103,107,113,116-118,126-127 — SPLIT — app half (boot.js, boot.css, no pack) stays; Glass first-paint half moves
- glassBuildBudget.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassCasing1738.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassCss1727.ts — MOVES — Glass guard helper
- glassDesktopDock.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassDist.ts — MOVES — Glass guard helper
- glassDocket.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassDocketMetricsSettings1727.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassFall.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassFallLines.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassFloating.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassFrame.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassGroundsBuild.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassInks.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassInks.ts — MOVES — Glass guard helper
- glassMetrics.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassMetricsSide.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassMutedDimUnderText.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassOnePane.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassOwnImage.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassPage.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassPalette.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassPalette.ts — MOVES — Glass guard helper
- glassPaneInset.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassPlugin.test.ts — STAYS — plug-in missing-vs-broken test; renamed
- glassRound3_1727.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassSeam.test.ts:3-7,10-11,17,21,80,85-91,99,104-105,109,116-118,122-127,137,144,153-159,167,174,179-181,188-189,192,195,202-203,207-213 — SPLIT — app half (the seam the app exposes) stays; Glass half moves
- glassStream.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassStreamTable1727.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassTextRound2_1727.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- glassTopography1729.test.ts — MOVES — Glass guard reading Glass stylesheets, tokens or pictures
- themeClasses.test.ts:63-64,76-77,80-81,84-85 — SPLIT — engine-mark cases (63-85) move; data-theme scope cases stay
- themeClasses.ts:79-84,109 — MOVES — engine-mark [data-glass] scope exception in the class guard

### frontend/guards/fixtures/glass/
- blend.json — MOVES — Glass guard fixture data
- make-fixtures.mjs — MOVES — Glass guard fixture data
- tokens.json — MOVES — Glass guard fixture data

### frontend/public/
- boot.css:9-11 — HOOK — first-frame ground for any theme via --boot-ground
- boot.js:7-10,16 — HOOK — calls window.themeBoot?.[id]?.() instead of glassBoot

### frontend/scripts/
- check-glass-lock.mjs — STAYS — lock must hold no resolved entry for the pack; renamed
- check-glass-lock.test.mjs — STAYS — its test; renamed
- glass-layers.mjs — MOVES — the frame check shared by the Glass live scripts
- live-action-classification.mjs:68-73 — SPLIT — Glass lower-case action word under the Glass leg
- live-before-router-lookup.mjs:51-53 — SPLIT — Glass cell buttons out of the line until hover
- live-browser.mjs:611,614,617,1355-1357,1365-1369,1374-1376,1382-1383,1471-1473,1509-1510 — SPLIT — Glass dock auto-hide wait and leg helpers
- live-buffer-depth.mjs:44,54 — SPLIT — Glass heading-row reach indicator
- live-city-switch.mjs:35 — SPLIT — Glass opens at services
- live-connection-states.mjs:68,179-183 — SPLIT — Glass top dock status, extra Glass place in the rail
- live-engine-room.mjs:74 — SPLIT — Glass pane columns in Settings
- live-fall-composition.mjs:44-49,168,185 — SPLIT — Glass fall rig rows
- live-fall-watch-broken.mjs:145-146,149-155,159,162,165,169,173,184-186 — SPLIT — Glass row classes and sentence case
- live-filter-parity.mjs:179 — SPLIT — Glass row drawing
- live-glass-controls.mjs — MOVES — Glass live script: controls
- live-glass-dock-clear-1755.mjs — MOVES — Glass live script: dock clear 1755
- live-glass-dock.mjs — MOVES — Glass live script: dock
- live-glass-docket.mjs — MOVES — Glass live script: docket
- live-glass-fall-1752.mjs — MOVES — Glass live script: fall 1752
- live-glass-fall-lines.mjs — MOVES — Glass live script: fall lines
- live-glass-fall.mjs — MOVES — Glass live script: fall
- live-glass-floating.mjs — MOVES — Glass live script: floating
- live-glass-linedetail.mjs — MOVES — Glass live script: linedetail
- live-glass-metrics.mjs — MOVES — Glass live script: metrics
- live-glass-ready.mjs — MOVES — Glass live script: ready
- live-glass-ribbons.mjs — MOVES — Glass live script: ribbons
- live-glass-stream-parts.mjs — MOVES — Glass live script: stream parts
- live-glass-stream.mjs — MOVES — Glass live script: stream
- live-glass-structure.mjs — MOVES — Glass live script: structure
- live-glass-surfaces.mjs — MOVES — Glass live script: surfaces
- live-glass-themechoice.mjs — MOVES — Glass live script: themechoice
- live-glass-topo-case.mjs — MOVES — Glass live script: topo case
- live-glass-topo-zones.mjs — MOVES — Glass live script: topo zones
- live-journey.mjs:141,146-147 — SPLIT — Glass rig time marks, dock hides itself
- live-log-every-rule.mjs:60,168 — SPLIT — Glass two panes, .act button
- live-metrics-views.mjs:55-63,66,70,212,243-244,325-327,334 — SPLIT — Glass seismograph layer claims
- live-nat-popup.mjs:52,143-144 — SPLIT — Glass side panel and hover buttons
- live-nav-bottom-bar.mjs:48-49 — SPLIT — Glass place in the bottom bar groups
- live-roll-rail-fit.mjs:56,71,111,114,164,192,196 — SPLIT — Glass fixed top-right dock fit
- live-roll-rail.mjs:55-59 — SPLIT — Glass ninth place
- live-scene-bar-badge.mjs:35,126,129-131 — SPLIT — Glass top dock badge
- live-stream-empty.mjs:4-7,14-15,18,61-63,67-69,76-77,107,126,147,169,207-216 — SPLIT — Glass applied through the API, its empty Stream
- live-stream-rowskip.mjs:17-19,36-37,43,73-75 — SPLIT — Glass row-skip caps
- live-stream-table.mjs:99 — SPLIT — Glass sheet vs modal
- live-theme-select.mjs:27-29 — SPLIT — notes on the Glass leg
- live-topography-furniture.mjs:116 — SPLIT — Glass default altitude
- live-topography-layout.mjs:287 — SPLIT — Glass lens dial size
- live-topography-tunnels.mjs:16 — STAYS — false positive: "land on glass" in a comment
- live-warm-restart.mjs:79,82,86 — SPLIT — Glass seismograph cold-start text
- live-watchlist-broken-ring.mjs:118,278-279,286,346,371 — SPLIT — Glass dock watch button and label hiding
- live-waterfall.mjs:30-37,40-41,247,266-267,279-285,358,379,388,432,512 — SPLIT — Glass rig claims

### frontend/src/
- App.svelte:32,251-252 — HOOK — pack's search-parameter hook (?text=, applyGlassSearch) becomes a generic theme.onSearch
- app.css:20 — RENAME — --glass: Atlas II's pane colour token, named for Glass; must lose the name (guard bans --glass)
- app.css:428-599 — MOVES — two ink-set token blocks [data-theme="glass"] and [data-glass-side="light"], their comment (incl. --glass-2, --gx-* calcs)
- vite-env.d.ts:9-25 — STAYS — typing of virtual:glass; becomes virtual:theme-packs

### frontend/src/components/
- ActionBadge.svelte:22-24 — HOOK — action word case follows the theme's chipCase, not themeState.chosen === 'glass'
- AlarmCluster.svelte:27 — STAYS — comment names the Glass dock; reword (no code)
- AuthSetup.svelte:15 — STAYS — false positive: the retired wizard "glass" beat; reword
- AuthSetup.svelte.test.ts:72 — STAYS — false positive: wizard comment
- BottomBar.svelte:44,180-197,219,234-257 — HOOK — dock controller slot: attach/fit, dock place button, flag badge, blob (uses lib/dock.svelte)
- City.svelte:5565,5637 — RENAME — background: var(--glass) (Atlas II pane token)
- Deck.dock.svelte.test.ts:4 — STAYS — comment names Glass; reword
- Deck.dockHide.svelte.test.ts:3,9-13,19,22,60,90-91,94,105,150,156,169,197-199,202-206,212-217,223,226,229,242,247,369,466-470,474,619,625,772,781,800,817,827,838-840 — SPLIT — dock hide and place behaviour (hook test) vs the Glass place and its pane
- Deck.svelte:33,66-75,324-332,376-423,489-492 — HOOK — dock controller slot: blob dock above 700 px, top-dock rail, dock place, lozenge, status cluster, one-scene option
- Deck.themeChoice.svelte.test.ts:4,7-8,36-37,101-106,109,113,118,133,143-144,161,166 — SPLIT — loading-window behaviour (generic) vs choosing Glass's chunk
- DockKeySwitch.svelte — MOVES — the dock's D-key switch (imports the pack's adapter)
- EngineRoom.svelte:107-134 — HOOK — pane-column layout option: Theme and Ingest stacked left, pack panel as its own pane (relocate)
- EngineRoom.svelte:1268-1269 — HOOK — deck section styled as a pane when paneColumns is on
- EngineRoom.svelte:1385-1390 — HOOK — pane-column wrapper that holds the relocated Ingest section
- EngineRoom.theme.svelte.test.ts:3,157-159,162-163,166 — SPLIT — Theme group (generic) vs Glass controls group
- Entities.svelte:1021 — HOOK — segmented class on the which-names switch
- Entities.svelte:1046-1047 — HOOK — table wrapped as one pane
- Entities.svelte:1324 — RENAME — background: var(--glass)
- Entities.svelte:1605 — STAYS — comment: new-talker mark; reword
- Entities.svelte:480-482 — HOOK — pane-card layout option replaces const glass
- Entities.svelte:776-778 — HOOK — slot: rate strip of light on a router card
- Entities.svelte:835,842,846 — HOOK — card stage / grid / card pane class instead of opanel
- Entities.svelte:900,949,976,1002 — HOOK — pane class on unregistered, unattributed, berth cards
- Fall.lines.svelte.test.ts:5,8,49,126,311 — SPLIT — line detail hook vs Glass parts import
- Fall.svelte:394 — STAYS — comment on sentence-case detail span; reword
- Fleet.svelte:122,137,140 — HOOK — card stage, three-across grid, pane class
- Fleet.svelte:152,194 — HOOK — slot: events-per-second strip and figure on a live card
- Fleet.svelte:209 — STAYS — comment "cards on the glass"; reword
- Fleet.svelte:291 — RENAME — background: var(--glass)
- Fleet.svelte:73-75 — HOOK — pane-card layout option replaces const glass
- LineDetail.svelte:730 — STAYS — comment (aside is a pane under Glass); reword
- LiveTable.rowskip1722.svelte.test.ts:11-12,76-82,112-115 — SPLIT — Atlas II row heights vs Glass stylesheet heights
- LiveTable.svelte:718 — STAYS — comment (pane under Glass); reword
- LogEveryRule.svelte:168-169 — HOOK — two-pane page layout option replaces const glass
- LogEveryRule.svelte:362,398 — HOOK — left pane wrapper and pick-field class
- LogEveryRule.svelte:483-486 — HOOK — Analyse button class (primary vs act)
- LogEveryRule.svelte:503,526 — HOOK — pane wrappers around the export form's parts
- LogEveryRule.svelte:578-586 — HOOK — right pane (results) beside the export
- RateStrip.svelte — MOVES — the strip-of-light element, rendered only under Glass
- SceneBar.glass.svelte.test.ts:3,6,47-50 — SPLIT — heading-row hook vs Glass screen rows
- SceneBar.svelte:153-168 — HOOK — slot: brand mark SVG (Glass-only inline drawing) before the wordmark
- SceneBar.svelte:194 — STAYS — comment: stylesheet hides the span switch; reword
- SceneBar.svelte:55-66 — HOOK — heading-row option (title row, one-scene status placement); comment and const glass
- SceneBar.svelte:77-78 — HOOK — titled: a theme's own head always has the row
- ThemeSettings.glassReady.svelte.test.ts:4-7,22,52,59,63,67,71,76 — SPLIT — picker offers ready themes (generic) vs Glass entry
- ThemeSettings.staged.svelte.test.ts:4-6,19,24-25,41,49,52,55,58-59,66-69,73-75,78-80,83-84,87-89,98-99,106,111-113 — SPLIT — staged switch with a held chunk (generic) vs Glass entry
- ThemeSettings.svelte:13,47 — MOVES — DockKeySwitch import and use; goes into the pack's settings component
- ThemeSettings.svelte:4-6 — STAYS — header comment names Glass panel; reword
- ThemeSettings.svelte:9,15-24,41-46,75,78 — HOOK — slot: the pack's settings card and component beside the Theme group (glassControls, gcard)
- ThemeSettings.svelte.test.ts:3-4,10-13,31-32,36,52,86,89-90,94-99,103,106-110 — SPLIT — Theme group vs Glass panel and its words
- Topography.svelte:1755,1934,1992 — STAYS — comments name Glass's key, under-layer, card re-place; reword
- Topography.svelte:3252-3276 — HOOK — zones plan fitted into the pane's inset (fitIntoBox)
- Topography.svelte:3362,3417 — HOOK — cards pushed back inside the pane inset; dark-card key flag
- Topography.svelte:3918 — STAYS — false positive: "a small glass card" (Atlas II node card)
- Topography.svelte:4602 — HOOK — rib-gap geometry fields computed only for the slab drawing
- Topography.svelte:4982 — HOOK — --pane-top custom property for the pane layer
- Topography.svelte:551-558 — HOOK — pane-layer option keyed on applied theme (const glass)
- Topography.svelte:5513-5526 — HOOK — slot: SVG defs (corner gradient, corner mask, hatch pattern)
- Topography.svelte:5536,5557 — HOOK — slot: case paths along the spine and strands
- Topography.svelte:5609-5623 — HOOK — slot: dark boundary's hatched key
- Topography.svelte:5642-5653 — HOOK — slot: link from router to each slab, thick as traffic
- Topography.svelte:5841-5849 — HOOK — slot: door drawn as lit gap with tunnel, shut one as bar
- Topography.svelte:6075,6142 — HOOK — slot: slip rect behind a lane's label
- Topography.svelte:6193-6214 — HOOK — slot: router as round lens, other routers as capsules
- Topography.svelte:6284-6287 — HOOK — slot: slab corner tint in lane ink
- Topography.svelte:6312,6349-6359 — HOOK — slot: host beads and flag pennant (beadRow)
- Topography.svelte:655-674 — HOOK — zones pane geometry in map units for the fitted frame
- Topography.svelte:6886,6896-6899 — HOOK — slot: dark card title and hatch swatch
- Topography.svelte:6919,7378,7391 — HOOK — fit chip and host-card placement options
- Topography.svelte:7894-7909 — HOOK — slot: one pane under everything behind the router, fit chip and dark key on it
- Topography.svelte:7910 — STAYS — false positive: "a small glass card"
- Topography.svelte:9471,10285 — RENAME — fill/background: var(--glass)
- Topography.svelte:9689 — RENAME — comment cites --glass
- Topography.svelte:9851,10068 — STAYS — CSS comments name Glass; reword
- TourOffer.svelte:6,10 — STAYS — false positive: the wizard's "glass" tour beat
- TraceCrumb.retrace1754.svelte.test.ts:63 — SPLIT — describe.each over default and glass
- streamEmpty13b.svelte.test.ts:3 — STAYS — comment cites a plan path; reword
- streamLineDetail13c.svelte.test.ts:4-6,72,95,336 — SPLIT — aside option (generic) vs Glass-named parts
- streamParts13a.svelte.test.ts:3-4,18 — STAYS — generic hook test, "nothing here is Glass"; reword comments
- streamShowOnFall.svelte.test.ts:8,44,91 — SPLIT — fall.rig hand-off (generic) vs Glass parts import
- topographyCardClearsControls.test.ts:1 — SPLIT — card clears controls at zones (hook) vs Glass pane

### frontend/src/lib/
- altitudeStop.svelte.ts:14,18 — HOOK — default zoom level option (a theme opens at services)
- altitudeStop1748.svelte.test.ts:3,15,26-27,30-32,41-42 — SPLIT — default level option vs Glass
- dock.svelte.ts — MOVES — the dock controller (hover intent, tuck, pin, D key), moved as it is per ADR-0008 section 5
- fleet.ts:98-105 — MOVES — rateLevel: steps for the strip of light
- metricsSeries1749.test.ts:3 — STAYS — comment names Glass; reword
- scrollFades.ts:6 — STAYS — comment; reword
- sectionLink.ts:31 — STAYS — comment: Glass pane's "in Settings" link; reword
- theme.svelte.ts:10,24,54-55,85 — HOOK — pack sync and clear callbacks on theme change (syncGlassRoot, clearGlass)
- tour.svelte.ts:6,38 — STAYS — false positive: the tour's "glass" beat

### frontend/src/lib/city/
- devices.ts:62 — STAYS — false positive: "coloured glass over the town"
- project.ts:169 — STAYS — comment: fitIntoBox used by a theme; reword

### frontend/src/themes/
- ThemeHost.fab.svelte.test.ts:3-8,18,22-23,27-28,38,46,54,57,67 — SPLIT — dock-place slot (generic) vs Glass place and chunk
- fallRig.contract.svelte.test.ts:34-35,205,211 — SPLIT — contract kit stays; Glass rig case moves
- glassReady.test.ts — SPLIT — registry order and default stay as pack-aware test; Glass entry moves
- index.test.ts:9-11,23,34,45-46,49-51,59 — SPLIT — registry list without a pack vs with Glass
- index.ts:29 — MOVES — the glass registry entry (id, name, themeColor, chipCase): the pack's descriptor
- index.ts:8-9,24-25,32 — STAYS — registry import and filter; becomes virtual:theme-packs / packs
- loader.svelte.test.ts:77 — STAYS — test title names glass; reword
- parts.ts:131 — STAYS — comment on the overlay layer; reword

### frontend/src/themes/glass/
- EngineRoom.glass1727.svelte.test.ts — MOVES — Glass test of EngineRoom.glass1727
- GlassBackdrop.svelte — MOVES — Glass component GlassBackdrop
- GlassControls.a11y.svelte.test.ts — MOVES — Glass test of GlassControls.a11y
- GlassControls.svelte.test.ts — MOVES — Glass test of GlassControls
- GlassDockPane.svelte — MOVES — Glass component GlassDockPane
- GlassFab.svelte.test.ts — MOVES — Glass test of GlassFab
- GlassFabSettings.svelte.test.ts — MOVES — Glass test of GlassFabSettings
- GlassFallHead.svelte — MOVES — Glass component GlassFallHead
- GlassGround.test.ts — MOVES — Glass test of GlassGround
- GlassOwnTile.svelte.test.ts — MOVES — Glass test of GlassOwnTile
- GlassRig.svelte — MOVES — Glass component GlassRig
- GlassSeismograph.svelte — MOVES — Glass component GlassSeismograph
- GlassText.svelte.test.ts — MOVES — Glass test of GlassText
- OwnTile.test.ts — MOVES — Glass test of OwnTile
- adapter.ts — MOVES — the pack's adapter: settings, root attributes, dock key
- adapterContract.test.ts — MOVES — Glass test of adapterContract
- bootSeed1750.svelte.test.ts — MOVES — Glass test of bootSeed1750
- controls.ts — MOVES — lazy door to the controls component
- controlsKit.ts — MOVES — Glass test kit
- dock.css — MOVES — Glass stylesheet (dock): colours, blur, shapes
- dockLens.test.ts — MOVES — Glass test of dockLens
- dockPlace.ts — MOVES — Glass TS module dockPlace
- docket.css — MOVES — Glass stylesheet (docket): colours, blur, shapes
- docketScene.svelte.test.ts — MOVES — Glass test of docketScene
- docketTally1727.svelte.test.ts — MOVES — Glass test of docketTally1727
- doors.svelte.ts — MOVES — lazy door to the controls component
- elementRules1730.ts — MOVES — Glass TS module elementRules1730
- entities.css — MOVES — Glass stylesheet (entities): colours, blur, shapes
- entities1730.glass.svelte.test.ts — MOVES — Glass test of entities1730
- fall.css — MOVES — Glass stylesheet (fall): colours, blur, shapes
- fallHead.svelte.test.ts — MOVES — Glass test of fallHead
- fallLines.svelte.test.ts — MOVES — Glass test of fallLines
- fallRig.svelte.test.ts — MOVES — Glass test of fallRig
- fallRig1752.svelte.test.ts — MOVES — Glass test of fallRig1752
- fallScene.svelte.test.ts — MOVES — Glass test of fallScene
- fallStrip1752.svelte.test.ts — MOVES — Glass test of fallStrip1752
- flagCull.ts — MOVES — Glass TS module flagCull
- flagCull1752.test.ts — MOVES — Glass test of flagCull1752
- flagRoving1752.svelte.test.ts — MOVES — Glass test of flagRoving1752
- fleet.css — MOVES — Glass stylesheet (fleet): colours, blur, shapes
- fleet1732.glass.svelte.test.ts — MOVES — Glass test of fleet1732
- floating.css — MOVES — Glass stylesheet (floating): colours, blur, shapes
- floatingScope.test.ts — MOVES — Glass test of floatingScope
- frame.css — MOVES — Glass stylesheet (frame): colours, blur, shapes
- frameScope.test.ts — MOVES — Glass test of frameScope
- index.ts — MOVES — the pack's ThemeParts default export
- lineDetail13c.test.ts — MOVES — Glass test of lineDetail13c
- logEveryRule1731.svelte.test.ts — MOVES — Glass test of logEveryRule1731
- logrule.css — MOVES — Glass stylesheet (logrule): colours, blur, shapes
- metrics.css — MOVES — Glass stylesheet (metrics): colours, blur, shapes
- metricsFigures1727.svelte.test.ts — MOVES — Glass test of metricsFigures1727
- metricsLayerProbe1749.svelte — MOVES — Glass component metricsLayerProbe1749
- metricsRound2_1727.svelte.test.ts — MOVES — Glass test of metricsRound2_1727
- metricsScene.svelte.test.ts — MOVES — Glass test of metricsScene
- ownGround.test.ts — MOVES — Glass test of ownGround
- ownImage.test.ts — MOVES — Glass test of ownImage
- ownImageFakes.ts — MOVES — Glass test kit
- ownImageKnown1715.test.ts — MOVES — Glass test of ownImageKnown1715
- paneDraw.test.ts — MOVES — Glass test of paneDraw
- paneManager.test.ts — MOVES — Glass test of paneManager
- panes.test.ts — MOVES — Glass test of panes
- panes.ts — MOVES — Glass TS module panes
- rootMark.test.ts — MOVES — Glass test of rootMark
- round3_1727.svelte.test.ts — MOVES — Glass test of round3_1727
- seismograph1749.svelte.test.ts — MOVES — Glass test of seismograph1749
- seismographGeometry.ts — MOVES — Glass TS module seismographGeometry
- seismographGeometry1749.test.ts — MOVES — Glass test of seismographGeometry1749
- settings.css — MOVES — Glass stylesheet (settings): colours, blur, shapes
- settings.test.ts — MOVES — Glass test of settings
- stream.css — MOVES — Glass stylesheet (stream): colours, blur, shapes
- streamScene.svelte.test.ts — MOVES — Glass test of streamScene
- structure1747.svelte.test.ts — MOVES — Glass test of structure1747
- textInk.test.ts — MOVES — Glass test of textInk
- textKit.ts — MOVES — Glass test kit
- textSettings.test.ts — MOVES — Glass test of textSettings
- textUrl.test.ts — MOVES — Glass test of textUrl
- tokens.test.ts — MOVES — Glass test of tokens
- tokens.ts — MOVES — ink-set token table
- topoZones1748.svelte.test.ts — MOVES — Glass test of topoZones1748
- topography.css — MOVES — Glass stylesheet (topography): colours, blur, shapes
- topographyScene.svelte.test.ts — MOVES — Glass test of topographyScene

### internal/api/
- authz_matrix_test.go:301-308 — RENAME — three route entries
- gauntlet.go:447-498 — RENAME — delete image with the account
- glassbackground.go — RENAME — upload, serve, delete handlers
- glassbackground_1684_test.go — RENAME — handler tests
- glassbackground_test.go — RENAME — handler tests
- orphanprefs.go:10,27-60 — RENAME — orphan sweep for the images
- preferences_glass_test.go:13,21,39,46,52,58-61,64-67,71,78,81,84-89,93,96,110,121-124,128,131,142,146,150-155 — STAYS — opaque pack-settings record (key "glass", uiTheme); reword key
- server.go:29,275-283,803-808 — RENAME — field, admission, three /api/me/glass/background routes
- testhooks.go:167-177 — RENAME — reset hook clears the images

### internal/authe2e/
- glass_background_1684_test.go — RENAME — end-to-end image tests
- glass_background_test.go — RENAME — end-to-end image tests

### internal/glassbg/
- glassbg.go — RENAME — per-account image store
- image.go — RENAME — decode, re-encode, limits
- image_1684_test.go — RENAME — image tests
- store_1684_test.go — RENAME — store tests

### internal/glassbg/testdata/
- progressive-10-scans.jpg — RENAME — test fixture

### internal/persist/
- collection_1684_test.go:7,63,67,239,266,329,360-361,366-367,378,386,400,411,421,435-436,447,475,495 — RENAME — store name glass_backgrounds in collection tests
- collection_cap_1684_test.go:81 — RENAME — store name glass_backgrounds

### scripts/
- gate-local.sh:49-52,64,67,96-97 — STAYS — --theme-leg and --glass-shade plumbing; shade becomes a pack setting
- gate-remote.sh:50-53,66,71,100-101 — STAYS — same plumbing
- precheck.sh:16-17,63-66 — STAYS — no-pack tsconfig choice
- precheck.test.sh:56-57 — STAYS — its test
- run-scenarios.sh:100-140 — HOOK — theme leg sets the account's pack settings and ground (Glass shade 10 and 90): pack-supplied setup

### supply-chain/
- coverage-floors.yml:137 — STAYS — false positive: break-glass admin
## Totals per class

| class | files | lines |
|---|---:|---:|
| MOVES | 152 | 32540 |
| HOOK | 16 | 479 |
| STAYS | 177 | 1068 |
| RENAME | 31 | 5665 |
| SPLIT | 48 | 553 |
| all | 409 | 40305 |

Files in several classes are counted once per class. SPLIT lines are the Glass lines only; the files hold more.

## HOOK entries per shared component (feeds M2)

10 shared components (in `frontend/src/components`) need hooks; 6 more sites outside components do. Largest by hook
lines: Topography (18 hooks, 173 lines), Deck (72, one dock slot), BottomBar (44, the same dock slot). Largest by hook
count: Topography 18, Entities 6, LogEveryRule 5.

- frontend/src/components/Topography.svelte (18 hook(s), 173 lines)
  - 551-558 — pane-layer option keyed on applied theme (const glass)
  - 655-674 — zones pane geometry in map units for the fitted frame
  - 3252-3276 — zones plan fitted into the pane's inset (fitIntoBox)
  - 3362,3417 — cards pushed back inside the pane inset; dark-card key flag
  - 4602 — rib-gap geometry fields computed only for the slab drawing
  - 4982 — --pane-top custom property for the pane layer
  - 5513-5526 — slot: SVG defs (corner gradient, corner mask, hatch pattern)
  - 5536,5557 — slot: case paths along the spine and strands
  - 5609-5623 — slot: dark boundary's hatched key
  - 5642-5653 — slot: link from router to each slab, thick as traffic
  - 5841-5849 — slot: door drawn as lit gap with tunnel, shut one as bar
  - 6075,6142 — slot: slip rect behind a lane's label
  - 6193-6214 — slot: router as round lens, other routers as capsules
  - 6284-6287 — slot: slab corner tint in lane ink
  - 6312,6349-6359 — slot: host beads and flag pennant (beadRow)
  - 6886,6896-6899 — slot: dark card title and hatch swatch
  - 6919,7378,7391 — fit chip and host-card placement options
  - 7894-7909 — slot: one pane under everything behind the router, fit chip and dark key on it
- frontend/src/components/Deck.svelte (1 hook(s), 72 lines)
  - 33,66-75,324-332,376-423,489-492 — dock controller slot: blob dock above 700 px, top-dock rail, dock place, lozenge, status cluster, one-scene option
- frontend/src/components/BottomBar.svelte (1 hook(s), 44 lines)
  - 44,180-197,219,234-257 — dock controller slot: attach/fit, dock place button, flag badge, blob (uses lib/dock.svelte)
- scripts/run-scenarios.sh (1 hook(s), 41 lines)
  - 100-140 — theme leg sets the account's pack settings and ground (Glass shade 10 and 90): pack-supplied setup
- frontend/src/components/EngineRoom.svelte (3 hook(s), 36 lines)
  - 107-134 — pane-column layout option: Theme and Ingest stacked left, pack panel as its own pane (relocate)
  - 1268-1269 — deck section styled as a pane when paneColumns is on
  - 1385-1390 — pane-column wrapper that holds the relocated Ingest section
- frontend/src/components/SceneBar.svelte (3 hook(s), 30 lines)
  - 55-66 — heading-row option (title row, one-scene status placement); comment and const glass
  - 77-78 — titled: a theme's own head always has the row
  - 153-168 — slot: brand mark SVG (Glass-only inline drawing) before the wordmark
- frontend/src/components/LogEveryRule.svelte (5 hook(s), 19 lines)
  - 168-169 — two-pane page layout option replaces const glass
  - 362,398 — left pane wrapper and pick-field class
  - 483-486 — Analyse button class (primary vs act)
  - 503,526 — pane wrappers around the export form's parts
  - 578-586 — right pane (results) beside the export
- frontend/src/components/ThemeSettings.svelte (1 hook(s), 19 lines)
  - 9,15-24,41-46,75,78 — slot: the pack's settings card and component beside the Theme group (glassControls, gcard)
- frontend/src/components/Entities.svelte (6 hook(s), 16 lines)
  - 480-482 — pane-card layout option replaces const glass
  - 776-778 — slot: rate strip of light on a router card
  - 835,842,846 — card stage / grid / card pane class instead of opanel
  - 900,949,976,1002 — pane class on unregistered, unattributed, berth cards
  - 1021 — segmented class on the which-names switch
  - 1046-1047 — table wrapped as one pane
- frontend/src/components/Fleet.svelte (3 hook(s), 8 lines)
  - 73-75 — pane-card layout option replaces const glass
  - 122,137,140 — card stage, three-across grid, pane class
  - 152,194 — slot: events-per-second strip and figure on a live card
- frontend/src/lib/theme.svelte.ts (1 hook(s), 5 lines)
  - 10,24,54-55,85 — pack sync and clear callbacks on theme change (syncGlassRoot, clearGlass)
- frontend/public/boot.js (1 hook(s), 5 lines)
  - 7-10,16 — calls window.themeBoot?.[id]?.() instead of glassBoot
- frontend/src/App.svelte (1 hook(s), 3 lines)
  - 32,251-252 — pack's search-parameter hook (?text=, applyGlassSearch) becomes a generic theme.onSearch
- frontend/src/components/ActionBadge.svelte (1 hook(s), 3 lines)
  - 22-24 — action word case follows the theme's chipCase, not themeState.chosen === 'glass'
- frontend/public/boot.css (1 hook(s), 3 lines)
  - 9-11 — first-frame ground for any theme via --boot-ground
- frontend/src/lib/altitudeStop.svelte.ts (1 hook(s), 2 lines)
  - 14,18 — default zoom level option (a theme opens at services)
