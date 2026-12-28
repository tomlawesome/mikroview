# Upgrade matrix: five real updates on the promotion merge request

Date: 2026-12-24, built 2026-12-25. Issue #1580. On 2026-12-25 the owner
decided that these cells replace the upgrade done by hand in release step 7
(see "Step 7").

## The problem

Release step 7 said "upgrade to it from the last release". It was done by
hand, and on v0.7.1 it could not be done by the release agent at all (#1567).

The recorded fixtures (`internal/persist/upgrade*_test.go`,
[upgrade-framework](upgrade-framework.md)) prove that old *data* opens. They
unpack a data directory, or restore a dump, and open it through the storage
code in a Go test. They never start the program, so they cannot see:

- the install: volumes, mounts, ownership, the read-only root, the key file
  `install.sh` made, the certificate, `config.yaml`;
- the start order in `main.go`, which is where 0.7.0's refusals and the
  Postgres re-seal of #1807 live;
- that the install line and the shipped Compose file, run again, still fit
  what the old ones left behind (0.6.0 broke exactly this, by hand-written
  warning only);
- that an old `config.yaml` is still accepted. The loader refuses any key it
  does not know (`KnownFields(true)`, `internal/config/config.go`), removals
  are wholesale, and `example_config_test.go` reads only the current example.

## The decision

**Pattern:** build once, deploy many, with an ephemeral environment per test:
one candidate image, and each cell installs an old release fresh, seeds it,
updates it on the same storage and prints one verdict line. It follows
orbit's ADR-0040, cut down to what MikroView's install can differ in.

This amends upgrade-framework's "the gate never boots an old image". That
rejected a matrix on every merge request, growing with every release. This
one is five cells, at promotion only, and does not grow. The fixtures stay
the proof for data, for every release, on every merge request.

### Which releases, and where the images come from

The last three stable releases (today v0.10.0, v0.9.0, v0.8.0). Releases are
days apart, so an operator who updates monthly skips some; the last one alone
is not enough. Older releases are covered for data by the fixtures and not
for install shape.

Images are pulled **by digest from this project's GitLab registry**, from a
committed pin file (`ci/upgrade-matrix.yml`: version and `sha256` digest).
The pattern is verify once, pin, pull by digest:

- a tag in that registry can be moved by any job token
  ([release-signing.md](../release-signing.md)), so a tag is never trusted;
- a script writes a pin only after the digest's key-based signature verifies
  against `cosign.pub` (`scripts/verify-release-signature.sh`) and the
  image's version and revision labels equal the tag and its commit. Preview
  images carry the same signature, so the labels are what say "this is that
  release";
- cells then need no cosign, and never ask a tag which release it means.

What a cell still fetches from outside: the job's own tools from Alpine's
package mirror (no image the project already uses has them all), and `alpine`
and `postgres` from Docker Hub through the project's cache, by the digests
`supply-chain/pins-policy.json` records. `install.sh`, old and new, runs its
own `alpine:3.24` by tag, as it does for an operator. When one of these
cannot be fetched the cell fails, and that says nothing about the upgrade.
MikroView itself fetches its block lists and country data as in any install;
a failed fetch is a warning there and fails no check.

Rejected: GHCR (v0.7.0 never reached it, and it is an outside dependency in
a gate); tags resolved when the pipeline runs (mutable, or else a cosign
download and check in every cell); a recorded snapshot per release instead of
a fresh install (the shape lives in the install, not the data: ADR-0040).
This is not the `FROM` question of [base-images-on-tags](base-images-on-tags.md):
a released image never gets patches, so a digest costs nothing.

A new release needs one new pin. The readiness check for `preview` fails,
with the command to run, when one of the last three stable tags has no pin.
A tag whose image was never published or signed has nothing to pin, and would
block the very release that mends it: it goes under `unpublished:` with a
reason, and the next older release takes its place. The check prints the
reason at every promotion.

### Which shapes, and which cells

Three shapes, each a way the documentation tells operators to run MikroView:

| Shape | Old side | Update | What only this catches |
|---|---|---|---|
| `install` | the old tag's `install.sh`, old image: named volumes, its own key and certificate, file backend | the candidate's `install.sh` | the install line as the upgrade line across two real images; the old key found; mounts and hardening flags that moved |
| `compose` | the old tag's `deploy/docker-compose.yml` and `deploy/config.example.yaml`: bind-mounted app folder, hand-made key, a certificate pair in `certs/` | the candidate's compose file, same folder | a compose file that no longer fits the old folder; an old config key the candidate refuses; bind-mount ownership; the operator's certificate replaced |
| `postgres` | as `install`, with a Postgres container and the DSN in a mounted secret file | the candidate image, same database | migrations and the sign-in re-seal on a database the old program wrote live, in real start order; the secret file still readable |

Five cells:

- `install` from each of the three releases: the shape most operators have,
  and the only one where the release's own installer differs.
- `compose` and `postgres` from the newest release only. Their old-version
  differences are data, which the fixtures cover per release and per schema.

Rejected: the full 3 x 3 (four more cells for differences the fixtures
already see); an OIDC shape (surviving configuration is the `compose` cell's
config check, sign-in needs an identity provider and is tested in
`internal/authe2e`, and an unreachable issuer logs ERROR lines by design);
a separate TLS-files cell (folded into `compose`: that is how the Compose
guide says to supply a certificate); releases before the window.

### What a cell seeds and checks

Seed: `scripts/upgrade-fixture-session.py`, the session the recorder already
runs against every release (admin with a second factor, viewer, API token,
entity, watchlist entry, flag, coverage, host mark, router, one syslog line),
plus one setting changed through Settings. The router is enrolled with a token
here, not declared in `config.yaml` as in a recording: a cell cannot know
beforehand from which address the server will see it, and the `compose` cell
must leave the example config as it was. A declared router is still covered:
the example's own must be listed after the update (`config`). Reusing it means
one session to keep working. Only a cell proves the parts that are its own
(enrolling the router, the changed setting, the records of what `kept`
compares entry by entry): `check:upgrade-fixture-recorder` runs the session against
the candidate with a declared router and without those parts, and it may fail
without blocking.

Checks after the update are in the build specification. In short: it starts
and stays up, says "upgraded from" the old version, is at the candidate's
schema, both accounts sign in over HTTPS and no setup code is offered, the
old API token works, everything seeded reads back, the audit log of before
the update included, the old event is in history, the warm-restart snapshot
came back whole, the certificate and the key are the same, a new syslog line
from the enrolled router is accepted, and the log has no unexpected ERROR
line and no warning that something kept could not be read.

**A store that could not be read.** Which check sees it:

| Kept data | When it cannot be read, the server | Seen by |
|---|---|---|
| Every document store: accounts, tokens, recovery keys, sign-ins, flags, devices, MACs, rule use, entities, coverage, hosts, seen values, baseline, audit, suggestions, drop list, prefs, engine state, definitions, decommission, setup, settings | logs ERROR and stops | `start` |
| The same stores on the start that first moves them onto Postgres (the four account stores and the drop list stop the server there too) | warns, `persist: ...`, and runs with that store in memory only | `errors`. For flags, devices, entities, coverage, hosts, definitions, settings, audit, seen values, MACs, rule use, baseline and setup `kept` reads the data too |
| Audit log that opens empty or short, without a word in the log | runs on | `kept`: every entry the seed caused is still there, unchanged |
| Seen values that open empty or short | runs on | `kept`: every value the seed caused is still there with the same first-seen time. Its last-seen time is not compared, because it may rightly change: later when a new line arrives, and up to a minute earlier after a restart, since the server does not save a move of less than a minute |
| MACs that open empty or short | runs on | `kept`, from `GET /api/devices/macs`: every MAC is still there with the same `firstSeen` and `lastIp`. Not `lastSeen`, which moves with every line |
| Rule use that opens empty or short | runs on, and begins to count from now | `kept`, from `GET /api/rules`: the same `recordingSince`, and every rule with the same `firstSeen` and a `count` no lower than before. The count may rise and `lastSeen` may move, with every line |
| Baseline that opens empty or short | runs on | `kept`, from `GET /api/baseline/off`: every line with the same `key`, `srcIp`, `dstIp`, `port`, `proto`, `firstSeenToday` and `outcome`, and a `count` no lower than before. Not `config` and `hostQuietAfterMs`, which are settings, nor the total `count` and `generatedAt`. The answer holds only lines seen today, by the server's date, so after midnight it says nothing about yesterday's: the cell then fails and says that the day changed |
| Setup state that opens empty or short | runs on, and notes the finished steps again as of now | `kept`, from `GET /api/setup/status`: every entry of `witnesses` with the same `step`, `receipt` and `at`. The time is what shows a loss, because the server makes a lost entry again when it is asked. Not `sources` and `devices`, which are counted anew from the traffic after every start and are not kept, nor `instance`, `marks` and `pushKinds`, which the seed does not fill or which are not data |
| Event history | warns and keeps nothing, or stops at the damaged day | `history` reads the data; `errors` |
| Warm-restart snapshots | warns, or only says "no snapshot -- cold start" at INFO, and starts those counters cold | `snapshot` reads what came back; `errors`; `kept` reads the enrolled router's `firstSeen` and `eventCount`, which only the snapshot holds |
| One detector's part of the snapshot, when a release renamed the detector or it no longer keeps state | says so at INFO, drops that state, and still counts `engine` as restored | `snapshot` |
| Match log | logs ERROR, or on Postgres warns about a file left behind | `errors`: no cell seeds a match, nor a match log file beside Postgres |
| Account background images | on Postgres, warns and leaves the file | `errors`: the seed uploads none |
| Router backups' key | warns and refuses every login to the drop box | `errors`, and `key` |
| Router backup vault | warns that its index was missing and rebuilds it from the files, that a folder could not be read, or that a file is gone | `errors`: no cell seeds a vault |

**The seeded items.** The session records each one whole, as the API gives it
before the update, and `kept` compares the fields that must survive. A field
that was not there before must not be there after either: the API leaves out
what is empty, so an entry that was inverted, or a flag that was cleared,
shows as a field that appeared. Fields that are in neither column are new in a
later release, and pass.

| Item, from | Must be the same | May rightly change |
|---|---|---|
| Both accounts, `GET /api/auth/users` | `id`, `username`, `role`, `createdAt`, `hasLocalPassword`, `sso`, `hasTOTP`, `passkeyCount` | `lastLogin`: `sign-in` runs first. `heldForPasskey`, `holds`: worked out from the sign-in policy when asked |
| API token, `GET /api/tokens` | `id`, `name`, `kind`, `device`, `createdAt`, `expiresAt` | `lastUsedAt`: `token` uses it first |
| Entity, `GET /api/entities` | `type`, `key`, `label`, `tags` | nothing |
| Watchlist entry, `GET /api/definitions` | `id`, `name`, `description`, `intent`, `kind`, `enabled`, `scope`, `params`, `provenance`, `available`, `family`, `detection` | `paramSchema`, `replay`, `structure`, `dispatch`: the build's own. `distance`, `coverage`, `learning`: worked out when asked, `coverage` from what the router pushed |
| Its `expectation` | `id`, `name`, `source`, `destIp`, `ports`, `sourceList`, `invert`, `observing`, `includeStructuralNoise`, `permitted`, `window`, `boundary`, `createdAt` | `observed`, `nights`, `ring`, `silentOccurrences`: written by traffic and time, and only for an inverted entry or one with a window, which the seed's is not |
| Flag, `GET /api/flags` | `id`, `type`, `target`, `detail`, `firstSeen`, `cleared`, `clearedAt`, `confidence`, `reputationFloor`, `reputation`, `country`, `evidence`, `provisional`, `size`, `expectedSize`, `verdict`, `verdictBy`, `verdictAt`, `note`, `priorVerdict`, `priorVerdictAt`, `priorNote` | `lastSeen`; `count`, which may rise and not fall. A reputation lookup may change three of the others, but only for a public address, and the seed's target is a MAC |
| Coverage declaration, `GET /api/coverage/declarations` | `key`, `reason`, `declaredBy`, `declaredAt` | nothing |
| Marked host, `GET /api/hosts` | `key`, `iface`, `ip`, `label`, `firstSeen`, and `mark` whole (`kind`, `reason`, `by`, `at`) | `lastSeen`; `events`, which may rise and not fall |
| Enrolled router, `GET /api/devices` | `id`, `name`, `configured`, `acceptedIp`, `enrolledAt`, `registeredAt`, `firstSeen` | `lastSeen`; `eventCount`, which may rise and not fall. `sourceIp`: for an enrolled router it is the address of the first line after a start, and is not kept. `status`, `nameSource`, `setup`, `loggingLeftovers`, `multihomedCandidates`, `routerosVersion`, `routerosStanding`, `enrolment`: worked out when asked, from the build, the clock and what the router pushed since the start |
| Changed setting, `memory` of `GET /api/stats` | `maxMemory`, and `stored`, which says that the value came from the store and not from the config | the rest: the host's memory and what is in use |

The router's `firstSeen` and `eventCount` are in the warm-restart snapshot and
nowhere else. When `snapshot` accepts a cold start (below) they are not
compared; in every other case they are.

What `kept` reads back is exactly these items and the audit log, the seen
values, the MACs, the rule use, the baseline and the finished setup steps. `sign-in`, `token` and `history` use their data. Nothing
else is read back:

- the seed also leaves recovery codes, sign-in history and engine state that
  no check reads;
- of the baseline, the days before today and the first time a line was ever
  seen are in no answer of the API, so a cell cannot compare them;
- the seed skips no setup step and sets no address or way to send backups, so
  that part of the setup state is empty before the update as well;
- the seed puts nothing in the suggestions, the prefs, the drop list, the
  decommission watches, the match log, the images and the vault.

One of these that opens empty without a word gets past a cell. For them the
log is all there is. It is matched by the phrases in `STORE_LOST` in
`scripts/upgrade-cell-checks.py`, which are the ones marked "fails" here:

<!-- Read by scripts/upgrade-matrix.test.sh. "Lines" is how many log calls of
that file say the phrase. -->

| File | Phrase | Lines | Verdict | Why |
|---|---|---|---|---|
| `internal/persist/migrate.go` | `persist: ` | 9 | fails | a document store that did not move onto Postgres; the error's text, which `main.go` and `store_settings.go` log as it is |
| `internal/persist/collection.go` | `listing it stopped there and the rest is not read` | 1 | fails | part of a folder of records was not read |
| `storage.go` | `history.keyFile is set but could not be used` | 1 | fails | nothing kept can be opened |
| `storage.go` | `moving the JSON files onto Postgres did not finish` | 1 | fails | a move that stopped |
| `storage.go` | `holds data but` | 1 | fails | a file left behind beside an empty Postgres store |
| `storage.go` | `could not be listed to move onto Postgres` | 1 | fails | account background images |
| `storage.go` | `could not be moved onto Postgres` | 1 | fails | one account background image |
| `storage.go` | `not recording schema` | 1 | harmless | said only after "moving the JSON files onto Postgres did not finish", which fails |
| `history.go` | `on-disk event history is off: ` | 2 | fails | event history that did not open |
| `history.go` | `could not read what the on-disk event history holds` | 1 | fails | event history that did not read |
| `history_runtime.go` | `could not read what the on-disk event history holds` | 1 | fails | the same, when it is switched on later |
| `internal/engine/corpus_retained.go` | `could not list the retained history` | 1 | fails | event history that did not read |
| `internal/engine/corpus_retained.go` | `stopped reading the retained history` | 1 | fails | a damaged day |
| `snapshot.go` | `history.keyFile is set but could not be used` | 1 | fails | no snapshot can be opened |
| `snapshot.go` | `reading snapshots in ` | 1 | fails | the snapshot folder did not read |
| `snapshot.go` | `no snapshot directory resolved` | 1 | fails | no snapshot is read or written |
| `snapshot.go` | `nothing is written and the next restart starts cold` | 2 | fails | the folder cannot be created, or cannot be written |
| `snapshot.go` | `the final snapshot did not finish within` | 1 | harmless | said while stopping, and a cell reads the log of a running server |
| `internal/snapshot/load.go` | `skipping snapshot ` | 7 | fails | a snapshot passed over |
| `internal/snapshot/load.go` | `that part starts cold` | 1 | fails | a snapshot that came back in part |
| `internal/engine/engine_export.go` | `could not restore its state from the snapshot` | 1 | fails | one definition starts cold although its snapshot part counts as restored |
| `internal/droplist/entry.go` | `dropping a droplist entry loaded from disk` | 1 | fails | a drop list entry gone |
| `main.go` | `is a plaintext match log written before v0.7.0` | 1 | fails | a match log left behind on Postgres |
| `main.go` | `is not a match log this build can read` | 1 | fails | the same, for a file it cannot open |
| `main.go` | `will NOT be migrated into Postgres` | 1 | fails | the same, for a file it could open |
| `internal/matchlog/postgres.go` | `counting matches failed` | 1 | fails | the match log did not read |
| `backups.go` | `the retention key could not be used` | 1 | fails | the vault cannot be opened |
| `internal/backupvault/vault.go` | `was missing at start-up: rebuilt it from backup files on disk` | 1 | fails | the vault's index was gone, with the notes it held |
| `internal/backupvault/vault.go` | `to rebuild the vault index` | 1 | fails | a router's folder was not read |
| `internal/backupvault/vault.go` | `to check for unreferenced files` | 2 | fails | the vault, or a router's folder in it, was not read |
| `internal/backupvault/vault.go` | `repaired the vault index: ` | 3 | fails | a file the index names is gone |
| `internal/backupvault/vault.go` | `no space for ` | 1 | harmless | a push that made room for itself, not a start |
| `internal/backupvault/vault.go` | `pushed again: re-associated its recovered backups` | 1 | harmless | backups that became readable again |

A test looks for each phrase in the log calls of the file named beside it, so
rewording one of those lines turns it red. The same test reads every other
warning in these files: one that says something could not be read, opened,
restored, moved or the like, and is not in the table, fails until it is added
as "fails" or as "harmless" with the reason. It goes by a list of words and
knows only the files above, so a new file that warns about lost data has to be
added by whoever writes it.

A warning an upgrade is meant to give is listed under `errors:` like an
expected ERROR line. The cell prints every ERROR and WARN line that an entry
lets through, so an exception is seen each time it is used.

**A cold start that is meant.** A release may change the snapshot format and
deliberately not read old snapshots. The server gives the reason in a warning
per file, "skipping snapshot <file>: <reason>", and then says "no snapshot --
cold start" whatever the reason was. So an exception holds for the reason,
never for the cold start:

| Reason in the log | Can be told apart | Exception |
|---|---|---|
| `schema version N, this build reads version M` | yes, and only a release that changed the format causes it | allowed, when an entry's pattern matches this warning |
| `not readable as a snapshot`, `no taken time, so its age is unknown`, `taken ..., which is ahead of this host's clock`, `expired ... ago` | yes | none: damage, or a wrong clock. No release means to cause it |
| `retention: unsupported sealed-document version N` | yes | none: every other sealed file has the same envelope, so such a release would lose far more than its counters |
| any other raw error of reading or decrypting the file | no: it is the error's own text, and a wrong key reads like a damaged file | none |
| nothing: only "no snapshot -- cold start" | no: no folder, an empty folder, and an old release that wrote nothing at its stop look the same | none |

Every "skipping snapshot" warning of that start has to give the version as its
reason. One file with another reason refuses the exception, because that file
might have been the one that this build could read.

A warm start that restored only some parts has no exception either. A part
that is not in the snapshot is not explained in the log at all, and a part that
refused its data gives a raw error, in which a changed format and damage look
the same. A release that means to change one part has to say so in the server's
log first, and in this table.

**A detector's state that was dropped.** The server says at INFO "engine state
snapshot holds state for definition "<id>", which is not registered" or "...
which no longer carries state across a restart", and goes on. Either line fails
the cell, unless an entry's pattern matches it and has that definition's id in
it as it is written in the log. So a release that renames one detector does not
excuse the loss of another, nor of an operator's own, whose id nobody knows
beforehand. The heading in `docs/upgrades.md` gives the reason.

None of these is listed today: v0.8.0, v0.9.0, v0.10.0 and the candidate all
write and read snapshot version 1, and have the same detectors that keep state.

**Documented operator steps.** When a release needs the operator to do
something before the new build starts (0.6.0's chown, 0.7.0's key), the cell
does it too, and only from a list in `ci/upgrade-matrix.yml`: the release
that needs it, the shapes, the script, and the heading in
`docs/upgrades.md` that tells operators the same thing. A step with no such
heading fails the cell. Steps apply for every release after the old one up
to the candidate. Expected ERROR lines are listed the same way, each with
its heading. So a candidate that needs a new setting is red until the step
is written down for operators, which is the point. The list starts empty:
nothing in 0.9.0, 0.10.0 or Unreleased has to be done before the start
(`CHANGELOG.md`: backups are advice, the rest is router-side or API).

### Rollback

Not checked. There is no downgrade ([upgrades.md](../upgrades.md), "Going
back"): the way back is the operator's own copy and the old image, neither
of which the candidate can break. What an old build does on newer data
differs per pair of releases (a schema refusal, a sealed-format error, or
nothing where the schema did not move), so no one assertion fits, and the
refusal itself is tested in `internal/persist`.

### Runner, concurrency, time, and when it is skipped

- The `docker` runner (`.dind`): each cell gets a throwaway daemon, so
  nothing is shared and nothing needs cleaning up.
- One cell at a time, by one `resource_group`. In stage `gate` with
  `needs: build:image`, so the cells run beside the test stage and finish
  long before the browser gate; running them side by side would buy nothing.
- One job per cell, each a small named job in the sense of #1775. Target
  five minutes (`test:install-line`, two installs, takes one to four);
  job timeout ten; the script gives up at eight so it can still report.
  About 25 runner-minutes per promotion.
- Runs only on a merge request into `preview`. Never on merge requests into
  a batch or `dev`, on pushes, or on tags. The price is that a break shows
  late; `scripts/upgrade-cell.sh` runs by hand for anyone who wants it early.
- Skipped only by the existing reuse gate (#1066): a later push to the same
  merge request stands on the cell's earlier pass when none of its inputs
  moved. Every fault in that gate reruns the cell.

Rejected: orbit's diff-against-last-promotion skip rule (a promotion carries
every commit since the last one, so it would almost never skip); a nightly
run (cost, on runners that are already full).

### How it fails

A cell that cannot run is a failure. There is no SKIP verdict, no
`allow_failure`, no tolerated exit code and no `retry`. A missing pin, a
failed pull, a daemon that never came up, a session that could not seed and
a timeout all end `FAIL` with the step named. A failed cell blocks the
merge request like any gate job.

### Step 7

Decided by the owner on 2026-12-25: the cells replace "upgrade to it from the
last release". A person still installs the preview, does the router steps and
checks it in a browser. Nobody repeats the upgrade by hand, so nothing the
cells miss is caught by hand.

In `docs/releasing.md`: step 7 asks for the five verdict lines on the promote
issue; step 12 pins the new release, on the next open batch, because the
release branch may not change `ci/upgrade-matrix.yml`; step 2 checks that the
pin is there before the audit freezes the batch.

What a person still does, because the matrix cannot:

- deploy the *published* preview digest from GHCR, signature checks
  included. The matrix tests the merge request's build, before publication;
- anything on a router or a host: pasting the setup block, host scripts;
- look at it in a browser. The upgrade notice shows only after an upgrade,
  so a fresh preview does not show it; `upgraded-from` checks what it is
  made from.

## Risks

- **R1** Bind mounts and `docker compose` under the per-job daemon. The cell
  writes the app folder on the daemon's side, through a helper container, and
  first checks that a second container sees it. Proven on a workstation's
  daemon; the per-job one only a pipeline can prove. Fallback: `docker run`
  with the compose file's mounts on named volumes; the ownership check is
  then lost and the doc must say so.
- **R2** Did not happen: v0.7.1, v0.8.0 and v0.9.0 all verify against
  `cosign.pub` in the GitLab registry, with the right labels. A release that
  ever does not is not pinned unverified.
- **R3** The session's second factor has to be kept for the sign-in after
  the update. It stays in the job's memory and never reaches an artefact.
- **R4** The registry cleanup policy must keep `v*` for good
  (release-signing.md asks the owner to check it). A deleted release image
  turns its cell red.

- **R5** The Compose files of v0.7.1, v0.8.0 and v0.9.0 cannot be used as
  shipped: they end in an `environment:` with only comments under it, and
  Compose refuses that ("must be a mapping"; seen with 5.3.1, which the job
  image has, and 5.8.1). The cell takes that one line out of the *old* file,
  as whoever runs those releases had to, and says so in its output. The
  candidate's file is used as shipped, so `latest-compose` is red at step
  `update` until `deploy/docker-compose.yml` is mended.

## Names

What the specification below leaves open, as built:

| What | Name |
|---|---|
| Plan and pins | `ci/upgrade-matrix.yml`: `window`, `pins`, `unpublished`, `steps`, `errors`; the file explains its fields. A pin is one line, `- {version: vX.Y.Z, digest: "sha256:..."}`, and an unpublished release `- {version: vX.Y.Z, reason: "..."}`, because the readiness check reads them by pattern |
| Pin script | `scripts/upgrade-matrix-pin.sh <tag> <sha256:digest>`, with `CI_REGISTRY_IMAGE` set; prints the line, writes nothing |
| Cell | `scripts/upgrade-cell.sh <slot> <shape>` from the repository root; needs `image.tar`, the release tags and `CI_REGISTRY_IMAGE`. `UPGRADE_CELL_TIMEOUT` is the limit in seconds (480) |
| Checks | `scripts/upgrade-cell-checks.py`, run by the cell; one function per check name |
| Jobs | `gate:upgrade:<slot>-<shape>` in `.gitlab-ci.yml`; `resource_group: upgrade-cells` |
| Readiness check | 13, `upgrade-pins` |
| Artefacts | `upgrade-cells/<slot>-<shape>.line` and `.xml` (JUnit) |
| Operator steps | scripts under `ci/upgrade-steps/`, given `UPGRADE_SHAPE`, `MIKROVIEW_CONTAINER` and, for compose, `UPGRADE_FOLDER` |

## Build specification

`<slot>` is `latest`, `latest-1` or `latest-2`; `<shape>` is `install`,
`compose` or `postgres`.

**Pins and plan**

1. `ci/upgrade-matrix.yml` holds the window size (3), the pins, the
   unpublished releases, the operator steps and the expected ERROR lines. The number 3 appears nowhere else; a
   test fails when the CI job list and the file disagree on the cells.
2. The cells are exactly: `install` for all three slots, `compose` and
   `postgres` for `latest`.
3. A slot resolves to the n-th newest pinned stable version below the
   candidate's `VERSION`. Pre-release versions are never used.
4. The pin script refuses a tag whose digest has no single valid key-based
   signature under `cosign.pub`, or whose version label is not the tag, or
   whose revision label is not the tag's commit. It prints one pin line and
   changes nothing else.
5. The readiness check for `preview` fails, naming the tag and the pin
   command, when any of the three newest stable tags has no pin. A tag
   listed as unpublished is passed over for the next older one, and its
   reason is printed. An empty reason, or a tag both pinned and unpublished,
   is refused. So is, by name, any tag listed as unpublished whose image does
   exist in the project's registry: its upgrade would go untested. The check
   asks the GitLab API for the project's own repository (the one with an empty
   name among `registry/repositories`) and then for that tag in it. Only "not
   found" for the tag means there is no image. No token, any other answer, or
   no such repository in the list is "could not run", which fails. When no tag
   is listed the registry is not asked. The final "Ready" line names each tag
   passed over with its reason: `unpublished: vX.Y.Z (<reason>)`, after the
   waivers.
6. A cell pulls the old image only as `<registry image>@sha256:<pin>`, and
   fails if that image's version label is not the pinned version. The images
   it runs beside MikroView are pinned by the digest
   `supply-chain/pins-policy.json` records.

**A cell**

7. The candidate is `build:image`'s `image.tar`; a cell never builds.
8. The old side uses files from the old release's tag (`install.sh`,
   `deploy/docker-compose.yml`, `deploy/config.example.yaml`), never the
   candidate's tree. The update uses the candidate's. The one change to an
   old file is in R5.
