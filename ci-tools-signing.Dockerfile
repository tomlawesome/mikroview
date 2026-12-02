# SPDX-License-Identifier: AGPL-3.0-only
#
# The tools image for the two jobs that hold publishing secrets:
# sign:release-digest (the cosign key) and publish:ghcr (the GHCR token).
# Built by the build:ci-tools-signing job, pushed to this project's own
# registry ($CI_REGISTRY_IMAGE/ci-tools-signing) and consumed by those jobs
# by a digest committed in .gitlab-ci.yml (#1613).
#
# Why it exists: both jobs used to run `apk add bash coreutils curl git
# python3` beside the key, so an upstream package change ran code next to
# it. No upstream image holds this tool set, so the packages are installed
# here once, at build time, away from any key, and the jobs install
# nothing. Not shared with any other project (ai/agent-infra#11, note 78666).
#
# The base is the exact docker CLI the two jobs already ran on, pinned by
# digest. Renovate moves this line; when it does, the build job produces a
# new image and the two digests in .gitlab-ci.yml must follow it (see
# docs/release-signing.md, "The signing tools image").
FROM docker:29.9.2-cli@sha256:5e6baf67325a79f64ed3bed6863954d5e05d0f3d4e57cbdb14809346814bbfdb

# bash: the scripts are `#!/usr/bin/env bash` and Alpine ships ash.
# coreutils: sort -V and sha256sum for scripts/ensure-cosign.sh.
# curl: ensure-cosign.sh's pinned download.
# git: ls-remote in publish:ghcr.
# python3: reads the evidence JSON.
RUN apk add --no-cache bash coreutils curl git python3
