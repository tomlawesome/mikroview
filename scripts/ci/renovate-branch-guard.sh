#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Decides whether renovate:notices may build a renovate/ branch (#1408).
#
#   scripts/ci/renovate-branch-guard.sh <base-ref> <tip>
#
# renovate/* branches are not protected: anyone who can push can make one,
# and the build runs the branch's own generate-notices.mjs and vite config
# in a job that sees CI variables. So a branch is built only when its change
# against the merge base is a dependency bump and nothing else: non-empty,
# and every path one of frontend/package.json, frontend/package-lock.json or
# THIRD-PARTY-NOTICES.md (the last is data, Renovate's own earlier notices
# commit; it must be a regular file, not a symlink, in the tip). Then the
# only branch-controlled code is the dependencies themselves.
#
# Exit 0: build it. Exit 1: skip it (the reason is on stdout).
# Run from the trusted checkout, never from the branch.
set -euo pipefail

base="${1:?base ref}"
tip="${2:?tip}"
allowed_path() {
  case "$1" in
    frontend/package.json | frontend/package-lock.json | THIRD-PARTY-NOTICES.md) return 0 ;;
  esac
  return 1
}

mb="$(git merge-base "$base" "$tip")" || { echo "no merge base with $base"; exit 1; }
changed="$(git diff --name-only --no-renames "$mb" "$tip")"
if [ -z "$changed" ]; then
  echo "empty diff against $base"
  exit 1
fi
deps=0
while IFS= read -r path; do
  if ! allowed_path "$path"; then
    echo "changes a path other than the dependency files: $path"
    exit 1
  fi
  if [ "$path" = THIRD-PARTY-NOTICES.md ]; then
    mode="$(git ls-tree "$tip" -- "$path" | awk '{ print $1 }')"
    if [ -n "$mode" ] && [ "$mode" != 100644 ]; then
      echo "THIRD-PARTY-NOTICES.md is not a regular file (mode $mode)"
      exit 1
    fi
  else
    deps=1
  fi
done <<<"$changed"
# The bump itself must touch the dependency manifest or lockfile.
if [ "$deps" = 0 ]; then
  echo "no frontend dependency change"
  exit 1
fi
exit 0