9. The update reuses the old side's volumes, folder or database unchanged,
   apart from listed operator steps. The old release is still running when the
   update begins, and the operator's own step replaces it: `install.sh` stops
   and removes the container (`install`, `postgres`), `docker compose up -d`
   replaces it (`compose`). `docs/upgrades.md` tells nobody to stop it by hand
   first for any of the three shapes; it does so only for 0.6.0's chown and
   for the copy to take before 0.7.0, both older than the window. So the cell
   never stops, kills or removes it itself: that would hide a stop that is
   broken or too short, and cost a real operator what the server saves while
   it ends. The cell proves both sides, and fails at step `update` when either
   does not hold: just before the update the old container is running, or the
   candidate is not installed at all; and after it that container, by its id,
   is gone, not only stopped or renamed. A Docker daemon that does not answer
   proves neither. Should a later release have to be stopped by hand first,
   this point changes together with the listed step.
10. An operator step runs only if it is listed for a release after the old
    one and up to the candidate, for this shape. A listed step or expected
    ERROR line whose `docs/upgrades.md` heading does not exist fails the
    cell at step `steps`. A step is given no input.
11. The seeded credentials are the fixture placeholders; the second-factor
    secret is not written to any artefact or log line. Nor is the password
    the `postgres` cell makes for its database. Text from a server or a tool
    is searched for secrets whole, and only then cut to length: a secret cut
    in half is no longer recognised.

