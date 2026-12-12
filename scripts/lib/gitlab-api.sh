#!/usr/bin/env bash
# shellcheck disable=SC2034  # PROJECT_ID is read by the sourcing script
# SPDX-License-Identifier: AGPL-3.0-only
#
# GitLab package API access shared by check-upgrade-fixtures-recorded.sh
# and fetch-upgrade-fixtures.sh (#1527). Sourced, never run. Sets
# GITLAB_PROJECT_ID and PROJECT_ID, and defines api_get. Error messages
# are prefixed with the sourcing script's name, and api_get logs through
# the caller's own log().
#
# In CI the job token is scoped to the project the job belongs to, so the
# id has to be that one rather than the default -- they are the same
# project, but a fork or a moved project would not be.

_api_name="$(basename "$0" .sh)"

GITLAB_PROJECT_ID="${MIKROVIEW_GITLAB_PROJECT_ID:-53}"
PROJECT_ID="${GITLAB_PROJECT_ID}"
[ -z "${CI_JOB_TOKEN:-}" ] || PROJECT_ID="${CI_PROJECT_ID:?${_api_name}: CI_JOB_TOKEN is set but CI_PROJECT_ID is not}"

# api_get <api-path> <destination> -- GET one thing from this project's
# API with whichever credential the environment offers: CI_JOB_TOKEN in
# CI, `glab api` locally against whatever GitLab credential the caller's
# shell already has (this never sets GLAB_CONFIG_DIR/GITLAB_HOST).
# Non-zero for anything that is not a 200, without distinguishing why in
# its exit code; curl/glab's own error text is logged either way, so a
# real failure (timeout, DNS, 502) reads as what it was.
api_get() {
  local path="$1" dest="$2" err
  if [ -n "${CI_JOB_TOKEN:-}" ]; then
    : "${CI_API_V4_URL:?${_api_name}: CI_JOB_TOKEN is set but CI_API_V4_URL is not}"
    # --connect-timeout/--max-time bound a hung connection or a stalled
    # transfer; --retry covers a registry blip rather than failing the
    # whole job on the first hiccup.
    if err="$(curl -fsSL --connect-timeout 10 --max-time 120 --retry 3 --retry-connrefused --retry-delay 2 \
      -H "JOB-TOKEN: ${CI_JOB_TOKEN}" -o "$dest" "${CI_API_V4_URL}/${path}" 2>&1)"; then
      return 0
    fi
    log "curl: ${err:-curl gave no error output}"
    return 1
  else
    if err="$(glab api "$path" 2>&1 >"$dest")"; then
      return 0
    fi
    log "glab api: ${err:-glab gave no error output}"
    return 1
  fi
}
