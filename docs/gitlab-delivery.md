# Delivery on GitLab, with GitHub as the mirror

Reference for how MikroView is developed and shipped. `AGENTS.md` keeps the
rules (one writer per branch, `#N` versus `!N`, where issues live); this
holds the mechanics and the history behind them. Moved out of `AGENTS.md`
2026-10-10.

## Where development happens

Owner decision, 2026-09-04, tracked on #935: MikroView is developed on the
self-hosted GitLab instance, project `ai/mikroview` (project id 53), remote
name `gitlab`. Branches, merge requests and the `dev` -> `preview` -> `main`
promotions all happen there; full CI is `.gitlab-ci.yml` at the repo root.
GitHub (`origin`) is a read-only mirror of those three branches, and keeps
what already works there: CodeQL, the container registry and cosign signing,
Pages, secret scanning, and release tags. It runs no tests; they
moved to GitLab under #942.

Why: the owner's runner hardware is faster and never queued; the project
keeps moving on days GitHub does not; checks that need Docker on the host
are easy to wire in here; and GitHub still serves the public repo, its
history and registry pulls, so nothing that depends on those breaks.

## One branch has one writer

Never push to `origin`'s `dev`, `preview` or `main`, and never open or merge
a GitHub pull request into them -- a merge on that side forks the branch,
the mirror push is refused, and GitHub silently falls behind. Feature
branches are pushed to `gitlab`; merge requests are opened there
(`glab mr create`, with the `Cut:` line in `-d`).

## Mirror mechanics