**Checks after the update** (each has this name in the verdict line; 33 is
one more)

12. `start`: health answers within 60 seconds and the container has not
    restarted 10 seconds later.
13. `upgraded-from`: the candidate's log has `upgraded from <old version> to
    <candidate version>`, and `GET /api/upgrade` names the old version.
14. `schema`: the stored schema number (`schema.json`, or `schema_version`
    on Postgres) equals the one the candidate stamps on empty storage. The
    expected number is read from the candidate, never written in a file.
15. `no-setup-code`: the candidate's log offers no setup code.
16. `sign-in`: the admin signs in over HTTPS with password and second
    factor, from the browser it used before (a new one may be refused by the
    unusual-sign-in policy); the viewer signs in.
17. `token`: the API token made before the update is accepted.
18. `kept`: every item the session seeded reads back through the API with the
    same value, and so does the changed setting. The manifest holds, for a cell
    only, what the session reads as its last steps:

    - `seeded`, the seeded items, each whole as the API gives it: `admin`,
      `viewer`, `token`, `entity`, `watchlist`, `flag`, `coverage`, `host`,
      `router` and `memory`. A token's value is in none of them;
    - `macs`, the list `macs` of `GET /api/devices/macs`;
    - `ruleUse`, the whole answer of `GET /api/rules`;
    - `baseline`, the whole answer of `GET /api/baseline/off`;
    - `setupWitnesses`, the list `witnesses` of `GET /api/setup/status`, with
      steps 2 (logs arrive) and 3 (rules log) in it;
    - `seenValues`, the `fields` of `GET /api/seen-values`;
    - `audit`, the entries of `GET /api/audit`, last of all.

    The session waits until the one line it sent shows in the flags and in the
    `macs`, `ruleUse`, `baseline`, `setupWitnesses` and `seenValues`. Each
    seeded item must have the fields named for it in "The seeded items" the
    same: neither changed, nor gone, nor new. Each
    recorded audit entry must be there after the update with every field
    unchanged, each seen value with the same `firstSeen`, and each entry of the
    other four with the fields named in "A store that could not be read" the
    same. New entries, new values and new fields are allowed. A manifest in
    which any of the seven, or any one seeded item, is missing or empty fails,
    since it proves nothing.
19. `history`: the event sent before the update is returned from history.
    The API has no list of past events (the live list is in memory and ends
    with the container), so this reads them the way MikroView does: a replay
    of the watchlist entry over the history on disk must start at that
    event's time and count exactly the lines sent. A replay needs events a
    minute apart, so a cell waits for that and takes about 80 seconds.
20. `certificate`: the served certificate's fingerprint equals the one
    before the update; on `compose`, the one supplied in `certs/`.
21. `key`: the key file's checksum is unchanged.
22. `ingest`: a syslog line sent after the update from the enrolled router
    is accepted.
23. `errors`: the candidate's log has no line at level ERROR other than
    listed expected ones, and no warning that something kept could not be
    read ("A store that could not be read"). It prints each ERROR and WARN line
    that a listed entry lets through. The old release's log is not checked. When Docker does not hand over the log, every check that reads it
    fails.
24. `config` (`compose` only): the candidate starts on the old release's
    example config unchanged, and `GET /api/config/upgrade` answers.

**Verdict and failure**

25. Every exit ends with exactly one line,
    `upgrade-cell PASS|FAIL from=<version> shape=<shape> seconds=<n>`. FAIL
    adds `step=<pin|pull|install|seed|steps|update|check|timeout>`,
    `check=<name>` when the step is `check`, and one line of detail with no
    secret in it.
26. The line is also written to `upgrade-cells/<slot>-<shape>.line`, kept
    as an artefact whether the job passed or failed, and is the JUnit
    failure message.
27. The script exits non-zero on FAIL and never prints a third verdict. A
    missing pin, failed pull, unreachable daemon, failed seed or the
    eight-minute limit is a FAIL.
28. The jobs have no `allow_failure` and no `retry`, are interruptible, use
    the `docker` runner, share one `resource_group`, and have a ten-minute
    timeout.
29. The jobs exist only in pipelines for a merge request into `preview`.
30. The reuse gate's inputs for a cell are everything that goes into the
    image, `install.sh`, `deploy/`, the cell script, the session script,
    `ci/upgrade-matrix.yml`, `.gitlab-ci.yml`, `VERSION` and
    `docs/upgrades.md`. A change to any of them reruns the cell.

**Docs, with the build**

31. `docs/upgrades.md`, "How this is tested", says what the matrix adds and
    no longer says the gate never boots an old image.
32. `docs/releasing.md` changes only as the owner decided under "Step 7".

**One more check after the update**

33. `snapshot`: the candidate's log has a line `warm start from ...` that names
    `store`, `devices` and `engine` as restored, the three parts every old
    release in the window writes when it stops. A line that restored nothing or
    only some parts, or no such line at all, fails. So does `no snapshot --
    cold start`, unless at least one warning `skipping snapshot` is in the log,
    each of them gives `schema version N, this build reads version M` as its
    reason, and a pattern under `errors:` matches each. A pattern that matches
    only the words `no snapshot -- cold start` excuses nothing. The check also
    fails on either INFO line that says a definition's state was dropped,
    unless a pattern matches it and has the definition's id in it ("A
    detector's state that was dropped"). It prints each line it lets through. A
    named part proves that it was read, not how much was in it; only of
    `devices` does `kept` see something. The old release writes it while
    the operator's step stops it (point 9), in the ten seconds Docker gives by
    default. When that is too short, or the stop is broken, an operator loses
    the last snapshot, and this check is where it shows. The cell does not
    help with a longer stop.
