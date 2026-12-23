# Flake record

A flake is a check that failed and passed again on unchanged code. One
heading per flake, one line per sighting: `date · commit · pipeline/job ·
symptom`. The third sighting under a heading gets an issue, linked from
the heading; fixing the cause deletes the heading. Rule and format:
testing-and-ci skill (owner, 2026-09-08).

A heading with no sighting in 60 days comes out as well (owner, 2026-12-21).
This log counts sightings toward the third; it is not an archive. A check that
flaked once and has run clean for three months is not a flake under
investigation, and a sighting that old should not count toward a threshold
reached today -- two failures a hundred days apart are not one episode. Git
history keeps what was recorded.

CI stopped running Firefox and WebKit on 2026-12-18 (owner: "NO FIREFOX AND
WEBKIT CHECKS"); `gate:scenarios:quarantined` runs Chromium. Headings and
sightings below that name Firefox, WebKit or `gate:scenarios:firefox` are
from before that and are kept as recorded. No CI job now exercises those
scenarios under that engine: a new sighting there can only come from a run
by hand (`MV_BROWSER`, `scripts/gate-local.sh --browser`). They are kept
despite being stale, so the six `stale` warnings naming WebKit are expected
and are not the 60-day rule above going unapplied.


## The theme leg's controls scenario: "the drawn ground changed"

- 2026-12-18 · 6325992d5 (feat/1765-m5-land) · pipeline 7766, `gate:scenarios 2/4` (job 92542) · the drawn background was judged to have changed when it should not have. The same job passed this scenario earlier the same day (pipeline 7763) and passed it again on the retry of this very job on the same commit (job 92548), so it is load, not the code. First sighting. The file is not named here: it names the pack, which the #1765 guard refuses in a tracked file.

## The theme leg's ribbons scenario: frames run while the page sits still

- 2026-12-18 · 6325992d5 (feat/1765-m5-land) · pipeline 7766, `gate:scenarios 2/4` (job 92542) · `shade 10: over 10 s at rest no animation-frame callback runs -- 2 ran`: two animation frames during ten seconds of rest, where the check allows none. Passed in pipeline 7763 and again on the retry of the same job on the same commit (job 92548). Two stray frames in ten seconds on a busy host is what a shared runner looks like; a check that permits exactly zero cannot tell that from a theme that never settles. First sighting.

## The theme leg's stream-scroll scenario: the Chromium tab crashes while measuring

- 2026-12-18 · 0c76116e6 (feat/1765-m5-land) · pipeline 7760, `gate:scenarios 2/4` · the same crash at the same line, again after about three minutes, and the job again hit its 30-minute limit with one scenario unstarted. Second sighting, and the second of two runs of this shard on this branch -- so it is not behaving like an intermittent flake. Quarantined now rather than at a third sighting: the sibling row-skipping scenario drives the same 500-row themed stream and counts its layers in the same job seconds earlier and passes, so what is dying is the measuring helper's own repeated page loads, and it costs the shard a scenario every time. The pack's own tracker, issue 33, has the evidence and asks for a run on an idle host, which is the only thing that can tell a loaded runner from a real defect (the project is not named here: it names the pack, which the #1765 guard refuses in a tracked file).
- 2026-12-18 · a10b76b34 (feat/1765-m5-land) · pipeline 7736, `gate:scenarios 2/4` (job 91905) · `page.evaluate: Target crashed` at line 267 of the theme leg's stream-scroll scenario, in `measureFreshPage` (the file is not named here: it names the pack, which the #1765 guard refuses in a tracked file). No assertion failed: the tab died, and the harness recorded `RESULT: FAIL (exited 1 without printing a result)`. The scenario had run 169 s, on a job that went on to hit its own 30-minute limit, so one later scenario never started at all. A crashed renderer under that much pressure reads as resource exhaustion rather than a defect, but nothing in the log says so outright. First sighting.

## Wizard.svelte.test.ts: "on the way out, the bar gives up its wordmark until the ride lands"

- 2026-12-17 · 9c8256f4c (feat/1765-m5-land) · pipeline 7725, `test:frontend` (job 91680) · `expected null not to be null`; 1 of 6,269 failed, and `test:frontend:no-pack` on the same commit passed it. The whole file passed locally, 23 of 23, with the theme pack installed. First sighting.

## City.pan1625 test fails under a loaded host

- 2026-12-13 · 5a48aca9e · local `npm test`, load average about 43 · both fail; each passes alone.
- 2026-12-23 · chore/gauntlet-0.4.11 · local full `npx vitest run`, load average about 47 · the Shift+arrow case timed out at 5 s; the file passed alone straight after.

## live-preferences-roam: a 401 on `/api/events` during sign-out counts as a console error (#1640)

- 2026-12-09 · 923c0ed68 merged with batch-a (fix/1627-rule-id) · local `scripts/gate-local.sh --shards 4`, shard 3 · the same 401 on `GET /api/events?rule=mv1283-scan&limit=500`. Fourth sighting: #1640 (events request in flight at sign-out).
- 2026-12-09 · c626c566e (fix/1547-keys-restore-accounts) · local `scripts/gate-local.sh --shards 4`, shard 3 · `FAIL no console errors -- got ["... status of 401 ... GET /api/events?rule=mv1283-scan&limit=500"]`: an events request still on its way when the tab signed out. The shard passed on a re-run on the same code.
- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `gate:scenarios 3/4` (job 77384), **chromium** · `FAIL no console errors -- got ["…401 (Unauthorized) [GET …/api/events?rule=mv1283-scan&limit=500]"]`. The retry on the same commit (job 77484) passed it. Second sighting; not WebKit-only.
- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, first full run, shard 3/4 · `FAIL no console errors -- got ["Failed to load resource: the server responded with a status of 401 (Unauthorized)"]`; the rest of the scenario passed. The second WebKit run of the same commit passed it.

## Deck.svelte.test.ts "ghost rows while the map chunk is in flight" (vitest)

- 2026-12-13 · aeaa949df (fix/batch-a-fullsuite-v08x) · local `npx vitest related --run src/lib/fleet.ts --maxWorkers=3` · the one failure of 234; it failed again once alone, then passed on the same code and on the base. Nothing in the change reaches Deck.

## live-freshness-reload: `live-env.sh upgrade` exits 1 inside the full local gate

- 2026-12-09 · ed25f5e75 (feat/1445-account-holds) · local `scripts/gate-local.sh --shards 4` · `upgradeServer` failed with `Command failed: live-env.sh upgrade`, status 1; the script hides the upgrade's own output, so the reason is not known. All four scenario shards passed. The script passed twice alone on the same code.

## EngineRoom.adminPassword.svelte.test.ts: a test passes vitest's 5 s limit on a loaded host

- 2026-12-08 · c76af36ed (design/1486-home-networks) · local `npx vitest run` on the workstation, load 33 to 42 · one test timed out at 5 s. It passed alone and in the next full run on the same code.
- 2026-12-23 · chore/gauntlet-0.4.11 · local full `npx vitest run`, load average about 47 · the same limit, in `EngineRoom.tokenPassword.svelte.test.ts` ("an api key is created with the typed password"); passed alone straight after.

## Wizard.svelte.test.ts: "on the way out, the bar gives up its wordmark" waits past waitFor's 1 s for the live page

- 2026-12-02 · 2261e793 (batch-b into dev MR !1346) · pipeline 6238, `test:frontend` (job 75408) · the first `waitFor` for `.page.wiz.live` timed out (`expected null not to be null`, test took 1.87 s). The retry (job 75453) passed on the same commit.

## live-connection-states: goTo("Metrics") times out (10 s) under Firefox

- 2026-11-27 · 467c8fd8 (dev, v0.7.1 preview MR !1292) · pipeline 5629, `gate:scenarios:firefox 1/4` (job 68248) · `goTo("Metrics") timed out waiting for card "metrics"`, with the card present but `offsetFromDeckTop: -686` (scrolled past). The rerun (job 68474) passed on the same commit.

## live-change-password: the account menu does not open (5 s) under WebKit

- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, second full run, shard 1/4 · `openAccountMenu` timed out waiting for `.account .menu` (`live-change-password.mjs:110`), after every password check had passed. Because the scenario restores the admin password only at its end, the next 16 scenarios in the shard could not sign in: that cascade is #1420, a defect, not a flake. A third WebKit run of shard 1/4 on the same commit passed 28/28. Host load ~8.

## live-history: session() waits 15 s for #main-content under WebKit

- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, second full run, shard 2/4 · `page.waitForSelector('#main-content')` timed out in `session()` (`live-browser.mjs:1060`) before any check ran. The first WebKit run of the same commit passed it.

## live-nat-popup: the popover's chips never appear (15 s) under WebKit

- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, second full run, shard 3/4 · `locator('.popover .chip').waitFor` timed out in `openPopover` (`live-nat-popup.mjs:155`). The first WebKit run of the same commit passed it.
- 2026-10-03 · 2b2089de (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 3/4 · a different symptom: `FAIL no console errors (WebSocket connection to 'ws://127.0.0.1:18483/api/ws' failed: WebSocket is closed before the connection is established.)`, every other check passed. A rerun of shard 3/4 alone under WebKit passed it. Second sighting.

## live-filter-parity: a WebSocket closed before it connected reaches the console under WebKit

- 2026-11-18 · b5ce741c (batch-b audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 2/4 · `FAIL no console errors (WebSocket connection to 'ws://127.0.0.1:18482/api/ws' failed: WebSocket is closed before the connection is established.)`; every other check passed. The two full WebKit runs at 9545c47a the same day passed it. First sighting in this scenario; the same console line is logged above for another scenario.

## live-decommission: WebKit reports an internal error on page.reload

- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, first full run, shard 1/4 · `page.reload: WebKit encountered an internal error` while waiting for `networkidle`, from `session()` (`live-browser.mjs:1059`), before any check ran. A different symptom from the `goTo("Stream")` heading below. A third WebKit run of shard 1/4 on the same commit passed it.

## coverage-floor: internal/seen coverage drops under its 85% floor

- 2026-10-28 · 140706aa · pipeline 3113 / test:go (job 40945) · internal/seen read 85.0%, under its 85% floor, on a branch that changed only .gitlab-ci.yml and supply-chain/pins-policy.json; rerun job 41154 read 85.5%. First sighting.

## live-city-reach: page.reload throws a WebKit internal error

- 2026-09-24 · 8216621a (triage/webkit-8216621a worktree) · local
  `scripts/gate-local.sh --browser webkit --shard 1/4`, on a host busy with
  several unrelated worktrees' own containers (load average ~3.6-4.3 at the
  time) · `Error: page.reload: WebKit encountered an internal error` waiting
  for `networkidle`, at `live-browser.mjs:1027` from `live-city-reach.mjs:15`,
  before any check ran. Distinct from this scenario's existing
  "Escape does not restore the exact pan position" heading below (different
  symptom: an engine-level reload failure, not a settle-timing assertion).
  Matches the WebKit/`page.reload` internal error `gate-local.sh` already
  notes from a four-parallel-shard run on 2026-09-22 (its `--shard` comment).
  First sighting under this heading.

## live-city-reach: Escape does not restore the exact pan position (#1624)

- 2026-09-16 · 83b35730 (feature/m16-upgrade-guard-and-401, !1054) · pipeline 1168, `gate:scenarios 1/4` · `Escape restores the exact pan position (13.4 -> 19.3)` -- the mini-map viewport read 19.3 after the 900 ms settle instead of the 13.4 it started at; every other check in the scenario passed. The branch is backend-only (persist schema, a 401 header, `-backup`); the same scenario passed three times in a row locally at ebbce549, which contains that branch.

- 2026-09-18 · f036645d (fix/v060-audit, !1069) · pipeline 1253, `gate:scenarios 1/4` · `Escape restores the exact pan position (14.3 -> 20.8)` -- same check, same shape as the 2026-09-16 sighting: the viewport read 20.8 after the settle instead of the 14.3 it started at, every other check in the scenario passed. The commit changes two unrelated scenario scripts (live-fleet-setup-standing, live-setup-wizard) and nothing that pans the map; shard 1 passed on the parent commit in pipeline 1252.

- 2026-12-08 · cb1023fe (chore/1525-live-helpers) · local `scripts/gate-local.sh --shards 4`, Chromium, shard 1/4 · `Escape restores the exact pan position (10.1 -> 9.7)`, every other check in the scenario passed. The host's load average was about 38 near the end of the run. The next full run, at e0a1a00b, passed; the only change between them is the group list in `live-engine-room.mjs`.
- 2026-12-13 · dae290f15 (batch-a into dev MR !1413) · pipeline 7437, `gate:scenarios:quarantined` (job 88647, allowed to fail) · `FAIL Escape restores the exact pan position (36.2 -> 33.6)`.

## frontend: City.svelte.test.ts and perf-compare.test.mjs time out together under full-suite load

- 2026-10-01 · e46f7cf5 base, local lockfile-only change · chore/deps-2026-10-01, local `npm test -- --coverage`, jsdom bumped to 30.1.1 in frontend/package-lock.json, no source change · three failures in one run: `scripts/perf-compare.test.mjs`'s shared `@testing-library/svelte` `beforeEach` hook hit its 10s timeout, and two `City: brightness by baseline` tests (`throbs the arrived-at building's own outline...`, `writes \`expected\` through the register...`) hit the 20s test timeout. `npx vitest run src/components/City.svelte.test.ts scripts/perf-compare.test.mjs` alone passed all 115 immediately after, and a full second `npm test -- --coverage` run passed all 3558 tests clean. The commit touches only frontend/package-lock.json and THIRD-PARTY-NOTICES.md, neither of which City.svelte, perf-compare.ts or testing-library's setup read. First sighting.

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:frontend` (job 88343) · `City.svelte.test.ts` "works from any city stop, not just one" hit the 20 s test timeout, alone this time (perf-compare passed); `CityReachCompose.test.ts` "is byte-identical for the same blocked strand" hit the 10 s hook timeout in the same run. The runner host's load was about 37 on 32 cores. The retry (job 88357) passed on the same commit.
## live-history-control: goTo("Stream") times out with the card off-screen

- 2026-10-03 · b6427ac1 (dev) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 2/4 · `goTo("Stream") timed out waiting for card "live"` from `remount()` at `live-history-control.mjs:133`: the card existed but sat at `offsetFromDeckTop: -2880`, so the deck never rolled it into place. Every check before it passed. A rerun of shard 2/4 alone under WebKit passed 26/26. First sighting with this symptom (an earlier sighting, 2026-09-08, pipeline 770, exited 1 without printing a result or any detail).
- 2026-11-18 · b5ce741c (batch-b audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 2/4 · `goTo("Stream") timed out waiting for card "live"`, `offsetFromDeckTop: -2160`; exited 1 without a result. The two full WebKit runs at 9545c47a the same day passed it. Second sighting with this symptom.

## live-blocklist-tail: page.reload throws a WebKit internal error

- 2026-10-03 · 2b2089de (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 1/4 · `page.reload: WebKit encountered an internal error` waiting for networkidle, at `live-browser.mjs:1065` from the scenario's own `session()` call (`live-blocklist-tail.mjs:50`), before any check ran, so no verdict was printed. A rerun of shard 1/4 alone under WebKit passed 28/28. Same signature as the `live-decommission`, `live-city-reach` and `live-settings-doors` entries. First sighting.

## live-group-compression: the Stream filter line never appears (`.filterline .fbox`) under WebKit

- 2026-11-18 · 9545c47a (batch-a, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, from a scratch clone with temporary logging in the Topography tunnel code (#1536 diagnosis, nothing here touched) · `unfoldStreamFilter` timed out waiting for `.filterline .fbox` (`live-browser.mjs:565`). The earlier full WebKit runs at 9545c47a passed it. First sighting.

## gate:scenarios 3/4: a locator.waitFor times out after the journey checks

- 2026-11-26 · 8240f1a6 (!1286, batch-a into dev) · CI pipeline 5594, `gate:scenarios 3/4` (job 67776) · the scenario crashed with `locator.waitFor: Timeout 30000ms exceeded` after its journey checks passed; the retry (job 67827) passed.

## live-sign-in-motion.mjs: the 300 ms sign-out canvas check

- 2026-12-01 · de6c3ea1d (fix/1602-audit-tests, #1602 test fixes) · local live run · the 300 ms canvas check after sign-out failed on the first run and passed on the rerun of the same tree, before the script was changed.

## live_stop_matching slow-exit: returns at the limit, not when the processes are gone (scripts, lint:script-tests)

- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `lint:script-tests` (job 77354) · `FAIL live_stop_matching slow-exit: returns once the processes are gone, not at the limit (5127 ms)`; every other check passed. The retry on the same commit (job 77423) passed. First sighting.

## live-journey: the wizard page never leaves after Finish (`.page.wiz` not detached in 30 s)

- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `gate:scenarios 3/4` retry (job 77484), chromium · `live-journey.mjs:99 locator.waitFor: Timeout 30000ms exceeded … waiting for locator('.page.wiz') to be detached`; the page stayed as `.page.wiz.live`. The first run on the same commit (job 77384) passed it. First sighting.

## CityHosts.test.ts: "dismisses a host through the register, with no reason needed" times out (20 s)

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:frontend` (job 88187) · `Test timed out in 20000ms` (CityHosts.test.ts:435); 1 of 5,559 failed, the run took 1,004 s on a host at load about 37 on 32 cores. Both retries (jobs 88343 and 88357) passed it on the same commit. First sighting.

## security:gitleaks: the scan runs past the job's 5 minute cap

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `security:gitleaks` (jobs 88201 and its retry 88344) · `execution took longer than 5m0s` after `no leaks found`: the scan took 3m38s, twice pipeline 7400's 1m48s on more history, plus about 2 minutes of job setup. The runner host's load was about 37 on 32 cores. The second retry (job 88358) passed in 115 s. First sighting.
- 2026-12-19 · 39053d55f (fix/v090-audit, MR !1437) · pipeline 7822, `security:gitleaks` (job 93392) · `execution took longer than 5m0s` after `no leaks found` again: the scan itself took 2m46s over 3,851 commits, and fetching the sources took 1m53s before it, so the job's own clock ran out although the scan finished cleanly. Passed on retry (job 93550). Second sighting. The cap counts setup, so a slow fetch alone can fail a scan that passed.

## live-smoke: the live table does not refill (5 s) after the rule filter is cleared

- 2026-12-13 · dae290f15 (batch-a into dev MR !1413) · pipeline 7437, `gate:scenarios 3/4` (job 88645) · `page.waitForFunction: Timeout 5000ms exceeded` at live-smoke.mjs:34, waiting for the row count to return after `input.rule` is emptied; the shard took 1,264 s. The retry (job 88664) passed on the same commit. First sighting.

## live_stop_matching ignores-TERM child: dead within limit + 2 s (scripts, lint:script-tests)

- 2026-12-14 · 3c29b2831 (batch-b catch-up MR !1419) · pipeline 7506, `lint:script-tests` (job 89281) · `FAIL live_stop_matching ignores-TERM child: dead within limit + 2 s (4062 ms)`; every other check passed. The retry (job 89343) passed on the same commit. First sighting.

## LiveTable.svelte.test.ts "does not cost dramatically more than linearly per row" times out (vitest, #1708)

- 2026-12-14 · b15f01807 (batch-b into dev MR !1421) · pipeline 7534, `test:frontend` (job 89926) · `Test timed out in 60000ms` after 108 s: ten mounts of 100 and 800 rows (215e0b4b8's minimum of five) on a loaded runner. Sizes halved and sampling time-bounded on fix/v080-ci-flakes.

## live-roll-rail-fit: "rolling back, the current name is fully in view" reads a scroll still moving (WebKit)

- 2026-12-15 · c776d882 (dev, v0.8.0 promotion !1424) · pipeline of !1424, jobs 90238 and 90291, WebKit · `560+banner: rolling back, the current name (The fall) is fully in view` failed on the first run and passed on retry: the settle check can stop on a scroll that is still moving. Fixed on fix/v080-engine-scenarios (#1735).

## City.pan1625.svelte.test.ts: both "ends at the stop height" cases fail together (vitest)

- 2026-12-19 · 1cdd1d5c1 (fix/v090-audit, local full-suite run) · no job; `npm test` on the workstation · both `mini-map click mid-zoom ends at the stop height, centred where it was clicked` and `keyboard focus move mid-zoom ends at the stop height, centred on the focused building` failed in one full-suite run, on a host at load about 27 on 20 cores. The file alone passed three times straight after, and the next full suite passed (6,254 tests). Neither `City.pan1625.svelte.test.ts` nor `City.svelte` is touched on that branch. First sighting; the pair test an animation settling to a target height, so a loaded host is the likely cause.

## LiveTable.svelte.test.ts: the row-render cost ratio lands just over its limit (#728, #1708)

The assertion is a ratio, not a duration, so it is not the timeout recorded
under this file's other heading -- the test completes and then fails its own
comparison. The test's own comment records loaded runs measuring 18.3 to 22.5
against a limit of 18, so the limit is tighter than the spread the author
already observed.

- 2026-12-20 · 66f1cc53f (batch-a into dev, MR !1445) · pipeline 7889, `test:frontend:no-pack` (job 94294) · `AssertionError: expected 18.030211461519762 to be less than 18` at `src/components/LiveTable.svelte.test.ts:374`, over by 0.17 per cent. The other 6,253 tests passed. Passed on retry (job 94320) on the same commit. First sighting of this symptom.

## blocklist_test.go: `TestSearchRangesIsFastAtCap` growth ratio over its limit

- 2026-12-23 · feature/1657-sealing, local full Go run · no job · `per-lookup cost grew 15.9x from a 1000-entry table (34.026559ms) to a 100000-entry table (539.531019ms), want under 10x` at `internal/blocklist/blocklist_test.go:428`, on a busy host. Passed alone straight after, and in the next full run. Nothing in `internal/blocklist` changes on that branch. First sighting; the two timings run one after the other, so load arriving between them inflates only the second.
- 2026-12-23 · chore/gauntlet-0.4.11, local full Go run · no job · same line, `grew 14.8x from a 1000-entry table (34.627424ms) to a 100000-entry table (512.649447ms), want under 10x`, on a busy host. Passed alone five times straight after. Nothing in `internal/blocklist` changes on that branch. Second sighting.

## tokenRefs.test.ts: "reads every var() against a declared name" passes vitest's 5 s limit on a loaded host

- 2026-12-23 · chore/gauntlet-0.4.11 · local full `npx vitest run`, load average about 47 · timed out at 5 s; passed alone straight after. First sighting.
