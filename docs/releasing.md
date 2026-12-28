# Releasing MikroView

A release goes `dev` -> `preview` -> `main`, each step a merge request on
GitLab (`ai/mikroview`), and is made by a `vX.Y.Z` tag on `main`'s commit.
GitLab builds, tests, signs and publishes the image, to GHCR too; GitHub is a
mirror that verifies and attests the GHCR digest and adds the owner's second
signature. How
the two signatures work, and the owner-only signing setup, is in
[release-signing.md](release-signing.md). Why the version lives in `VERSION`
and the tag is the trigger is in
[decisions/release-versioning.md](decisions/release-versioning.md).

Words this guide uses:

- The **release agent** is whoever runs the release for the owner.
- The **promote issue** is the release's issue, opened from the "Promote to
  main" issue template. Evidence for each step goes there.
- The **release record** is `docs/releases/vX.Y.Z.md`, signed, one line per
  step below. See [The signed release record](#the-signed-release-record).

## What you do, in short

1. Close the milestone. Every issue in the `vX.Y.Z` milestone is closed or
   moved to the next one, and each capability milestone's exit criteria are
   checked off on the promote issue. Moving an issue out is the owner's call.
2. On the open batch, before the audit freezes it: set `VERSION` to `X.Y.Z`
   and the `written-by:` line in `deploy/config.example.yaml` to match (a
   Go test refuses a mismatch), set `info.version` in `docs/api/openapi.yaml` to
   the same version, and refresh the release surfaces. Read `README.md` (its claims and screenshots),
   `site/index.html`, `SECURITY.md` and `docs/development.md` against the
   changelog; recapture any `docs/screenshots/*.png` whose components changed,
   from a seeded demo of this version; if the wizard's router commands
   changed, ship the cleanup for what they replace
   ([routeros-setup.md](routeros-setup.md), "Cleaning up an earlier setup").
   `make release-surfaces` names what is stale. Check that
   `ci/upgrade-matrix.yml` has a pin for the last release (step 12 adds it);
   later is too late, because the release branch may not change that file.
3. Run the pre-release audit on the frozen batch. It leaves
   `.agents/reviews/<date>-vX.Y.Z-record.md` with an `Audited-through:` line
   and its review issue on the first line, and the public review record
   `docs/reviews/<date>-vX.Y.Z.md`
   ([quality-strategy.md](quality-strategy.md), "Pre-release reviews"). No
   older review record may still carry a `pending-disclosure` marker. Close
   the review issue with its evidence, then land the batch on `dev`.
4. On a `release/vX.Y.Z` branch from `dev`, cut the changelog: rename
   `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD` (today)
   and put a new, empty `## [Unreleased]` above it. Commit that, then write
   and sign the release record (below) in a second commit. Merge the branch
   into `dev` by merge request, without squashing: it changes only
   `CHANGELOG.md` and `docs/releases/`, so it needs no audit, but its
   pipeline must pass `private-details` and `security:gitleaks`. Then fetch
   and run the readiness check for `preview` (below) on `dev`.
5. Promote `dev` to `preview`: open the merge request only when the readiness
   check ends "Ready". Its pipeline runs `release_readiness` first, then the
   preview bar (the browser gate, `perf:promotion`, the upgrade-fixture
   recorder, the five `gate:upgrade:*` cells). The owner approves; merge it when the pipeline is green.
6. Check the preview was published. The push pipeline on `preview` must pass
   `publish:image`, `sign:release-digest`, `publish:channel` and
   `publish:ghcr`, which puts `preview-<short sha>` (and `preview`) on GHCR,
   signed; then GitHub's `publish-from-gitlab` run must verify that GHCR
   digest and attest it. Link both runs on the promote issue.
7. Try the preview. Deploy that digest the way an operator would
   ([install.md](install.md)), do every operator step named on the promote
   issue (router, host scripts, config, secrets), and check it in a browser.
   Upgrading from earlier releases is not done by hand: the five
   `gate:upgrade:*` cells of step 5's pipeline did it
   ([upgrade-matrix](decisions/upgrade-matrix.md)). Copy their
   `upgrade-cell PASS` lines to the promote issue, with what you saw. A cell
   that did not need to run again has no such line: its log names the earlier
   job it stands on, and the line is near the end of that job's log. Only the
   owner waives this step.
8. Run the readiness check for `main` on `preview`, then promote `preview` to
   `main`. The merge request changes no file: `main` gets exactly the files
   tested on `preview`. Its reviewer checks the changelog section against the
   issues merged since the last release. The owner approves; merge it when the
   pipeline is green.
9. Press the release button, which is the owner's explicit instruction for
   this release: Build > Pipelines > the newest pipeline on `main` > stage
   `release` > play `release:version`. It checks that `VERSION` is a new
   version above the newest tag and that the commit is `main`'s tip. Then
   `release:gitlab` starts by itself, checks again, and makes the tag
   `vX.Y.Z` and the GitLab release. If either job refuses, see
   [When the release button refuses](#when-the-release-button-refuses).
   The tag pipeline checks the tag equals
   `v<VERSION>` and the binary reports it (`release:check-version`), then
   publishes and signs, pushes the signed digest to GHCR as `vX.Y.Z`
   (moving `latest` when it is the highest release; `publish:ghcr`), and
   mirrors the tag to GitHub, whose `release-on-tag` run verifies that GHCR
   digest and attests it. A failed
   release is re-run on the same tag once the cause is fixed; nothing is
   deleted or renumbered.
10. The owner countersigns the tag's digest with the `countersign.yml`
    workflow on GitHub ([release-signing.md](release-signing.md)).
11. Check the upgrade fixture. `record:upgrade-fixture` on the tag pipeline
    may fail without turning the tag red. If it did, fix the cause and record
    the fixture with the command `scripts/check-upgrade-fixtures-recorded.sh`
    prints.
12. Back-merge `main` into `dev` by merge request (`main` -> `preview` is
    refused; the next `dev` -> `preview` carries it). Without it the next
    promotion fails the readiness check. On the next open batch, pin the
    release: `scripts/upgrade-matrix-pin.sh vX.Y.Z <digest>`, with the digest
    the tag pipeline signed, prints the line for `pins:` in
    `ci/upgrade-matrix.yml`. It needs the tag fetched, cosign, python3,
    Docker signed in to the GitLab registry, and `CI_REGISTRY_IMAGE` set to
    `registry.tomlawson.io/ai/mikroview`. If its image was never published or signed, name
    it under `unpublished:` there, with the reason. Then, on a new
    `release/vX.Y.Z` branch, replace the record's `after-merge` lines with
    their evidence and sign it again, and close the promote issue and the
    milestone.

The rest of this guide says what is checked for you and what is not.

## When the release button refuses

The job's log has a line starting `release-tag-check:` that says what is wrong
and what to do. No tag has been made, unless the line says the tag exists.

- **`VERSION` is malformed, or not above the newest tag.** Correct `VERSION`
  on `dev`, promote it to `main`, and press the button on the new pipeline.
- **The commit is not the tip of `main`.** `main` has moved on. Use the newest
  pipeline on `main`.
- **The remote could not be read.** Press `release:version` again: it changes
  nothing, so it is always safe to repeat. Once it passes, retry
  `release:gitlab`: it failed the first time, and may not restart by itself.
- **The tag already exists.** The version is released. Do not press again; if
  its tag pipeline failed, re-run that pipeline.
- **`release:gitlab` says there is no tag to make.** `release:version` refused;
  read its log. After a later press passes, retry `release:gitlab`.
- **`release:gitlab` passed its checks but failed to make the release.** Look
  for the tag under Code > Tags. If it is not there, the account that pressed
  may not be allowed to create `v*` tags (Settings > Repository > Protected
  tags); fix that and retry `release:gitlab`. If it is there, the release is
  real and its pipeline has started: do not press again. Add the missing page
  with Deploy > Releases > New release, choosing the existing tag.

There is no play button for an account that may not merge into `main`.

## The readiness check

Promotions used to fail late on mistakes the repository could have shown
before the long pipeline ran: a changelog still under `[Unreleased]`, a
`VERSION` nobody bumped, a stale screenshot (#1504). The `release_readiness`
job runs first on every merge request from `dev` into `preview`, and
nothing else in that pipeline starts until it is green. A `preview` -> `main`
merge request gets no pipeline, so the `main` leg runs as
`release_readiness:main` in `preview`'s push pipeline; a red job there blocks
that merge. When you open the `preview` -> `main` merge request, run
`--target main` by hand too (below) and post the output on it as a comment:
that catches drift since the push.

The job runs every check, does not stop at the first failure, and ends with
the list of every failure and what to do about it. A green job never
replaces the owner's approval.

Run the same checks yourself before opening either merge request, on a clean
checkout of the source branch:

```sh
git fetch --tags gitlab dev preview main
git switch --detach gitlab/dev            # gitlab/preview for the main leg
GITLAB_TOKEN=... python3 scripts/release-readiness.py --target preview
```

`--target main` for the second leg (no `--in-source-pipeline` by hand: the
pipeline check runs). `GITLAB_TOKEN` is a `read_api` token, set
in the environment, never on the command line; the checks that read issues
and pipelines fail without it. `make release-readiness TARGET=preview` runs the
same thing. The list of checks, what each reads and the message it prints is
[releases/readiness-checks.md](releases/readiness-checks.md).

## The signed release record

Running the checks is not proof that this guide was read, so the release
agent signs a record for each release. Copy
[releases/TEMPLATE.md](releases/TEMPLATE.md) to `docs/releases/vX.Y.Z.md` and
fill it in:

- `version:` the release, `vX.Y.Z` (the `v` may be left off), matching
  `VERSION`. It appears once.
- `guide-blob:` this guide's git blob id,
  `git rev-parse HEAD:docs/releasing.md`. It appears once. Any later edit to
  this guide makes the record stale: read the guide again and write a new
  record.
- `guide-commit:` the last commit that changed this guide,
  `git log -1 --format=%H -- docs/releasing.md`, for people to read. Seven to
  64 lowercase hex characters. It is not compared with anything.
- `promote-issue:` the promote issue, `#N`. MikroView's own readiness check
  reads it; the shared check ignores it.
- One `step N:` line for every numbered step above, in order, each one of
  `done: <link, commit or job id>`, `not-needed: <the owner decision that
  says so>`, or `after-merge` for a step that comes after the promotion
  (`after-merge: some text` is also fine). A value is refused when it is
  empty, `-`, `...` or `none`, starts with `TODO`, `TBD`, `TBC` or `N/A`, is
  only the letter `x`, or still holds a `<...>` placeholder.
- `Signed-off-by: <name>`: appears once, a name only, no email, equal to the
  author name of the last commit that changed the record. Commit with
  `git commit --trailer "Signed-off-by: <name>"`, which adds the same line as
  a trailer in the message's last paragraph (`git commit -s` would add an
  email, which the private-details check refuses).

One more line is read when it is there: `audit-waived-for: vX.Y.Z`. It is the
owner's decision to release without the audit, and it makes the readiness check
skip checks 7 and 8 (`docs/releases/readiness-checks.md`). Never add it without
the owner's word.

Other lines in the record are ignored.

The shared release-record check reads the record. It is the `release-record`
job, from ai/agent-infra (#261), on the merge request into `preview`. The one
into `main` gets no pipeline, and changes no file. The job reads the record and this guide at the head commit of the source
branch, and refuses a record that does not follow the rules above. The
release-readiness check keeps only two things for itself: the record file
exists, and it has a `promote-issue:` line.

At step 4, once the record is signed and committed, run the shared check by
hand before the promotion. It reads the script from an agent-infra checkout
beside this one, at the commit `.gitlab-ci.yml` pins, so it is the script the
job runs. Use the commit from the `ref:` of the `release-record` include:

```sh
git -C ../agent-infra show f1562302d231378e6d11187ae096b95a150cfda4:scripts/release-record/release-record.sh |
  sh -s -- check --version X.Y.Z --ref HEAD --steps 'What you do, in short'
```

It needs the full history of the branch, not a shallow clone. Exit 0 means the
record is allowed. Exit 1 means it is refused, and every problem is listed.
Exit 2 means it could not check.

The record is written once, before step 5, and the `main` leg reads the same
record from `preview`. The evidence for the `after-merge` steps goes on the
promote issue as you go, and into the record at step 12.

## What the job cannot check

These stay manual. The record names each one's evidence:

- Milestone exit criteria (step 1): the release agent; moving an issue out of
  the milestone is the owner's decision. The job only sees open issues.
- Whether the release surfaces say true things (step 2): the release agent.
  The job does not fail on a stale screenshot, a broken link or an uncut
  changelog heading: it prints each as a `DRIFT:` line in its own log. Read
  that log even when the job is green.
- The audit itself (step 3): the auditing agents, on a session the owner
  opens. The job only sees its record and the closed review issue.
- Approving the promotion merge requests into `preview` and `main` (steps 5
  and 8): the owner.
- Trying the preview (step 7): the release agent; only the owner waives it.
  The upgrade itself is the `gate:upgrade:*` cells' to check.
- Checking the changelog against the merged issues (step 8): the `main` merge
  request's reviewer.
- Pressing the release button (step 9): the owner. The press is the explicit
  instruction for that release, and the tag is made as the person who pressed.
- The countersignature (step 10): the owner.
- The GitHub side (steps 6 and 9): the release agent reads the runs. The
  mirror, the GitHub secrets and the registry cleanup policy are the owner's
  ([release-signing.md](release-signing.md)).
- The back-merge and closing the issue and milestone (step 12): the release
  agent.
- Owner-side setup the repository cannot see: the `mikroview-signing` runner
  and its key, protected branches and tags, and the CI/CD variables: the
  owner.
