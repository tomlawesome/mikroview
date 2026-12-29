# Quality strategy

## What stands on what (the reuse gate, #1066)

A push to a merge request used to rerun the whole pipeline, even when the
push only fixed one thing. Fixing one scenario shard's flake still ran the
other three shards, the live-check image build and the container and
Postgres tests, because nothing in `.gitlab-ci.yml` had a way to tell "this
job's answer cannot have changed" from "run it and find out."

The reuse gate (ported from Orbit's `scripts/ci/reuse-gate.sh`, orbit #898)
closes that gap for the jobs expensive enough to be worth it. It never
changes *whether* a job runs at all -- that is the docs-only lane's job
(`*docs_only_paths` / `*code_paths` in `.gitlab-ci.yml`, and "The docs-only
lane" below) -- only whether a job that would run repeats real work it
has already done on this same merge request.

### How it decides

`scripts/ci-reuse-inputs.js` lists, per job, the paths whose contents decide
that job's answer (`JOB_INPUTS`). At the top of its `script:`,
`scripts/ci-reuse-gate.js gate <job name>`:

1. Hashes the paths that job declares, from `git ls-tree -r HEAD` -- the
   committed tree, never the working directory, so an earlier job's own
   artefacts cannot change the answer.
2. Looks through this merge request's earlier pipelines (newest first, up
   to ten) for a successful run of the same job whose recorded evidence
   names the same hash.
3. If it finds one: prints which job and pipeline it is standing on, and
   exits 0. The `.reuse_gate` anchor in `.gitlab-ci.yml` turns that into
   `exit 0` for the whole job -- none of the real work runs.
4. If not: exits 1, and the job does the real work as before. The last
   line of its `script:` (the `.reuse_evidence` anchor) then records
   `ci-reuse-evidence/<job>.json` -- the proof this run really happened and
   on which inputs -- as an artifact the next pipeline's lookup can read
   back. A job that gated itself out, failed, or was cancelled writes no
   evidence, so "did not really run" can never be misread as "ran and
   passed."

Merge requests only. `.gitlab-ci.yml` is itself in every job's input list,
so a pipeline on `dev`, `preview` or `main`, and any change to this file,
both run everything -- delivery-branch pipelines are unchanged, by
construction rather than by a separate check.

Nothing here can fail a job. Every fault the gate meets -- an unset token,
an unreachable API, an expired evidence artefact, an unknown job name --
reads as "no earlier run to stand on," which reruns the job. That is the
only direction that can never be wrong, and it is also why this does not
adopt `workflow: auto_cancel: on_job_failure` (orbit #923's other change):
the owner wants the full pipeline to run so one push shows every failure,
not stop at the first red job.

### Jobs covered

| Job(s)                                              | Stands on a match of |
|------------------------------------------------------|-----------------------|
| `gate:scenarios 1/4` … `4/4`                         | the Go tree, `frontend/`, `scripts/`, `.gitlab-ci.yml`, `Makefile`, `live-check.Dockerfile`, `deploy/`, `internal/`, `THIRD-PARTY-NOTICES.md` (#1391) -- own shard's scripts content-hashed, other listed scenarios by name only (#1350) |
| `gate:image`, `test:container`, `test:postgres`      | the above, plus `Dockerfile` |
| `test:install-line`                                  | the above, plus `install.sh` (#1242 -- root-level, so none of the other lists' globs see it) |
| the five `gate:upgrade:*` cells (#1580)              | the above, plus `ci/upgrade-matrix.yml`, `ci/upgrade-steps/`, `VERSION`, `docs/upgrades.md` |
| the five `test:go:*` chunks, `coverage:go`, `test:frontend` | not covered -- already cheap enough (#1066) |

Each `gate:scenarios` shard's hash is name-aware (#1350): shared inputs
(`SCENARIOS_PATHS`, minus every scenario script) content-hashed, that
shard's own scripts (`MV_SHARD=i/N scripts/run-scenarios.sh --list`)
content-hashed, and every other listed scenario hashed by *name only*.
Safe because `plan()` is a pure function of the sorted name list: if no
name changed, no script moved shard either, so editing one shard's script
reruns only that shard; adding, removing or renaming a
scenario changes the name set and reruns all four. `scripts/run-scenarios.sh
--list` (with or without `MV_SHARD`) is shelled out to rather than
reimplemented, so this file never drifts from `plan()`. The lister is
injected (`jobInputHash`'s third argument); a lister failure, or a listed
path absent from the tree, throws -- the job then runs for real and
writes no evidence.

Firefox and WebKit shards (`gate:scenarios:firefox`, `gate:scenarios:webkit`,
#1306, #1350) used to be separate entries here. The owner removed those jobs
on 2026-12-18 ("NO FIREFOX AND WEBKIT CHECKS"), so only the Chromium shards are
keyed. CI therefore no longer catches a defect only Firefox or WebKit shows,
the class #659 was (a static `style` attribute Chromium tolerates and Firefox
refuses under the CSP); `MV_BROWSER` still picks an engine for a run by hand.
Reuse across pipelines is matched by `scripts/ci-reuse-gate.js`'s exact
job-name lookup (`CI_JOB_NAME`, e.g. `gate:scenarios 2/4`).

The pack leg (#1692, #1764) adds `gate:scenarios:pack` (four shards, the whole
suite under the one installed theme pack, at its default variant) and
`gate:scenarios:pack:variants` (the theme scenarios under each variant the pack
marks `theme`), Chromium only, on `dev` -> `preview` merge requests and `dev`
landings. Its Firefox and WebKit copies went with the 2026-12-18 ruling. The
jobs set `MV_THEME_LEG: pack` and name no theme. They have no `JOB_INPUTS`
entry, so they never reuse an earlier pass.

The pack check tries a packed theme pack that is not released yet
(#1794): the pack's own pipeline runs `scripts/pack-check.sh` against a pinned
commit of this repository. No pipeline here is started by another project and
no job or rule here changes for it. The script takes a mode and a folder
holding `engine.tgz`, `mikroview.tgz` and `manifest.json`. `quick` installs
with the lock, puts the packed files over the locked ones
(`scripts/pack-override.mjs install`), type checks, runs the skin's app tests
at the packed commit (`MV_SKIN_REF`) and builds. `scenarios` installs the same
way, names the quarantined scenarios it skips, and runs `make live-check` with
`MV_SCENARIOS=pack`: the pack's own scenarios only, and a run that drives none
exits non-zero. `MV_SHARD=2/3` runs the second of three parts, so a pack's
pipeline can keep each job under the runner's 60 minutes; unset runs them all. Both end with `pack-override.mjs verify`,
which compares the installed files with the packed ones, so a run never passes
on the published pack. The script sets `GOFLAGS`, `GOPRIVATE` and
`GLASS_REQUIRED` as `.gitlab-ci.yml` does, writes the registry npmrc when
`CI_JOB_TOKEN` is set, reads no other CI variable and uses no cache. By hand:

```sh
export PACK_NPM_REGISTRY=<the pack registry, as in .gitlab-ci.yml>
scripts/pack-check.sh quick "$DIR"
scripts/pack-check.sh scenarios "$DIR"
```

On a hash mismatch, if the evidence being compared against names a
`commit` (added by #1350), the gate prints `git diff --name-only <that
commit> HEAD` filtered to the job's own inputs, so the job log says what
changed rather than just that something did.

`gate:image`, `test:container` and `test:postgres` share one combined,
deliberately over-broad list rather than three narrow ones: the first
builds `live-check.Dockerfile`, the second builds and runs the product
image (`Dockerfile`), and the third is Go-only against a real Postgres.
Too broad only costs an occasional unnecessary rerun; too narrow would
reuse a stale result, which is a correctness bug.

### The one credential this needs

`CI_REUSE_TOKEN` -- a GitLab CI/CD variable the owner creates (Settings >
CI/CD > Variables), **not** protected, **masked**:

- a project access token on `ai/mikroview` only
- scope: `read_api` (read-only; it never needs to write anything)
- role: Reporter

It must not be protected: an ordinary merge request runs on the source
branch, which is not a protected ref, and a protected variable is simply
absent there -- the gate would then always report "no token" and every job
would run, which is safe but gives up the whole feature. It is deliberately
narrower than `GITLAB_MR_TOKEN` (used elsewhere for opening merge requests):
this gate only ever reads pipelines, jobs and their artifacts, so a
dedicated read-only token limits what a leak of it could reach.

Until `CI_REUSE_TOKEN` exists, nothing changes: every candidate job runs
exactly as it did before #1066. Creating it is what turns reuse on.

## The docs-only lane (#1038)

`.gitlab-ci.yml` skips the jobs a prose change cannot break. Two lists at
the top of that file, `*docs_only_paths` and `*code_paths`, and every gated
job asks them in one order: a code path changed -> run; else a docs path
changed -> never; else run. The last rung is the safety property. Skipping
is opt-in against the docs list and is never a fallback, so a path in
neither list, an empty diff, or a pipeline whose diff GitLab cannot compute
runs the full set. Do not reorder those rungs, and do not try to express
"docs only" in a single `changes:` -- it asks whether *any* listed path
changed, so one list alone would skip a merge request that touched `main.go`
and `README.md` together.

Four jobs stay outside the lane on purpose, and each says so in a comment
where it is defined:

- the five `test:go:*` chunks (`ci/chunks-jobs.yml`, #1775) -- five tests
  read and assert on `docs/configuration.md`.
- `test:build-checks` -- runs the markdown anchor and link check.
- `security:gitleaks` -- a secret pastes into prose as easily as into code.
- `gate:image` -- near-free when `live-check.Dockerfile` is unchanged, and
  three other jobs pull the tag it publishes.

`policy:promotion-hop` and `sync:mirror-to-github` are outside it too:
neither keys off the diff at all.

`lint:changed-paths-guard` closes the one gap the ladder cannot: it runs
unconditionally and goes red naming any changed path in neither list, with
the instruction to add its tree to `*code_paths`. Its script reads the lists
from `.gitlab-ci.yml`; `scripts/ci-changed-paths-guard.test.sh` is its test.

Adding a job: it gets `<<: *dev_or_mr_code` (or `*dev_or_mr_code_frontend`)
only if a documentation change genuinely cannot fail it. If in doubt use
plain `*dev_or_mr` -- running a job that did not need to run costs minutes;
skipping one that did costs a green pipeline that tested nothing.

## Upgrade fixtures (`testdata/upgrade/`, #1239, #1247)

Two jobs open real recordings before running their tests. `test:go:storage`
(which fails if the fetch left none) opens one recorded data directory per released version; `test:postgres`
restores one `pg_dump` per *schema* version into its own fresh database
and opens that. See `internal/persist/upgrade_test.go`,
`internal/persist/upgrade_postgres_test.go` and `docs/upgrades.md`, "How
this is tested", for what that proves and why.

Per schema version, not per release, for the database half: the Postgres
migrations are numbered and checksummed, so two releases on the same
schema version restore the same database. That is v0.1.0 (schema 1,
`store_blob`), v0.2.0 (schema 2, `match_log`) and v0.3.0 (schema 3,
`match_log.provisional`) today. Nothing in a dump is encrypted whatever
the manifest says: #853's key encrypts what the *file* backend writes,
and the Postgres path never consults it.

What lives where:

- `testdata/upgrade/<version>/manifest.json` -- committed. What the
  recording holds (usernames, an entity, a flag, ...), never a hash,
  token or key.
- The recordings themselves -- not committed, ever: a data directory
  holds password/token hashes and a TLS key, made-up or not, and
  gitleaks would flag every one. They live in the project's generic
  package registry (`upgrade-fixtures/<version>/`, holding
  `upgrade-fixture-<version>.tar.gz`, an optional
  `upgrade-fixture-<version>-postgres.sql.gz`, and `manifest.json`), and
  `.upgrade-fixtures/` (gitignored) is where fetched copies land.
- `scripts/fetch-upgrade-fixtures.sh` -- downloads every version with a
  committed manifest *and* every version the registry holds, skipping a
  file already present. A missing Postgres dump is expected and logged,
  not a failure. `test:go:storage` and `test:postgres` both run it first.
- `scripts/record-upgrade-fixture.sh [--postgres] <version>` -- the other
  half: boots the released image, drives
  `scripts/upgrade-fixture-session.py` against its own API, and keeps
  either the data directory (a tarball) or a `pg_dump`. The only other
  place in the gate that boots an old image is the five `gate:upgrade:*`
  cells (`scripts/upgrade-cell.sh`), on a merge request into `preview`.
- `record:upgrade-fixture` in `.gitlab-ci.yml` -- runs both of those on
  every `v*` tag, against the digest that tag's own pipeline built,
  signed and published to the GitLab registry (#1472; the script's
  `MV_IMAGE_REF`). A failed pull exits 75, which alone is allowed to
  fail, so a registry blip never reddens a tag pipeline; if it does,
  run the script by hand.

The registry copy of the manifest is the fallback, not the source. A job
token can upload a package but cannot push or open a merge request, so
the tag job uploads the manifest beside the recording and the tests read
the committed copy where there is one (#1247's decision, 2026-09-16).
Committing it is then a review step -- check `testdata/upgrade/v0.x.y/
manifest.json` holds no secret and commit it -- rather than something
the gate waits for.

## Pre-release reviews (`docs/reviews/`)

Each release gets a code review before it is cut: cheap finder agents per
area and topic (security, quality, efficiency, robustness, performance),
an independent refuter per medium/high finding, every confirmed finding
fixed before the tag. The record is `docs/reviews/<date>-<version>.md`,
kept forever: it names the commit reviewed, so the next release reviews
only what changed since, plus new code. Security findings are listed there
only once fixed robustly; anything open lives in a confidential issue.
First one: `docs/reviews/2026-09-10-v0.5.0.md`.
