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

## skin-app-tests: the pack's metrics canvas-count test times out (5 s)

- 2026-12-18 · a10b76b34 (feat/1765-m5-land) · pipeline 7736, `test:frontend:skin-app-tests` (job 91885) · `Test timed out in 5000ms` on `metricsScene.svelte.test.ts:157`, the table-view case checking the number of canvases does not grow with the minutes drawn; 1 file of 62, 1 test of 1,039. Passed on retry (job 91912) on the same commit. Same message as the dock-hide heading below and the same 5 s limit, but a different file and case, so it is logged separately until something ties them together. The test lives in the pack, so its limit cannot be raised from here. First sighting.

## The theme leg's stream-scroll scenario: the Chromium tab crashes while measuring

- 2026-12-18 · 0c76116e6 (feat/1765-m5-land) · pipeline 7760, `gate:scenarios 2/4` · the same crash at the same line, again after about three minutes, and the job again hit its 30-minute limit with one scenario unstarted. Second sighting, and the second of two runs of this shard on this branch -- so it is not behaving like an intermittent flake. Quarantined now rather than at a third sighting: the sibling row-skipping scenario drives the same 500-row themed stream and counts its layers in the same job seconds earlier and passes, so what is dying is the measuring helper's own repeated page loads, and it costs the shard a scenario every time. The pack's own tracker, issue 33, has the evidence and asks for a run on an idle host, which is the only thing that can tell a loaded runner from a real defect (the project is not named here: it names the pack, which the #1765 guard refuses in a tracked file).
- 2026-12-18 · a10b76b34 (feat/1765-m5-land) · pipeline 7736, `gate:scenarios 2/4` (job 91905) · `page.evaluate: Target crashed` at line 267 of the theme leg's stream-scroll scenario, in `measureFreshPage` (the file is not named here: it names the pack, which the #1765 guard refuses in a tracked file). No assertion failed: the tab died, and the harness recorded `RESULT: FAIL (exited 1 without printing a result)`. The scenario had run 169 s, on a job that went on to hit its own 30-minute limit, so one later scenario never started at all. A crashed renderer under that much pressure reads as resource exhaustion rather than a defect, but nothing in the log says so outright. First sighting.

## skin-app-tests: the pack's dockHide test times out (5 s)

- 2026-12-17 · 60ca693a7 (feat/1765-m5-land) · pipeline 7730, `test:frontend:skin-app-tests` (job 91781) · `Test timed out in 5000ms` on the pack's dock-hide case, the one checking there is no round button and where the skin sits in the dock; 1 file of 62. The same job passed on the commit before (pipeline 7727, job 91746). The test lives in the pack, fetched at its tag, so its limit cannot be raised from here without a pack release. First sighting. The test's own name is not quoted here: it names the skin, which the #1765 guard refuses in a tracked file.

## Wizard.svelte.test.ts: "on the way out, the bar gives up its wordmark until the ride lands"

- 2026-12-17 · 9c8256f4c (feat/1765-m5-land) · pipeline 7725, `test:frontend` (job 91680) · `expected null not to be null`; 1 of 6,269 failed, and `test:frontend:no-pack` on the same commit passed it. The whole file passed locally, 23 of 23, with the theme pack installed. First sighting.

## City.pan1625 test fails under a loaded host

- 2026-12-13 · 5a48aca9e · local `npm test`, load average about 43 · both fail; each passes alone.

## live-preferences-roam: a 401 on `/api/events` during sign-out counts as a console error (#1640)

- 2026-12-09 · 923c0ed68 merged with batch-a (fix/1627-rule-id) · local `scripts/gate-local.sh --shards 4`, shard 3 · the same 401 on `GET /api/events?rule=mv1283-scan&limit=500`. Fourth sighting: #1640 (events request in flight at sign-out).
- 2026-12-09 · c626c566e (fix/1547-keys-restore-accounts) · local `scripts/gate-local.sh --shards 4`, shard 3 · `FAIL no console errors -- got ["... status of 401 ... GET /api/events?rule=mv1283-scan&limit=500"]`: an events request still on its way when the tab signed out. The shard passed on a re-run on the same code.
- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `gate:scenarios 3/4` (job 77384), **chromium** · `FAIL no console errors -- got ["…401 (Unauthorized) [GET …/api/events?rule=mv1283-scan&limit=500]"]`. The retry on the same commit (job 77484) passed it. Second sighting; not WebKit-only.
- 2026-10-02 · 8759b3ac (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, first full run, shard 3/4 · `FAIL no console errors -- got ["Failed to load resource: the server responded with a status of 401 (Unauthorized)"]`; the rest of the scenario passed. The second WebKit run of the same commit passed it.

## Deck.svelte.test.ts "ghost rows while the map chunk is in flight" (vitest)

- 2026-12-13 · aeaa949df (fix/batch-a-fullsuite-v08x) · local `npx vitest related --run src/lib/fleet.ts --maxWorkers=3` · the one failure of 234; it failed again once alone, then passed on the same code and on the base. Nothing in the change reaches Deck.

## TestObserveAndPermittedSurviveRestart: Flush hits its context deadline (internal/engine)

- 2026-12-10 · 14e233aa9 (batch-b into dev MR !1394) · pipeline 7095, `test:go` (job 84293) · `definitions_expectations_test.go:579: Flush: context deadline exceeded` in TestObserveAndPermittedSurviveRestart; internal/engine took 129s against 68s on the previous run. The retry on the same commit (job 84318) passed it.

## TestOneNudgeCatchesUpOnAWholeBurst: times out waiting for one nudge (internal/engine)

- 2026-12-10 · 8f1800135 (batch-b into dev MR !1394) · pipeline 7091, `test:go` (job 84233) · `engine_test.go:186: timed out waiting for one nudge to cover the whole burst`. The retry on the same commit (job 84258) passed it. Nothing in the batch touches the nudge path.

## TestFurtherFactorAfterTheFirstIsConfirmedAsksInsideTheWindow: "invalid setup code" under -race (internal/authe2e)

- 2026-12-08 · fix/1547-keys-restore-accounts, before f3d709de0 · local `go test -race ./internal/authe2e` on the workstation · the test failed with "invalid setup code". It passed 8 repeats and the full re-run on the same code.

## live-freshness-reload: `live-env.sh upgrade` exits 1 inside the full local gate

- 2026-12-09 · ed25f5e75 (feat/1445-account-holds) · local `scripts/gate-local.sh --shards 4` · `upgradeServer` failed with `Command failed: live-env.sh upgrade`, status 1; the script hides the upgrade's own output, so the reason is not known. All four scenario shards passed. The script passed twice alone on the same code.

## EngineRoom.adminPassword.svelte.test.ts: a test passes vitest's 5 s limit on a loaded host

- 2026-12-08 · c76af36ed (design/1486-home-networks) · local `npx vitest run` on the workstation, load 33 to 42 · one test timed out at 5 s. It passed alone and in the next full run on the same code.

## TestBroadcastNeverBlocksOnFullSlowClient: Broadcast reported blocked after 2 s (internal/hub)

- 2026-12-02 · bd89258d (batch-b into dev MR !1346) · pipeline 6225, `test:go` (job 75249) · `hub_test.go:67: Broadcast blocked on a full, undrained client queue` after 2.18 s under `-race`. It passed in pipeline 6231 (job 75312) on the same commit.

## TestWriteBehindBackoffCostsOneAttemptPerWindow: 2 attempts in one back-off window, want at most 1 (internal/persist)

- 2026-12-02 · bd89258d (batch-b into dev MR !1346) · pipeline 6231, `test:go` (job 75312) · `writebehind_test.go:275: 500 events inside one back-off window produced 2 attempts, want at most 1` after 2.45 s. It passed in pipeline 6225 (job 75249) on the same commit.

## Wizard.svelte.test.ts: "on the way out, the bar gives up its wordmark" waits past waitFor's 1 s for the live page

- 2026-12-02 · 2261e793 (batch-b into dev MR !1346) · pipeline 6238, `test:frontend` (job 75408) · the first `waitFor` for `.page.wiz.live` timed out (`expected null not to be null`, test took 1.87 s). The retry (job 75453) passed on the same commit.

## TestTCPOversizedMessageFragmentedAcrossManyReadsStaysBounded: times out with no messages received (internal/syslog)

- 2026-11-28 · ec1c28cc (batch-a into dev MR !1311) · pipeline 5770, `test:go` (job 70421) · `tcp_listener_test.go:648: timed out; received 0 messages with lengths []` after 5.10 s. The retry passed on the same commit. The same job also failed `TestDispatcherBatchesWithinWindow` (below), so the runner was likely loaded.
- 2026-12-08 · c76af36ed (design/1486-home-networks) · local `go test ./...` on the workstation, load 33 to 42 · a different symptom: a third event arrived, the first message 32769 bytes long. The rerun passed on the same code. Second sighting.

## TestDispatcherFlushesOnCancel: the cancellation flush carries nothing (internal/notify)

- 2026-12-18 · 481160b26 (feat/1765-m5-land) · pipeline 7765, `test:go` (job 92478) · `dispatcher_test.go:90: expected one flushed batch containing the pending flag, got []`, with `notification queue full -- 1 notification(s) dropped so far` printed beside it. The test enqueues a flag, sleeps 20 ms "to let Enqueue's value land in Run's select", then cancels; on a busy runner the dispatcher had not taken the value in that time, so there was nothing pending to flush. The same test passed 10 times out of 10 locally on the same commit. First sighting. The sleep is the weakness: a wait on the dispatcher having taken the value would not depend on how busy the host is.

## TestDispatcherBatchesWithinWindow: times out waiting for its batch (internal/notify)

- 2026-11-28 · ec1c28cc (batch-a into dev MR !1311) · pipeline 5770, `test:go` (job 70421) · `dispatcher_test.go:60: timed out waiting for 1 batch(es), got 1`. The retry passed on the same commit.

## live-connection-states: goTo("Metrics") times out (10 s) under Firefox

- 2026-11-27 · 467c8fd8 (dev, v0.7.1 preview MR !1292) · pipeline 5629, `gate:scenarios:firefox 1/4` (job 68248) · `goTo("Metrics") timed out waiting for card "metrics"`, with the card present but `offsetFromDeckTop: -686` (scrolled past). The rerun (job 68474) passed on the same commit.

## TestKeyedLimiterReportsWhatItSuppressed: count = 2, want 7 (internal/logging)
- 2026-10-28 · 028699f5 (chore/1440-go1.27.3-advisories) · pipeline 3101 / test:go · `handshake_test.go:122: count = 2, want 7`. The test opens a 1 ms window, makes six calls and sleeps 2 ms; on a busy runner the six calls straddled the window's end, so the limiter had already reset. The previous pipeline on the same test code (3097) passed it, and `-race -count=30` passes locally.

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

## test:go: flushForTest and a backupvault race time out on a loaded runner

- 2026-09-16 · 65fadaab (feature/1247-upgrade-fixtures-postgres, !1063) · pipeline 1180, test:go job 14963 · `internal/flags` ×4 (`TestSizedExpectationPersistenceRoundTrip`, `TestPermittedRecordSurvivesReload`, `TestClearedCountSurvivesReload`, `TestSetVerdictPersistsAndSurvivesReload`: `flushForTest: context deadline exceeded`) and `internal/backupvault` `TestUnlockRacingRemovePassphraseDoesNotRevive` (`returned <nil>, want ErrNoPassphrase`); `internal/api` took 214 s. Pipeline 1179's gate:image build was running alongside. Retry 14983 on the same commit passed.
- 2026-11-28 · 7e0cae11 (!1311, batch-a into dev) · CI pipeline 5755, `test:go` (job 70247) · `TestRememberedVerdictSurvivesReload`: `verdict_memory_test.go:140: flushForTest: context deadline exceeded`, then the late write failed its rename into the removed temp dir. Locally on the same commit it passed 40 runs alone and 8 runs of the whole package with `-race`.

## frontend: City.svelte.test.ts and perf-compare.test.mjs time out together under full-suite load

- 2026-10-01 · e46f7cf5 base, local lockfile-only change · chore/deps-2026-10-01, local `npm test -- --coverage`, jsdom bumped to 30.1.1 in frontend/package-lock.json, no source change · three failures in one run: `scripts/perf-compare.test.mjs`'s shared `@testing-library/svelte` `beforeEach` hook hit its 10s timeout, and two `City: brightness by baseline` tests (`throbs the arrived-at building's own outline...`, `writes \`expected\` through the register...`) hit the 20s test timeout. `npx vitest run src/components/City.svelte.test.ts scripts/perf-compare.test.mjs` alone passed all 115 immediately after, and a full second `npm test -- --coverage` run passed all 3558 tests clean. The commit touches only frontend/package-lock.json and THIRD-PARTY-NOTICES.md, neither of which City.svelte, perf-compare.ts or testing-library's setup read. First sighting.

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:frontend` (job 88343) · `City.svelte.test.ts` "works from any city stop, not just one" hit the 20 s test timeout, alone this time (perf-compare passed); `CityReachCompose.test.ts` "is byte-identical for the same blocked strand" hit the 10 s hook timeout in the same run. The runner host's load was about 37 on 32 cores. The retry (job 88357) passed on the same commit.
## live-history-control: goTo("Stream") times out with the card off-screen

- 2026-10-03 · b6427ac1 (dev) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 2/4 · `goTo("Stream") timed out waiting for card "live"` from `remount()` at `live-history-control.mjs:133`: the card existed but sat at `offsetFromDeckTop: -2880`, so the deck never rolled it into place. Every check before it passed. A rerun of shard 2/4 alone under WebKit passed 26/26. First sighting with this symptom (an earlier sighting, 2026-09-08, pipeline 770, exited 1 without printing a result or any detail).
- 2026-11-18 · b5ce741c (batch-b audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 2/4 · `goTo("Stream") timed out waiting for card "live"`, `offsetFromDeckTop: -2160`; exited 1 without a result. The two full WebKit runs at 9545c47a the same day passed it. Second sighting with this symptom.

## live-blocklist-tail: page.reload throws a WebKit internal error

- 2026-10-03 · 2b2089de (dev, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, shard 1/4 · `page.reload: WebKit encountered an internal error` waiting for networkidle, at `live-browser.mjs:1065` from the scenario's own `session()` call (`live-blocklist-tail.mjs:50`), before any check ran, so no verdict was printed. A rerun of shard 1/4 alone under WebKit passed 28/28. Same signature as the `live-decommission`, `live-city-reach` and `live-settings-doors` entries. First sighting.

## test:go: internal/authe2e fails after passing, because go test cannot write its test log ("file too large")

- 2026-11-18 · 8035964c (batch-a, audited tip, !1231) · CI `test:go`, pipeline 4637, job 55882 · every test passed (`PASS`), then `testing: can't write /tmp/go-build…/testlog.txt: … file too large` and `FAIL github.com/tomlawesome/mikroview/internal/authe2e 541.709s`. The retry on the same commit (job 55925) passed `go test` with no such line. First sighting.

## live-group-compression: the Stream filter line never appears (`.filterline .fbox`) under WebKit

- 2026-11-18 · 9545c47a (batch-a, v0.7.0 audit head) · local `scripts/gate-local.sh --browser webkit --shards 4`, from a scratch clone with temporary logging in the Topography tunnel code (#1536 diagnosis, nothing here touched) · `unfoldStreamFilter` timed out waiting for `.filterline .fbox` (`live-browser.mjs:565`). The earlier full WebKit runs at 9545c47a passed it. First sighting.

## writebehind: the writer gives up after 1 attempt (writebehind_test.go:286)

- 2026-11-26 · 7d3ffde1 (!1282, batch-a into dev) · CI pipeline 5552, `test:go` (job 67009) · `got 1 attempts -- expected the writer to keep retrying across windows, not give up`; the retry (job 67061) passed.

## tls_listener: ServeTLS does not return after cancel (tls_listener_test.go:147)

- 2026-11-26 · 7d3ffde1 (!1282, batch-a into dev) · CI pipeline 5552, `test:go` (job 67009) · `ServeTLS did not return after context cancellation`; the retry (job 67061) passed.

## authe2e: TestPlaintextMatchLogRefusesStartUpAndIsLeftAlone sees the binary start

- 2026-11-26 · d3766450 (!1286, batch-a into dev) · CI pipeline 5586, `test:go` (job 67598) · `matchlog_plaintext_startup_test.go:27: the binary started, but was expected to refuse:` with empty output; the same code passed on pipeline 5552.

## TestDefinitionsStorePersistenceRoundTrip/roundtrip/file: Flush deadline exceeded

- 2026-11-26 · d3766450 (!1286, batch-a into dev) · CI pipeline 5586, `test:go` (job 67633, a retry) · `definitions_store_test.go:189: Flush: context deadline exceeded`; the next retry (job 67635) passed.

## gate:scenarios 3/4: a locator.waitFor times out after the journey checks

- 2026-11-26 · 8240f1a6 (!1286, batch-a into dev) · CI pipeline 5594, `gate:scenarios 3/4` (job 67776) · the scenario crashed with `locator.waitFor: Timeout 30000ms exceeded` after its journey checks passed; the retry (job 67827) passed.

## TestSSOOnlyAdminUnderTheRequiredPasskeyRuleIsHeldAtMustChangePassword: GET /api/auth/oidc/login returns EOF (internal/authe2e)

- 2026-11-27 · 5149fcdc (fix/v080-grammars, #1509, #1518, #1519 combined) · local `go test ./internal/...` on a loaded host (load average about 80) · the test's `GET /api/auth/oidc/login` returned EOF. It passed on the next two runs of the same tree, and the change touches no auth code.

## TestPlaintextFileAtSchema3RefusesStartUpAndIsLeftAlone: "binary started, but was expected to refuse" (internal/authe2e)

- 2026-11-27 · 5149fcdc (fix/v080-grammars, #1509, #1518, #1519 combined) · local `go test -count=1 ./internal/authe2e/` on a loaded host (load average about 80) · `review1202_test.go:161: binary started, but was expected to refuse`, while the test's own log showed the refusal error. It passed when run alone on the same tree.
- 2026-12-08 · c14c36453 (feat/1445-account-holds, #1445, #1446) · local `go test -race ./internal/authe2e` on a loaded host · the same failure. It passed alone with `-race` on the same tree. Second sighting.

## live-sign-in-motion.mjs: the 300 ms sign-out canvas check

- 2026-12-01 · de6c3ea1d (fix/1602-audit-tests, #1602 test fixes) · local live run · the 300 ms canvas check after sign-out failed on the first run and passed on the rerun of the same tree, before the script was changed.

## live_stop_matching slow-exit: returns at the limit, not when the processes are gone (scripts, lint:script-tests)

- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `lint:script-tests` (job 77354) · `FAIL live_stop_matching slow-exit: returns once the processes are gone, not at the limit (5127 ms)`; every other check passed. The retry on the same commit (job 77423) passed. First sighting.

## live-journey: the wizard page never leaves after Finish (`.page.wiz` not detached in 30 s)

- 2026-12-04 · ea2a6ed5 (batch-a into dev MR !1363) · pipeline 6419, `gate:scenarios 3/4` retry (job 77484), chromium · `live-journey.mjs:99 locator.waitFor: Timeout 30000ms exceeded … waiting for locator('.page.wiz') to be detached`; the page stayed as `.page.wiz.live`. The first run on the same commit (job 77384) passed it. First sighting.

## live-waterfall: the cap band has no carriers on first read

- 2026-12-08 · cb1023fe (chore/1525-live-helpers) · local `scripts/gate-local.sh --shards 4`, Chromium, shard 4/4 · `at most 8 carriers render per band -- got 0`. `live-waterfall.mjs` waits for the `ether6 → bridge6` band and then counts its `.carrier-hit` marks once, with no wait for the marks themselves. Passed in the next full run, at e0a1a00b, which changes only `live-engine-room.mjs`.
- 2026-12-15 · c776d882 (dev, v0.8.0 promotion !1424) · pipeline of !1424, job 90235 · the same count taken once with no wait for the marks, now on Firefox. Second sighting; fixed on fix/v080-engine-scenarios (#1735).

## CityHosts.test.ts: "dismisses a host through the register, with no reason needed" times out (20 s)

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:frontend` (job 88187) · `Test timed out in 20000ms` (CityHosts.test.ts:435); 1 of 5,559 failed, the run took 1,004 s on a host at load about 37 on 32 cores. Both retries (jobs 88343 and 88357) passed it on the same commit. First sighting.

## security:gitleaks: the scan runs past the job's 5 minute cap

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `security:gitleaks` (jobs 88201 and its retry 88344) · `execution took longer than 5m0s` after `no leaks found`: the scan took 3m38s, twice pipeline 7400's 1m48s on more history, plus about 2 minutes of job setup. The runner host's load was about 37 on 32 cores. The second retry (job 88358) passed in 115 s. First sighting.
- 2026-12-19 · 39053d55f (fix/v090-audit, MR !1437) · pipeline 7822, `security:gitleaks` (job 93392) · `execution took longer than 5m0s` after `no leaks found` again: the scan itself took 2m46s over 3,851 commits, and fetching the sources took 1m53s before it, so the job's own clock ran out although the scan finished cleanly. Passed on retry (job 93550). Second sighting. The cap counts setup, so a slow fetch alone can fail a scan that passed.

## TestARevokedSessionStillClosesItsSocket: close status -1, want 1008 (internal/authe2e)

- 2026-12-13 · aeaa949df (batch-a into dev MR !1413) · pipeline 7400, `test:go` (job 88032) · close status -1 want 1008, then `EOF`, after 60.6 s. Passed in pipeline 7408 (jobs 88186, 88342, 88356) on 52a315f2f, which changes only a CI glob, a UI string and their guard tests. First sighting.

## TestAStartRefusedByAPlaintextMatchLogLeavesOldFormatFilesAsTheyWere: POST /api/auth/totp/confirm times out (internal/authe2e)

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:go` (job 88342) · `context deadline exceeded (Client.Timeout exceeded while awaiting headers)` at harness_test.go:795 after 77.5 s, on a host at load about 37 on 32 cores. The retry (job 88356) passed on the same commit. First sighting.

## TestForgetRendezvousesWithARunningEngine: timed out waiting for evaluation to be underway (internal/engine)

- 2026-12-13 · 52a315f2f (batch-a into dev MR !1413) · pipeline 7408, `test:go` (job 88342) · `engine_test.go:300: timed out waiting for evaluation to be underway` after 5.5 s, on a host at load about 37 on 32 cores. The retry (job 88356) passed on the same commit. First sighting.

## live-smoke: the live table does not refill (5 s) after the rule filter is cleared

- 2026-12-13 · dae290f15 (batch-a into dev MR !1413) · pipeline 7437, `gate:scenarios 3/4` (job 88645) · `page.waitForFunction: Timeout 5000ms exceeded` at live-smoke.mjs:34, waiting for the row count to return after `input.rule` is emptied; the shard took 1,264 s. The retry (job 88664) passed on the same commit. First sighting.

## live_stop_matching ignores-TERM child: dead within limit + 2 s (scripts, lint:script-tests)

- 2026-12-14 · 3c29b2831 (batch-b catch-up MR !1419) · pipeline 7506, `lint:script-tests` (job 89281) · `FAIL live_stop_matching ignores-TERM child: dead within limit + 2 s (4062 ms)`; every other check passed. The retry (job 89343) passed on the same commit. First sighting.

## TestExpectedVerdictWithEvidenceIsOneSaveWithBothHalves: 2 saves, want one (internal/api)

- 2026-12-14 · b15f01807 (batch-b into dev MR !1421) · pipeline 7534, `test:go` (job 89925) · `durable_admin_1393_test.go:303: saves during the request = 2, want exactly one flush` after 1.55 s. Not a flake: the flags store's writer saved between the verdict and its permitted record once its 1 s interval had passed (#1705 follow-up); fixed on fix/v080-ci-flakes.

## LiveTable.svelte.test.ts "does not cost dramatically more than linearly per row" times out (vitest, #1708)

- 2026-12-14 · b15f01807 (batch-b into dev MR !1421) · pipeline 7534, `test:frontend` (job 89926) · `Test timed out in 60000ms` after 108 s: ten mounts of 100 and 800 rows (215e0b4b8's minimum of five) on a loaded runner. Sizes halved and sampling time-bounded on fix/v080-ci-flakes.

## live-roll-rail-fit: "rolling back, the current name is fully in view" reads a scroll still moving (WebKit)

- 2026-12-15 · c776d882 (dev, v0.8.0 promotion !1424) · pipeline of !1424, jobs 90238 and 90291, WebKit · `560+banner: rolling back, the current name (The fall) is fully in view` failed on the first run and passed on retry: the settle check can stop on a scroll that is still moving. Fixed on fix/v080-engine-scenarios (#1735).

## TestBackupRuntimeStopRefusesAnUploadOnALoggedInConnection: SSH handshake times out

- 2026-12-15 · c776d882 (dev, v0.8.0 promotion !1424) · job 90208 / test:go · `backups_serve_test.go:311: login: ssh: handshake failed: ... i/o timeout` in TestBackupRuntimeStopRefusesAnUploadOnALoggedInConnection. First sighting; the SSH handshake timed out on a loaded runner during the promotion pipeline. Retried as job 90259.

## City.pan1625.svelte.test.ts: both "ends at the stop height" cases fail together (vitest)

- 2026-12-19 · 1cdd1d5c1 (fix/v090-audit, local full-suite run) · no job; `npm test` on the workstation · both `mini-map click mid-zoom ends at the stop height, centred where it was clicked` and `keyboard focus move mid-zoom ends at the stop height, centred on the focused building` failed in one full-suite run, on a host at load about 27 on 20 cores. The file alone passed three times straight after, and the next full suite passed (6,254 tests). Neither `City.pan1625.svelte.test.ts` nor `City.svelte` is touched on that branch. First sighting; the pair test an animation settling to a target height, so a loaded host is the likely cause.

## skin-app-tests: the pack's 5 s per-test limit is too tight for a loaded runner (#1778)

The heading is the pattern, not one test. Eight cases in eight files have now
timed out at exactly 5,000 ms in this job, each passing on retry on the same
commit. The two single-file headings above -- the metrics canvas-count case
and the dock-hide case -- are the same pattern and are kept where they were
recorded.

This heading previously said the limit lives in the pack and could not be
raised from this repository. That was wrong. The pack sets no limit: the app's
`frontend/vitest.config.ts` sets none either, so a run takes vitest's default
of 5,000 ms unless the job asks for more. `test:frontend` and
`test:frontend:no-pack` both pass `--testTimeout=20000`; `scripts/skin-app-tests.sh`,
which is this repository's own script, passed nothing. So on one runner the
pack's tests had a quarter of the time the app's own tests had, which is why
every sighting here is an exact 5,000 ms in a test that passed on retry and
none is a real assertion failure. The script now passes the same 20,000 ms
(#1778). If a case times out after that, it is a real failure.

- 2026-12-19 · 39053d55f (fix/v090-audit, MR !1437) · pipeline 7822, `test:frontend:skin-app-tests` (job 93377) · two cases, `Test timed out in 5000ms` each: `docketScene.svelte.test.ts:183`, the case checking each tab carries one canvas, and `frameScope.test.ts:64`, the case checking no frame rule matches anything on the sign-in screen. 2 files of 62, 2 tests of 1,039; the run took 326 s and spawned 62 workers at about 6 s of startup each. Passed on retry (job 93551) on the same commit. Third and fourth sightings of the pattern.
- 2026-12-20 · 66f1cc53f (batch-a into dev, MR !1445) · pipeline 7889, `test:frontend:skin-app-tests` (job 94293) · four cases, `Test timed out in 5000ms` each, all failing at the same instant: `deckThemeChoice1704.svelte.test.ts:102`, keyboard focus staying on the theme choice while its code loads; `fallLineDetail12d.svelte.test.ts:153`, the detail panel keeping what the stream knows; `floatingScope.test.ts:78`, no rule matching anything on the sign-in screen; and `themeSettings1686.svelte.test.ts:94`, the theme's settings panel appearing and going. 4 files, 4 tests of 1,039. Passed on retry (job 94319) on the same commit. Fifth to eighth sightings, and the ones that found the cause above.

## internal/backupsftp: an SSH banner read times out on a loaded runner

- 2026-12-19 · 39053d55f (fix/v090-audit, MR !1437) · pipeline 7822, `test:go` (job 93552) · `TestFailedAcceptsDoNotAffectConnectionsAlreadyOpen`: `new client 2 got no banner: ... i/o timeout` at `serve_test.go:226`; package 111.8 s. The same job's earlier run passed this test and failed a different one in `internal/api`, and this one passed on retry (job 93620) on the same commit; five runs with `-race -count=5` on the workstation passed at that head. First sighting. Same shape as the `TestBackupRuntimeStopRefusesAnUploadOnALoggedInConnection` heading above -- an SSH handshake or banner read in this package losing its race on a busy host -- but a different test and a different read, so it is logged separately for now.

## internal/authe2e: the whole package panics at the 20-minute limit while a long sleep test is mid-sleep

The package holds tests that deliberately sleep for minutes, to prove an idle
session and its socket survive. Go's per-package timeout covers the package,
not the test, so on a runner slow enough that the rest of the package eats the
budget, the sleeper is simply the test holding the baton when the limit
arrives. The panic therefore names whichever sleeper was running, not a test
that is wrong.

- 2026-12-20 · c2b5faf4 (fix/v090-audit) · pipeline 7850, `test:go` (job 93715) · `panic: test timed out after 20m0s`. The pipeline failed and was never retried, so this sighting has no pass on unchanged code of its own. First sighting.
- 2026-12-20 · 66f1cc53f (batch-a into dev, MR !1445) · pipeline 7889, `test:go` (job 94291) · `panic: test timed out after 20m0s`, with `TestRealRequestsWithinTheIdleLimitKeepTheSessionAndTheSocketAlive` named as the running test at 3m2s, blocked in `time.Sleep` at `wsidle_test.go:156`. Every package that finished before it passed. Passed on retry (job 94318) on the same commit. Second sighting, and the first with a pass to confirm it.

## LiveTable.svelte.test.ts: the row-render cost ratio lands just over its limit (#728, #1708)

The assertion is a ratio, not a duration, so it is not the timeout recorded
under the heading above -- the test completes and then fails its own
comparison. The test's own comment records loaded runs measuring 18.3 to 22.5
against a limit of 18, so the limit is tighter than the spread the author
already observed.

- 2026-12-20 · 66f1cc53f (batch-a into dev, MR !1445) · pipeline 7889, `test:frontend:no-pack` (job 94294) · `AssertionError: expected 18.030211461519762 to be less than 18` at `src/components/LiveTable.svelte.test.ts:374`, over by 0.17 per cent. The other 6,253 tests passed. Passed on retry (job 94320) on the same commit. First sighting of this symptom.