After a merge, `sync:mirror-to-github` in `.gitlab-ci.yml` pushes the branch
to GitHub over SSH with a deploy key (one repository, push only --
deliberately not a token, so a leak of it cannot reach anything else). It
runs only when the `MIRROR_TO_GITHUB` CI/CD variable is `true`. A release is
a protected `v*` tag, made on GitLab by the `release:version` button on
`main`'s pipeline ([releasing.md](releasing.md), step 9): the same job mirrors
it, and GitHub's `release-on-tag` workflow verifies and attests the image
([release-versioning](decisions/release-versioning.md), "The tag is the
trigger"). `policy:promotion-hop` fails a merge request into `preview`
unless it comes from `dev`, and into `main` unless it comes from `preview`.

The mirror job installs nothing at run time (#1613): it runs on
`buildpack-deps:trixie-scm`, pinned by digest, which already holds git, ssh
and curl. It has no jq, so the GitHub host keys are read from
`api.github.com/meta` with grep. The signing and GHCR jobs use their own
tools image, see [release-signing](release-signing.md), "The signing tools
image".

## Credentials (names only; values are never written down)

- The agent's `glab` config lives in `~/.config/glab-claude/`
  (`GLAB_CONFIG_DIR`); git over HTTPS to `gitlab` uses that same token
  through `GIT_ASKPASS`.
- `scripts/gate-local.sh` uses a read-only deploy token in
  `~/.config/mikroview/gitlab-credentials`.
- GitLab CI/CD variables: `GITHUB_MIRROR_SSH_KEY` (file, protected, Environment scope
  `github-mirror` -- set by the owner; only `sync:mirror-to-github` declares
  that environment, #1614),
  `MIRROR_TO_GITHUB` (protected) and `GITLAB_MR_TOKEN` (protected). Only
  `chr-exercise:run` and `chr-watch:run` use the last one, and only they declare
  the `chr-bot` environment, so the owner can set its Environment scope to
  `chr-bot` (#1798). Set it once those declarations are on `dev`: before that,
  both jobs would lose the token.

## Issues and merge requests

Issues, planning and decisions live on GitLab too (owner decision,
2026-09-04, on #935): the whole GitHub tracker was imported here, keeping
every issue and merge request number, and Issues is switched off on the
GitHub mirror (owner, 2026-09-05, #935; reaffirmed 2026-09-06: GitHub is a
mirror and nothing more). The mirror takes no pull requests either, so
nobody should raise issues there. #953's public-intake arrangement is
withdrawn; there is nothing to check on GitHub at session start. GitHub's
copies of issues are closed and read-only history.

GitLab counts issues and merge requests separately where GitHub shared one
sequence, so an issue and a merge request can carry the same number and mean
different things: always write `#941` or `!941`.

`Closes #N` goes in the merge request description as well as the commit
message. GitLab closes from either, but only on a merge into the default
branch -- which here is `dev`, so an ordinary merge closes its issue with no
extra job. Check the issue after every merge anyway.

`.gitlab/issue_templates/Work item.md` puts the current plan at the top for
new issues; existing issues get fixed as they are picked up. The reason:
on #97 a `tar.gz` design had been dropped in favour of a gzipped JSON
envelope, with the reasoning in a comment, and the tar design was later
picked back up as though it were still the plan, because the body still said
so. #162 was the same failure the other way: its body described a design
that had been implemented and then removed.

## A GitHub/GitLab environment difference worth knowing

[gitlab-ci-root-in-container-test-failure](decisions/gitlab-ci-root-in-container-test-failure.md)
is a concrete example of an environment difference that broke a test for a
reason that had nothing to do with the code. Check for similar defaults
mismatches before assuming a GitLab-only failure is a real regression.

## Dependency pins and the TypeScript hold

Renovate (`renovate.json`) watches gomod, npm, dockerfile, gitlabci and the
GitHub Actions pins, and groups the Go toolchain so its pins move together.
Staying back on a version needs a specific, defensible technical reason,
and a blocked upgrade needs three things written down: what blocks it, what
the version behind costs, and the concrete trigger for taking it.

`typescript` is held at `~6.0.2` (and `allowedVersions: "<7.0.0"` in
`renovate.json`) because `svelte-check` supports TypeScript 7 only behind an
experimental flag, under which it silently type-checks 46 files instead of
249 (#286 has the measurement and the trigger). The upgrade was rejected
because taking it would have made a *check* quieter while still reporting
success.

### Renovate's token and the `renovate-bot` environment (#1408)

`THIRD-PARTY-NOTICES.md` comes from a vite build, which runs code from the
dependency versions an update brings in. That build must not share a job with
`RENOVATE_TOKEN`, so the work is three jobs in the `renovate` stage:
`renovate:run` (token; edits files, and its one post-upgrade task is a
lockfile-only, scripts-off `npm install`), `renovate:notices` (not given the bot token, no
environment, no cache; builds each open `renovate/` npm branch and keeps the
notices file as an artifact) and `renovate:notices-commit` (token; git and
shell only, in the digest-pinned image `sync:mirror-to-github` uses; commits
that one file to the branch as the bot). Pins-policy stays hand-edited, for
the reason in `renovate.json`.

Owner step, once: set `RENOVATE_TOKEN`'s **Environment scope** to
`renovate-bot` (Settings, CI/CD, Variables). Only `renovate:run` and
`renovate:notices-commit` declare that environment (`action: access`, so no
deployment is recorded), the same pattern as `github-mirror` for the GitHub
key (#1614). Until the scope is set the token is still visible to every job on
a protected ref, `renovate:notices` included. `RENOVATE_TOKEN` must be
protected, masked and scoped to `renovate-bot`. `GITHUB_COM_TOKEN`, if it is
set, should get the same scope: nothing in this repository reads it except
Renovate itself, so `renovate:run` is its only user. What the scope cannot
take from `renovate:notices` is every other variable a protected pipeline
carries: `GITLAB_MR_TOKEN` until it has a scope of its own (#1798), and the job token (`CI_JOB_TOKEN`, which
`CI_REGISTRY_PASSWORD` repeats under another name). `MIRROR_TO_GITHUB` is
there too, but it is a flag, not a secret.

`renovate/*` branches are not protected, so anyone who can push can make one.
Two fences stand between such a branch and those credentials (#1619):

- **The guard** (`scripts/ci/renovate-branch-guard.sh`, with
  `renovate-content-check.mjs`) runs before any npm command. The diff against
  the merge base may touch only `frontend/package.json`,
  `frontend/package-lock.json` and (Renovate's own earlier commit)
  `THIRD-PARTY-NOTICES.md`, all ordinary files. In the manifest only version
  ranges may change: no name added or removed, no URL, git, file or alias
  spec. In the lockfile every package must have a sha512 hash and the
  canonical `registry.npmjs.org` address of its own name and version; an
  `@glass/` package must have no address at all.
- **The build user** (`scripts/ci/renovate-notices-build.sh`). A hostile
  release of a real package passes the guard, so nothing from a branch runs as
  the job's own user. The install (scripts off) and the build run as the
  image's `node` user, in a directory with no git metadata, with seven named
  variables and no others. The install alone can read the job token, for the
  `@glass/` registry; the build has no credential. Before the first branch a
  probe checks that this holds on the runner, and the job exits 2 with nothing
  built if it does not. `timeout` runs as root, out of the branch's reach, and
  what one branch leaves behind is removed before the next.

While it builds, the job closes the checkout, the folder of file variables
beside it and `/cache` to other users, and the folders above the checkout to
writing. Otherwise branch code could put a checkout of its own in place of the
job's, or change a cache that later jobs unpack.
The modes are written down first and put back at the end; `after_script` does
it for a job that was cancelled or timed out (`--restore`). If a process of the
build user cannot be ended, everything stays locked and the job says so. Later
jobs in that slot that run as `node` then fail until someone runs the
`--restore` command there, as root, with that process gone. The same holds if
the container dies and `after_script` never runs; the next run of this job in
that slot also puts it right.

What remains: this is a user boundary inside one container, held by the kernel
and not by GitLab, and the build user has open network access. The guard is
also stricter than npm. It refuses a branch that renames a direct dependency
or brings in an aliased or bundled package; the job log says why, and a person
regenerates that branch's notices file.

Go updates get no notices from this job: they change `go.mod`, which the guard
refuses. Someone regenerates the file by hand on that branch, with
`node tools/licenses/generate-notices.mjs`, and commits it.

Base images are pinned by tag, not digest:
[base-images-on-tags](decisions/base-images-on-tags.md).
